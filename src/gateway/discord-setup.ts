/**
 * Discord connect flow, server side (UI: ui/src/ui/setup-offers/discord-connect-flow.ts).
 *
 *   discordSetupStatus     token → bot identity, application id, privileged
 *                          intents, the servers (guilds) the bot is in, plus
 *                          plain-English problems ("401: token rejected",
 *                          "Message Content intent off", "not in a server yet")
 *   discordGuildChannels   the text channels of one server, for the allowlist
 *
 * The token is a typed draft (never saved here, never logged or returned) or
 * the saved one for an account. The fetcher is injectable so tests run
 * against a fake Discord API; INFINIBOT_DISCORD_API_BASE (loopback) does the
 * same for e2e runs.
 */

import { discordApiBase } from "../vault/discord.js";
import { resolveFetch } from "../infra/fetch.js";
import { normalizeDiscordToken } from "../discord/token.js";
import {
  resolveDiscordPrivilegedIntentsFromFlags,
  type DiscordPrivilegedIntentsSummary,
} from "../discord/probe.js";

export type DiscordSetupProblem = {
  code:
    | "missing-token"
    | "bad-token-shape"
    | "unauthorized"
    | "forbidden"
    | "rate-limited"
    | "network"
    | "message-content-off"
    | "members-intent-off"
    | "no-guilds";
  /** "error" blocks the next step; "warn" lets it continue. */
  severity: "error" | "warn";
  message: string;
  fix?: string;
};

export type DiscordSetupStatus = {
  ok: boolean;
  status: number | null;
  bot: { id: string; name: string } | null;
  applicationId: string | null;
  intents: DiscordPrivilegedIntentsSummary | null;
  guilds: Array<{ id: string; name: string; icon: string | null }>;
  /** false = Discord didn't answer the server list (rate limit / error): `guilds` is the last known list or empty. */
  guildsKnown: boolean;
  problems: DiscordSetupProblem[];
  elapsedMs: number;
};

export type DiscordChannelSummary = {
  id: string;
  name: string;
  type: "text" | "announcement" | "forum";
  parent: string | null;
  position: number;
};

/**
 * /users/@me/guilds has a tiny per-bot rate limit (the bot's own gateway
 * connection shares it), so repeated Test / poll calls hit 429. One retry after
 * Discord's retry_after (≤ 2.5 s) and a short per-token memory of the last good
 * answer keep "is the bot in a server" from flapping to "no".
 */
const GUILD_CACHE_MS = 5 * 60_000;
const guildCache = new Map<string, { at: number; guilds: DiscordSetupStatus["guilds"] }>();

function tokenKey(token: string): string {
  // Never keep the token itself as a key: a short non-reversible fingerprint.
  let h = 0;
  for (let i = 0; i < token.length; i++) h = (Math.imul(31, h) + token.charCodeAt(i)) | 0;
  return `${token.length}:${(h >>> 0).toString(36)}`;
}

export function _resetDiscordGuildCacheForTest(): void {
  guildCache.clear();
}

const TOKEN_SHAPE = /^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/;

const PORTAL = "Discord Developer Portal › your application › Bot";

export function unauthorizedProblem(): DiscordSetupProblem {
  return {
    code: "unauthorized",
    severity: "error",
    message:
      "Discord rejected this token (401 Unauthorized). It is mistyped, was reset, or belongs to another app.",
    fix: `${PORTAL} › Reset Token, copy the new token and paste it here.`,
  };
}

async function call(
  path: string,
  token: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<{ status: number; json: unknown }> {
  const f = resolveFetch(fetcher);
  if (!f) throw new Error("fetch is not available");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await f(`${discordApiBase()}${path}`, {
      signal: controller.signal,
      headers: { Authorization: `Bot ${token}` },
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function httpProblem(status: number): DiscordSetupProblem {
  if (status === 401) return unauthorizedProblem();
  if (status === 403) {
    return {
      code: "forbidden",
      severity: "error",
      message: "Discord refused the request (403 Forbidden).",
      fix: "Re-invite the bot with View Channels, Send Messages and Read Message History.",
    };
  }
  if (status === 429) {
    return {
      code: "rate-limited",
      severity: "error",
      message: "Discord is rate-limiting this bot right now (429).",
      fix: "Wait a minute and press Test again.",
    };
  }
  return {
    code: "network",
    severity: "error",
    message: `Discord answered ${status}.`,
    fix: "Try again in a moment; if it keeps failing check discordstatus.com.",
  };
}

export async function discordSetupStatus(params: {
  token: string | null | undefined;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}): Promise<DiscordSetupStatus> {
  const started = Date.now();
  const fetcher = params.fetcher ?? fetch;
  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 8000, 1000), 20_000);
  const out: DiscordSetupStatus = {
    ok: false,
    status: null,
    bot: null,
    applicationId: null,
    intents: null,
    guilds: [],
    guildsKnown: false,
    problems: [],
    elapsedMs: 0,
  };
  const done = () => ({ ...out, elapsedMs: Date.now() - started });
  const token = normalizeDiscordToken(params.token ?? undefined);
  if (!token) {
    out.problems.push({
      code: "missing-token",
      severity: "error",
      message: "No bot token yet.",
      fix: `${PORTAL} › Reset Token, then paste it here.`,
    });
    return done();
  }
  if (!TOKEN_SHAPE.test(token)) {
    out.problems.push({
      code: "bad-token-shape",
      severity: "error",
      message: "That doesn't look like a Discord bot token (three parts separated by dots).",
      fix: `Copy it again from ${PORTAL} › Reset Token. The Client Secret and the Public Key are different values.`,
    });
    return done();
  }
  try {
    const me = await call("/users/@me", token, fetcher, timeoutMs);
    out.status = me.status;
    if (me.status !== 200) {
      out.problems.push(httpProblem(me.status));
      return done();
    }
    const u = (me.json ?? {}) as { id?: string; username?: string; global_name?: string };
    out.bot = { id: String(u.id ?? ""), name: String(u.global_name ?? u.username ?? "bot") };
    const listGuilds = async () => {
      let r = await call("/users/@me/guilds", token, fetcher, timeoutMs).catch(() => null);
      if (r?.status === 429) {
        const wait = Number((r.json as { retry_after?: number } | null)?.retry_after ?? 1);
        if (Number.isFinite(wait) && wait <= 2.5) {
          await new Promise((res) => setTimeout(res, Math.max(50, wait * 1000)));
          r = await call("/users/@me/guilds", token, fetcher, timeoutMs).catch(() => null);
        }
      }
      return r;
    };
    const [app, guilds] = await Promise.all([
      call("/oauth2/applications/@me", token, fetcher, timeoutMs).catch(() => null),
      listGuilds(),
    ]);
    if (app?.status === 200) {
      const a = (app.json ?? {}) as { id?: string; flags?: number };
      out.applicationId = a.id ? String(a.id) : null;
      if (typeof a.flags === "number")
        out.intents = resolveDiscordPrivilegedIntentsFromFlags(a.flags);
    }
    const key = tokenKey(token);
    if (guilds?.status === 200 && Array.isArray(guilds.json)) {
      out.guilds = (guilds.json as Array<{ id?: string; name?: string; icon?: string | null }>)
        .filter((g) => g && g.id)
        .map((g) => ({ id: String(g.id), name: String(g.name ?? g.id), icon: g.icon ?? null }));
      out.guildsKnown = true;
      guildCache.set(key, { at: Date.now(), guilds: out.guilds });
    } else {
      const cached = guildCache.get(key);
      if (cached && Date.now() - cached.at < GUILD_CACHE_MS) {
        out.guilds = cached.guilds;
        out.guildsKnown = true;
      }
    }
    if (out.intents?.messageContent === "disabled") {
      out.problems.push({
        code: "message-content-off",
        severity: "warn",
        message: "Message Content intent is off: the bot only sees messages that @mention it.",
        fix: `${PORTAL} › Privileged Gateway Intents › Message Content Intent → on, then Save Changes.`,
      });
    }
    if (out.intents?.guildMembers === "disabled") {
      out.problems.push({
        code: "members-intent-off",
        severity: "warn",
        message: "Server Members intent is off: join events, roles and member lookups won't work.",
        fix: `${PORTAL} › Privileged Gateway Intents › Server Members Intent → on, then Save Changes.`,
      });
    }
    if (guilds?.status === 200 && out.guilds.length === 0) {
      out.problems.push({
        code: "no-guilds",
        severity: "warn",
        message: "The bot isn't in any server yet.",
        fix: "Open the invite link below and pick your server.",
      });
    }
    out.ok = true;
    return done();
  } catch (err) {
    out.problems.push({
      code: "network",
      severity: "error",
      message: `Couldn't reach Discord: ${String((err as Error)?.name === "AbortError" ? "timed out" : ((err as Error)?.message ?? err)).slice(0, 160)}`,
      fix: "Check this computer's internet connection and try again.",
    });
    return done();
  }
}

const CHANNEL_TYPES: Record<number, DiscordChannelSummary["type"]> = {
  0: "text",
  5: "announcement",
  15: "forum",
};

export async function discordGuildChannels(params: {
  token: string | null | undefined;
  guildId: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: boolean; channels: DiscordChannelSummary[]; problem?: DiscordSetupProblem }> {
  const token = normalizeDiscordToken(params.token ?? undefined);
  if (!token) {
    return {
      ok: false,
      channels: [],
      problem: { code: "missing-token", severity: "error", message: "No bot token yet." },
    };
  }
  if (!/^\d{5,25}$/.test(params.guildId)) {
    return {
      ok: false,
      channels: [],
      problem: { code: "network", severity: "error", message: "That isn't a Discord server id." },
    };
  }
  try {
    const r = await call(
      `/guilds/${params.guildId}/channels`,
      token,
      params.fetcher ?? fetch,
      Math.min(Math.max(params.timeoutMs ?? 8000, 1000), 20_000),
    );
    if (r.status !== 200 || !Array.isArray(r.json)) {
      return { ok: false, channels: [], problem: httpProblem(r.status) };
    }
    const all = r.json as Array<{
      id?: string;
      name?: string;
      type?: number;
      parent_id?: string | null;
      position?: number;
    }>;
    const cats = new Map(
      all.filter((c) => c.type === 4).map((c) => [String(c.id), String(c.name ?? "")]),
    );
    const channels = all
      .filter((c) => c.id && typeof c.type === "number" && CHANNEL_TYPES[c.type])
      .map((c) => ({
        id: String(c.id),
        name: String(c.name ?? c.id),
        type: CHANNEL_TYPES[c.type as number]!,
        parent: c.parent_id ? (cats.get(String(c.parent_id)) ?? null) : null,
        position: typeof c.position === "number" ? c.position : 0,
      }))
      .sort((a, b) => (a.parent ?? "").localeCompare(b.parent ?? "") || a.position - b.position);
    return { ok: true, channels };
  } catch (err) {
    return {
      ok: false,
      channels: [],
      problem: {
        code: "network",
        severity: "error",
        message: `Couldn't reach Discord: ${String((err as Error)?.message ?? err).slice(0, 160)}`,
      },
    };
  }
}
