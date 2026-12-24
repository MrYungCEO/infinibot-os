/**
 * Status line text from an `agent` event for `sessionKey`: runtime_status
 * notices (queue / load / swap) and lifecycle phases. `undefined` = not ours /
 * no change; `null` = clear.
 */
export function runStatusFromAgentEvent(payload: unknown, sessionKey: string): string | null | undefined {
  const p = payload as
    | { sessionKey?: string; stream?: string; data?: Record<string, unknown> }
    | undefined;
  if (!p || (p.sessionKey && p.sessionKey !== sessionKey)) return undefined;
  const d = p.data ?? {};
  if (p.stream === "notice" && d.kind === "runtime_status" && typeof d.message === "string") {
    return d.phase === "ready" ? null : d.message;
  }
  if (p.stream === "notice" && d.kind === "run_status" && typeof d.message === "string") {
    return d.message;
  }
  if (p.stream === "lifecycle" && (d.phase === "end" || d.phase === "error")) return null;
  return undefined;
}
