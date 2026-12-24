/**
 * Discord connect flow — pure model (component: ./discord-connect-flow.ts,
 * server: src/gateway/discord-setup.ts via channels.setup.discord.*).
 *
 *   portal → bot → token → invite → channels → done
 *
 * Every step is backed by a real check, not a promise: the token step only
 * moves on after Discord accepted the token, the invite step after the bot
 * shows up in a server, done after the gateway's Discord connection is up.
 */

export type DiscordStep = "portal" | "bot" | "token" | "invite" | "channels" | "done";

export const DISCORD_STEPS: ReadonlyArray<{ id: DiscordStep; title: string }> = [
  { id: "portal", title: "Open the Developer Portal" },
  { id: "bot", title: "Create the bot + intents" },
  { id: "token", title: "Paste & test the token" },
  { id: "invite", title: "Invite it to your server" },
  { id: "channels", title: "Pick channels" },
  { id: "done", title: "Connected" },
];

export const DISCORD_PORTAL_URL = "https://discord.com/developers/applications";

export type DiscordProblem = {
  code: string;
  severity: "error" | "warn";
  message: string;
  fix?: string;
};

/** channels.setup.discord.status response. */
export type DiscordFlowStatus = {
  ok: boolean;
  status: number | null;
  bot: { id: string; name: string } | null;
  applicationId: string | null;
  intents: { messageContent: string; guildMembers: string; presence: string } | null;
  guilds: Array<{ id: string; name: string; icon: string | null }>;
  /** false = Discord didn't answer the server list this time (rate limit). */
  guildsKnown?: boolean;
  problems: DiscordProblem[];
  elapsedMs: number;
  accountId?: string;
  tokenSource?: string;
  accounts?: string[];
  runtime?: {
    running: boolean;
    connected: boolean | null;
    lastError: string | null;
    lastStartAt?: number | null;
    lastInboundAt?: number | null;
  } | null;
  allowlist?: Record<string, string[]>;
  groupPolicy?: string | null;
};

export function stepIndex(step: DiscordStep): number {
  return DISCORD_STEPS.findIndex((s) => s.id === step);
}

/** Where to (re)start: a working saved token skips straight past the token step. Pure. */
export function startStep(saved: DiscordFlowStatus | null, remembered: DiscordStep | null): DiscordStep {
  if (remembered && stepIndex(remembered) >= 0) return remembered;
  if (saved?.ok && saved.tokenSource !== "none") {
    // Server list unknown (Discord rate limit): don't send them back to the invite.
    return saved.guilds.length || saved.guildsKnown === false ? "done" : "invite";
  }
  return "portal";
}

/** Steps that are verifiably finished (drawn with a check). Pure. */
export function completedSteps(saved: DiscordFlowStatus | null): Set<DiscordStep> {
  const out = new Set<DiscordStep>();
  if (!saved?.ok) return out;
  out.add("portal").add("bot").add("token");
  if (saved.guilds.length) out.add("invite");
  if (isOnline(saved)) out.add("done");
  return out;
}

/** A channel that just (re)started gets this long to fail its login before it counts as up. */
export const SETTLE_MS = 8000;

/**
 * The gateway's Discord connection is up for this account (live, not config):
 * running, no error, and either it says "connected" / has received a message,
 * or it has stayed up past the login window. Pure.
 */
export function isOnline(s: DiscordFlowStatus | null, now = Date.now()): boolean {
  const r = s?.runtime;
  if (!s?.ok || !r || !r.running || r.lastError || r.connected === false) return false;
  if (r.connected === true) return true;
  if (r.lastInboundAt && (!r.lastStartAt || r.lastInboundAt >= r.lastStartAt)) return true;
  return typeof r.lastStartAt === "number" ? now - r.lastStartAt >= SETTLE_MS : true;
}

/** Config path prefix for the account the flow edits ("" = top level). Pure. */
export function accountPrefix(s: Pick<DiscordFlowStatus, "accountId" | "accounts"> | null): string {
  const id = s?.accountId;
  return id && (s?.accounts ?? []).includes(id) && id !== "default" ? `accounts.${id}.` : "";
}

function nest(prefix: string, value: Record<string, unknown>): Record<string, unknown> {
  const parts = prefix.split(".").filter(Boolean);
  return parts.reduceRight<Record<string, unknown>>((acc, key) => ({ [key]: acc }), value);
}

/** Merge patch (channels.discord) that stores a new bot token. Pure. */
export function tokenPatch(prefix: string, token: string): Record<string, unknown> {
  return nest(prefix, { token: token.trim().replace(/^Bot\s+/i, "") });
}

/**
 * Merge patch for the server's reply channels. "allowlist" keeps exactly
 * `selected` (previously allowed channels that were unticked are removed with
 * null); "open" answers in every channel when @mentioned. Pure.
 */
export function allowlistPatch(
  prefix: string,
  guildId: string,
  policy: "allowlist" | "open",
  selected: readonly string[],
  previous: readonly string[] = [],
): Record<string, unknown> {
  const channels: Record<string, unknown> = {};
  for (const id of previous) if (!selected.includes(id)) channels[id] = null;
  for (const id of selected) channels[id] = { allow: true };
  const body: Record<string, unknown> = { groupPolicy: policy };
  if (Object.keys(channels).length) body.guilds = { [guildId]: { channels } };
  return nest(prefix, body);
}

/** Plain-English line for an intent state. Pure. */
export function intentLabel(v: string | undefined): string {
  if (v === "enabled") return "on";
  if (v === "limited") return "on (under 100 servers)";
  if (v === "disabled") return "OFF";
  return "unknown";
}

export function blockingProblem(s: DiscordFlowStatus | null): DiscordProblem | null {
  return s?.problems.find((p) => p.severity === "error") ?? null;
}

const KEY = (offerId: string) => `ib:discord-flow:${offerId}`;

export function rememberStep(offerId: string, step: DiscordStep): void {
  try {
    localStorage.setItem(KEY(offerId), JSON.stringify({ step, at: Date.now() }));
  } catch {
    /* storage blocked */
  }
}

export function recallStep(offerId: string): DiscordStep | null {
  try {
    const raw = localStorage.getItem(KEY(offerId));
    if (!raw) return null;
    const v = JSON.parse(raw) as { step?: DiscordStep };
    return v.step && stepIndex(v.step) >= 0 ? v.step : null;
  } catch {
    return null;
  }
}
