/**
 * A coder CLI run the hosted Machine's memory guard stopped must fail with a
 * plain message ("needed more memory than your plan has"), as a non-failover
 * error (another model on the same Machine has no more RAM).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCliAgent } from "./cli-runner.js";
import { describeCliFailure, isCliMemoryLimitError } from "./cli-runner/stream.js";
import { coerceToFailoverError, isFailoverError } from "./failover-error.js";
import { recordAgentMemoryKill, resetAgentMemoryKillsForTest } from "./memory-guard.js";
import { describeAgentTurnFailure } from "./turn-failure.js";

const TEST_SESSION_FILE = join(mkdtempSync(join(tmpdir(), "ib-cli-mem-test-")), "session.jsonl");

const proc = vi.hoisted(() => ({
  result: {
    pid: 4242 as number | undefined,
    code: null as number | null,
    signal: "SIGKILL" as NodeJS.Signals | null,
    stderr: "",
    stdoutTail: "",
    timedOut: false,
    aborted: false,
  },
  onRun: (() => {}) as () => void,
}));

vi.mock("./cli-runner/stream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli-runner/stream.js")>();
  return {
    ...actual,
    runCliProcess: async () => {
      proc.onRun();
      return { ...proc.result };
    },
  };
});

vi.mock("../process/exec.js", () => ({
  runCommandWithTimeout: vi.fn(),
  runExec: vi.fn(async () => ({ stdout: "", stderr: "" })),
}));

const run = () =>
  runCliAgent({
    sessionId: "s1",
    sessionFile: TEST_SESSION_FILE,
    workspaceDir: "/tmp",
    prompt: "build the whole monorepo",
    provider: "codex-cli",
    model: "gpt-5.2-codex",
    timeoutMs: 5_000,
    runId: "run-mem",
  });

const kill = (pid: number, pids: number[]) => ({
  at: Date.now(),
  pid,
  command: "codex",
  rssMb: 1180,
  reason: "low_memory" as const,
  limitMb: 1267,
  totalMb: 1967,
  pids,
});

describe("runCliAgent: run stopped by the memory guard", () => {
  beforeEach(() => resetAgentMemoryKillsForTest());
  afterEach(() => {
    proc.onRun = () => {};
    proc.result = { ...proc.result, pid: 4242, code: null, signal: "SIGKILL" };
  });

  it("SIGKILL + a guard kill of its tree during the run → plain memory message, not a FailoverError", async () => {
    proc.onRun = () => recordAgentMemoryKill(kill(4242, [4242, 4243]));
    const err = await run().catch((e: unknown) => e);
    expect(isCliMemoryLimitError(err)).toBe(true);
    expect(isFailoverError(err)).toBe(false);
    // model-fallback rethrows non-failover errors instead of trying the next model
    expect(coerceToFailoverError(err)).toBeNull();
    expect((err as Error).message).toBe(
      "This task needed more memory than your plan has (2 GB), so it was stopped to keep your workspace running. Try a smaller task, or upgrade for more memory.",
    );
    expect(describeAgentTurnFailure(err)).toMatchObject({
      errorCode: "memory_limit",
      errorMessage: (err as Error).message,
    });
  });

  it("exit 137 through a wrapper with a stop recorded during the run → memory message", async () => {
    proc.result = { ...proc.result, signal: null, code: 137 };
    proc.onRun = () => recordAgentMemoryKill(kill(9999, [9999]));
    const err = await run().catch((e: unknown) => e);
    expect(isCliMemoryLimitError(err)).toBe(true);
  });

  it("SIGKILL without any guard kill → the usual failover error", async () => {
    const err = await run().catch((e: unknown) => e);
    expect(isCliMemoryLimitError(err)).toBe(false);
    expect(isFailoverError(err)).toBe(true);
  });

  it("a guard kill BEFORE the run started does not count", async () => {
    recordAgentMemoryKill({ ...kill(4242, [4242]), at: Date.now() - 60_000 });
    const err = await run().catch((e: unknown) => e);
    expect(isCliMemoryLimitError(err)).toBe(false);
  });
});

describe("describeCliFailure memory_limit", () => {
  it("names the plan's RAM when known", () => {
    expect(
      describeCliFailure({ kind: "memory_limit", label: "Codex", command: "codex", totalMb: 3900 }),
    ).toMatch(/^This task needed more memory than your plan has \(4 GB\), so it was stopped/);
    expect(describeCliFailure({ kind: "memory_limit", label: "Codex", command: "codex" })).toMatch(
      /^This task needed more memory than your plan has, so it was stopped/,
    );
  });
});
