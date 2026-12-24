/**
 * A CLI turn that fails with a timeout before anything visible happened is
 * retried once (the 2026-12-17 Cloud first messages); anything that streamed
 * text or ran a tool, or was aborted, or is a connection test, is not.
 */
import { describe, expect, it, vi } from "vitest";
import { runCliTurnWithSafeRetry } from "./cli-runner.js";
import { FailoverError } from "./failover-error.js";
import type { AgentEventPayload } from "../infra/agent-events.js";

function bus() {
  const ls = new Set<(e: AgentEventPayload) => void>();
  return {
    watch: (l: (e: AgentEventPayload) => void) => {
      ls.add(l);
      return () => ls.delete(l);
    },
    emit: (e: Partial<AgentEventPayload>) => ls.forEach((l) => l(e as AgentEventPayload)),
    size: () => ls.size,
  };
}
const timeout = () =>
  new FailoverError("Claude Code didn't answer in time.", {
    reason: "timeout",
    provider: "claude-cli",
  });

describe("runCliTurnWithSafeRetry", () => {
  it("a silent timeout is retried once and the second answer is returned", async () => {
    const b = bus();
    const run = vi.fn().mockRejectedValueOnce(timeout()).mockResolvedValueOnce("answer");
    await expect(runCliTurnWithSafeRetry({ runId: "r1" }, run, b.watch as never)).resolves.toBe(
      "answer",
    );
    expect(run).toHaveBeenCalledTimes(2);
    expect(b.size()).toBe(0);
  });

  it("only once: a second timeout reaches the member", async () => {
    const b = bus();
    const run = vi.fn().mockRejectedValue(timeout());
    await expect(runCliTurnWithSafeRetry({ runId: "r1" }, run, b.watch as never)).rejects.toThrow(
      /in time/,
    );
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never after a tool started (could repeat an action) or text streamed", async () => {
    for (const stream of ["tool", "assistant"]) {
      const b = bus();
      const run = vi.fn(async () => {
        b.emit({ runId: "r2", stream });
        throw timeout();
      });
      await expect(
        runCliTurnWithSafeRetry({ runId: "r2" }, run, b.watch as never),
      ).rejects.toThrow();
      expect(run).toHaveBeenCalledTimes(1);
    }
  });

  it("events of another run don't block the retry", async () => {
    const b = bus();
    const run = vi
      .fn()
      .mockImplementationOnce(async () => {
        b.emit({ runId: "other", stream: "tool" });
        throw timeout();
      })
      .mockResolvedValueOnce("ok");
    await expect(runCliTurnWithSafeRetry({ runId: "r3" }, run, b.watch as never)).resolves.toBe(
      "ok",
    );
  });

  it("not for other failures, an aborted turn, or a connection test", async () => {
    const b = bus();
    const auth = vi.fn().mockRejectedValue(new FailoverError("signed out", { reason: "auth" }));
    await expect(runCliTurnWithSafeRetry({ runId: "a" }, auth, b.watch as never)).rejects.toThrow();
    expect(auth).toHaveBeenCalledTimes(1);
    const ac = new AbortController();
    ac.abort();
    const aborted = vi.fn().mockRejectedValue(timeout());
    await expect(
      runCliTurnWithSafeRetry({ runId: "b", abortSignal: ac.signal }, aborted, b.watch as never),
    ).rejects.toThrow();
    expect(aborted).toHaveBeenCalledTimes(1);
    const probe = vi.fn().mockRejectedValue(timeout());
    await expect(
      runCliTurnWithSafeRetry({ runId: "c", recordTranscript: false }, probe, b.watch as never),
    ).rejects.toThrow();
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
