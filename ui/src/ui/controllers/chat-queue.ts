/**
 * Client side of the gateway message queue (src/gateway/chat-queue.ts).
 *
 * The gateway owns the queue: a message sent while the session's agent is
 * mid-turn is queued there (persisted, shared by every surface) and drained
 * FIFO when the turn ends. This module keeps an optimistic local echo, applies
 * `chat.queue` events, and wraps the chat.queue.* RPCs.
 */
import type { ChatAttachment } from "../ui-types";
import { generateUUID } from "../uuid";
import {
  armChatWatchdog,
  stampClientMsgId,
  toApiAttachments,
  type ChatState,
} from "./chat";

export type ChatDeliveryMode = "queue" | "steer" | "interrupt";

export type GatewayQueueItem = {
  id: string;
  sessionKey: string;
  message: string;
  rpc?: string;
  mode: ChatDeliveryMode;
  source?: string;
  createdAt: number;
  updatedAt?: number;
  attachmentCount?: number;
  attachmentNames?: string[];
  backend?: string;
  /** Local echo, not yet confirmed by the gateway. */
  pending?: boolean;
};

export type ChatQueueState = {
  items: GatewayQueueItem[];
  paused: boolean;
};

export type ChatQueueEventPayload = {
  sessionKey: string;
  items: GatewayQueueItem[];
  paused: boolean;
  busy?: boolean;
  dispatched?: GatewayQueueItem;
  steered?: GatewayQueueItem;
  reason?: string;
};

/** Stop words abort the running turn (they never queue). Mirrors src/auto-reply/reply/abort.ts. */
export function isChatStopCommand(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  return ["/stop", "stop", "esc", "abort", "wait", "exit", "interrupt"].includes(t);
}

export const emptyQueueState = (): ChatQueueState => ({ items: [], paused: false });

/** Does this gateway own the queue? (Older gateways: fall back to the client queue.) */
export function gatewayHasQueue(state: Pick<ChatState, "client">): boolean {
  const methods = (state.client as unknown as { serverMethods?: Set<string> } | null)?.serverMethods;
  return Boolean(methods?.has?.("chat.queue.list"));
}

/** Append the user bubble for a message the gateway just started / steered. */
function appendUserBubble(
  state: ChatState,
  item: GatewayQueueItem,
  extra?: Record<string, unknown>,
) {
  const text = item.message?.trim() ?? "";
  const content: Array<{ type: string; text: string }> = [];
  if (text) content.push({ type: "text", text });
  for (const name of item.attachmentNames ?? []) {
    content.push({ type: "text", text: `[Attachment: ${name}]` });
  }
  if (!content.length) return;
  const msgs = Array.isArray(state.chatMessages) ? state.chatMessages : [];
  if (msgs.some((m) => (m as { runId?: string }).runId === item.id)) return;
  state.chatMessages = [
    ...msgs,
    stampClientMsgId({
      role: "user",
      content,
      timestamp: Date.now(),
      runId: item.id,
      clientMsgId: item.id,
      ...(item.backend ? { cli: { backend: item.backend } } : {}),
      ...extra,
    }),
  ];
}

/** The gateway started a queued item as a run: make it this view's live run. */
export function adoptDispatchedRun(state: ChatState, item: GatewayQueueItem) {
  appendUserBubble(state, item);
  const now = Date.now();
  state.chatRunId = item.id;
  state.chatStream = "";
  state.chatStreamStartedAt = now;
  (state as unknown as { chatThinkingStartedAt?: number }).chatThinkingStartedAt = now;
  state.lastError = null;
  armChatWatchdog(state);
}

/**
 * Apply a `chat.queue` event. Returns the next queue state, or null when the
 * event is for another session.
 */
export function applyChatQueueEvent(
  state: ChatState,
  queue: ChatQueueState,
  payload: ChatQueueEventPayload | undefined,
): ChatQueueState | null {
  if (!payload || payload.sessionKey !== state.sessionKey) return null;
  const confirmed = Array.isArray(payload.items) ? payload.items : [];
  const known = new Set(confirmed.map((i) => i.id));
  if (payload.dispatched) known.add(payload.dispatched.id);
  if (payload.steered) known.add(payload.steered.id);
  const now = Date.now();
  // Keep a local echo until the gateway has answered for it (≤ 15 s).
  const stillPending = queue.items.filter(
    (i) => i.pending && !known.has(i.id) && now - i.createdAt < 15_000,
  );
  if (payload.dispatched) adoptDispatchedRun(state, payload.dispatched);
  if (payload.steered) appendUserBubble(state, payload.steered, { steered: true });
  return { items: [...confirmed, ...stillPending], paused: Boolean(payload.paused) };
}

export async function loadChatQueue(state: ChatState): Promise<ChatQueueState | null> {
  if (!state.client || !state.connected || !state.sessionKey || !gatewayHasQueue(state)) {
    return null;
  }
  try {
    const res = (await state.client.request("chat.queue.list", {
      sessionKey: state.sessionKey,
    })) as ChatQueueEventPayload;
    return { items: res?.items ?? [], paused: Boolean(res?.paused) };
  } catch {
    return null;
  }
}

export type EnqueueResult =
  | { status: "queued" | "steered" | "started"; runId: string; queue: ChatQueueState }
  | { status: "error"; error: string; queue: ChatQueueState };

/**
 * Send a message while the agent is busy: the gateway queues it (or steers /
 * interrupts with `mode`). `onEcho` gets the optimistic queue right away.
 */
export async function enqueueChatMessage(
  state: ChatState,
  queue: ChatQueueState,
  message: string,
  opts: {
    attachments?: ChatAttachment[];
    mode?: ChatDeliveryMode;
    rpc?: { method: string; params?: Record<string, unknown> };
    onEcho?: (next: ChatQueueState) => void;
  } = {},
): Promise<EnqueueResult> {
  const runId = generateUUID();
  const msg = message.trim();
  const atts = opts.attachments ?? [];
  const echo: GatewayQueueItem = {
    id: runId,
    sessionKey: state.sessionKey,
    message: msg,
    mode: opts.mode ?? "queue",
    source: "webchat",
    createdAt: Date.now(),
    attachmentCount: atts.length,
    attachmentNames: atts.map((a) => a.fileName ?? a.mimeType),
    backend: typeof opts.rpc?.params?.backend === "string" ? opts.rpc.params.backend : undefined,
    pending: true,
  };
  let current: ChatQueueState = { ...queue, items: [...queue.items, echo] };
  opts.onEcho?.(current);
  const dropEcho = (q: ChatQueueState): ChatQueueState => ({
    ...q,
    items: q.items.filter((i) => !(i.pending && i.id === runId)),
  });
  if (!state.client || !state.connected) {
    return { status: "error", error: "Not connected", queue: dropEcho(current) };
  }
  const apiAttachments = atts.length ? toApiAttachments(atts) : undefined;
  try {
    const res = (await state.client.request(opts.rpc?.method ?? "chat.send", {
      ...opts.rpc?.params,
      sessionKey: state.sessionKey,
      message: msg,
      idempotencyKey: runId,
      delivery: opts.mode ?? "queue",
      source: "webchat",
      ...(opts.rpc ? {} : { deliver: false }),
      ...(apiAttachments?.length ? { attachments: apiAttachments } : {}),
    })) as { status?: string } | undefined;
    const status = res?.status;
    if (status === "queued") {
      // The chat.queue event normally lands first; confirm the echo anyway.
      current = {
        ...current,
        items: current.items.map((i) => (i.id === runId ? { ...i, pending: false } : i)),
      };
      return { status: "queued", runId, queue: current };
    }
    if (status === "steered") {
      appendUserBubble(state, echo, { steered: true });
      return { status: "steered", runId, queue: dropEcho(current) };
    }
    // The turn ended in the meantime: the gateway ran it straight away.
    adoptDispatchedRun(state, echo);
    return { status: "started", runId, queue: dropEcho(current) };
  } catch (err) {
    return { status: "error", error: String(err), queue: dropEcho(current) };
  }
}

async function call(state: ChatState, method: string, params: Record<string, unknown>) {
  if (!state.client || !state.connected) throw new Error("Not connected");
  return (await state.client.request(method, { sessionKey: state.sessionKey, ...params })) as
    | ChatQueueEventPayload
    | undefined;
}

function toState(res: ChatQueueEventPayload | undefined, fallback: ChatQueueState): ChatQueueState {
  if (!res || !Array.isArray(res.items)) return fallback;
  return { items: res.items, paused: Boolean(res.paused) };
}

export async function removeQueued(state: ChatState, queue: ChatQueueState, id: string) {
  return toState(await call(state, "chat.queue.remove", { id }), {
    ...queue,
    items: queue.items.filter((i) => i.id !== id),
  });
}

export async function editQueued(
  state: ChatState,
  queue: ChatQueueState,
  id: string,
  message: string,
) {
  return toState(await call(state, "chat.queue.edit", { id, message }), {
    ...queue,
    items: queue.items.map((i) => (i.id === id ? { ...i, message } : i)),
  });
}

export async function reorderQueued(state: ChatState, queue: ChatQueueState, ids: string[]) {
  const byId = new Map(queue.items.map((i) => [i.id, i]));
  const optimistic = ids.map((id) => byId.get(id)).filter(Boolean) as GatewayQueueItem[];
  return toState(await call(state, "chat.queue.reorder", { ids }), { ...queue, items: optimistic });
}

export async function clearQueued(state: ChatState, queue: ChatQueueState) {
  return toState(await call(state, "chat.queue.clear", {}), { ...queue, items: [], paused: false });
}

export async function sendQueuedNow(
  state: ChatState,
  queue: ChatQueueState,
  id: string,
  mode: "interrupt" | "steer",
) {
  return toState(await call(state, "chat.queue.sendNow", { id, mode }), queue);
}

export async function resumeQueue(state: ChatState, queue: ChatQueueState) {
  return toState(await call(state, "chat.queue.resume", {}), { ...queue, paused: false });
}

/** Move `id` to `toIndex` (drag-reorder helper). */
export function moveId(ids: string[], id: string, toIndex: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const next = ids.filter((x) => x !== id);
  next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, id);
  return next;
}
