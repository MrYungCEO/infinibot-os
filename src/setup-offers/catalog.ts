/**
 * What InfiniBot can offer to set up, and how to tell whether it's done.
 *
 *   connections  apps / services the assistant uses for the person (Gmail,
 *                GitHub, Notion, Telegram…, plus "sign in yourself" sites
 *                such as YouTube, X, LinkedIn and Instagram)
 *   plugins      installed InfiniBot plugins (getActivePluginRegistry)
 *   skills       agent skills in the default workspace (skills.status)
 *   browser      the InfiniBot browser extension in the person's own Chrome
 *
 * `suggestSetup(task)` ranks all of them for a task in plain words so any
 * brain — an API model or a CLI brain over MCP — can suggest the right card
 * without knowing InfiniBot's catalogue. `resolveOfferTarget` turns
 * {kind, id} into the card target and `isOfferSatisfied` checks the live
 * state (used to skip a card that isn't needed and to verify "done").
 * Sources are injectable for tests.
 */

import type { SetupOfferKind, SetupOfferTarget } from "./registry.js";
import { cleanHttpsUrl } from "./registry.js";

export interface ConnectionDef {
  id: string;
  name: string;
  icon: string;
  description: string;
  keywords: string[];
  /** How one click connects it. */
  connect:
    | { type: "connect"; route: string }
    | { type: "secret"; name: string; envVar: string; hint: string; helpUrl: string }
    | { type: "signin"; url: string };
  /** Live "already connected" check name (see CatalogSources.connectionConnected). */
  check?: "gmail" | "env" | "channel" | "notion";
}

/**
 * Connector catalogue. Everything here maps to a real InfiniBot setup path:
 * Emails › Add account (Gmail OAuth), the request_secret key modal (stored
 * encrypted and exported to tools as the env var), Setup › Channels, or a
 * sign-in page opened in the person's own Chrome.
 */
export const CONNECTIONS: readonly ConnectionDef[] = [
  {
    id: "gmail",
    name: "Gmail",
    icon: "gmail",
    description: "Read, sort and draft replies to your email. Sends only after you approve.",
    keywords: [
      "email",
      "emails",
      "mail",
      "gmail",
      "inbox",
      "reply",
      "replies",
      "newsletter",
      "unsubscribe",
      "google",
    ],
    connect: { type: "connect", route: "/emails?add=gmail" },
    check: "gmail",
  },
  {
    id: "github",
    name: "GitHub",
    icon: "github",
    description: "Read repos, issues and pull requests, and open PRs for you.",
    keywords: ["github", "repo", "repository", "pull", "pr", "issue", "issues", "code", "commit"],
    connect: {
      type: "secret",
      name: "github-token",
      envVar: "GITHUB_TOKEN",
      hint: "A fine-grained personal access token (starts with github_pat_).",
      helpUrl: "https://github.com/settings/personal-access-tokens/new",
    },
    check: "env",
  },
  {
    id: "notion",
    name: "Notion",
    icon: "notion",
    description: "Read and update the Notion pages and databases you share with it.",
    keywords: ["notion", "wiki", "docs", "database", "notes", "pages"],
    connect: {
      type: "secret",
      name: "notion-api-key",
      envVar: "NOTION_API_KEY",
      hint: "An internal integration secret (starts with ntn_ or secret_).",
      helpUrl: "https://www.notion.so/profile/integrations",
    },
    // Live: the saved key must actually work with Notion (a revoked key is
    // "not connected", so the reconnect card shows again).
    check: "notion",
  },
  {
    id: "telegram",
    name: "Telegram",
    icon: "telegram",
    description: "Chat with your assistant from Telegram and get updates there.",
    keywords: ["telegram", "phone", "message", "messages", "notify", "notification", "updates"],
    connect: { type: "connect", route: "/channels?add=telegram" },
    check: "channel",
  },
  {
    id: "discord",
    name: "Discord",
    icon: "discord",
    description: "Answer and manage your Discord server.",
    keywords: ["discord", "server", "community", "moderate", "members"],
    connect: { type: "connect", route: "/channels?add=discord" },
    check: "channel",
  },
  {
    id: "slack",
    name: "Slack",
    icon: "slack",
    description: "Read and reply in your Slack workspace.",
    keywords: ["slack", "workspace", "team", "channel"],
    connect: { type: "connect", route: "/channels?add=slack" },
    check: "channel",
  },
  {
    id: "youtube",
    name: "YouTube",
    icon: "youtube",
    description: "Use YouTube signed in as you: your channel, Studio, comments and playlists.",
    keywords: ["youtube", "video", "videos", "channel", "studio", "upload", "comments", "playlist"],
    connect: {
      type: "signin",
      url: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
    },
  },
  {
    id: "x",
    name: "X (Twitter)",
    icon: "x",
    description: "Use X signed in as you: read your feed, draft posts and replies.",
    keywords: ["twitter", "tweet", "tweets", "x.com", "post", "posts"],
    connect: { type: "signin", url: "https://x.com/i/flow/login" },
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    icon: "linkedin",
    description: "Use LinkedIn signed in as you: messages, posts and searches.",
    keywords: ["linkedin", "network", "recruit", "jobs", "outreach", "leads"],
    connect: { type: "signin", url: "https://www.linkedin.com/login" },
  },
  {
    id: "instagram",
    name: "Instagram",
    icon: "instagram",
    description: "Use Instagram signed in as you: DMs, posts and insights.",
    keywords: ["instagram", "ig", "reels", "dm", "dms", "insta"],
    connect: { type: "signin", url: "https://www.instagram.com/accounts/login/" },
  },
  {
    // CLI coders (Claude Code, Codex, OpenCode, Grok Build): any agent may
    // spawn them; when one isn't installed / signed in the agent offers this.
    id: "coders",
    name: "Claude Code / Codex",
    icon: "terminal",
    description: "Lets coding jobs run on your own Claude or ChatGPT sign-in, on this machine.",
    keywords: ["claude code", "codex", "opencode", "grok build", "coder", "cli", "coding agent"],
    connect: { type: "connect", route: "/setup?view=coders" },
  },
];

const BROWSER_KEYWORDS = [
  "browser",
  "chrome",
  "tab",
  "tabs",
  "website",
  "web",
  "site",
  "click",
  "fill",
  "form",
  "book",
  "order",
  "checkout",
  "screenshot",
  "login",
  "log",
  "sign",
  "signin",
  "account",
  "accounts",
];

export interface CatalogPlugin {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  /** Paid / plan-gated and not owned: the card links to the Plugins page. */
  locked?: boolean;
  lockReason?: string;
}

export interface CatalogSkill {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  eligible: boolean;
}

export interface CatalogSources {
  plugins: () => CatalogPlugin[];
  skills: () => CatalogSkill[];
  connectionConnected: (def: ConnectionDef) => Promise<boolean>;
  browser: () => Promise<{ connected: boolean; cloud: boolean; profile?: string }>;
}

// ── Default (live) sources ─────────────────────────────────────────────────

async function defaultPlugins(): Promise<CatalogPlugin[]> {
  const { getActivePluginRegistry } = await import("../plugins/runtime.js");
  const { pluginAccessDecision } = await import("../plugins/entitlements/access.js");
  const { loadConfig } = await import("../config/config.js");
  const entries = (loadConfig().plugins?.entries ?? {}) as Record<string, { enabled?: boolean }>;
  return (getActivePluginRegistry()?.plugins ?? []).map((p) => {
    const rec = p as unknown as { manifestAccess?: unknown };
    let locked = false;
    let lockReason: string | undefined;
    try {
      const access = pluginAccessDecision(p.id, { manifestAccess: rec.manifestAccess });
      locked = !access.loadable;
      lockReason = access.reason ?? undefined;
    } catch {
      /* no entitlement system: treat as free */
    }
    return {
      id: p.id,
      name: p.name || p.id,
      description: p.description,
      enabled: p.enabled || entries[p.id]?.enabled === true,
      locked,
      lockReason,
    };
  });
}

async function defaultSkills(): Promise<CatalogSkill[]> {
  const { loadConfig } = await import("../config/config.js");
  const { resolveAgentWorkspaceDir, resolveDefaultAgentId } =
    await import("../agents/agent-scope.js");
  const { buildWorkspaceSkillStatus } = await import("../agents/skills-status.js");
  const cfg = loadConfig();
  const report = buildWorkspaceSkillStatus(
    resolveAgentWorkspaceDir(cfg, resolveDefaultAgentId(cfg)),
    {
      config: cfg,
    },
  );
  return report.skills.map((s) => ({
    key: s.skillKey,
    name: s.name,
    description: s.description,
    enabled: !s.disabled,
    eligible: s.eligible,
  }));
}

export type ChannelConnectionCheck = {
  ok: boolean;
  /** Plain-English reason it isn't ready ("Discord rejected this token (401 …)"). */
  error?: string;
  hint?: string;
  /** Who the channel is signed in as (bot name), when the live check says. */
  identity?: string;
};

/**
 * Is this messaging channel REALLY connected? A config block alone is not
 * enough (a reset Discord token still "exists" but answers 401): the saved
 * credentials are probed against the service with the same check as
 * Channels › Test connection. Channels without a live probe fall back to
 * "configured and switched on".
 */
export async function checkChannelConnection(channelId: string): Promise<ChannelConnectionCheck> {
  const { loadConfig } = await import("../config/config.js");
  const cfg = loadConfig();
  const ch = (cfg.channels ?? {}) as Record<string, { enabled?: boolean } | undefined>;
  const c = ch[channelId];
  if (!c || c.enabled === false || Object.keys(c).length === 0) {
    return {
      ok: false,
      error: `${channelId[0]?.toUpperCase()}${channelId.slice(1)} isn't set up yet.`,
    };
  }
  try {
    const { testChannelConnection } = await import("../gateway/channels-setup.js");
    const r = await testChannelConnection({ channelId, cfg, timeoutMs: 8000 });
    if (r.ok) return { ok: true, ...(r.identity?.name ? { identity: r.identity.name } : {}) };
    return {
      ok: false,
      error: r.error ?? "The connection test failed.",
      ...(r.hint ? { hint: r.hint } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: `The connection test failed: ${String((err as Error)?.message ?? err).slice(0, 160)}`,
    };
  }
}

async function defaultConnectionConnected(def: ConnectionDef): Promise<boolean> {
  try {
    if (def.check === "gmail") {
      const { listGmailAccounts } = await import("../agents/tools/gmail-tool.js");
      return listGmailAccounts().length > 0;
    }
    if (def.check === "notion") {
      const { notionConnectionStatus } = await import("../databases/notion-key-check.js");
      return (await notionConnectionStatus()).connected;
    }
    if (def.check === "env" && def.connect.type === "secret") {
      return Boolean(process.env[def.connect.envVar]?.trim());
    }
    if (def.check === "channel") return (await checkChannelConnection(def.id)).ok;
  } catch {
    return false;
  }
  return false;
}

async function defaultBrowser(): Promise<{ connected: boolean; cloud: boolean; profile?: string }> {
  try {
    const { browserConnectStatus } = await import("../gateway/server-methods/setup-connect.js");
    const s = await browserConnectStatus();
    return { connected: s.connected, cloud: s.cloud, profile: s.connectedProfiles?.[0]?.name };
  } catch {
    return { connected: false, cloud: false };
  }
}

let plugCache: CatalogPlugin[] = [];
let skillCache: CatalogSkill[] = [];

/** Refresh the plugin/skill snapshot (async loaders, sync readers for scoring). */
export async function refreshCatalogSnapshot(): Promise<void> {
  try {
    plugCache = await defaultPlugins();
  } catch {
    plugCache = [];
  }
  try {
    skillCache = await defaultSkills();
  } catch {
    skillCache = [];
  }
}

export const liveCatalogSources: CatalogSources = {
  plugins: () => plugCache,
  skills: () => skillCache,
  connectionConnected: defaultConnectionConnected,
  browser: defaultBrowser,
};

// ── Matching ───────────────────────────────────────────────────────────────

const STOP = new Set(
  "a an and are as at be by can could do does for from get go have help i in into is it its me my of on or our please so some that the them then this to up us use using want we what when where which will with would you your can't dont don't".split(
    " ",
  ),
);

export function taskWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9.\s-]/g, " ")
        .split(/\s+/)
        .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
        .filter((w) => w.length > 1 && !STOP.has(w)),
    ),
  ];
}

function stem(w: string): string {
  return w.length > 4 ? w.replace(/(ing|es|s|ed)$/, "") : w;
}

/** Overlap score of task words against a haystack (name hits count double). */
export function scoreText(words: string[], name: string, rest: string): number {
  const nameW = new Set(taskWords(name).map(stem));
  const restW = new Set(taskWords(rest).map(stem));
  let score = 0;
  for (const raw of words) {
    const w = stem(raw);
    if (nameW.has(w)) score += 3;
    else if (restW.has(w)) score += 1;
  }
  return score;
}

export type SuggestionState = "connected" | "on" | "available" | "needs-setup" | "locked";

export interface SetupSuggestion {
  kind: SetupOfferKind;
  id: string;
  name: string;
  description: string;
  state: SuggestionState;
  score: number;
}

export async function suggestSetup(
  task: string,
  opts: { limit?: number; sources?: CatalogSources } = {},
): Promise<SetupSuggestion[]> {
  const src = opts.sources ?? liveCatalogSources;
  if (!opts.sources) await refreshCatalogSnapshot();
  const words = taskWords(task);
  const limit = Math.max(1, Math.min(12, opts.limit ?? 5));
  if (!words.length) return [];
  const out: SetupSuggestion[] = [];

  for (const c of CONNECTIONS) {
    const score = scoreText(words, `${c.name} ${c.keywords.join(" ")}`, c.description);
    if (score <= 0) continue;
    const connected = c.connect.type !== "signin" && (await src.connectionConnected(c));
    out.push({
      kind: c.connect.type === "signin" ? "signin" : "connection",
      id: c.id,
      name: c.name,
      description: c.description,
      state: connected ? "connected" : "available",
      score: score + 1,
    });
  }

  const browserScore = scoreText(words, BROWSER_KEYWORDS.join(" "), "");
  if (browserScore > 0) {
    const b = await src.browser();
    out.push({
      kind: "browser",
      id: "chrome",
      name: "Your Chrome",
      description: "Open, read, click, fill and screenshot your own Chrome tabs, signed in as you.",
      state: b.connected ? "connected" : "available",
      score: browserScore,
    });
  }

  for (const p of src.plugins()) {
    const score = scoreText(words, `${p.name} ${p.id.replace(/[-_]/g, " ")}`, p.description ?? "");
    if (score <= 0) continue;
    out.push({
      kind: "plugin",
      id: p.id,
      name: p.name,
      description: p.description ?? "",
      state: p.enabled ? "on" : p.locked ? "locked" : "available",
      score,
    });
  }

  for (const s of src.skills()) {
    const score = scoreText(words, `${s.name} ${s.key.replace(/[-_]/g, " ")}`, s.description);
    if (score <= 0) continue;
    out.push({
      kind: "skill",
      id: s.key,
      name: s.name,
      description: s.description,
      state: s.enabled && s.eligible ? "on" : s.eligible ? "available" : "needs-setup",
      score,
    });
  }

  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit);
}

// ── Targets + live state ───────────────────────────────────────────────────

export function findConnection(id: string): ConnectionDef | undefined {
  const k = id.trim().toLowerCase();
  return CONNECTIONS.find((c) => c.id === k || c.name.toLowerCase() === k);
}

function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export type ResolvedTarget =
  | { ok: true; kind: SetupOfferKind; target: SetupOfferTarget }
  | { ok: false; error: string };

/**
 * {kind, id | url} → the card target. A connection whose connect type is
 * "signin" becomes a signin offer; a signin offer may name a catalogue site
 * ("youtube") or any https url.
 */
export async function resolveOfferTarget(
  input: { kind: SetupOfferKind; id?: string; url?: string; site?: string },
  sources: CatalogSources = liveCatalogSources,
): Promise<ResolvedTarget> {
  const id = (input.id ?? "").trim();
  if (input.kind === "browser") {
    return {
      ok: true,
      kind: "browser",
      target: {
        id: "chrome",
        name: "Chrome",
        icon: "chrome",
        action: "browser",
        description:
          "Full control of your Chrome tabs: open, read, click, fill and screenshot — signed in as you.",
        route: "/browser",
      },
    };
  }
  if (input.kind === "signin" || input.kind === "connection") {
    const def = id ? findConnection(id) : undefined;
    if (input.kind === "connection" && !def) {
      return {
        ok: false,
        error: `unknown connection "${id}". Known: ${CONNECTIONS.map((c) => c.id).join(", ")}. For any other site use kind "signin" with its https url.`,
      };
    }
    if (input.kind === "signin" || def?.connect.type === "signin") {
      const url =
        cleanHttpsUrl(input.url) ?? (def?.connect.type === "signin" ? def.connect.url : undefined);
      if (!url)
        return {
          ok: false,
          error: 'kind "signin" needs an https url (or a known site id like "youtube")',
        };
      const name = (input.site ?? "").trim() || def?.name || hostName(url);
      return {
        ok: true,
        kind: "signin",
        target: {
          id: def?.id ?? hostName(url),
          name: name.slice(0, 60),
          icon: def?.icon ?? "globe",
          action: "signin",
          url,
          description: `You sign in yourself in your Chrome — passwords, 2FA and passkeys never go through the chat.`,
        },
      };
    }
    const d = def!;
    const target: SetupOfferTarget = {
      id: d.id,
      name: d.name,
      icon: d.icon,
      description: d.description,
      action: d.connect.type === "secret" ? "secret" : "connect",
    };
    if (d.connect.type === "connect") target.route = d.connect.route;
    if (d.connect.type === "secret") {
      target.secret = {
        name: d.connect.name,
        envVar: d.connect.envVar,
        hint: d.connect.hint,
        helpUrl: d.connect.helpUrl,
      };
    }
    return { ok: true, kind: "connection", target };
  }
  if (input.kind === "plugin") {
    if (sources === liveCatalogSources) await refreshCatalogSnapshot();
    const p = sources
      .plugins()
      .find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
    if (!p) {
      return {
        ok: true,
        kind: "plugin",
        target: {
          id: id || "plugin",
          name: input.site?.trim() || id || "Plugin",
          icon: "plugin",
          action: "install",
          route: `/plugins?q=${encodeURIComponent(id)}`,
          note: "Not on this computer yet: it opens the Plugins page to install it.",
        },
      };
    }
    return {
      ok: true,
      kind: "plugin",
      target: {
        id: p.id,
        name: p.name,
        icon: "plugin",
        description: p.description,
        action: p.locked ? "buy" : "enable",
        route: `/plugins?plugin=${encodeURIComponent(p.id)}`,
        badge: p.locked ? "Paid" : "Free",
        note: p.locked
          ? (p.lockReason ?? "Paid plugin: unlock it on the Plugins page first.")
          : "Turning it on restarts InfiniBot for a few seconds.",
      },
    };
  }
  // skill
  if (sources === liveCatalogSources) await refreshCatalogSnapshot();
  const s = sources.skills().find((x) => x.key === id || x.name.toLowerCase() === id.toLowerCase());
  if (!s) return { ok: false, error: `unknown skill "${id}". Call suggest_setup to find one.` };
  return {
    ok: true,
    kind: "skill",
    target: {
      id: s.key,
      name: s.name,
      icon: "skill",
      description: s.description,
      action: s.eligible ? "enable" : "install",
      route: `/skills?skill=${encodeURIComponent(s.key)}`,
      ...(s.eligible ? {} : { note: "Needs a tool or key first: it opens the skill's setup." }),
    },
  };
}

/** Is the thing on the card already done (so no card is needed / "done" is real)? */
export async function isOfferSatisfied(
  kind: SetupOfferKind,
  target: SetupOfferTarget,
  sources: CatalogSources = liveCatalogSources,
): Promise<boolean> {
  if (kind === "signin") return false; // only the person can say they're signed in
  if (kind === "browser") return (await sources.browser()).connected;
  if (kind === "connection") {
    const def = findConnection(target.id);
    return def ? sources.connectionConnected(def) : false;
  }
  if (sources === liveCatalogSources) await refreshCatalogSnapshot();
  if (kind === "plugin") return sources.plugins().some((p) => p.id === target.id && p.enabled);
  return sources.skills().some((s) => s.key === target.id && s.enabled && s.eligible);
}
