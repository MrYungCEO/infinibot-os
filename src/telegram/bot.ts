// @ts-nocheck
import { apiThrottler } from "@grammyjs/transformer-throttler";
import type { ApiClientOptions } from "grammy";
import { Bot, webhookCallback } from "grammy";
import { resolveDefaultAgentId } from "../agents/agent-scope.js";
import { isControlCommandMessage } from "../auto-reply/command-detection.js";
import { resolveTextChunkLimit } from "../auto-reply/chunk.js";
import { DEFAULT_GROUP_HISTORY_LIMIT, type HistoryEntry } from "../auto-reply/reply/history.js";
import {
  isNativeCommandsExplicitlyDisabled,
  resolveNativeCommandsEnabled,
  resolveNativeSkillsEnabled,
} from "../config/commands.js";
import type { InfinibotConfig, ReplyToMode } from "../config/config.js";
import { loadConfig } from "../config/config.js";
import {
  resolveChannelGroupPolicy,
  resolveChannelGroupRequireMention,
} from "../config/group-policy.js";
import { loadSessionStore, resolveStorePath } from "../config/sessions.js";
import { danger, logVerbose, shouldLogVerbose } from "../globals.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { formatUncaughtError } from "../infra/errors.js";
import { enqueueSystemEvent } from "../infra/system-events.js";
import { getChildLogger } from "../logging.js";
import { withTelegramApiErrorLogging } from "./api-logging.js";
import { resolveAgentRoute } from "../routing/resolve-route.js";
import { resolveThreadSessionKeys } from "../routing/session-key.js";
import type { RuntimeEnv } from "../runtime.js";
import { resolveTelegramAccount } from "./accounts.js";
import {
  buildTelegramGroupPeerId,
  resolveTelegramForumThreadId,
  resolveTelegramStreamMode,
} from "./bot/helpers.js";
import type { TelegramContext, TelegramMessage } from "./bot/types.js";
import { registerTelegramHandlers } from "./bot-handlers.js";
import { createTelegramMessageProcessor } from "./bot-message.js";
import { registerTelegramNativeCommands } from "./bot-native-commands.js";
import {
  buildTelegramUpdateKey,
  createTelegramUpdateDedupe,
  resolveTelegramUpdateId,
  type TelegramUpdateKeyContext,
} from "./bot-updates.js";
import { resolveTelegramFetch } from "./fetch.js";
import { withTelegramApiRoot } from "./api-root.js";
import { offerTelegramSetupUpdate } from "./setup/index.js";
import { wasSentByBot } from "./sent-message-cache.js";
import {
  createTelegramUpdateTracker,
  createTimedSequentializer,
  DEFAULT_TELEGRAM_LANE_TIMEOUT_MS,
  DEFAULT_TELEGRAM_QUEUED_ACK_MS,
  formatTelegramUserError,
  getOrCreateTelegramPollHealth,
  registerTelegramHealthExtras,
  resolveTelegramUpdateChatId,
  resolveTelegramUpdateType,
  type TelegramUpdateTracker,
} from "./reliability.js";

export type TelegramBotOptions = {
  token: string;
  accountId?: string;
  runtime?: RuntimeEnv;
  requireMention?: boolean;
  allowFrom?: Array<string | number>;
  groupAllowFrom?: Array<string | number>;
  mediaMaxMb?: number;
  replyToMode?: ReplyToMode;
  proxyFetch?: typeof fetch;
  config?: InfinibotConfig;
  updateOffset?: {
    lastUpdateId?: number | null;
    /** Called with the contiguous handled watermark (safe to persist). */
    onUpdateId?: (updateId: number) => void | Promise<void>;
  };
  /** Journaled tracker (monitor passes one so restarts replay unanswered updates). */
  updateTracker?: TelegramUpdateTracker;
  /** Per-chat lane timeout (default 10 min, or channels.telegram.laneTimeoutMinutes). */
  laneTimeoutMs?: number;
  /** Delay before a queued update logs "lane busy" (default 4 s). */
  queuedAckMs?: number;
};

/** A restart re-delivers at most a few batches below the stored offset. */
const TELEGRAM_ID_RESET_WINDOW = 10_000;

export function getTelegramSequentialKey(ctx: {
  chat?: { id?: number };
  message?: TelegramMessage;
  update?: {
    message?: TelegramMessage;
    edited_message?: TelegramMessage;
    callback_query?: { message?: TelegramMessage };
    message_reaction?: { chat?: { id?: number } };
  };
}): string {
  // Handle reaction updates
  const reaction = ctx.update?.message_reaction;
  if (reaction?.chat?.id) {
    return `telegram:${reaction.chat.id}`;
  }
  const msg =
    ctx.message ??
    ctx.update?.message ??
    ctx.update?.edited_message ??
    ctx.update?.callback_query?.message;
  const chatId = msg?.chat?.id ?? ctx.chat?.id;
  const rawText = msg?.text ?? msg?.caption;
  const botUsername = (ctx as { me?: { username?: string } }).me?.username;
  if (
    rawText &&
    isControlCommandMessage(rawText, undefined, botUsername ? { botUsername } : undefined)
  ) {
    if (typeof chatId === "number") return `telegram:${chatId}:control`;
    return "telegram:control";
  }
  const isForum = (msg?.chat as { is_forum?: boolean } | undefined)?.is_forum;
  const threadId = resolveTelegramForumThreadId({
    isForum,
    messageThreadId: msg?.message_thread_id,
  });
  if (typeof chatId === "number") {
    return threadId != null ? `telegram:${chatId}:topic:${threadId}` : `telegram:${chatId}`;
  }
  return "telegram:unknown";
}

export function createTelegramBot(opts: TelegramBotOptions) {
  const runtime: RuntimeEnv = opts.runtime ?? {
    log: console.log,
    error: console.error,
    exit: (code: number): never => {
      throw new Error(`exit ${code}`);
    },
  };
  const cfg = opts.config ?? loadConfig();
  const account = resolveTelegramAccount({
    cfg,
    accountId: opts.accountId,
  });
  const telegramCfg = account.config;

  const fetchImpl = resolveTelegramFetch(opts.proxyFetch, {
    network: telegramCfg.network,
  });
  const shouldProvideFetch = Boolean(fetchImpl);
  const timeoutSeconds =
    typeof telegramCfg?.timeoutSeconds === "number" && Number.isFinite(telegramCfg.timeoutSeconds)
      ? Math.max(1, Math.floor(telegramCfg.timeoutSeconds))
      : undefined;
  const client: ApiClientOptions | undefined =
    shouldProvideFetch || timeoutSeconds
      ? {
          ...(shouldProvideFetch && fetchImpl
            ? { fetch: fetchImpl as unknown as ApiClientOptions["fetch"] }
            : {}),
          ...(timeoutSeconds ? { timeoutSeconds } : {}),
        }
      : undefined;

  const rootedClient = withTelegramApiRoot(client);
  const bot = new Bot(opts.token, rootedClient ? { client: rootedClient } : undefined);
  bot.api.config.use(apiThrottler());

  const channelLog = createSubsystemLogger("gateway/channels/telegram");
  const health = getOrCreateTelegramPollHealth(account.accountId);
  const describeError = (err: unknown) => {
    const inner = (err as { error?: unknown })?.error ?? err;
    return formatUncaughtError(inner);
  };

  // ── Never silent: tell the chat when handling an update fails ────────────
  // One reply per update even if the inner guard, the outer guard and
  // bot.catch all see the same failure.
  const erroredUpdates = new Set<number>();
  const replyWithError = async (update: unknown, err: unknown, phase: string) => {
    const inner = (err as { error?: unknown })?.error ?? err;
    const updateId = (update as { update_id?: number } | undefined)?.update_id;
    health.lastHandlerError = `${phase}: ${String((inner as Error)?.message ?? inner)}`.slice(
      0,
      500,
    );
    health.lastHandlerErrorAt = Date.now();
    channelLog.error(
      `telegram update failed update=${updateId ?? "?"} phase=${phase}: ${describeError(err)}`,
    );
    if (typeof updateId === "number") {
      if (erroredUpdates.has(updateId)) return;
      erroredUpdates.add(updateId);
      if (erroredUpdates.size > 500) {
        const first = erroredUpdates.values().next().value;
        if (first !== undefined) erroredUpdates.delete(first);
      }
    }
    const chatId = resolveTelegramUpdateChatId(update);
    if (chatId === undefined) return;
    try {
      await bot.api.sendMessage(chatId, formatTelegramUserError(inner));
      channelLog.info(`telegram outbound error-notice chat=${chatId} update=${updateId ?? "?"}`);
    } catch (sendErr) {
      channelLog.error(
        `telegram outbound error-notice FAILED chat=${chatId}: ${describeError(sendErr)}`,
      );
    }
  };

  // Single catch-all (there used to be two; the second one replaced the first
  // and logged only err.message, so the RangeError stacks were lost).
  bot.catch(async (err) => {
    runtime.error?.(danger(`telegram bot error: ${describeError(err)}`));
    await replyWithError((err as { ctx?: { update?: unknown } })?.ctx?.update, err, "bot.catch");
  });

  // ── Update bookkeeping: contiguous handled watermark + restart journal ──
  const tracker: TelegramUpdateTracker =
    opts.updateTracker ??
    createTelegramUpdateTracker({
      accountId: account.accountId,
      lastHandledId: opts.updateOffset?.lastUpdateId ?? null,
      onWatermark: (id) => opts.updateOffset?.onUpdateId?.(id),
      journalPath: null,
    });
  const recentUpdates = createTelegramUpdateDedupe();
  // Baseline from the persisted offset: ids at or below it were fully handled
  // by a previous process. It is NOT advanced by other updates finishing —
  // that used to silently drop any update still queued behind a busy lane
  // once a later update (another chat, a /status, a reaction) completed.
  const persistedLastUpdateId =
    typeof opts.updateOffset?.lastUpdateId === "number" ? opts.updateOffset.lastUpdateId : null;

  // Journaled updates from a previous process are replayed on purpose.
  const replayableIds = new Set(tracker.carriedOver().map((e) => e.update_id));
  const shouldSkipUpdate = (ctx: TelegramUpdateKeyContext) => {
    const updateId = resolveTelegramUpdateId(ctx);
    if (
      typeof updateId === "number" &&
      persistedLastUpdateId !== null &&
      updateId <= persistedLastUpdateId &&
      !replayableIds.has(updateId)
    ) {
      // Only a just-restarted process re-sees ids slightly below its stored
      // offset. Far below means Telegram reset its id sequence (it picks a
      // random id after a week idle) — handle it rather than drop it forever.
      if (persistedLastUpdateId - updateId > TELEGRAM_ID_RESET_WINDOW) {
        channelLog.warn(
          `telegram update=${updateId} is far below stored offset ${persistedLastUpdateId}; treating as an id reset, not a duplicate`,
        );
      } else {
        channelLog.info(`telegram skip update=${updateId} reason=already-handled`);
        return true;
      }
    }
    const key = buildTelegramUpdateKey(ctx);
    const skipped = recentUpdates.check(key);
    if (skipped && key) {
      channelLog.info(`telegram skip update=${updateId ?? "?"} reason=duplicate key=${key}`);
    }
    return skipped;
  };

  const laneTimeoutMs =
    opts.laneTimeoutMs ??
    (typeof (telegramCfg as { laneTimeoutMinutes?: number }).laneTimeoutMinutes === "number"
      ? Math.max(1, (telegramCfg as { laneTimeoutMinutes: number }).laneTimeoutMinutes) * 60_000
      : DEFAULT_TELEGRAM_LANE_TIMEOUT_MS);
  const lane = createTimedSequentializer(getTelegramSequentialKey, {
    timeoutMs: laneTimeoutMs,
    queuedAckMs: opts.queuedAckMs ?? DEFAULT_TELEGRAM_QUEUED_ACK_MS,
    onQueued: (info, ctx) => {
      const update = (ctx as { update?: unknown }).update;
      const chatId = resolveTelegramUpdateChatId(update);
      channelLog.info(
        `telegram lane busy key=${info.key} heldMs=${info.heldMs} pending=${info.pending} update=${(update as { update_id?: number })?.update_id ?? "?"}`,
      );
      if (chatId === undefined || info.heldMs < 15_000) return;
      void bot.api
        .sendMessage(
          chatId,
          `⏳ Still working on your previous message (${Math.round(info.heldMs / 1000)}s so far). I'll get to this one next.`,
        )
        .catch(() => {});
    },
    onLaneTimeout: (info, ctx) => {
      const update = (ctx as { update?: unknown }).update;
      const chatId = resolveTelegramUpdateChatId(update);
      health.laneTimeouts += 1;
      channelLog.warn(
        `telegram lane timeout key=${info.key} heldMs=${info.heldMs} update=${(update as { update_id?: number })?.update_id ?? "?"} — releasing lane so newer messages are handled`,
      );
      if (chatId === undefined) return;
      void bot.api
        .sendMessage(
          chatId,
          `⌛ That request has been running for ${Math.round(info.heldMs / 60_000)} min and looks stuck. I've moved on so your next messages get answered; it may still reply if it finishes.`,
        )
        .catch(() => {});
    },
  });
  registerTelegramHealthExtras(account.accountId, () => {
    const snap = lane.snapshot();
    return {
      pendingUpdates: tracker.pendingCount(),
      oldestPendingAgeMs: tracker.oldestPendingAgeMs(),
      busyLanes: snap.lanes,
    };
  });

  // Outermost: one info line per inbound update (before the lane, so updates
  // stuck behind a busy chat are still visible), journal it, and guarantee
  // the update is marked ended whatever happens below.
  bot.use(async (ctx, next) => {
    const update = ctx.update as { update_id?: number };
    const updateId = typeof update?.update_id === "number" ? update.update_id : undefined;
    const startedAt = Date.now();
    health.lastUpdateAt = startedAt;
    let laneKey = "?";
    try {
      laneKey = getTelegramSequentialKey(ctx as never);
    } catch {
      // ignore
    }
    const inboundChatId = resolveTelegramUpdateChatId(update);
    let sessionKey = "?";
    try {
      if (inboundChatId !== undefined) {
        const chatType = (ctx.chat as { type?: string } | undefined)?.type;
        const isGroupChat = chatType === "group" || chatType === "supergroup";
        sessionKey = resolveAgentRoute({
          cfg,
          channel: "telegram",
          accountId: account.accountId,
          peer: { kind: isGroupChat ? "group" : "dm", id: String(inboundChatId) },
        }).sessionKey;
      }
    } catch {
      // routing failures surface later in the pipeline
    }
    channelLog.info(
      `telegram inbound update=${updateId ?? "?"} chat=${inboundChatId ?? "?"} type=${resolveTelegramUpdateType(update)} lane=${laneKey} session=${sessionKey}`,
    );
    if (typeof updateId === "number") tracker.begin(updateId, update);
    try {
      await next();
    } catch (err) {
      await replyWithError(update, err, "pipeline");
    } finally {
      if (typeof updateId === "number") tracker.end(updateId);
      channelLog.info(
        `telegram update done update=${updateId ?? "?"} lane=${laneKey} ms=${Date.now() - startedAt}`,
      );
    }
  });
  bot.use(lane.middleware as never);
  // Inside the lane: errors from any handler (native commands have no
  // try/catch of their own) reach the user instead of a silent bot.catch.
  bot.use(async (ctx, next) => {
    try {
      await next();
    } catch (err) {
      await replyWithError(ctx.update, err, "handler");
    }
  });

  const rawUpdateLogger = createSubsystemLogger("gateway/channels/telegram/raw-update");
  const MAX_RAW_UPDATE_CHARS = 8000;
  const MAX_RAW_UPDATE_STRING = 500;
  const MAX_RAW_UPDATE_ARRAY = 20;
  const stringifyUpdate = (update: unknown) => {
    const seen = new WeakSet<object>();
    return JSON.stringify(update ?? null, (key, value) => {
      if (typeof value === "string" && value.length > MAX_RAW_UPDATE_STRING) {
        return `${value.slice(0, MAX_RAW_UPDATE_STRING)}...`;
      }
      if (Array.isArray(value) && value.length > MAX_RAW_UPDATE_ARRAY) {
        return [
          ...value.slice(0, MAX_RAW_UPDATE_ARRAY),
          `...(${value.length - MAX_RAW_UPDATE_ARRAY} more)`,
        ];
      }
      if (value && typeof value === "object") {
        const obj = value as object;
        if (seen.has(obj)) return "[Circular]";
        seen.add(obj);
      }
      return value;
    });
  };

  // Guided setup (src/telegram/setup): a waiting setup session claims the
  // owner's "/start <code>" message before anything else sees it. Covers
  // long-polling and webhook mode alike.
  bot.use(async (ctx, next) => {
    if (offerTelegramSetupUpdate(opts.token, ctx.update)) return;
    await next();
  });

  bot.use(async (ctx, next) => {
    if (shouldLogVerbose()) {
      try {
        const raw = stringifyUpdate(ctx.update);
        const preview =
          raw.length > MAX_RAW_UPDATE_CHARS ? `${raw.slice(0, MAX_RAW_UPDATE_CHARS)}...` : raw;
        rawUpdateLogger.debug(`telegram update: ${preview}`);
      } catch (err) {
        rawUpdateLogger.debug(`telegram update log failed: ${String(err)}`);
      }
    }
    await next();
  });

  const historyLimit = Math.max(
    0,
    telegramCfg.historyLimit ??
      cfg.messages?.groupChat?.historyLimit ??
      DEFAULT_GROUP_HISTORY_LIMIT,
  );
  const groupHistories = new Map<string, HistoryEntry[]>();
  const textLimit = resolveTextChunkLimit(cfg, "telegram", account.accountId);
  const dmPolicy = telegramCfg.dmPolicy ?? "pairing";
  const allowFrom = opts.allowFrom ?? telegramCfg.allowFrom;
  const groupAllowFrom =
    opts.groupAllowFrom ??
    telegramCfg.groupAllowFrom ??
    (telegramCfg.allowFrom && telegramCfg.allowFrom.length > 0
      ? telegramCfg.allowFrom
      : undefined) ??
    (opts.allowFrom && opts.allowFrom.length > 0 ? opts.allowFrom : undefined);
  const replyToMode = opts.replyToMode ?? telegramCfg.replyToMode ?? "first";
  const streamMode = resolveTelegramStreamMode(telegramCfg);
  const nativeEnabled = resolveNativeCommandsEnabled({
    providerId: "telegram",
    providerSetting: telegramCfg.commands?.native,
    globalSetting: cfg.commands?.native,
  });
  const nativeSkillsEnabled = resolveNativeSkillsEnabled({
    providerId: "telegram",
    providerSetting: telegramCfg.commands?.nativeSkills,
    globalSetting: cfg.commands?.nativeSkills,
  });
  const nativeDisabledExplicit = isNativeCommandsExplicitlyDisabled({
    providerSetting: telegramCfg.commands?.native,
    globalSetting: cfg.commands?.native,
  });
  const useAccessGroups = cfg.commands?.useAccessGroups !== false;
  const ackReactionScope = cfg.messages?.ackReactionScope ?? "group-mentions";
  const mediaMaxBytes = (opts.mediaMaxMb ?? telegramCfg.mediaMaxMb ?? 5) * 1024 * 1024;
  const logger = getChildLogger({ module: "telegram-auto-reply" });
  let botHasTopicsEnabled: boolean | undefined;
  const resolveBotTopicsEnabled = async (ctx?: TelegramContext) => {
    const fromCtx = ctx?.me as { has_topics_enabled?: boolean } | undefined;
    if (typeof fromCtx?.has_topics_enabled === "boolean") {
      botHasTopicsEnabled = fromCtx.has_topics_enabled;
      return botHasTopicsEnabled;
    }
    if (typeof botHasTopicsEnabled === "boolean") return botHasTopicsEnabled;
    try {
      const me = (await withTelegramApiErrorLogging({
        operation: "getMe",
        runtime,
        fn: () => bot.api.getMe(),
      })) as { has_topics_enabled?: boolean };
      botHasTopicsEnabled = Boolean(me?.has_topics_enabled);
    } catch (err) {
      logVerbose(`telegram getMe failed: ${String(err)}`);
      botHasTopicsEnabled = false;
    }
    return botHasTopicsEnabled;
  };
  const resolveGroupPolicy = (chatId: string | number) =>
    resolveChannelGroupPolicy({
      cfg,
      channel: "telegram",
      accountId: account.accountId,
      groupId: String(chatId),
    });
  const resolveGroupActivation = (params: {
    chatId: string | number;
    agentId?: string;
    messageThreadId?: number;
    sessionKey?: string;
  }) => {
    const agentId = params.agentId ?? resolveDefaultAgentId(cfg);
    const sessionKey =
      params.sessionKey ??
      `agent:${agentId}:telegram:group:${buildTelegramGroupPeerId(params.chatId, params.messageThreadId)}`;
    const storePath = resolveStorePath(cfg.session?.store, { agentId });
    try {
      const store = loadSessionStore(storePath);
      const entry = store[sessionKey];
      if (entry?.groupActivation === "always") return false;
      if (entry?.groupActivation === "mention") return true;
    } catch (err) {
      logVerbose(`Failed to load session for activation check: ${String(err)}`);
    }
    return undefined;
  };
  const resolveGroupRequireMention = (chatId: string | number) =>
    resolveChannelGroupRequireMention({
      cfg,
      channel: "telegram",
      accountId: account.accountId,
      groupId: String(chatId),
      requireMentionOverride: opts.requireMention,
      overrideOrder: "after-config",
    });
  const resolveTelegramGroupConfig = (chatId: string | number, messageThreadId?: number) => {
    const groups = telegramCfg.groups;
    if (!groups) return { groupConfig: undefined, topicConfig: undefined };
    const groupKey = String(chatId);
    const groupConfig = groups[groupKey] ?? groups["*"];
    const topicConfig =
      messageThreadId != null ? groupConfig?.topics?.[String(messageThreadId)] : undefined;
    return { groupConfig, topicConfig };
  };

  const rawProcessMessage = createTelegramMessageProcessor({
    bot,
    cfg,
    account,
    telegramCfg,
    historyLimit,
    groupHistories,
    dmPolicy,
    allowFrom,
    groupAllowFrom,
    ackReactionScope,
    logger,
    resolveGroupActivation,
    resolveGroupRequireMention,
    resolveTelegramGroupConfig,
    runtime,
    replyToMode,
    streamMode,
    textLimit,
    opts,
    resolveBotTopicsEnabled,
  });
  // Never silent: the debounce / media-group / text-fragment paths each
  // swallowed processing errors with a log line only. Any failure in the
  // agent turn now reaches the chat.
  const processMessage: typeof rawProcessMessage = async (primaryCtx, ...rest) => {
    const chatId = (primaryCtx as { message?: { chat?: { id?: number } } })?.message?.chat?.id;
    const routeStart = Date.now();
    try {
      await rawProcessMessage(primaryCtx, ...rest);
      channelLog.info(`telegram turn done chat=${chatId ?? "?"} ms=${Date.now() - routeStart}`);
    } catch (err) {
      await replyWithError(
        { message: (primaryCtx as { message?: unknown })?.message },
        err,
        "agent-turn",
      );
    }
  };

  registerTelegramNativeCommands({
    bot,
    cfg,
    runtime,
    accountId: account.accountId,
    telegramCfg,
    allowFrom,
    groupAllowFrom,
    replyToMode,
    textLimit,
    useAccessGroups,
    nativeEnabled,
    nativeSkillsEnabled,
    nativeDisabledExplicit,
    resolveGroupPolicy,
    resolveTelegramGroupConfig,
    shouldSkipUpdate,
    opts,
  });

  // Handle emoji reactions to messages
  bot.on("message_reaction", async (ctx) => {
    try {
      const reaction = ctx.messageReaction;
      if (!reaction) return;
      if (shouldSkipUpdate(ctx)) return;

      const chatId = reaction.chat.id;
      const messageId = reaction.message_id;
      const user = reaction.user;

      // Resolve reaction notification mode (default: "own")
      const reactionMode = telegramCfg.reactionNotifications ?? "own";
      if (reactionMode === "off") return;
      if (user?.is_bot) return;
      if (reactionMode === "own" && !wasSentByBot(chatId, messageId)) return;

      // Detect added reactions
      const oldEmojis = new Set(
        reaction.old_reaction
          .filter((r): r is { type: "emoji"; emoji: string } => r.type === "emoji")
          .map((r) => r.emoji),
      );
      const addedReactions = reaction.new_reaction
        .filter((r): r is { type: "emoji"; emoji: string } => r.type === "emoji")
        .filter((r) => !oldEmojis.has(r.emoji));

      if (addedReactions.length === 0) return;

      // Build sender label
      const senderName = user
        ? [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username
        : undefined;
      const senderUsername = user?.username ? `@${user.username}` : undefined;
      let senderLabel = senderName;
      if (senderName && senderUsername) {
        senderLabel = `${senderName} (${senderUsername})`;
      } else if (!senderName && senderUsername) {
        senderLabel = senderUsername;
      }
      if (!senderLabel && user?.id) {
        senderLabel = `id:${user.id}`;
      }
      senderLabel = senderLabel || "unknown";

      // Extract forum thread info (similar to message processing)
      const messageThreadId = (reaction as any).message_thread_id;
      const isForum = (reaction.chat as any).is_forum === true;
      const resolvedThreadId = resolveTelegramForumThreadId({
        isForum,
        messageThreadId,
      });

      // Resolve agent route for session
      const isGroup = reaction.chat.type === "group" || reaction.chat.type === "supergroup";
      const peerId = isGroup ? buildTelegramGroupPeerId(chatId, resolvedThreadId) : String(chatId);
      const route = resolveAgentRoute({
        cfg,
        channel: "telegram",
        accountId: account.accountId,
        peer: { kind: isGroup ? "group" : "dm", id: peerId },
      });
      const baseSessionKey = route.sessionKey;
      const dmThreadId = !isGroup ? resolvedThreadId : undefined;
      const threadKeys =
        dmThreadId != null
          ? resolveThreadSessionKeys({ baseSessionKey, threadId: String(dmThreadId) })
          : null;
      const sessionKey = threadKeys?.sessionKey ?? baseSessionKey;

      // Enqueue system event for each added reaction
      for (const r of addedReactions) {
        const emoji = r.emoji;
        const text = `Telegram reaction added: ${emoji} by ${senderLabel} on msg ${messageId}`;
        enqueueSystemEvent(text, {
          sessionKey: sessionKey,
          contextKey: `telegram:reaction:add:${chatId}:${messageId}:${user?.id ?? "anon"}:${emoji}`,
        });
        logVerbose(`telegram: reaction event enqueued: ${text}`);
      }
    } catch (err) {
      runtime.error?.(danger(`telegram reaction handler failed: ${String(err)}`));
    }
  });

  registerTelegramHandlers({
    cfg,
    accountId: account.accountId,
    bot,
    opts,
    runtime,
    mediaMaxBytes,
    telegramCfg,
    groupAllowFrom,
    resolveGroupPolicy,
    resolveTelegramGroupConfig,
    shouldSkipUpdate,
    processMessage,
    logger,
  });

  return bot;
}

export function createTelegramWebhookCallback(bot: Bot, path = "/telegram-webhook") {
  return { path, handler: webhookCallback(bot, "http") };
}
