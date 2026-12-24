import { describe, expect, it } from "vitest";
import { runStatusFromAgentEvent } from "../chat/run-status.js";

describe("runStatusFromAgentEvent", () => {
  const key = "agent:coder:workspace-1";
  it("shows queue / load notices for this session only", () => {
    const notice = {
      sessionKey: key,
      stream: "notice",
      data: { kind: "runtime_status", phase: "queued", message: "queued #2 · Qwen4 busy (~40s)" },
    };
    expect(runStatusFromAgentEvent(notice, key)).toBe("queued #2 · Qwen4 busy (~40s)");
    expect(runStatusFromAgentEvent({ ...notice, sessionKey: "agent:main:x" }, key)).toBeUndefined();
  });
  it("clears on ready and on lifecycle end", () => {
    expect(
      runStatusFromAgentEvent(
        { sessionKey: key, stream: "notice", data: { kind: "runtime_status", phase: "ready", message: "ok" } },
        key,
      ),
    ).toBeNull();
    expect(runStatusFromAgentEvent({ sessionKey: key, stream: "lifecycle", data: { phase: "end" } }, key)).toBeNull();
    expect(runStatusFromAgentEvent({ sessionKey: key, stream: "assistant", data: {} }, key)).toBeUndefined();
  });
  it("passes run_status step notices through", () => {
    expect(
      runStatusFromAgentEvent(
        { sessionKey: key, stream: "notice", data: { kind: "run_status", message: "working · step 3/7" } },
        key,
      ),
    ).toBe("working · step 3/7");
  });
});
