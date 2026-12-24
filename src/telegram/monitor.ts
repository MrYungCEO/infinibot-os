import { type RunOptions, run } from "@grammyjs/runner";
import type { InfinibotConfig } from "../config/config.js";
import { loadConfig } from "../config/config.js";
import { resolveAgentMaxConcurrent } from "../config/agent-limits.js";
import { computeBackoff, sleepWithAbort } from "../infra/backoff.js";
import { formatErrorMessage } from "../infra/errors.js";
import { formatDurationMs } from "../infra/format-duration.js";
import type { RuntimeEnv } from "../runtime.js";
import { resolveTelegramAccount } from "./accounts.js";
import { resolveTelegramAllowedUpdates } from "./allowed-updates.js";
import { createTelegramBot } from "./bot.js";
import { isRecoverableTelegramNetworkError } from "./network-errors.js";
import { makeProxyFetch } from "./proxy.js";
import {
  readTelegramUpdateOffsetWithMeta,
  writeTelegramUpdateOffset,
} from "./update-offset-store.js";
import { startTelegramWebhook } from "./webhook.js";
import { markTelegramChannelLive } from "./setup/index.js";
import {
  createTelegramUpdateTracker,
  DEFAULT_TELEGRAM_POLL_STALL_MS,
  getOrCreateTelegramPollHealth,
  resolveTelegramPendingJournalPath,
} from "./reliability.js";
import { createSubsystemLogger } from "../logging/subsystem.js";

const monitorLog = createSubsystemLogger("gateway/channels/telegram");

/** Journaled updates older than this are dropped instead of replayed. */
const REPLAY_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const REPLAY_MAX_ATTEMPTS = 3;
/** Telegram resets update ids after 7 idle days; distrust offsets older than 6. */
const STALE_OFFSET_MS = 6 * 24 * 60 * 60 * 1000;

class TelegramPollStallError extends Error {
  constructor(sinceMs: number) {
    super(`getUpdates has not succeeded for ${Math.round(sinceMs / 1000)}s (polling stalled)`);
    this.name = "TelegramPollStallError";
  }
}

export type TelegramPollWatchdogOptions = {
  /** Restart the runner when no getUpdates succeeded for this long (default 3 min). */
  stallMs?: number;
  /** How often to check (default 30 s). */
  checkEveryMs?: number;
};

export type MonitorTelegramOpts = {
  token?: string;
  accountId?: string;
  config?: InfinibotConfig;
  runtime?: RuntimeEnv;
  abortSignal?: AbortSignal;
  useWebhook?: boolean;
  webhookPath?: string;
  webhookPort?: number;
  webhookSecret?: string;
  proxyFetch?: typeof fetch;
  webhookUrl?: string;
  watchdog?: TelegramPollWatchdogOptions;
  /** Override the pending-update journal path (tests). */
  journalPath?: string | null;
};

export function createTelegramRunnerOptions(cfg: InfinibotConfig): RunOptions<unknown> {
  return {
    sink: {
      concurrency: resolveAgentMaxConcurrent(cfg),
    },
    runner: {
      fetch: {
        // Match grammY defaults
        timeout: 30,
        // Request reactions without dropping default update types.
        allowed_updates: resolveTelegramAllowedUpdates(),
      },
      // Suppress grammY getUpdates stack traces; we log concise errors ourselves.
      silent: true,
      // Retry transient failures for a limited window before surfacing errors.
      maxRetryTime: 5 * 60 * 1000,
      retryInterval: "exponential",
    },
  };
}

const TELEGRAM_POLL_RESTART_POLICY = {
  initialMs: 2000,
  maxMs: 30_000,
  factor: 1.8,
  jitter: 0.25,
};

const isGetUpdatesConflict = (err: unknown) => {
  if (!err || typeof err !== "object") return false;
  const typed = err as {
    error_code?: number;
    errorCode?: number;
    description?: string;
    method?: string;
    message?: string;
  };
  const errorCode = typed.error_code ?? typed.errorCode;
  if (errorCode !== 409) return false;
  const haystack = [typed.method, typed.description, typed.message]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
  return haystack.includes("getupdates");
};

export async function monitorTelegramProvider(opts: MonitorTelegramOpts = {}) {
  const cfg = opts.config ?? loadConfig();
  const account = resolveTelegramAccount({
    cfg,
    accountId: opts.accountId,
  });
  const token = opts.token?.trim() || account.token;
  if (!token) {
    throw new Error(
      `Telegram bot token missing for account "${account.accountId}" (set channels.telegram.accounts.${account.accountId}.botToken/tokenFile or TELEGRAM_BOT_TOKEN for default).`,
    );
  }

  const proxyFetch =
    opts.proxyFetch ??
    (account.config.proxy ? makeProxyFetch(account.config.proxy as string) : undefined);

  const storedOffset = await readTelegramUpdateOffsetWithMeta({
    accountId: account.accountId,
  });
  let lastUpdateId = storedOffset.lastUpdateId;
  // Telegram picks the next update_id at RANDOM after a week with no
  // updates. A stored offset that old may sit above every new id, and the
  // "already handled" skip would then drop every message silently forever.
  if (
    lastUpdateId !== null &&
    storedOffset.updatedAtMs !== null &&
    Date.now() - storedOffset.updatedAtMs > STALE_OFFSET_MS
  ) {
    monitorLog.warn(
      `telegram: stored update offset ${lastUpdateId} is ${Math.round((Date.now() - storedOffset.updatedAtMs) / 86_400_000)} days old (Telegram may have reset update ids); ignoring it`,
    );
    lastUpdateId = null;
  }
  const persistUpdateId = async (updateId: number) => {
    if (lastUpdateId !== null && updateId <= lastUpdateId) return;
    lastUpdateId = updateId;
    try {
      await writeTelegramUpdateOffset({
        accountId: account.accountId,
        updateId,
      });
    } catch (err) {
      (opts.runtime?.error ?? console.error)(
        `telegram: failed to persist update offset: ${String(err)}`,
      );
    }
  };

  const health = getOrCreateTelegramPollHealth(account.accountId);
  health.mode = opts.useWebhook ? "webhook" : "polling";
  health.startedAt = Date.now();
  health.stalled = false;

  // The offset only advances over CONTIGUOUSLY handled updates, and every
  // received update is journaled until its handler ends, so a restart
  // (HUP / crash) replays updates that were received but never answered.
  const tracker = createTelegramUpdateTracker({
    accountId: account.accountId,
    lastHandledId: lastUpdateId,
    onWatermark: persistUpdateId,
    journalPath:
      opts.journalPath === undefined
        ? resolveTelegramPendingJournalPath(account.accountId)
        : opts.journalPath,
  });

  const bot = createTelegramBot({
    token,
    runtime: opts.runtime,
    proxyFetch,
    config: cfg,
    accountId: account.accountId,
    updateOffset: {
      lastUpdateId,
      onUpdateId: persistUpdateId,
    },
    updateTracker: tracker,
  });

  // Poll health: record every getUpdates outcome (the watchdog and
  // channels.status read it).
  bot.api?.config?.use?.(async (prev, method, payload, signal) => {
    if (method !== "getUpdates") return prev(method, payload, signal);
    try {
      const res = await prev(method, payload, signal);
      if ((res as { ok?: boolean })?.ok !== false) {
        health.lastPollOkAt = Date.now();
        health.stalled = false;
      } else {
        health.lastPollErrorAt = Date.now();
        health.lastPollError = String((res as { description?: string }).description ?? "not ok");
      }
      return res;
    } catch (err) {
      health.lastPollErrorAt = Date.now();
      health.lastPollError = formatErrorMessage(err);
      throw err;
    }
  });

  // Approval cards (src/approvals/telegram-approvals.ts) send + edit through
  // the running bot so they share its throttler / proxy settings.
  {
    const { registerApprovalTelegramApi } = await import("../approvals/telegram-approvals.js");
    const unregister = registerApprovalTelegramApi(account.accountId, bot.api);
    opts.abortSignal?.addEventListener("abort", unregister, { once: true });
  }

  // Guided setup: while this channel consumes the bot's updates, a setup session
  // for the same bot listens through the running bot instead of polling itself.
  const releaseLive = markTelegramChannelLive(token);
  opts.abortSignal?.addEventListener("abort", releaseLive, { once: true });

  if (opts.useWebhook) {
    await startTelegramWebhook({
      token,
      accountId: account.accountId,
      config: cfg,
      path: opts.webhookPath,
      // Hosted tenant Machines run the listener on loopback behind the edge
      // (deploy/fly/gateway/edge.mjs routes /telegram-webhook to it).
      port: opts.webhookPort ?? envPort(process.env.INFINIBOT_TELEGRAM_WEBHOOK_PORT),
      host: process.env.INFINIBOT_TELEGRAM_WEBHOOK_HOST?.trim() || undefined,
      secret: opts.webhookSecret,
      runtime: opts.runtime as RuntimeEnv,
      fetch: proxyFetch,
      abortSignal: opts.abortSignal,
      publicUrl: opts.webhookUrl,
    });
    return;
  }

  // Hosted tenant that moved from a wake plan (webhook) to an always-on plan
  // (polling): getUpdates 409s while the old webhook is still registered.
  if (process.env.FLEET_TENANT_ID?.trim()) {
    await bot.api.deleteWebhook().catch((err: unknown) => {
      (opts.runtime?.error ?? console.error)(
        `telegram: deleteWebhook before polling failed: ${String(err)}`,
      );
    });
  }

  await replayJournaledTelegramUpdates({ bot, tracker, accountId: account.accountId });

  const stallMs = Math.max(500, opts.watchdog?.stallMs ?? DEFAULT_TELEGRAM_POLL_STALL_MS);
  const checkEveryMs = Math.max(20, opts.watchdog?.checkEveryMs ?? 30_000);

  // Use grammyjs/runner for concurrent update processing
  let restartAttempts = 0;

  while (!opts.abortSignal?.aborted) {
    const runner = run(bot, createTelegramRunnerOptions(cfg));
    const runnerStartedAt = Date.now();
    const stopOnAbort = () => {
      if (opts.abortSignal?.aborted) {
        void runner.stop();
      }
    };
    opts.abortSignal?.addEventListener("abort", stopOnAbort, { once: true });
    // Polling watchdog: a long-poll returns at least every ~30 s, so no
    // successful getUpdates for `stallMs` means the loop is wedged (hung
    // socket, stuck retry). Stop the runner and start a fresh one.
    let watchdogTimer: ReturnType<typeof setInterval> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      watchdogTimer = setInterval(() => {
        const ref = Math.max(health.lastPollOkAt ?? 0, runnerStartedAt);
        const since = Date.now() - ref;
        if (since <= stallMs) return;
        health.stalled = true;
        reject(new TelegramPollStallError(since));
      }, checkEveryMs);
      watchdogTimer.unref?.();
    });
    stalled.catch(() => {});
    try {
      // runner.task() returns a promise that resolves when the runner stops
      await Promise.race([runner.task(), stalled]);
      releaseLive();
      return;
    } catch (err) {
      if (opts.abortSignal?.aborted) {
        releaseLive();
        throw err;
      }
      if (err instanceof TelegramPollStallError) {
        health.stallRestarts += 1;
        health.lastStallRestartAt = Date.now();
        monitorLog.error(`telegram polling stalled: ${err.message}; restarting the poller`);
        await Promise.race([
          runner.stop().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 10_000).unref?.()),
        ]);
        restartAttempts = 0;
        continue;
      }
      const isConflict = isGetUpdatesConflict(err);
      const isRecoverable = isRecoverableTelegramNetworkError(err, { context: "polling" });
      if (!isConflict && !isRecoverable) {
        releaseLive();
        throw err;
      }
      restartAttempts += 1;
      const delayMs = computeBackoff(TELEGRAM_POLL_RESTART_POLICY, restartAttempts);
      const reason = isConflict ? "getUpdates conflict" : "network error";
      const errMsg = formatErrorMessage(err);
      (opts.runtime?.error ?? console.error)(
        `Telegram ${reason}: ${errMsg}; retrying in ${formatDurationMs(delayMs)}.`,
      );
      try {
        await sleepWithAbort(delayMs, opts.abortSignal);
      } catch (sleepErr) {
        if (opts.abortSignal?.aborted) return;
        throw sleepErr;
      }
    } finally {
      if (watchdogTimer) clearInterval(watchdogTimer);
      opts.abortSignal?.removeEventListener("abort", stopOnAbort);
    }
  }
}

/**
 * Re-run updates a previous process received but never finished answering
 * (journaled by the tracker). Old or repeatedly-failing entries are dropped
 * so a poison update can't loop across restarts.
 */
export async function replayJournaledTelegramUpdates(params: {
  bot: { handleUpdate: (u: never) => Promise<void>; init?: () => Promise<void> };
  tracker: ReturnType<typeof createTelegramUpdateTracker>;
  accountId: string;
  now?: number;
}): Promise<{ replayed: number; dropped: number }> {
  const carried = params.tracker.carriedOver();
  if (carried.length === 0) return { replayed: 0, dropped: 0 };
  const now = params.now ?? Date.now();
  let replayed = 0;
  let dropped = 0;
  try {
    await params.bot.init?.();
  } catch (err) {
    monitorLog.warn(
      `telegram replay: bot.init failed (${formatErrorMessage(err)}); replay deferred`,
    );
    return { replayed: 0, dropped: 0 };
  }
  for (const entry of carried) {
    const tooOld = now - entry.receivedAt > REPLAY_MAX_AGE_MS;
    const tooMany = entry.attempts >= REPLAY_MAX_ATTEMPTS;
    if (tooOld || tooMany) {
      dropped += 1;
      params.tracker.discard(entry.update_id);
      monitorLog.warn(
        `telegram replay: dropping update=${entry.update_id} (${tooOld ? "older than 6h" : `${entry.attempts} attempts`})`,
      );
      continue;
    }
    replayed += 1;
    monitorLog.info(
      `telegram replay: re-handling unanswered update=${entry.update_id} from a previous run (attempt ${entry.attempts + 1})`,
    );
    // Fire-and-forget: replays run through the normal lanes alongside new
    // updates; failures reply to the chat via the bot's own guards.
    void params.bot.handleUpdate(entry.update as never).catch((err: unknown) => {
      monitorLog.error(
        `telegram replay failed update=${entry.update_id}: ${formatErrorMessage(err)}`,
      );
    });
  }
  return { replayed, dropped };
}

function envPort(raw: string | undefined): number | undefined {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}
