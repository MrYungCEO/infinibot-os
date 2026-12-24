/**
 * Telegram channel reliability primitives.
 *
 * Why this exists: messages to the bot could get no reply and leave no trace.
 * Updates were consumed by getUpdates, then either
 * queued forever behind a hung per-chat lane (grammY `sequentialize` waits for
 * the previous update of the same chat with no timeout) or died in middleware
 * with an error that only reached a stack-less `bot.catch`. The persisted
 * offset was also advanced out of order, so a restart could skip updates that
 * were received but never answered.
 *
 * This module holds the pieces that make the channel never-silent and
 * self-healing:
 *  - `createTimedSequentializer`  per-chat ordering with a lane timeout, so a
 *     hung run frees the lane after N minutes instead of blocking forever;
 *  - `createTelegramUpdateTracker` in-flight bookkeeping: a contiguous
 *     "handled" watermark (the only offset that is safe to persist) plus a
 *     journal of received-but-unanswered updates replayed after a restart;
 *  - poll health (last getUpdates success) used by the monitor's stall
 *     watchdog and surfaced in channels.status;
 *  - `formatTelegramUserError` the short message the user sees on failure.
 */
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";

// ── Lane timeout ────────────────────────────────────────────────────────────

export const DEFAULT_TELEGRAM_LANE_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_TELEGRAM_QUEUED_ACK_MS = 4000;

type LaneState = {
  tail: Promise<void>;
  /** When the update currently holding the lane started running. */
  runningSince: number | null;
  pending: number;
};

export type LaneTimeoutInfo = { key: string; heldMs: number };
export type LaneQueuedInfo = { key: string; heldMs: number; pending: number };

export type TimedSequentializerOptions = {
  timeoutMs?: number;
  /** Fires once per queued update that waited longer than `queuedAckMs`. */
  queuedAckMs?: number;
  onLaneTimeout?: (info: LaneTimeoutInfo, ctx: unknown) => void;
  onQueued?: (info: LaneQueuedInfo, ctx: unknown) => void;
  now?: () => number;
};

/**
 * Drop-in replacement for `sequentialize(keyFn)` from @grammyjs/runner, with a
 * per-update lane timeout: the next update for the same key waits for the
 * previous one to finish OR for `timeoutMs` to pass, whichever comes first.
 * The timed-out handler keeps running in the background (its reply still goes
 * out if it ever completes); it just no longer blocks the chat.
 */
export function createTimedSequentializer<C>(
  keyFn: (ctx: C) => string | string[] | undefined,
  opts: TimedSequentializerOptions = {},
) {
  const timeoutMs = Math.max(1, opts.timeoutMs ?? DEFAULT_TELEGRAM_LANE_TIMEOUT_MS);
  const queuedAckMs = Math.max(0, opts.queuedAckMs ?? DEFAULT_TELEGRAM_QUEUED_ACK_MS);
  const now = opts.now ?? Date.now;
  const lanes = new Map<string, LaneState>();
  let timeouts = 0;

  const middleware = async (ctx: C, next: () => Promise<void>) => {
    const raw = keyFn(ctx);
    const key = Array.isArray(raw) ? raw.join("|") : raw;
    if (!key) {
      await next();
      return;
    }
    let lane = lanes.get(key);
    if (!lane) {
      lane = { tail: Promise.resolve(), runningSince: null, pending: 0 };
      lanes.set(key, lane);
    }
    const prev = lane.tail;
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    lane.tail = mine;
    lane.pending += 1;
    const state = lane;

    // Wait for the previous holder (bounded by the lane timeout).
    let queuedTimer: ReturnType<typeof setTimeout> | undefined;
    if (queuedAckMs > 0 && opts.onQueued) {
      queuedTimer = setTimeout(() => {
        const heldMs = state.runningSince != null ? now() - state.runningSince : 0;
        try {
          opts.onQueued?.({ key, heldMs, pending: state.pending }, ctx);
        } catch {
          // never let a notifier break the lane
        }
      }, queuedAckMs);
      queuedTimer.unref?.();
    }
    try {
      await prev;
    } finally {
      if (queuedTimer) clearTimeout(queuedTimer);
    }

    state.runningSince = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = (async () => {
      await next();
    })();
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timeouts += 1;
        try {
          opts.onLaneTimeout?.({ key, heldMs: now() - (state.runningSince ?? now()) }, ctx);
        } catch {
          // ignore
        }
        resolve();
      }, timeoutMs);
      timer.unref?.();
    });
    const settleLane = () => {
      if (timer) clearTimeout(timer);
      state.pending = Math.max(0, state.pending - 1);
      state.runningSince = null;
      release();
      if (state.tail === mine && state.pending === 0) lanes.delete(key);
    };
    // The lane is released when the work settles or the timeout hits.
    void Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      timeout,
    ]).then(settleLane);
    // The update's own promise still reflects the handler (errors propagate to
    // the caller / bot.catch), but a hung handler no longer blocks the lane.
    await Promise.race([work, timeout]);
  };

  const snapshot = () => {
    const t = now();
    return {
      lanes: [...lanes.entries()].map(([key, s]) => ({
        key,
        pending: s.pending,
        heldMs: s.runningSince != null ? t - s.runningSince : 0,
      })),
      timeouts,
    };
  };

  return { middleware, snapshot };
}

// ── Update tracker (watermark + journal) ───────────────────────────────────

export type JournaledUpdate = {
  update_id: number;
  update: unknown;
  receivedAt: number;
  attempts: number;
};

export type TelegramUpdateTrackerOptions = {
  accountId?: string;
  /** Last update id known to be fully handled (persisted offset). */
  lastHandledId?: number | null;
  /** Called with the new contiguous handled watermark (persist this). */
  onWatermark?: (updateId: number) => void | Promise<void>;
  journalPath?: string | null;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
};

function normalizeAccountId(accountId?: string) {
  const trimmed = accountId?.trim();
  if (!trimmed) return "default";
  return trimmed.replace(/[^a-z0-9._-]+/gi, "_");
}

export function resolveTelegramPendingJournalPath(
  accountId?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(
    resolveStateDir(env, os.homedir),
    "telegram",
    `pending-updates-${normalizeAccountId(accountId)}.json`,
  );
}

export function readTelegramPendingJournal(filePath: string): JournaledUpdate[] {
  try {
    const raw = fsSync.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as { version?: number; updates?: JournaledUpdate[] };
    if (parsed?.version !== 1 || !Array.isArray(parsed.updates)) return [];
    return parsed.updates.filter(
      (u) => u && typeof u.update_id === "number" && u.update && typeof u.update === "object",
    );
  } catch {
    return [];
  }
}

/**
 * Tracks in-flight updates. `begin` journals the raw update to disk before it
 * is handled; `end` removes it. The persisted offset only advances to the
 * highest id below which EVERY update has ended (a contiguous watermark), so
 * a concurrent later update finishing first never hides an earlier unanswered
 * one after a restart.
 */
export function createTelegramUpdateTracker(opts: TelegramUpdateTrackerOptions = {}) {
  const now = opts.now ?? Date.now;
  const journalPath =
    opts.journalPath === null
      ? null
      : (opts.journalPath ?? resolveTelegramPendingJournalPath(opts.accountId, opts.env));
  const inFlight = new Map<number, JournaledUpdate>();
  const ended = new Set<number>();
  let watermark = typeof opts.lastHandledId === "number" ? opts.lastHandledId : null;
  let writeChain: Promise<void> = Promise.resolve();
  let dirty = false;

  // Carry over entries from a previous process so they survive until replayed.
  const carried = journalPath ? readTelegramPendingJournal(journalPath) : [];
  for (const entry of carried) inFlight.set(entry.update_id, { ...entry });

  const flushJournal = () => {
    if (!journalPath) return writeChain;
    dirty = true;
    writeChain = writeChain.then(async () => {
      if (!dirty) return;
      dirty = false;
      const body = JSON.stringify(
        { version: 1, updates: [...inFlight.values()].sort((a, b) => a.update_id - b.update_id) },
        null,
        0,
      );
      const dir = path.dirname(journalPath);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => {});
      const tmp = `${journalPath}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, body, { encoding: "utf-8", mode: 0o600 });
        await fs.rename(tmp, journalPath);
      } catch {
        await fs.rm(tmp, { force: true }).catch(() => {});
      }
    });
    return writeChain;
  };

  // Telegram update ids increase (with gaps). Everything ended below the
  // lowest still-in-flight id is safe to treat as handled.
  const advanceWatermark = () => {
    const lowestInFlight = Math.min(...inFlight.keys(), Number.POSITIVE_INFINITY);
    let moved = false;
    for (const id of Array.from(ended)) {
      if (id >= lowestInFlight) continue;
      ended.delete(id);
      if (watermark === null || id > watermark) {
        watermark = id;
        moved = true;
      }
    }
    return moved;
  };

  return {
    /** Ids received in a previous process that never finished. */
    carriedOver(): JournaledUpdate[] {
      return carried.map((e) => ({ ...e }));
    },
    isInFlight(updateId: number) {
      return inFlight.has(updateId);
    },
    begin(updateId: number, update: unknown) {
      const existing = inFlight.get(updateId);
      inFlight.set(updateId, {
        update_id: updateId,
        update,
        receivedAt: existing?.receivedAt ?? now(),
        attempts: (existing?.attempts ?? 0) + 1,
      });
      void flushJournal();
    },
    end(updateId: number) {
      inFlight.delete(updateId);
      ended.add(updateId);
      if (advanceWatermark() && watermark !== null) {
        void opts.onWatermark?.(watermark);
      }
      void flushJournal();
    },
    /** Drop a carried-over entry without handling it (too old / too many tries). */
    discard(updateId: number) {
      inFlight.delete(updateId);
      ended.add(updateId);
      if (advanceWatermark() && watermark !== null) void opts.onWatermark?.(watermark);
      void flushJournal();
    },
    watermark: () => watermark,
    pendingCount: () => inFlight.size,
    oldestPendingAgeMs: () => {
      let oldest = Number.POSITIVE_INFINITY;
      for (const e of inFlight.values()) oldest = Math.min(oldest, e.receivedAt);
      return Number.isFinite(oldest) ? now() - oldest : 0;
    },
    flush: () => flushJournal(),
  };
}

export type TelegramUpdateTracker = ReturnType<typeof createTelegramUpdateTracker>;

// ── Poll health ─────────────────────────────────────────────────────────────

export type TelegramPollHealth = {
  accountId: string;
  mode: "polling" | "webhook";
  startedAt: number | null;
  lastPollOkAt: number | null;
  lastPollErrorAt: number | null;
  lastPollError: string | null;
  lastUpdateAt: number | null;
  stalled: boolean;
  stallRestarts: number;
  lastStallRestartAt: number | null;
  pendingUpdates: number;
  oldestPendingAgeMs: number;
  laneTimeouts: number;
  busyLanes: Array<{ key: string; pending: number; heldMs: number }>;
  lastHandlerError: string | null;
  lastHandlerErrorAt: number | null;
};

const pollHealth = new Map<string, TelegramPollHealth>();
const pollHealthExtras = new Map<
  string,
  () => Partial<
    Pick<TelegramPollHealth, "pendingUpdates" | "oldestPendingAgeMs" | "laneTimeouts" | "busyLanes">
  >
>();

export function getOrCreateTelegramPollHealth(accountId = "default"): TelegramPollHealth {
  let h = pollHealth.get(accountId);
  if (!h) {
    h = {
      accountId,
      mode: "polling",
      startedAt: null,
      lastPollOkAt: null,
      lastPollErrorAt: null,
      lastPollError: null,
      lastUpdateAt: null,
      stalled: false,
      stallRestarts: 0,
      lastStallRestartAt: null,
      pendingUpdates: 0,
      oldestPendingAgeMs: 0,
      laneTimeouts: 0,
      busyLanes: [],
      lastHandlerError: null,
      lastHandlerErrorAt: null,
    };
    pollHealth.set(accountId, h);
  }
  return h;
}

export function registerTelegramHealthExtras(
  accountId: string,
  fn: () => Partial<TelegramPollHealth>,
): () => void {
  pollHealthExtras.set(accountId, fn as never);
  return () => {
    if (pollHealthExtras.get(accountId) === (fn as never)) pollHealthExtras.delete(accountId);
  };
}

export const DEFAULT_TELEGRAM_POLL_STALL_MS = 3 * 60 * 1000;

/** Snapshot for channels.status (null when the account never started). */
export function getTelegramPollHealthSnapshot(
  accountId = "default",
  opts: { now?: number; stallMs?: number } = {},
): TelegramPollHealth | null {
  const h = pollHealth.get(accountId);
  if (!h) return null;
  const t = opts.now ?? Date.now();
  const stallMs = opts.stallMs ?? DEFAULT_TELEGRAM_POLL_STALL_MS;
  const extras = pollHealthExtras.get(accountId)?.() ?? {};
  const ref = h.lastPollOkAt ?? h.startedAt;
  const stalled = h.mode === "polling" && ref != null && t - ref > stallMs;
  return { ...h, ...extras, stalled: stalled || h.stalled };
}

export function resetTelegramPollHealthForTest() {
  pollHealth.clear();
  pollHealthExtras.clear();
}

// ── User-facing error text ──────────────────────────────────────────────────

export function formatTelegramUserError(err: unknown): string {
  const raw =
    err instanceof Error
      ? `${err.name && err.name !== "Error" ? `${err.name}: ` : ""}${err.message}`
      : String(err);
  const oneLine = raw.replace(/\s+/g, " ").trim().slice(0, 300);
  return `⚠️ Hit an error handling your message: ${oneLine || "unknown error"}. Please send it again; if it keeps failing, check the gateway logs.`;
}

/** Best-effort chat id for an update (message, edit, callback, reaction). */
export function resolveTelegramUpdateChatId(update: unknown): number | undefined {
  const u = (update ?? {}) as Record<string, any>;
  const id =
    u.message?.chat?.id ??
    u.edited_message?.chat?.id ??
    u.channel_post?.chat?.id ??
    u.callback_query?.message?.chat?.id ??
    u.message_reaction?.chat?.id ??
    u.my_chat_member?.chat?.id;
  return typeof id === "number" ? id : undefined;
}

export function resolveTelegramUpdateType(update: unknown): string {
  const u = (update ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(u)) {
    if (key === "update_id") continue;
    if (key === "message") {
      const m = u.message as Record<string, unknown>;
      const text = typeof m?.text === "string" ? m.text : "";
      if (text.trim().startsWith("/")) return "message:command";
      if (m?.photo) return "message:photo";
      if (m?.voice) return "message:voice";
      if (m?.document) return "message:document";
      if (m?.video) return "message:video";
      if (m?.sticker) return "message:sticker";
      return text ? "message:text" : "message";
    }
    return key;
  }
  return "unknown";
}
