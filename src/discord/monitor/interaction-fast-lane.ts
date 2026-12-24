/**
 * Interaction fast lane: Discord `INTERACTION_CREATE` events skip Carbon's
 * EventQueue and go straight to the interaction listeners.
 *
 * Carbon funnels every gateway event (messages, presences, reactions,
 * member updates…) through one EventQueue capped at `maxConcurrency` (50)
 * in-flight events, each listener allowed up to 30 s. When slow listeners
 * fill those slots, a button press waits in the queue, and Discord's 3 s
 * answer window (no defer possible for a Modal) runs out. Interactions are
 * tiny and latency-critical, so they are dispatched the moment the gateway
 * frame is parsed. The receive time is recorded per interaction id so the
 * handler can log press → gateway → handler latency.
 */

import { createSubsystemLogger } from "../../logging/subsystem.js";

const log = createSubsystemLogger("discord/interactions");

const INTERACTION_CREATE = "INTERACTION_CREATE";

type FastLaneListener = {
  type: string;
  parseRawData: (data: unknown, client: unknown) => Record<string, unknown>;
  handle: (data: Record<string, unknown>, client: unknown) => unknown;
};

export type FastLaneClient = {
  listeners: FastLaneListener[];
  eventHandler: { handleEvent: (payload: unknown, type: string) => unknown };
};

const FAST_LANE = Symbol.for("infinibot.discord.interactionFastLane");
const RECEIVED_MAX = 500;
const received = new Map<string, number>();

/** When the gateway frame for this interaction was received (ms epoch), once. */
export function takeInteractionReceivedAt(id: string | undefined): number | null {
  if (!id) return null;
  const at = received.get(id);
  if (at === undefined) return null;
  received.delete(id);
  return at;
}

function noteReceived(id: unknown, at: number): void {
  if (typeof id !== "string") return;
  received.set(id, at);
  if (received.size > RECEIVED_MAX) {
    const oldest = received.keys().next().value;
    if (oldest !== undefined) received.delete(oldest);
  }
}

/**
 * Patch `client.eventHandler.handleEvent` so INTERACTION_CREATE runs its
 * listeners immediately (in the same tick the frame arrives); every other
 * event keeps Carbon's queue. Idempotent.
 */
export function installInteractionFastLane(
  client: FastLaneClient,
  opts: { now?: () => number } = {},
): void {
  const handler = client.eventHandler as FastLaneClient["eventHandler"] & {
    [FAST_LANE]?: true;
  };
  if (!handler || handler[FAST_LANE]) return;
  const now = opts.now ?? Date.now;
  const original = handler.handleEvent.bind(handler);
  handler.handleEvent = (payload: unknown, type: string) => {
    if (type !== INTERACTION_CREATE) return original(payload, type);
    const raw = (payload ?? {}) as { id?: unknown; clientId?: unknown };
    noteReceived(raw.id, now());
    for (const listener of client.listeners) {
      if (listener.type !== INTERACTION_CREATE) continue;
      try {
        const data = listener.parseRawData(payload, client);
        void Promise.resolve(listener.handle({ ...data, clientId: raw.clientId }, client)).catch(
          (err) => log.warn(`interaction listener failed: ${String(err)}`),
        );
      } catch (err) {
        log.warn(`interaction listener failed: ${String(err)}`);
      }
    }
    return true;
  };
  handler[FAST_LANE] = true;
}
