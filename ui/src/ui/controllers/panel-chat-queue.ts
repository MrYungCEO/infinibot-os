/**
 * Message queue for the smaller chat surfaces (grid chat panel, group chat).
 *
 * The main /chat view keeps a full ChatState (controllers/chat-queue.ts). The
 * grid panel only has a client + session key, so it uses these helpers: a send
 * made while the panel's run is active goes to `chat.send` with
 * `delivery: "queue"`, the gateway queues it (src/gateway/chat-queue.ts) and
 * drains it after the turn; `chat.queue` events keep the panel's tray in sync.
 */
import type { ChatQueueEventPayload, GatewayQueueItem } from "./chat-queue";
import { isChatStopCommand } from "./chat-queue";

export type PanelQueueState = { items: GatewayQueueItem[]; paused: boolean };

export const emptyPanelQueue = (): PanelQueueState => ({ items: [], paused: false });

type RequestClient = { request: <T = unknown>(method: string, params?: unknown) => Promise<T> };

/** What a composer send should do: stop the run, queue behind it, or send now. */
export function panelSendAction(opts: { busy: boolean; message: string; hasAttachments: boolean }):
  | "stop"
  | "queue"
  | "send" {
  if (!opts.busy) return "send";
  if (!opts.hasAttachments && isChatStopCommand(opts.message)) return "stop";
  return "queue";
}

/**
 * Apply a `chat.queue` event to the panel's tray. Returns null for other
 * sessions; `dispatched` is the queued message the gateway just started.
 */
export function reducePanelQueueEvent(
  sessionKey: string | undefined | null,
  current: PanelQueueState,
  payload: ChatQueueEventPayload | undefined,
): { next: PanelQueueState; dispatched?: GatewayQueueItem } | null {
  if (!payload || !sessionKey || payload.sessionKey !== sessionKey) return null;
  const confirmed = Array.isArray(payload.items) ? payload.items : [];
  const known = new Set(confirmed.map((i) => i.id));
  if (payload.dispatched) known.add(payload.dispatched.id);
  if (payload.steered) known.add(payload.steered.id);
  const now = Date.now();
  const stillPending = current.items.filter(
    (i) => i.pending && !known.has(i.id) && now - i.createdAt < 15_000,
  );
  return {
    next: { items: [...confirmed, ...stillPending], paused: Boolean(payload.paused) },
    ...(payload.dispatched ? { dispatched: payload.dispatched } : {}),
  };
}

export type PanelQueueSendResult =
  | { status: "queued" | "steered" | "started"; runId: string }
  | { status: "error"; error: string; runId: string };

/** Send while busy: the gateway queues it (status "queued") or ran it already ("started"). */
export async function sendPanelQueuedMessage(
  client: RequestClient,
  opts: {
    sessionKey: string;
    runId: string;
    message: string;
    attachments?: unknown[];
    nodeId?: string;
    source?: string;
  },
): Promise<PanelQueueSendResult> {
  try {
    const res = await client.request<{ status?: string }>("chat.send", {
      sessionKey: opts.sessionKey,
      message: opts.message,
      deliver: false,
      idempotencyKey: opts.runId,
      delivery: "queue",
      source: opts.source ?? "grid",
      ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
      ...(opts.nodeId ? { nodeId: opts.nodeId } : {}),
    });
    const status = res?.status;
    if (status === "queued" || status === "steered") return { status, runId: opts.runId };
    return { status: "started", runId: opts.runId };
  } catch (err) {
    return {
      status: "error",
      error: String((err as Error)?.message ?? err).replace(/^Error:\s*/, ""),
      runId: opts.runId,
    };
  }
}

/** Local echo shown in the tray until the gateway's chat.queue event confirms it. */
export function panelQueueEcho(
  sessionKey: string,
  runId: string,
  message: string,
  attachmentCount = 0,
): GatewayQueueItem {
  return {
    id: runId,
    sessionKey,
    message,
    mode: "queue",
    source: "grid",
    createdAt: Date.now(),
    attachmentCount,
    pending: true,
  };
}

/** chat.queue.* actions from the tray. Returns the gateway's new queue (or null). */
export async function panelQueueAction(
  client: RequestClient,
  sessionKey: string,
  action: "remove" | "edit" | "reorder" | "clear" | "sendNow" | "resume",
  params: Record<string, unknown> = {},
): Promise<PanelQueueState | null> {
  const res = await client.request<ChatQueueEventPayload>(`chat.queue.${action}`, {
    sessionKey,
    ...params,
  });
  if (!res || !Array.isArray(res.items)) return null;
  return { items: res.items, paused: Boolean(res.paused) };
}

/**
 * FIFO for sends that can't overlap (group chat: one groupchat.send request in
 * flight at a time). Messages typed meanwhile wait here instead of being
 * dropped, and go out in order.
 */
export class SerialSendQueue<T> {
  private items: T[] = [];
  private running = false;

  constructor(
    private readonly run: (item: T) => Promise<void>,
    private readonly onChange?: (pending: number) => void,
  ) {}

  /** Messages waiting behind the in-flight one. */
  get pending(): number {
    return this.items.length;
  }

  get busy(): boolean {
    return this.running;
  }

  push(item: T): Promise<void> {
    this.items.push(item);
    this.onChange?.(this.items.length);
    return this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.items.length) {
        const next = this.items.shift()!;
        this.onChange?.(this.items.length);
        try {
          await this.run(next);
        } catch {
          /* the runner reports its own errors */
        }
      }
    } finally {
      this.running = false;
      this.onChange?.(this.items.length);
    }
  }
}
