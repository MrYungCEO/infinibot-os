/**
 * "Check my setup": one click, a green / red checklist, and a fix for every red
 * item (a Developer Portal page, the right invite link, a channel's settings, a
 * wizard step, or a one-click "create it" button).
 *
 *   bot       token valid · Server Members + Message Content intents · Public Bot ·
 *             Discord connection on in InfiniBot
 *   server    server picked · bot in it · server-level permissions for the chosen
 *             features · bot role position
 *   channels  every mapped channel exists and the bot can do what that channel needs
 *             (effective permissions: roles + overwrites) · what each feature needs is mapped
 *   roles     every mapped role exists, isn't bot-managed and sits below the bot's role
 *
 * Read-only: only GET calls reach Discord. Tokens never appear in the result.
 */

import { offersOf, roleKeyOf } from "./routing.js";
import {
  CHANNEL_PURPOSES,
  FEATURE_META,
  FEATURES,
  ROLE_PURPOSES,
  type ChannelPurpose,
  type RolePurpose,
  type SetupCheckItem,
  type SetupCheckResult,
  type Settings,
} from "./contract.js";
import type { DiscordPort } from "./engine.js";
import {
  channelPermissionNeeds,
  effectiveChannelPermissions,
  featuresOf,
  featureMappingIssues,
  invitePermissions,
  neededRoles,
  P,
  permissionNames,
  resolveChannelNeed,
  testChannelId,
} from "./features.js";
import { inviteUrl, looksLikeBotToken, redactToken } from "./setup.js";

export type CheckDeps = {
  settings: Settings;
  token: string | null;
  account: { tokenConfigured: boolean; discordPluginEnabled: boolean; guildMembersIntent: boolean };
  rest: Pick<DiscordPort, "getCurrentUser" | "getCurrentApplication" | "listBotGuilds" | "listChannels" | "listRoles" | "getMember">;
  intentsFromFlags: (flags: number) => { guildMembers: string; messageContent: string; presence: string };
  /** Engine saw a Discord event recently (null = never). */
  lastEventAt?: number | null;
  now?: number;
};

const portal = (appId?: string | null, page: "bot" | "oauth2" | "" = "bot") =>
  appId ? `https://discord.com/developers/applications/${appId}${page ? `/${page}` : ""}` : "https://discord.com/developers/applications";
const channelLink = (guildId: string, channelId: string) => `https://discord.com/channels/${guildId}/${channelId}`;
const purposeLabel = (p: string) => CHANNEL_PURPOSES.find((x) => x.id === p)?.label ?? p;

export async function checkSetup(deps: CheckDeps): Promise<SetupCheckResult> {
  const s = deps.settings;
  const items: SetupCheckItem[] = [];
  const add = (i: SetupCheckItem) => items.push(i);
  const features = featuresOf(s);
  const token = deps.token;
  const done = (): SetupCheckResult => ({ ok: items.every((i) => i.state !== "fail"), at: deps.now ?? Date.now(), items });
  const safe = (err: unknown) => redactToken(err instanceof Error ? err.message : String(err), token).slice(0, 180);

  // ── bot ──
  if (!token || !looksLikeBotToken(token)) {
    add({ group: "bot", id: "token", label: "Bot token saved", state: "fail", detail: token ? "The saved token doesn't look like a bot token" : "No bot token yet", fix: { label: "Paste your bot token", step: 2 } });
    return done();
  }
  let me: Awaited<ReturnType<DiscordPort["getCurrentUser"]>>;
  try {
    me = await deps.rest.getCurrentUser(token);
  } catch (err) {
    const msg = safe(err);
    const rejected = /\b401\b/.test(msg);
    add({
      group: "bot",
      id: "token",
      label: "Discord accepts the bot token",
      state: "fail",
      detail: rejected ? "Discord rejected the token (it was reset or revoked)" : `Couldn't reach Discord: ${msg}`,
      fix: rejected ? { label: "Reset the token in the Developer Portal, then paste it again", href: portal(null, ""), step: 2 } : { label: "Try again in a minute" },
    });
    return done();
  }
  add({ group: "bot", id: "token", label: "Discord accepts the bot token", state: "ok", detail: `Signed in as ${me.username}` });

  let app: Awaited<ReturnType<DiscordPort["getCurrentApplication"]>> | null = null;
  try {
    app = await deps.rest.getCurrentApplication(token);
  } catch (err) {
    add({ group: "bot", id: "application", label: "Bot application readable", state: "fail", detail: safe(err), fix: { label: "Open the Developer Portal", href: portal() } });
  }
  if (app) {
    const intents = deps.intentsFromFlags(app.flags);
    const on = (v: string) => v === "enabled" || v === "limited";
    add({
      group: "bot",
      id: "intent-members",
      label: "Server Members intent",
      state: on(intents.guildMembers) ? "ok" : "fail",
      detail: on(intents.guildMembers) ? "On" : "Off: the bot can't see people joining",
      ...(on(intents.guildMembers) ? {} : { fix: { label: "Bot page → Privileged Gateway Intents → Server Members → Save", href: portal(app.id) } }),
    });
    add({
      group: "bot",
      id: "intent-content",
      label: "Message Content intent",
      state: on(intents.messageContent) ? "ok" : "fail",
      detail: on(intents.messageContent) ? "On" : "Off: the bot can't read messages to catch scams",
      ...(on(intents.messageContent) ? {} : { fix: { label: "Bot page → Privileged Gateway Intents → Message Content → Save", href: portal(app.id) } }),
    });
    add({
      group: "bot",
      id: "public-bot",
      label: "Only you can add the bot",
      state: app.botPublic ? "warn" : "ok",
      detail: app.botPublic ? "Public Bot is on: anyone with the link could add it to their server" : "Public Bot is off",
      ...(app.botPublic ? { fix: { label: "Bot page → turn Public Bot off → Save", href: portal(app.id) } } : {}),
    });
  }
  add({
    group: "bot",
    id: "discord-connection",
    label: "Discord connection is on in InfiniBot",
    state: deps.account.discordPluginEnabled ? "ok" : "fail",
    detail: deps.account.discordPluginEnabled ? "InfiniBot receives your server's events" : "The Discord connection is off, so no joins or messages reach the Community Manager",
    ...(deps.account.discordPluginEnabled ? {} : { fix: { label: "Turn on the Discord connection (InfiniBot restarts once)", action: "enable-discord" as const } }),
  });
  if (s.mode !== "setup" && deps.account.discordPluginEnabled) {
    const last = deps.lastEventAt ?? null;
    add({
      group: "bot",
      id: "events",
      label: "Events arriving",
      state: last ? "ok" : "warn",
      detail: last ? `Last event ${Math.round(((deps.now ?? Date.now()) - last) / 60_000)} min ago` : "Nothing received yet since InfiniBot started (normal on a quiet server)",
    });
  }

  // ── server ──
  if (!s.guildId) {
    add({ group: "server", id: "guild", label: "Server picked", state: "fail", detail: "No server picked yet", fix: { label: "Invite the bot and pick your server", step: 3 } });
    return done();
  }
  const runPerms = invitePermissions(features, { setup: false });
  const invite = app ? inviteUrl(app.id, invitePermissions(features)) : undefined;
  let guilds: Awaited<ReturnType<DiscordPort["listBotGuilds"]>> = [];
  try {
    guilds = await deps.rest.listBotGuilds(token);
  } catch (err) {
    add({ group: "server", id: "guild", label: "Bot is in your server", state: "fail", detail: safe(err) });
    return done();
  }
  const g = guilds.find((x) => x.id === s.guildId);
  if (!g) {
    add({
      group: "server",
      id: "guild",
      label: "Bot is in your server",
      state: "fail",
      detail: `The bot isn't in ${s.guildName ?? "the picked server"} (it was removed, or never invited)`,
      fix: invite ? { label: "Invite the bot again", href: invite, action: "reinvite" } : { label: "Invite the bot", step: 3 },
    });
    return done();
  }
  add({ group: "server", id: "guild", label: "Bot is in your server", state: "ok", detail: g.name });
  const have = (() => {
    try {
      return BigInt(g.permissions || "0");
    } catch {
      return 0n;
    }
  })();
  const admin = (have & P.administrator) === P.administrator;
  const missingServer = admin ? [] : permissionNames(BigInt(runPerms) & ~have);
  add({
    group: "server",
    id: "server-perms",
    label: "Server permissions for your features",
    state: missingServer.length ? "fail" : admin ? "warn" : "ok",
    detail: missingServer.length
      ? `Missing: ${missingServer.join(", ")}`
      : admin
        ? "Administrator: works, but giving only what's needed is safer"
        : "Everything the chosen features need",
    ...(missingServer.length && invite ? { fix: { label: "Re-run the invite link (it adds the missing permissions)", href: invite, action: "reinvite" as const } } : {}),
  });

  const o = { botToken: token, guildId: s.guildId };
  let channels: Awaited<ReturnType<DiscordPort["listChannels"]>> = [];
  let roles: Awaited<ReturnType<DiscordPort["listRoles"]>> = [];
  let botMember: Awaited<ReturnType<DiscordPort["getMember"]>> = null;
  try {
    [channels, roles, botMember] = await Promise.all([
      deps.rest.listChannels(o),
      deps.rest.listRoles(o),
      deps.rest.getMember(o, me.id).catch(() => null),
    ]);
  } catch (err) {
    add({ group: "server", id: "discovery", label: "Read channels and roles", state: "fail", detail: safe(err) });
    return done();
  }
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const botRoleIds = botMember?.roles ?? [];
  const botTop = Math.max(0, ...botRoleIds.map((id) => roleById.get(id)?.position ?? 0));

  // ── channels ──
  const chById = new Map(channels.map((c) => [String(c.id), c]));
  const mapped = Object.entries(s.channelMap).filter((e): e is [ChannelPurpose, string] => typeof e[1] === "string");
  for (const [purpose, id] of mapped) {
    const ch = chById.get(id);
    if (!ch) {
      add({ group: "channels", id: `channel:${purpose}`, label: `#${purposeLabel(purpose)}`, state: "fail", detail: "The mapped channel no longer exists", fix: { label: "Pick another channel or create one", step: 5, action: "create-channel", purpose } });
      continue;
    }
    const perms = effectiveChannelPermissions({
      guildId: s.guildId,
      botUserId: me.id,
      botRoleIds,
      roles: roles.map((r) => ({ id: r.id, permissions: r.permissions })),
      overwrites: (ch as { overwrites?: Array<{ id: string; type: number; allow: string; deny: string }> }).overwrites ?? [],
    });
    const need = channelPermissionNeeds(purpose);
    const missing = permissionNames(need & ~perms);
    add({
      group: "channels",
      id: `channel:${purpose}`,
      label: `${purposeLabel(purpose)} → #${ch.name}`,
      state: missing.length ? "fail" : "ok",
      detail: missing.length ? `The bot can't: ${missing.join(", ")}` : "Reachable",
      ...(missing.length
        ? { fix: { label: `Open #${ch.name} → Edit Channel → Permissions → add the bot and allow ${missing.join(", ")}`, href: channelLink(s.guildId, id) } }
        : {}),
    });
  }
  for (const id of s.compliance.tradingChannelIds) {
    if (!chById.has(id)) {
      add({ group: "channels", id: `trading:${id}`, label: "Trading channel", state: "warn", detail: "A tagged trading channel no longer exists", fix: { label: "Re-tag trading channels", step: 5 } });
    }
  }
  for (const f of FEATURES) {
    if (!features[f].on) continue;
    const issues = featureMappingIssues(s, f);
    for (const need of FEATURE_META[f].channels) {
      if (resolveChannelNeed(s, need)) continue;
      const first = Array.isArray(need) ? need[0]! : need;
      add({
        group: "features",
        id: `need:${f}:${first}`,
        label: `${FEATURE_META[f].label} needs a ${purposeLabel(first)} channel`,
        state: "fail",
        detail: "Not mapped yet",
        fix: { label: `Create #${first} for me`, action: "create-channel", purpose: first, step: 5 },
      });
    }
    if (f === "disclaimer" && issues.some((i) => /trading/.test(i))) {
      add({ group: "features", id: "need:disclaimer:trading", label: "Risk disclaimer needs a trading channel", state: "fail", detail: "No channel tagged as trading", fix: { label: "Tag trading channels", step: 5 } });
    }
  }
  if (!testChannelId(s)) {
    add({ group: "features", id: "test-channel", label: "Somewhere safe for tests", state: "warn", detail: "No Bot test, Staff or Mod log channel: \"Send a test\" has nowhere to post", fix: { label: "Create a private #bot-test", action: "create-channel", purpose: "test", step: 5 } });
  }

  // ── roles ──
  const needRoles = neededRoles(features);
  const interest = offersOf(s)
    .map(roleKeyOf)
    .filter((k) => s.roleMap[k as RolePurpose])
    .map((k) => ({ id: k as RolePurpose, label: `Interest: ${offersOf(s).find((o) => roleKeyOf(o) === k)?.label ?? k}`, required: false }));
  for (const r of [...ROLE_PURPOSES, ...interest]) {
    const id = s.roleMap[r.id];
    if (!id) {
      if (needRoles.has(r.id)) {
        add({ group: "roles", id: `role:${r.id}`, label: `${r.label} role`, state: "fail", detail: "Needed by a feature you turned on, not mapped yet", fix: { label: `Create the ${r.label} role for me`, action: "create-role", purpose: r.id, step: 5 } });
      }
      continue;
    }
    const role = roleById.get(id);
    if (!role) {
      add({ group: "roles", id: `role:${r.id}`, label: `${r.label} role`, state: "fail", detail: "The mapped role no longer exists", fix: { label: "Pick another role or create one", action: "create-role", purpose: r.id, step: 5 } });
      continue;
    }
    if (role.managed) {
      add({ group: "roles", id: `role:${r.id}`, label: `${r.label} → @${role.name}`, state: "fail", detail: "Another bot or integration owns this role; nobody can assign it", fix: { label: "Pick a normal role", step: 5 } });
      continue;
    }
    const assigns = r.id === "unverified" || r.id === "verified" || r.id.startsWith("interest-");
    const above = botMember ? role.position >= botTop : true;
    add({
      group: "roles",
      id: `role:${r.id}`,
      label: `${r.label} → @${role.name}`,
      state: assigns && above ? "fail" : "ok",
      detail: assigns && above ? "Sits above the bot's role, so the bot can't give it out" : "Reachable",
      ...(assigns && above
        ? { fix: { label: `Server Settings → Roles → drag the bot's role above @${role.name}`, href: `https://discord.com/channels/${s.guildId}` } }
        : {}),
    });
  }
  return done();
}
