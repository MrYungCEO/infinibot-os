/**
 * chat.queue.* — the per-session message queue (see ../chat-queue.ts).
 *
 *   chat.queue.list     { sessionKey }                         → snapshot
 *   chat.queue.remove   { sessionKey, id }
 *   chat.queue.edit     { sessionKey, id, message?, mode? }
 *   chat.queue.reorder  { sessionKey, ids[] } | { sessionKey, id, toIndex }
 *   chat.queue.clear    { sessionKey }
 *   chat.queue.sendNow  { sessionKey, id, mode?: "interrupt" | "steer" }
 *   chat.queue.resume   { sessionKey }   (after a stop paused it)
 *
 * Every mutation broadcasts a `chat.queue` event with the new snapshot.
 */
import {
  bindChatQueueTransport,
  broadcastChatQueue,
  chatQueueSnapshot,
  chatQueueStore,
  drainChatQueue,
  normalizeChatDeliveryMode,
  sendQueuedNow,
  toQueueItemView,
} from "../chat-queue.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Bind broadcast + the request context the drain re-enters chat.send with. */
export function bindChatQueue(opts: GatewayRequestHandlerOptions) {
  const { context } = opts;
  bindChatQueueTransport({
    requestOpts: opts,
    broadcast: (event, payload) => context.broadcast(event, payload),
    nodeSendToSession: (key, event, payload) => context.nodeSendToSession(key, event, payload),
    log: (msg) => context.logGateway.warn(msg),
  });
}

export const chatQueueHandlers: GatewayRequestHandlers = {
  "chat.queue.list": (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    respond(true, chatQueueSnapshot(sessionKey));
  },

  "chat.queue.remove": (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    const id = str(params.id);
    if (!sessionKey || !id) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey and id are required"),
      );
      return;
    }
    const removed = chatQueueStore().remove(sessionKey, id);
    broadcastChatQueue(sessionKey);
    respond(true, { removed, ...chatQueueSnapshot(sessionKey) });
  },

  "chat.queue.edit": (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    const id = str(params.id);
    if (!sessionKey || !id) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey and id are required"),
      );
      return;
    }
    const message = typeof params.message === "string" ? params.message.trim() : undefined;
    if (message !== undefined && !message) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "message can't be empty — remove it instead"),
      );
      return;
    }
    const mode = params.mode === undefined ? undefined : normalizeChatDeliveryMode(params.mode);
    if (params.mode !== undefined && !mode) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "mode must be queue, steer or interrupt"),
      );
      return;
    }
    const item = chatQueueStore().edit(sessionKey, id, { message, mode });
    if (!item) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "queued message not found"));
      return;
    }
    broadcastChatQueue(sessionKey);
    respond(true, { item: toQueueItemView(item), ...chatQueueSnapshot(sessionKey) });
  },

  "chat.queue.reorder": (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    const ids = Array.isArray(params.ids)
      ? params.ids.filter((x): x is string => typeof x === "string")
      : undefined;
    const ok = chatQueueStore().reorder(sessionKey, {
      ids,
      id: str(params.id) || undefined,
      toIndex: typeof params.toIndex === "number" ? params.toIndex : undefined,
    });
    if (!ok) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "pass ids[] or id + toIndex"),
      );
      return;
    }
    broadcastChatQueue(sessionKey);
    respond(true, chatQueueSnapshot(sessionKey));
  },

  "chat.queue.clear": (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    const cleared = chatQueueStore().clear(sessionKey);
    broadcastChatQueue(sessionKey);
    respond(true, { cleared, ...chatQueueSnapshot(sessionKey) });
  },

  "chat.queue.sendNow": async (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    const id = str(params.id);
    if (!sessionKey || !id) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey and id are required"),
      );
      return;
    }
    const mode = normalizeChatDeliveryMode(params.mode ?? "interrupt");
    if (mode !== "steer" && mode !== "interrupt") {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "mode must be steer or interrupt"),
      );
      return;
    }
    const res = await sendQueuedNow(sessionKey, id, mode);
    if (!res.ok) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, res.error ?? "send failed"));
      return;
    }
    respond(true, { status: res.status, ...chatQueueSnapshot(sessionKey) });
  },

  "chat.queue.resume": async (opts) => {
    const { params, respond } = opts;
    bindChatQueue(opts);
    const sessionKey = str(params.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    chatQueueStore().setPaused(sessionKey, false);
    broadcastChatQueue(sessionKey);
    void drainChatQueue(sessionKey);
    respond(true, chatQueueSnapshot(sessionKey));
  },
};
