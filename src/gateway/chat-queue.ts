/**
 * Gateway-side per-session chat message queue (the source of truth).
 *
 * A message sent to a session while its agent is mid-turn used to be dropped
 * by the composer, merged into the auto-reply "collect" queue, or turned into
 * an interrupt. Now `chat.send` / `chat.cli.send` put it here instead and it
 * runs FIFO once the turn ends. Each message has a delivery mode:
 *
 *   queue      wait for the current turn to finish (default)
 *   steer      inject into the running turn at the next tool boundary
 *              (falls back to the head of the queue when the run can't steer)
 *   interrupt  abort the current turn, then run this message next (opt-in)
 *
 * The queue is persisted to <stateDir>/chat-queue/queue.json (attachments in
 * sidecar files) so it survives a gateway restart. Every change is broadcast
 * as a `chat.queue` event so the web UI, mobile and voice see one queue.
 *
 * Wiring is dependency-injected (busy probes, dispatchers, aborters) so this
 * module has no import cycle with chat.ts / chat-cli.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { resolveStateDir } from "../config/paths.js";
import type { InfinibotConfig } from "../config/config.js";

export type ChatDeliveryMode = "queue" | "steer" | "interrupt";

export const CHAT_DELIVERY_MODES: readonly ChatDeliveryMode[] = ["queue", "steer", "interrupt"];

export type ChatQueueItem = {
  id: string;
  sessionKey: string;
  message: string;
  /** Which RPC runs the item when it drains (chat.send or the composer's CLI mode). */
  rpc: "chat.send" | "chat.cli.send";
  /** Extra params for the RPC (thinking, timeoutMs, CLI backend/cwd/model …). */
  params?: Record<string, unknown>;
  /** Raw attachments, kept in a sidecar file on disk. */
  attachments?: unknown[];
  mode: ChatDeliveryMode;
  /** Surface that queued it (webchat, mobile, voice …) — display only. */
  source?: string;
  createdAt: number;
  updatedAt: number;
};

/** What clients see (no attachment bytes). */
export type ChatQueueItemView = Omit<ChatQueueItem, "attachments" | "params"> & {
  attachmentCount: number;
  attachmentNames: string[];
  backend?: string;
};

export type ChatQueueSnapshot = {
  sessionKey: string;
  items: ChatQueueItemView[];
  paused: boolean;
  busy: boolean;
};

type SessionQueue = { items: ChatQueueItem[]; paused?: boolean };
type PersistShape = { version: 1; sessions: Record<string, SessionQueue> };

export const CHAT_QUEUE_MAX_ITEMS = 50;

export function normalizeChatDeliveryMode(raw: unknown): ChatDeliveryMode | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "queue" || v === "queued" || v === "followup" || v === "collect") return "queue";
  if (v === "steer" || v === "steering" || v === "steer-backlog" || v === "steer+backlog")
    return "steer";
  if (v === "interrupt" || v === "interrupts" || v === "abort") return "interrupt";
  return undefined;
}

/**
 * Default delivery for chat surfaces. `messages.queue.chatMode` wins, then
 * `messages.queue.mode` (interrupt → interrupt, steer* → steer, anything else
 * → queue). Unset → "queue".
 */
export function resolveChatDeliveryDefault(cfg: InfinibotConfig | undefined): ChatDeliveryMode {
  const q = cfg?.messages?.queue as { chatMode?: unknown; mode?: unknown } | undefined;
  const explicit = normalizeChatDeliveryMode(q?.chatMode);
  if (explicit) return explicit;
  const raw = typeof q?.mode === "string" ? q.mode.trim().toLowerCase() : "";
  if (raw === "interrupt" || raw === "interrupts" || raw === "abort") return "interrupt";
  if (raw === "steer" || raw === "steer-backlog" || raw === "steer+backlog") return "steer";
  return "queue";
}

function attachmentName(a: unknown): string {
  if (a && typeof a === "object") {
    const r = a as Record<string, unknown>;
    if (typeof r.fileName === "string" && r.fileName) return r.fileName;
    if (typeof r.mimeType === "string" && r.mimeType) return r.mimeType;
  }
  return "attachment";
}

export function toQueueItemView(item: ChatQueueItem): ChatQueueItemView {
  const { attachments, params, ...rest } = item;
  const backend = typeof params?.backend === "string" ? params.backend : undefined;
  return {
    ...rest,
    attachmentCount: attachments?.length ?? 0,
    attachmentNames: (attachments ?? []).map(attachmentName),
    ...(backend ? { backend } : {}),
  };
}

/**
 * Voice barge-in: speech during an agent turn stops it. Off by default — the
 * utterance queues behind the turn. `messages.queue.voiceBargeIn: true` or
 * INFINIBOT_VOICE_BARGE_IN=1 turns it on.
 */
export function resolveVoiceBargeIn(cfg: InfinibotConfig | undefined): boolean {
  const env = process.env.INFINIBOT_VOICE_BARGE_IN?.trim().toLowerCase();
  if (env === "1" || env === "true" || env === "on") return true;
  if (env === "0" || env === "false" || env === "off") return false;
  const q = cfg?.messages?.queue as { voiceBargeIn?: unknown } | undefined;
  return q?.voiceBargeIn === true;
}

// ── Store ───────────────────────────────────────────────────────────────────

export class ChatQueueStore {
  private sessions = new Map<string, SessionQueue>();
  private loaded = false;

  constructor(private readonly dir: string) {}

  get file() {
    return path.join(this.dir, "queue.json");
  }

  private attFile(id: string) {
    return path.join(this.dir, `att-${id.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
  }

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as PersistShape;
      for (const [key, q] of Object.entries(raw?.sessions ?? {})) {
        const items = (q?.items ?? []).filter(
          (it) => it && typeof it.id === "string" && typeof it.message === "string",
        );
        for (const it of items) {
          if ((it as { hasAttachments?: boolean }).hasAttachments) {
            try {
              it.attachments = JSON.parse(
                fs.readFileSync(this.attFile(it.id), "utf8"),
              ) as unknown[];
            } catch {
              it.attachments = undefined;
            }
            delete (it as { hasAttachments?: boolean }).hasAttachments;
          }
        }
        if (items.length || q?.paused)
          this.sessions.set(key, { items, paused: Boolean(q?.paused) });
      }
    } catch {
      // Missing / corrupt file → empty queue.
    }
  }

  private persist(): void {
    const sessions: Record<string, SessionQueue> = {};
    for (const [key, q] of this.sessions) {
      if (!q.items.length && !q.paused) continue;
      sessions[key] = {
        paused: Boolean(q.paused),
        items: q.items.map((it) => {
          const { attachments, ...rest } = it;
          return attachments?.length ? { ...rest, hasAttachments: true } : rest;
        }) as ChatQueueItem[],
      };
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions } satisfies PersistShape), {
        mode: 0o600,
      });
      fs.renameSync(tmp, this.file);
    } catch {
      // Best effort — the in-memory queue still works.
    }
  }

  private writeAttachments(item: ChatQueueItem) {
    if (!item.attachments?.length) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.attFile(item.id), JSON.stringify(item.attachments), { mode: 0o600 });
    } catch {
      // ignore
    }
  }

  private dropAttachments(id: string) {
    try {
      fs.rmSync(this.attFile(id), { force: true });
    } catch {
      // ignore
    }
  }

  private q(sessionKey: string): SessionQueue {
    this.load();
    let q = this.sessions.get(sessionKey);
    if (!q) {
      q = { items: [] };
      this.sessions.set(sessionKey, q);
    }
    return q;
  }

  list(sessionKey: string): ChatQueueItem[] {
    this.load();
    return [...(this.sessions.get(sessionKey)?.items ?? [])];
  }

  isPaused(sessionKey: string): boolean {
    this.load();
    return Boolean(this.sessions.get(sessionKey)?.paused);
  }

  setPaused(sessionKey: string, paused: boolean): void {
    const q = this.q(sessionKey);
    if (Boolean(q.paused) === paused) return;
    q.paused = paused;
    this.persist();
  }

  sessionKeys(): string[] {
    this.load();
    return [...this.sessions.entries()].filter(([, q]) => q.items.length > 0).map(([k]) => k);
  }

  enqueue(
    input: Omit<ChatQueueItem, "id" | "createdAt" | "updatedAt"> & { id?: string },
    opts?: { front?: boolean },
  ): ChatQueueItem {
    const q = this.q(input.sessionKey);
    if (q.items.length >= CHAT_QUEUE_MAX_ITEMS) {
      throw new Error(`Queue is full (${CHAT_QUEUE_MAX_ITEMS} messages) — remove some first.`);
    }
    const now = Date.now();
    const id = input.id?.trim() || randomUUID();
    // Idempotent: the same id (client idempotencyKey) never queues twice.
    const existing = q.items.find((it) => it.id === id);
    if (existing) return existing;
    const item: ChatQueueItem = { ...input, id, createdAt: now, updatedAt: now };
    if (opts?.front) q.items.unshift(item);
    else q.items.push(item);
    this.writeAttachments(item);
    this.persist();
    return item;
  }

  shift(sessionKey: string): ChatQueueItem | undefined {
    const q = this.q(sessionKey);
    const item = q.items.shift();
    if (item) {
      this.dropAttachments(item.id);
      this.persist();
    }
    return item;
  }

  take(sessionKey: string, id: string): ChatQueueItem | undefined {
    const q = this.q(sessionKey);
    const idx = q.items.findIndex((it) => it.id === id);
    if (idx < 0) return undefined;
    const [item] = q.items.splice(idx, 1);
    this.dropAttachments(item.id);
    this.persist();
    return item;
  }

  remove(sessionKey: string, id: string): boolean {
    return Boolean(this.take(sessionKey, id));
  }

  edit(
    sessionKey: string,
    id: string,
    patch: { message?: string; mode?: ChatDeliveryMode },
  ): ChatQueueItem | undefined {
    const q = this.q(sessionKey);
    const item = q.items.find((it) => it.id === id);
    if (!item) return undefined;
    if (typeof patch.message === "string") item.message = patch.message;
    if (patch.mode) item.mode = patch.mode;
    item.updatedAt = Date.now();
    this.persist();
    return item;
  }

  /**
   * Reorder. `ids` = the full new order (unknown ids ignored, missing ids keep
   * their relative order at the end) — or move one item with `{id, toIndex}`.
   */
  reorder(sessionKey: string, order: { ids?: string[]; id?: string; toIndex?: number }): boolean {
    const q = this.q(sessionKey);
    if (Array.isArray(order.ids)) {
      const byId = new Map(q.items.map((it) => [it.id, it]));
      const next: ChatQueueItem[] = [];
      for (const id of order.ids) {
        const it = byId.get(id);
        if (it) {
          next.push(it);
          byId.delete(id);
        }
      }
      for (const it of q.items) if (byId.has(it.id)) next.push(it);
      q.items = next;
      this.persist();
      return true;
    }
    if (typeof order.id === "string" && typeof order.toIndex === "number") {
      const idx = q.items.findIndex((it) => it.id === order.id);
      if (idx < 0) return false;
      const [it] = q.items.splice(idx, 1);
      const to = Math.max(0, Math.min(q.items.length, Math.floor(order.toIndex)));
      q.items.splice(to, 0, it);
      this.persist();
      return true;
    }
    return false;
  }

  clear(sessionKey: string): number {
    const q = this.q(sessionKey);
    const n = q.items.length;
    for (const it of q.items) this.dropAttachments(it.id);
    q.items = [];
    q.paused = false;
    this.persist();
    return n;
  }
}

// ── Runtime (drain + broadcast) ─────────────────────────────────────────────

export type ChatQueueBroadcast = (event: string, payload: unknown) => void;

export type ChatQueueDispatcher = (item: ChatQueueItem) => Promise<{ ok: boolean; error?: string }>;

type Runtime = {
  store: ChatQueueStore;
  broadcast: ChatQueueBroadcast | null;
  sendToSession: ((sessionKey: string, event: string, payload: unknown) => void) | null;
  busyProbes: Array<(sessionKey: string) => boolean>;
  aborters: Array<(sessionKey: string) => boolean>;
  steerers: Array<(sessionKey: string, message: string) => boolean>;
  dispatchers: Partial<Record<ChatQueueItem["rpc"], ChatQueueDispatcher>>;
  /** Run ids currently dispatched by the drain (bypass the busy check). */
  draining: Set<string>;
  /** Sessions with a dispatch in flight (before its run registers as busy). */
  dispatching: Set<string>;
  pollTimer: NodeJS.Timeout | null;
  startupDrainScheduled: boolean;
  log: ((msg: string) => void) | null;
  /**
   * The last gateway request options seen by a chat handler. Dispatchers
   * re-enter chat.send / chat.cli.send with them (context + client).
   */
  requestOpts: unknown;
};

let runtime: Runtime | null = null;

function createRuntime(dir?: string): Runtime {
  return {
    store: new ChatQueueStore(dir ?? path.join(resolveStateDir(), "chat-queue")),
    broadcast: null,
    sendToSession: null,
    busyProbes: [],
    aborters: [],
    steerers: [],
    dispatchers: {},
    draining: new Set(),
    dispatching: new Set(),
    pollTimer: null,
    startupDrainScheduled: false,
    log: null,
    requestOpts: null,
  };
}

export function chatQueueRuntime(): Runtime {
  if (!runtime) runtime = createRuntime();
  return runtime;
}

/**
 * Test seam: fresh runtime backed by `dir`. `keepWiring` keeps the probes /
 * dispatchers that chat.ts and chat-cli.ts registered at import time.
 */
export function __resetChatQueueRuntimeForTest(
  dir?: string,
  opts?: { keepWiring?: boolean },
): Runtime {
  const prev = runtime;
  if (prev?.pollTimer) clearInterval(prev.pollTimer);
  runtime = createRuntime(dir);
  if (prev && opts?.keepWiring) {
    runtime.busyProbes = prev.busyProbes;
    runtime.aborters = prev.aborters;
    runtime.steerers = prev.steerers;
    runtime.dispatchers = prev.dispatchers;
  }
  return runtime;
}

export function chatQueueStore(): ChatQueueStore {
  return chatQueueRuntime().store;
}

export function registerChatQueueBusyProbe(fn: (sessionKey: string) => boolean) {
  const rt = chatQueueRuntime();
  if (!rt.busyProbes.includes(fn)) rt.busyProbes.push(fn);
}

export function registerChatQueueAborter(fn: (sessionKey: string) => boolean) {
  const rt = chatQueueRuntime();
  if (!rt.aborters.includes(fn)) rt.aborters.push(fn);
}

export function registerChatQueueSteerer(fn: (sessionKey: string, message: string) => boolean) {
  const rt = chatQueueRuntime();
  if (!rt.steerers.includes(fn)) rt.steerers.push(fn);
}

export function registerChatQueueDispatcher(rpc: ChatQueueItem["rpc"], fn: ChatQueueDispatcher) {
  chatQueueRuntime().dispatchers[rpc] = fn;
}

/**
 * Bind the broadcast functions (called from every chat.* handler — cheap).
 * The first bind also schedules a drain of queues persisted before a restart.
 */
export function bindChatQueueTransport(params: {
  broadcast: ChatQueueBroadcast;
  nodeSendToSession?: (sessionKey: string, event: string, payload: unknown) => void;
  log?: (msg: string) => void;
  requestOpts?: unknown;
}) {
  const rt = chatQueueRuntime();
  if (params.requestOpts) rt.requestOpts = params.requestOpts;
  rt.broadcast = params.broadcast;
  rt.sendToSession = params.nodeSendToSession ?? null;
  if (params.log) rt.log = params.log;
  if (!rt.startupDrainScheduled) {
    rt.startupDrainScheduled = true;
    if (rt.store.sessionKeys().length) ensurePoll();
  }
}

export function isChatSessionBusy(sessionKey: string): boolean {
  const rt = chatQueueRuntime();
  if (rt.dispatching.has(sessionKey)) return true;
  for (const probe of rt.busyProbes) {
    try {
      if (probe(sessionKey)) return true;
    } catch {
      // A broken probe must not wedge the queue.
    }
  }
  return false;
}

/** True when `runId` is the drain dispatching a queued item (skip re-queueing it). */
export function isChatQueueDrainRun(runId: string | undefined): boolean {
  return Boolean(runId && chatQueueRuntime().draining.has(runId));
}

export function chatQueueSnapshot(sessionKey: string): ChatQueueSnapshot {
  const rt = chatQueueRuntime();
  return {
    sessionKey,
    items: rt.store.list(sessionKey).map(toQueueItemView),
    paused: rt.store.isPaused(sessionKey),
    busy: isChatSessionBusy(sessionKey),
  };
}

export function broadcastChatQueue(
  sessionKey: string,
  extra?: { dispatched?: ChatQueueItemView; steered?: ChatQueueItemView; reason?: string },
) {
  const rt = chatQueueRuntime();
  const payload = { ...chatQueueSnapshot(sessionKey), ...extra, ts: Date.now() };
  try {
    rt.broadcast?.("chat.queue", payload);
    rt.sendToSession?.(sessionKey, "chat.queue", payload);
  } catch {
    // ignore transport errors
  }
}

function ensurePoll() {
  const rt = chatQueueRuntime();
  if (rt.pollTimer) return;
  // Safety net: a run that ends without our finally hook (another channel's
  // turn on the same session, a crash) still lets the queue move on.
  rt.pollTimer = setInterval(() => {
    const keys = rt.store.sessionKeys();
    if (!keys.length) {
      if (rt.pollTimer) clearInterval(rt.pollTimer);
      rt.pollTimer = null;
      return;
    }
    for (const key of keys) void drainChatQueue(key);
  }, 1500);
  rt.pollTimer.unref?.();
}

/** Ask the queue to move on soon (after a run ended). */
export function scheduleChatQueueDrain(sessionKey: string, delayMs = 60) {
  const rt = chatQueueRuntime();
  if (!rt.store.list(sessionKey).length) return;
  const t = setTimeout(() => void drainChatQueue(sessionKey), delayMs);
  t.unref?.();
}

/**
 * Run the next queued item when the session is idle and not paused.
 * Returns the dispatched item (or undefined).
 */
export async function drainChatQueue(sessionKey: string): Promise<ChatQueueItem | undefined> {
  const rt = chatQueueRuntime();
  if (rt.store.isPaused(sessionKey) || isChatSessionBusy(sessionKey)) return undefined;
  const head = rt.store.list(sessionKey)[0];
  if (!head) return undefined;
  const dispatcher = rt.dispatchers[head.rpc];
  // Not wired yet (handler module not loaded / no request seen since start).
  if (!dispatcher || !rt.requestOpts) return undefined;
  const item = rt.store.shift(sessionKey)!;
  rt.dispatching.add(sessionKey);
  rt.draining.add(item.id);
  broadcastChatQueue(sessionKey, { dispatched: toQueueItemView(item) });
  try {
    const res = await dispatcher(item);
    if (!res.ok) {
      rt.log?.(`chat queue: dispatch of ${item.id} failed: ${res.error ?? "unknown"}`);
      try {
        const payload = {
          runId: item.id,
          sessionKey,
          seq: 0,
          state: "error",
          errorMessage: res.error ?? "Queued message failed to send",
        };
        rt.broadcast?.("chat", payload);
        rt.sendToSession?.(sessionKey, "chat", payload);
      } catch {
        // ignore
      }
    }
  } catch (err) {
    rt.log?.(`chat queue: dispatch of ${item.id} threw: ${String(err)}`);
  } finally {
    rt.dispatching.delete(sessionKey);
    // Keep the drain mark a moment so the handler's own busy check skips it.
    const t = setTimeout(() => rt.draining.delete(item.id), 30_000);
    t.unref?.();
  }
  if (rt.store.list(sessionKey).length) {
    ensurePoll();
    scheduleChatQueueDrain(sessionKey, 250);
  } else {
    broadcastChatQueue(sessionKey);
  }
  return item;
}

export type EnqueueOutcome =
  | { status: "queued"; item: ChatQueueItem; position: number; interrupted?: boolean }
  | { status: "steered"; item: ChatQueueItemView };

function abortSession(sessionKey: string): boolean {
  let aborted = false;
  for (const fn of chatQueueRuntime().aborters) {
    try {
      if (fn(sessionKey)) aborted = true;
    } catch {
      // ignore
    }
  }
  return aborted;
}

function trySteer(sessionKey: string, message: string): boolean {
  for (const fn of chatQueueRuntime().steerers) {
    try {
      if (fn(sessionKey, message)) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

/**
 * A message arrived for a busy session: apply its delivery mode.
 *   queue     → append
 *   steer     → inject into the running turn; if it can't steer, run next
 *   interrupt → abort the running turn, run next
 */
export function acceptBusyChatMessage(
  input: Omit<ChatQueueItem, "id" | "createdAt" | "updatedAt"> & { id?: string },
): EnqueueOutcome {
  const rt = chatQueueRuntime();
  const { sessionKey } = input;
  if (input.mode === "steer" && !input.attachments?.length && trySteer(sessionKey, input.message)) {
    const now = Date.now();
    const view = toQueueItemView({
      ...input,
      id: input.id || randomUUID(),
      createdAt: now,
      updatedAt: now,
    });
    broadcastChatQueue(sessionKey, { steered: view });
    return { status: "steered", item: view };
  }
  const front = input.mode === "steer" || input.mode === "interrupt";
  const item = rt.store.enqueue(input, { front });
  let interrupted = false;
  if (input.mode === "interrupt") {
    // An explicit interrupt also resumes a paused queue (the user is driving).
    rt.store.setPaused(sessionKey, false);
    interrupted = abortSession(sessionKey);
  }
  ensurePoll();
  broadcastChatQueue(sessionKey);
  const position = rt.store.list(sessionKey).findIndex((it) => it.id === item.id) + 1;
  return { status: "queued", item, position, ...(interrupted ? { interrupted } : {}) };
}

/**
 * "Send now" for a queued item: steer it into the running turn, or interrupt
 * the turn and run it next. If the session is idle it simply runs now.
 */
export async function sendQueuedNow(
  sessionKey: string,
  id: string,
  mode: "steer" | "interrupt",
): Promise<{ ok: boolean; status?: "steered" | "dispatched" | "queued"; error?: string }> {
  const rt = chatQueueRuntime();
  const item = rt.store.list(sessionKey).find((it) => it.id === id);
  if (!item) return { ok: false, error: "queued message not found" };
  rt.store.setPaused(sessionKey, false);
  if (!isChatSessionBusy(sessionKey)) {
    rt.store.reorder(sessionKey, { id, toIndex: 0 });
    const ran = await drainChatQueue(sessionKey);
    return ran ? { ok: true, status: "dispatched" } : { ok: false, error: "could not dispatch" };
  }
  if (mode === "steer" && !item.attachments?.length && item.rpc === "chat.send") {
    if (trySteer(sessionKey, item.message)) {
      rt.store.take(sessionKey, id);
      broadcastChatQueue(sessionKey, { steered: toQueueItemView(item) });
      return { ok: true, status: "steered" };
    }
  }
  rt.store.reorder(sessionKey, { id, toIndex: 0 });
  if (mode === "interrupt") abortSession(sessionKey);
  ensurePoll();
  broadcastChatQueue(sessionKey);
  return { ok: true, status: "queued" };
}

/** A stop word / Stop button: pause the queue so stop really means stop. */
export function pauseChatQueueOnStop(sessionKey: string) {
  const rt = chatQueueRuntime();
  if (!rt.store.list(sessionKey).length) return;
  rt.store.setPaused(sessionKey, true);
  broadcastChatQueue(sessionKey, { reason: "stopped" });
}
