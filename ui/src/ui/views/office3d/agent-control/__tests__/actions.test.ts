import { describe, expect, it } from "vitest";
import { ActionError, actionRequest, approvalsFor, rpcOutcome, type ControlSubject } from "../actions";

const run: ControlSubject = { agentId: "main", sessionKey: "agent:main:subagent:abc", runId: "run-1", childSessionKey: "agent:main:subagent:abc" };
const pinned: ControlSubject = { agentId: "ops", sessionKey: "agent:ops:main" };

describe("agent control action → RPC mapping", () => {
  it("operator message → subagents.message {runId, message}", () => {
    expect(actionRequest(run, { kind: "operator-message", text: "  please add tests " })).toEqual({ method: "subagents.message", params: { runId: "run-1", message: "please add tests" } });
    expect(actionRequest({ ...run, runId: undefined }, { kind: "operator-message", text: "hi" })).toEqual({ method: "subagents.message", params: { childSessionKey: "agent:main:subagent:abc", message: "hi" } });
    expect(() => actionRequest(run, { kind: "operator-message", text: "   " })).toThrow(ActionError);
    expect(() => actionRequest(pinned, { kind: "operator-message", text: "x" })).toThrow(/running sub-agent/);
  });
  it("stop → subagents.stop for runs, agent.abort for a session turn", () => {
    expect(actionRequest(run, { kind: "stop" })).toEqual({ method: "subagents.stop", params: { runId: "run-1" } });
    expect(actionRequest(pinned, { kind: "stop" })).toEqual({ method: "agent.abort", params: { sessionKey: "agent:ops:main" } });
  });
  it("pause / resume / respawn", () => {
    expect(actionRequest(run, { kind: "pause" })).toEqual({ method: "sessions.pause", params: { runId: "run-1" } });
    expect(actionRequest(run, { kind: "resume" })).toEqual({ method: "sessions.resume", params: { runId: "run-1" } });
    expect(actionRequest(run, { kind: "respawn" })).toEqual({ method: "subagents.respawn", params: { runId: "run-1" } });
    expect(() => actionRequest(pinned, { kind: "respawn" })).toThrow(ActionError);
  });
  it("approve → approvals.resolve (the Approvals inbox RPC) and checkpoints → subagents.checkpointDecision", () => {
    expect(actionRequest(run, { kind: "approval", approvalId: "ap-9", decision: "approve" })).toEqual({ method: "approvals.resolve", params: { id: "ap-9", action: "approve" } });
    expect(actionRequest(run, { kind: "approval", approvalId: "ap-9", decision: "deny", note: "no" })).toEqual({ method: "approvals.resolve", params: { id: "ap-9", action: "deny", note: "no" } });
    expect(actionRequest(run, { kind: "checkpoint", checkpointId: "cp-1", decision: "approve" })).toEqual({ method: "subagents.checkpointDecision", params: { runId: "run-1", checkpointId: "cp-1", decision: "approve" } });
  });
  it("chat → chat.send on the subject's session", () => {
    const r = actionRequest(pinned, { kind: "chat", text: "hello", idempotencyKey: "k1" });
    expect(r).toEqual({ method: "chat.send", params: { sessionKey: "agent:ops:main", message: "hello", idempotencyKey: "k1" } });
  });
  it("treats {ok:false} bodies as failures", () => {
    expect(rpcOutcome({ ok: false, error: "not_running", status: "not_running" })).toEqual({ ok: false, error: "not_running", status: "not_running" });
    expect(rpcOutcome({ ok: true, status: "queued" })).toEqual({ ok: true, status: "queued" });
    expect(rpcOutcome(undefined)).toEqual({ ok: true, status: undefined });
  });
  it("only shows approvals that belong to this run / agent", () => {
    const list = [
      { id: "1", status: "pending", requester: { runId: "run-1" } },
      { id: "2", status: "pending", requester: { sessionKey: "agent:main:subagent:abc" } },
      { id: "3", status: "pending", requester: { agentId: "main" } }, // agent-level: not for a run
      { id: "4", status: "approved", requester: { runId: "run-1" } },
      { id: "5", status: "pending", requester: { runId: "other" } },
      { id: "6", status: "pending", requester: { agentId: "ops" } },
    ];
    expect(approvalsFor(run, list).map((a) => a.id)).toEqual(["1", "2"]);
    expect(approvalsFor(pinned, list).map((a) => a.id)).toEqual(["6"]);
  });
});
