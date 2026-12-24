/**
 * `agent.mail` — one WS event per agent-to-agent message, so the Agent Office
 * (ui/src/ui/views/office3d/comms-model.ts) can draw the arc between sender
 * and receiver. Sources: the agent bus (workflow / health-pulse mail) and the
 * `sessions_send` tool. Best effort, never throws, previews are clipped.
 */
type BroadcastFn = (event: string, payload: unknown, opts?: { dropIfSlow?: boolean }) => void;

let broadcaster: BroadcastFn | null = null;

export const AGENT_MAIL_EVENT = "agent.mail";

export function setAgentMailBroadcaster(fn: BroadcastFn | null): void {
  broadcaster = fn;
}

export interface AgentMailPayload {
  id?: string;
  via: "agent_bus" | "sessions_send";
  fromAgentId?: string;
  toAgentId?: string;
  fromSessionKey?: string;
  toSessionKey?: string;
  type?: string;
  text: string;
  ts: number;
}

export function emitAgentMail(
  p: Omit<AgentMailPayload, "ts" | "text"> & { text: string; ts?: number },
): void {
  if (!broadcaster) return;
  try {
    const text = p.text.length > 280 ? `${p.text.slice(0, 279)}…` : p.text;
    broadcaster(AGENT_MAIL_EVENT, { ...p, text, ts: p.ts ?? Date.now() }, { dropIfSlow: true });
  } catch {
    /* best effort */
  }
}
