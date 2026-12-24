/**
 * Channel setup — the logic behind the Channels / Connections setup sheet.
 *
 * Every messaging channel (bundled channel plugins: Discord, Telegram, Slack,
 * WhatsApp, Signal, iMessage, Teams, Google Chat, Matrix, …) gets:
 *   - a catalog row, even when its plugin is turned off (so it can be set up)
 *   - its full config JSON schema (loaded in isolation for an off plugin)
 *   - a redacted view of its saved config + which secrets are set
 *   - a connection test against a DRAFT (unsaved) config
 *   - save = merge-patch `channels.<id>` (secrets restored from the redaction
 *     sentinel), optionally turning the plugin on; the config watcher then
 *     restarts only that channel (hybrid reload), never the whole gateway,
 *     unless the plugin was off and has to be loaded.
 *
 * Secrets: values are never logged or returned. Reads go through
 * redactConfigValue; a draft that still carries the sentinel gets the saved
 * value back server-side.
 */
import type { ChannelPlugin } from "../channels/plugins/types.js";
import { listChannelPlugins } from "../channels/plugins/index.js";
import { resolveChannelDefaultAccountId } from "../channels/plugins/helpers.js";
import { CHAT_CHANNEL_ORDER } from "../channels/registry.js";
import type { InfinibotConfig } from "../config/config.js";
import { applyMergePatch } from "../config/merge-patch.js";
import { loadInfiniBotPlugins } from "../plugins/loader.js";
import { getActivePluginRegistry } from "../plugins/runtime.js";
import type { PluginRecord } from "../plugins/registry.js";
import { DEFAULT_ACCOUNT_ID } from "../routing/session-key.js";
import { discardIsolatedPluginLoad } from "../plugins/hot-reload.js";
import {
  REDACTED_SENTINEL,
  redactConfigValue,
  restoreRedactedValues,
} from "./server-methods/config-redact.js";

type Json = Record<string, unknown>;

export type ChannelSetupStatus = {
  configured: boolean | null;
  running: boolean | null;
  connected: boolean | null;
  lastError: string | null;
};

export type ChannelSetupEntry = {
  id: string;
  label: string;
  blurb: string;
  docsPath: string | null;
  pluginId: string | null;
  /** Plugin turned on in config (its code is loaded by the gateway). */
  pluginEnabled: boolean;
  /** The channel's code is running in this gateway right now. */
  loaded: boolean;
  loadError: string | null;
  /** channels.<id>.enabled !== false */
  channelEnabled: boolean;
  hasConfig: boolean;
  canTest: boolean;
  /** Linked by QR / login instead of a token (WhatsApp, Zalo personal). */
  loginFlow: boolean;
  accountIds: string[];
  /** Dotted paths (relative to channels.<id>) of secrets that are saved. */
  secretsSet: string[];
  status: ChannelSetupStatus;
  /**
   * The plugin is off and its code hasn't been inspected yet (list answers
   * without loading it): canTest / loginFlow / accountIds / configured are
   * provisional until the background warm-up finishes and the next list call.
   */
  pending?: boolean;
};

export type ChannelSetupDescribe = ChannelSetupEntry & {
  schema: Json | null;
  uiHints: Record<string, unknown>;
  /** Redacted channels.<id> value. */
  value: Json;
  /** Env vars this channel reads as a fallback, and whether each is set. */
  env: Array<{ name: string; set: boolean }>;
};

export type ChannelTestResult = {
  ok: boolean;
  /** No test exists for this channel (QR-linked / runtime-only). */
  unsupported?: boolean;
  configured: boolean;
  accountId: string;
  /** Plain-English reason + what to do. */
  error: string | null;
  hint: string | null;
  status: number | null;
  elapsedMs: number;
  identity: { id?: string | null; name?: string | null } | null;
  /** Channel-specific extras (e.g. Discord application id + intents). */
  details: Json | null;
};

// ── plugin lookup (loaded, or isolated for an off plugin) ───────────────────

const isolatedCache = new Map<string, { plugin: ChannelPlugin | null; error: string | null }>();

/** Test hook: forget isolated loads. */
export function resetChannelSetupCache(): void {
  isolatedCache.clear();
  warm = null;
}

function channelPluginRecords(): PluginRecord[] {
  const registry = getActivePluginRegistry();
  if (!registry) return [];
  return registry.plugins.filter(
    (record) => (record.declaredChannels?.length ?? 0) > 0 || record.channelIds.length > 0,
  );
}

function recordForChannel(channelId: string): PluginRecord | null {
  return (
    channelPluginRecords().find(
      (r) => r.channelIds.includes(channelId) || (r.declaredChannels ?? []).includes(channelId),
    ) ?? null
  );
}

function loadedChannelPlugin(channelId: string): ChannelPlugin | null {
  return listChannelPlugins().find((p) => p.id === channelId) ?? null;
}

/**
 * The channel plugin for `channelId`: the running one, or — for a plugin that
 * is turned off — a copy loaded in isolation (schema + probe only; it is never
 * started, and its hooks/commands are discarded right away).
 */
export function resolveChannelPluginForSetup(
  channelId: string,
  cfg: InfinibotConfig,
): { plugin: ChannelPlugin | null; loaded: boolean; error: string | null } {
  const live = loadedChannelPlugin(channelId);
  if (live) return { plugin: live, loaded: true, error: null };
  const record = recordForChannel(channelId);
  if (!record) return { plugin: null, loaded: false, error: `unknown channel "${channelId}"` };
  const cached = isolatedCache.get(record.id);
  if (cached) return { ...cached, loaded: false };
  let result: { plugin: ChannelPlugin | null; error: string | null };
  try {
    const isoCfg = {
      ...cfg,
      plugins: {
        ...cfg.plugins,
        enabled: true,
        deny: (cfg.plugins?.deny ?? []).filter((id) => id !== record.id),
        entries: {
          ...cfg.plugins?.entries,
          [record.id]: { ...cfg.plugins?.entries?.[record.id], enabled: true },
        },
      },
    } as InfinibotConfig;
    const noop = () => {};
    const fresh = loadInfiniBotPlugins({
      config: isoCfg,
      logger: { info: noop, warn: noop, error: noop, debug: noop },
      isolate: { pluginId: record.id },
      cache: false,
    });
    const plugin = fresh.channels.find((c) => c.plugin.id === channelId)?.plugin ?? null;
    const loadedRecord = fresh.plugins.find((p) => p.id === record.id);
    discardIsolatedPluginLoad(fresh, record.id);
    result = {
      plugin,
      error: plugin ? null : (loadedRecord?.error ?? `${record.name} could not be loaded`),
    };
  } catch (err) {
    result = { plugin: null, error: String(err) };
  }
  isolatedCache.set(record.id, result);
  return { ...result, loaded: false };
}

/**
 * Cheap lookup: the running plugin, or an off plugin already loaded in
 * isolation. Never loads code (`pending` = not inspected yet).
 */
function peekChannelPluginForSetup(channelId: string): {
  plugin: ChannelPlugin | null;
  loaded: boolean;
  error: string | null;
  pending: boolean;
} {
  const live = loadedChannelPlugin(channelId);
  if (live) return { plugin: live, loaded: true, error: null, pending: false };
  const record = recordForChannel(channelId);
  if (!record) {
    return { plugin: null, loaded: false, error: `unknown channel "${channelId}"`, pending: false };
  }
  const cached = isolatedCache.get(record.id);
  if (cached) return { ...cached, loaded: false, pending: false };
  return { plugin: null, loaded: false, error: null, pending: true };
}

// ── background warm-up of off plugins ───────────────────────────────────────
//
// An isolated load is synchronous (manifest scan + transpiling the plugin's
// source): ~0.5 s per channel plugin on a desktop, 1 s+ on a shared-CPU Cloud
// machine, where every channel plugin is off. Doing all of them inside
// channels.setup.list took 21 s on a member machine and blocked the event loop
// long enough to fail a health check. The list now answers from what is
// already known and this warms the rest one plugin per macrotask, so the
// event loop gets a turn (RPCs, health checks) between loads.

let warm: { promise: Promise<void>; started: number } | null = null;
const WARM_GAP_MS = 25;

/** Test/diagnostic view of the warm-up. */
export function channelSetupWarmState(): { running: boolean; cached: number } {
  return { running: warm !== null, cached: isolatedCache.size };
}

export function warmChannelSetupCache(
  cfg: InfinibotConfig,
  channelIds: string[],
  opts: { gapMs?: number } = {},
): Promise<void> {
  if (warm) return warm.promise;
  const gap = opts.gapMs ?? WARM_GAP_MS;
  const todo = channelIds.filter((id) => peekChannelPluginForSetup(id).pending);
  if (todo.length === 0) return Promise.resolve();
  const promise = (async () => {
    try {
      for (const id of todo) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, gap);
          t.unref?.();
        });
        if (!peekChannelPluginForSetup(id).pending) continue;
        resolveChannelPluginForSetup(id, cfg);
      }
    } finally {
      warm = null;
    }
  })();
  warm = { promise, started: Date.now() };
  return promise;
}

// ── secrets ─────────────────────────────────────────────────────────────────

/** Dotted paths whose value redacts to the sentinel (i.e. saved secrets). */
export function listSetSecretPaths(value: unknown, prefix = ""): string[] {
  const out: string[] = [];
  const walk = (v: unknown, p: string) => {
    if (v === REDACTED_SENTINEL) {
      out.push(p);
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, p ? `${p}.${i}` : String(i)));
      return;
    }
    if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v as Json)) walk(child, p ? `${p}.${k}` : k);
    }
  };
  walk(redactConfigValue(value).value, prefix);
  return out;
}

/**
 * Turn a client draft for channels.<id> into the real value: sentinels get the
 * saved secret back. Returns null + path when a sentinel has no original.
 */
export function restoreChannelDraft(
  draft: unknown,
  saved: unknown,
): { ok: true; value: Json } | { ok: false; path: string } {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) return { ok: true, value: {} };
  const restored = restoreRedactedValues(draft, saved ?? {});
  if (!restored.ok) return restored;
  return { ok: true, value: restored.value as Json };
}

// ── env fallbacks (shown so "Configured: yes" without a saved token makes sense)

const CHANNEL_ENV: Record<string, string[]> = {
  discord: ["DISCORD_BOT_TOKEN"],
  telegram: ["TELEGRAM_BOT_TOKEN"],
  slack: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"],
  msteams: ["MSTEAMS_APP_ID", "MSTEAMS_APP_PASSWORD", "MSTEAMS_TENANT_ID"],
  googlechat: ["GOOGLE_CHAT_SERVICE_ACCOUNT", "GOOGLE_CHAT_SERVICE_ACCOUNT_FILE"],
  mattermost: ["MATTERMOST_BOT_TOKEN", "MATTERMOST_URL"],
  matrix: ["MATRIX_HOMESERVER", "MATRIX_USER_ID", "MATRIX_ACCESS_TOKEN", "MATRIX_PASSWORD"],
  line: ["LINE_CHANNEL_ACCESS_TOKEN", "LINE_CHANNEL_SECRET"],
  zalo: ["ZALO_BOT_TOKEN"],
  twitch: ["INFINIBOT_TWITCH_ACCESS_TOKEN"],
  "nextcloud-talk": ["NEXTCLOUD_TALK_BOT_SECRET"],
  nostr: ["NOSTR_PRIVATE_KEY"],
};

export function channelEnvStatus(
  channelId: string,
  env: NodeJS.ProcessEnv = process.env,
): Array<{ name: string; set: boolean }> {
  return (CHANNEL_ENV[channelId] ?? []).map((name) => ({
    name,
    set: typeof env[name] === "string" && env[name]!.trim().length > 0,
  }));
}

// ── catalog ─────────────────────────────────────────────────────────────────

function channelSubtree(cfg: InfinibotConfig, channelId: string): Json {
  const v = (cfg.channels as Json | undefined)?.[channelId];
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
}

type RuntimeAccounts = Record<string, Record<string, Json | undefined> | undefined>;

export type ChannelRuntimeView = {
  channels: Record<string, Json | undefined>;
  channelAccounts: RuntimeAccounts;
};

function statusFrom(
  channelId: string,
  runtime: ChannelRuntimeView | null,
  configured: boolean | null,
): ChannelSetupStatus {
  const accounts = Object.values(runtime?.channelAccounts?.[channelId] ?? {}).filter(
    Boolean,
  ) as Json[];
  const base = runtime?.channels?.[channelId] as Json | undefined;
  const all = accounts.length ? accounts : base ? [base] : [];
  const bool = (key: string): boolean | null => {
    const vals = all.map((a) => a[key]).filter((v) => typeof v === "boolean") as boolean[];
    return vals.length ? vals.some(Boolean) : null;
  };
  const lastError =
    (all.map((a) => a.lastError).find((e) => typeof e === "string" && e) as string | undefined) ??
    null;
  return {
    configured,
    running: bool("running"),
    connected: bool("connected"),
    lastError,
  };
}

async function isPluginConfigured(plugin: ChannelPlugin, cfg: InfinibotConfig): Promise<boolean> {
  try {
    const ids = plugin.config.listAccountIds(cfg);
    for (const id of ids.length ? ids : [DEFAULT_ACCOUNT_ID]) {
      const account = plugin.config.resolveAccount(cfg, id);
      if (!plugin.config.isConfigured) return Boolean(account);
      if (await plugin.config.isConfigured(account, cfg)) return true;
    }
  } catch {
    /* a half-written config can throw in resolveAccount: not configured */
  }
  return false;
}

export async function buildChannelSetupEntry(
  channelId: string,
  cfg: InfinibotConfig,
  runtime: ChannelRuntimeView | null,
  opts: { load?: boolean } = {},
): Promise<ChannelSetupEntry> {
  const record = recordForChannel(channelId);
  // load:false (the list): never load an off plugin's code here.
  const peek = opts.load === false ? peekChannelPluginForSetup(channelId) : null;
  const { plugin, loaded, error } = peek ?? resolveChannelPluginForSetup(channelId, cfg);
  const pending = peek?.pending === true;
  const subtree = channelSubtree(cfg, channelId);
  const pluginEnabled = record ? record.enabled || record.status === "loaded" : loaded;
  const configured = plugin ? await isPluginConfigured(plugin, cfg) : null;
  let accountIds: string[] = [];
  try {
    accountIds = plugin ? plugin.config.listAccountIds(cfg) : [];
  } catch {
    accountIds = [];
  }
  const meta = plugin?.meta;
  const loginFlow = Boolean(
    plugin?.auth?.login ||
    plugin?.gatewayMethods?.some((m) => /login/i.test(m)) ||
    channelId === "whatsapp",
  );
  return {
    id: channelId,
    label: meta?.label ?? record?.name ?? channelId,
    blurb: meta?.blurb ?? record?.description ?? "",
    docsPath: meta?.docsPath ?? null,
    pluginId: record?.id ?? null,
    pluginEnabled,
    loaded,
    loadError: loaded ? null : error,
    channelEnabled: subtree.enabled !== false,
    hasConfig: Object.keys(subtree).length > 0,
    canTest: Boolean(plugin?.status?.probeAccount),
    loginFlow,
    accountIds,
    secretsSet: listSetSecretPaths(subtree),
    status: statusFrom(channelId, runtime, configured),
    ...(pending ? { pending: true } : {}),
  };
}

/** Every channel id: running channel plugins + installed-but-off ones. */
export function listSetupChannelIds(): string[] {
  const ids: string[] = [];
  const add = (id: string) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const p of listChannelPlugins()) add(p.id);
  for (const r of channelPluginRecords()) {
    for (const id of r.declaredChannels ?? []) add(id);
    for (const id of r.channelIds) add(id);
  }
  // Keep the product order (registry order, then the rest A–Z).
  const order = CHAT_CHANNEL_ORDER as readonly string[];
  const metaOrder = (id: string) => loadedChannelPlugin(id)?.meta.order;
  return ids.sort((a, b) => {
    const ia = metaOrder(a) ?? order.indexOf(a);
    const ib = metaOrder(b) ?? order.indexOf(b);
    if (ia !== ib) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    return a.localeCompare(b);
  });
}

export async function describeChannelSetup(
  channelId: string,
  cfg: InfinibotConfig,
  runtime: ChannelRuntimeView | null,
): Promise<ChannelSetupDescribe> {
  const entry = await buildChannelSetupEntry(channelId, cfg, runtime);
  const { plugin } = resolveChannelPluginForSetup(channelId, cfg);
  return {
    ...entry,
    schema: (plugin?.configSchema?.schema as Json | undefined) ?? null,
    uiHints: (plugin?.configSchema?.uiHints as Record<string, unknown> | undefined) ?? {},
    value: redactConfigValue(channelSubtree(cfg, channelId)).value as Json,
    env: channelEnvStatus(channelId),
  };
}

// ── test connection ─────────────────────────────────────────────────────────

/** Build the config a draft would produce (without writing it). */
/**
 * Which account a Test should probe when the caller named none.
 *
 * The Channels / Connections pages edit the channel's TOP-LEVEL fields. When
 * the saved config only has named accounts (e.g. `accounts.ycs`), the
 * channel's default account resolves to that named account, and its own
 * token wins over a top-level draft, so Test would silently check the saved
 * bot instead of what the user typed. A draft that changes any top-level
 * field is therefore tested as the top-level (default) account.
 */
export function testAccountForDraft(
  draft: Record<string, unknown> | null,
  saved: unknown,
  accountId: string | null | undefined,
): string | null {
  const named = typeof accountId === "string" ? accountId.trim() : "";
  if (named) return named;
  if (!draft) return null;
  const prev = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  const changed = Object.keys(draft).some(
    (k) => k !== "accounts" && JSON.stringify(draft[k]) !== JSON.stringify(prev[k]),
  );
  return changed ? DEFAULT_ACCOUNT_ID : null;
}

export function applyChannelDraft(
  cfg: InfinibotConfig,
  channelId: string,
  draft: Json | null,
): InfinibotConfig {
  if (!draft) return cfg;
  return applyMergePatch(cfg, { channels: { [channelId]: draft } }) as InfinibotConfig;
}

function errorText(probe: Json): string | null {
  const e = probe.error;
  if (typeof e === "string" && e.trim()) return e.trim();
  if (e && typeof e === "object" && typeof (e as Json).message === "string")
    return String((e as Json).message);
  return null;
}

/** Plain-English failure + fix for a probe result. */
export function explainProbeFailure(
  channelId: string,
  probe: { status?: number | null; error?: string | null },
): { error: string; hint: string | null } {
  const status = typeof probe.status === "number" ? probe.status : null;
  const raw = (probe.error ?? "").toString();
  const low = raw.toLowerCase();
  const label = channelLabel(channelId);
  if (/missing (token|credentials)|not configured|no token/.test(low)) {
    return {
      error: `No ${label} credentials yet.`,
      hint: TOKEN_HINTS[channelId] ?? "Fill in the credential fields above, then test again.",
    };
  }
  if (
    status === 401 ||
    /\b401\b|unauthori[sz]ed|invalid[_ ]?(auth|token)|not_authed|invalid_auth/.test(low)
  ) {
    return {
      error: `${label} rejected this token (401 Unauthorized). It is wrong, was reset, or belongs to another app.`,
      hint:
        TOKEN_HINTS[channelId] ?? "Copy the credential again from the provider and paste it here.",
    };
  }
  if (status === 403 || /\b403\b|forbidden|missing access|missing_scope/.test(low)) {
    return {
      error: `${label} accepted the token but refused access (403). The bot is missing a permission or scope.`,
      hint: SCOPE_HINTS[channelId] ?? "Check the bot's permissions / scopes with the provider.",
    };
  }
  if (status === 404 || /\b404\b|not found/.test(low)) {
    return {
      error: `${label} could not find this bot or server (404).`,
      hint: "Check the server URL / ids, and that the bot still exists.",
    };
  }
  if (status === 429 || /rate.?limit|\b429\b/.test(low)) {
    return {
      error: `${label} is rate-limiting requests (429).`,
      hint: "Wait a minute and test again.",
    };
  }
  if (/abort|timeout|timed out/.test(low)) {
    return {
      error: `${label} did not answer in time.`,
      hint: "Check this machine's internet connection (or the server URL) and try again.",
    };
  }
  if (
    /enotfound|econnrefused|fetch failed|network|getaddrinfo|ehostunreach|certificate/.test(low)
  ) {
    return {
      error: `Could not reach ${label}: ${raw}`,
      hint: "Check the server URL and this machine's network.",
    };
  }
  return {
    error: raw ? `${label}: ${raw}` : `${label} test failed${status ? ` (HTTP ${status})` : ""}.`,
    hint: null,
  };
}

const LABELS: Record<string, string> = {
  discord: "Discord",
  telegram: "Telegram",
  slack: "Slack",
  whatsapp: "WhatsApp",
  signal: "Signal",
  imessage: "iMessage",
  msteams: "Microsoft Teams",
  googlechat: "Google Chat",
  matrix: "Matrix",
  mattermost: "Mattermost",
  line: "LINE",
  zalo: "Zalo",
  zalouser: "Zalo",
  bluebubbles: "BlueBubbles",
  tlon: "Tlon",
  nostr: "Nostr",
  twitch: "Twitch",
  "nextcloud-talk": "Nextcloud Talk",
};

function channelLabel(id: string): string {
  return loadedChannelPlugin(id)?.meta.label ?? LABELS[id] ?? id;
}

const TOKEN_HINTS: Record<string, string> = {
  discord:
    'Discord Developer Portal › your application › Bot › Reset Token, copy it, paste it here (no "Bot " prefix needed).',
  telegram:
    "In Telegram open @BotFather › /mybots › your bot › API Token, and paste the whole 123456:ABC… value.",
  slack:
    "api.slack.com/apps › your app › OAuth & Permissions › Bot User OAuth Token (xoxb-…), and Basic Information › App-Level Token (xapp-…, connections:write) for Socket Mode.",
  msteams:
    "Azure portal › your Bot › Configuration: App ID, a fresh client secret (App password) and the Tenant ID.",
  googlechat:
    "Google Cloud console › IAM › Service accounts › Keys › Add key (JSON), and paste the file contents.",
  mattermost:
    "Mattermost › Integrations › Bot Accounts › your bot › Create new token, plus your server URL.",
  matrix:
    "Use an access token from Element (Settings › Help & About › Access token) or the bot's password, plus its homeserver.",
  line: "LINE Developers console › your Messaging API channel: Channel access token (long-lived) and Channel secret.",
  zalo: "Zalo Bot platform › your bot › copy the bot token.",
  twitch:
    "Generate an OAuth token for the bot account with chat:read + chat:edit, plus the app Client ID.",
  bluebubbles: "BlueBubbles Server app › Settings › API: copy the server URL and password.",
  "nextcloud-talk":
    "Nextcloud: occ talk:bot:install — use the same shared secret here, plus your server URL.",
};

const SCOPE_HINTS: Record<string, string> = {
  discord:
    "Re-invite the bot with View Channels, Send Messages and Read Message History, and turn on Message Content Intent (Developer Portal › Bot).",
  slack:
    "Add the bot scopes (chat:write, channels:history, im:history, app_mentions:read…) and reinstall the app.",
  msteams: "Check the bot's Teams channel is enabled and the app is installed in your tenant.",
  googlechat:
    "Enable the Google Chat API and add the service account to the Chat app configuration.",
};

export async function testChannelConnection(params: {
  channelId: string;
  cfg: InfinibotConfig;
  accountId?: string | null;
  timeoutMs?: number;
}): Promise<ChannelTestResult> {
  const started = Date.now();
  const { channelId, cfg } = params;
  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 8000, 1000), 20_000);
  const base = (over: Partial<ChannelTestResult>): ChannelTestResult => ({
    ok: false,
    configured: false,
    accountId: params.accountId ?? DEFAULT_ACCOUNT_ID,
    error: null,
    hint: null,
    status: null,
    elapsedMs: Date.now() - started,
    identity: null,
    details: null,
    ...over,
  });
  const { plugin, error } = resolveChannelPluginForSetup(channelId, cfg);
  if (!plugin) return base({ error: error ?? `unknown channel "${channelId}"` });
  let accountIds: string[] = [];
  try {
    accountIds = plugin.config.listAccountIds(cfg);
  } catch {
    accountIds = [];
  }
  const accountId =
    params.accountId?.trim() ||
    resolveChannelDefaultAccountId({
      plugin,
      cfg,
      accountIds: accountIds.length ? accountIds : [DEFAULT_ACCOUNT_ID],
    });
  let account: unknown;
  try {
    account = plugin.config.resolveAccount(cfg, accountId);
  } catch (err) {
    return base({ accountId, error: `This configuration can't be read: ${String(err)}` });
  }
  let configured = true;
  try {
    if (plugin.config.isConfigured) configured = await plugin.config.isConfigured(account, cfg);
  } catch {
    configured = false;
  }
  if (!configured) {
    const reason = plugin.config.unconfiguredReason?.(account as never, cfg);
    return base({
      accountId,
      configured: false,
      error: reason
        ? `Not set up yet: ${reason}.`
        : `No ${channelLabel(channelId)} credentials yet.`,
      hint: TOKEN_HINTS[channelId] ?? "Fill in the required fields, then test again.",
    });
  }
  if (!plugin.status?.probeAccount) {
    return base({
      accountId,
      configured: true,
      unsupported: true,
      ok: true,
      hint: "This channel has no live credential check. Save it, then watch the status pill: it turns Connected once the channel starts.",
    });
  }
  let probe: Json;
  try {
    probe = ((await plugin.status.probeAccount({ account: account as never, timeoutMs, cfg })) ??
      {}) as Json;
  } catch (err) {
    const explained = explainProbeFailure(channelId, { error: String(err) });
    return base({ accountId, configured: true, ...explained });
  }
  const status = typeof probe.status === "number" ? probe.status : null;
  const elapsedMs = typeof probe.elapsedMs === "number" ? probe.elapsedMs : Date.now() - started;
  const identity = pickIdentity(probe);
  const details = pickDetails(probe);
  if (probe.ok === true) {
    const warn = channelWarnings(channelId, probe);
    return base({
      ok: true,
      accountId,
      configured: true,
      status,
      elapsedMs,
      identity,
      details,
      hint: warn,
    });
  }
  const explained = explainProbeFailure(channelId, { status, error: errorText(probe) });
  return base({ accountId, configured: true, status, elapsedMs, identity, details, ...explained });
}

function pickIdentity(probe: Json): ChannelTestResult["identity"] {
  const src = (probe.bot ?? probe.self ?? probe.user ?? probe.me ?? null) as Json | null;
  if (!src || typeof src !== "object") return null;
  const name = (src.username ?? src.name ?? src.displayName ?? src.handle ?? null) as string | null;
  const id = (src.id ?? src.userId ?? null) as string | null;
  return name || id
    ? { id: id == null ? null : String(id), name: name == null ? null : String(name) }
    : null;
}

function pickDetails(probe: Json): Json | null {
  const out: Json = {};
  const app = probe.application as Json | undefined;
  if (app && typeof app === "object") {
    out.applicationId = app.id ?? null;
    if (app.intents) out.intents = app.intents;
  }
  if (typeof probe.team === "object" && probe.team) out.team = probe.team;
  if (typeof probe.webhook === "object" && probe.webhook) out.webhook = probe.webhook;
  return Object.keys(out).length ? out : null;
}

function channelWarnings(channelId: string, probe: Json): string | null {
  if (channelId === "discord") {
    const intents = (probe.application as Json | undefined)?.intents as Json | undefined;
    if (intents && intents.messageContent === "disabled") {
      return "Message Content Intent is off: the bot will only see messages that @mention it. Turn it on in Developer Portal › Bot › Privileged Gateway Intents.";
    }
  }
  return null;
}
