/**
 * Agent control modal — action → gateway RPC mapping. Pure, unit-tested.
 *
 * Every button in the Control tab goes through `actionRequest()` so the
 * modal uses EXACTLY the RPCs the rest of the app does:
 *   operator message  subagents.message      (run inbox; same as subagent_message)
 *   stop / kill       subagents.stop         (runs) · agent.abort (session turns)
 *   pause / resume    sessions.pause / sessions.resume (when sessions.capabilities says so)
 *   respawn           subagents.respawn      (re-run a finished / failed run)
 *   checkpoint        subagents.checkpointDecision {approve|redirect|stop}
 *   approval          approvals.resolve      {approve|deny} — the Approvals inbox RPC;
 *                     the operator's click IS the decision, nothing is auto-approved.
 *   chat message      chat.send              (pinned agent's contact session)
 */

export interface ControlSubject {
  /** Configured agent id (pinned / employee) or the run's agentId. */
  agentId: string;
  /** Session the office binds (run session or agent main/contact session). */
  sessionKey: string;
  /** Live sub-agent run, when this occupant is a run. */
  runId?: string;
  childSessionKey?: string;
}

export type ControlAction =
  | { kind: "operator-message"; text: string }
  | { kind: "stop" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "respawn" }
  | { kind: "checkpoint"; checkpointId: string; decision: "approve" | "redirect" | "stop"; note?: string; editedNext?: string }
  | { kind: "approval"; approvalId: string; decision: "approve" | "deny"; note?: string }
  | { kind: "chat"; text: string; idempotencyKey?: string };

export interface RpcCall {
  method: string;
  params: Record<string, unknown>;
}

export class ActionError extends Error {}

export function actionRequest(subject: ControlSubject, action: ControlAction): RpcCall {
  switch (action.kind) {
    case "operator-message": {
      const text = action.text.trim();
      if (!text) throw new ActionError("Type a message first");
      if (subject.runId) return { method: "subagents.message", params: { runId: subject.runId, message: text } };
      if (subject.childSessionKey) return { method: "subagents.message", params: { childSessionKey: subject.childSessionKey, message: text } };
      throw new ActionError("Operator messages need a running sub-agent");
    }
    case "stop":
      if (subject.runId) return { method: "subagents.stop", params: { runId: subject.runId } };
      return { method: "agent.abort", params: { sessionKey: subject.sessionKey } };
    case "pause":
    case "resume":
      if (!subject.runId) throw new ActionError("Pause / resume needs a sub-agent run");
      return { method: action.kind === "pause" ? "sessions.pause" : "sessions.resume", params: { runId: subject.runId } };
    case "respawn":
      if (!subject.runId) throw new ActionError("Respawn needs a sub-agent run");
      return { method: "subagents.respawn", params: { runId: subject.runId } };
    case "checkpoint": {
      if (!subject.runId) throw new ActionError("Checkpoints belong to a sub-agent run");
      const params: Record<string, unknown> = { runId: subject.runId, checkpointId: action.checkpointId, decision: action.decision };
      if (action.note) params.note = action.note;
      if (action.editedNext) params.editedNext = action.editedNext;
      return { method: "subagents.checkpointDecision", params };
    }
    case "approval": {
      const params: Record<string, unknown> = { id: action.approvalId, action: action.decision };
      if (action.note) params.note = action.note;
      return { method: "approvals.resolve", params };
    }
    case "chat": {
      const text = action.text.trim();
      if (!text) throw new ActionError("Type a message first");
      return {
        method: "chat.send",
        params: { sessionKey: subject.sessionKey, message: text, idempotencyKey: action.idempotencyKey ?? `office-${Date.now().toString(36)}` },
      };
    }
  }
}

/** Normalise an RPC result: `{ok:false,error}` bodies are failures too. */
export function rpcOutcome(res: unknown): { ok: boolean; error?: string; status?: string } {
  const r = res as { ok?: boolean; error?: string; status?: string } | null | undefined;
  if (r && typeof r === "object" && r.ok === false) return { ok: false, error: r.error || "Request failed", status: r.status };
  return { ok: true, status: r && typeof r === "object" ? r.status : undefined };
}

/** Approvals that belong to this subject (requester run / session / agent). */
export function approvalsFor<T extends { requester?: { agentId?: string | null; sessionKey?: string | null; runId?: string | null } | null; status?: string }>(
  subject: ControlSubject,
  list: readonly T[],
): T[] {
  return list.filter((a) => {
    if (a.status && a.status !== "pending") return false;
    const r = a.requester ?? {};
    if (subject.runId && r.runId === subject.runId) return true;
    if (r.sessionKey && (r.sessionKey === subject.sessionKey || (subject.childSessionKey && r.sessionKey === subject.childSessionKey))) return true;
    // Agent-level approvals only for configured (non-run) occupants.
    return !subject.runId && !!r.agentId && r.agentId === subject.agentId;
  });
}
