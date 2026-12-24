/**
 * Features: the standalone plugin's "choose → test → go live" model, plus the
 * migration of settings rows saved before it existed.
 *
 * Every engine module (contract LiveModule) is one feature with its own state:
 *   on    chosen by the user (off = the engine skips it)
 *   live  acts on Discord; otherwise it runs in test mode (logs what it would do)
 *   test  the last "Send a test" result; going live needs a passing one
 *
 * `Settings.mode` / `Settings.liveModules` are kept in sync for older callers
 * (CLI runbooks, the `community` tool): mode "live" ⇔ every feature that is on
 * is live; liveModules = the live features.
 *
 * Pure (no Node imports): the control UI imports it too.
 */

import {
  CHANNEL_PURPOSES,
  FEATURE_META,
  FEATURES,
  DEFAULT_ACCOUNT_ID,
  NO_OFFER,
  type ChannelPurpose,
  type Feature,
  type FeatureState,
  type FeatureTest,
  type GateKind,
  type OfferDef,
  type RolePurpose,
  type Settings,
} from "./contract.js";
import { gateOf } from "./routing.js";

/** Wizard layout version written by the standalone plugin (8 steps). */
export const SETUP_VERSION = 2;
export const WIZARD_STEP_COUNT = 8;

export function defaultFeatures(): Record<Feature, FeatureState> {
  const out = {} as Record<Feature, FeatureState>;
  for (const f of FEATURES) out[f] = { on: FEATURE_META[f].defaultOn, live: false, test: null };
  return out;
}

function cleanTest(raw: unknown): FeatureTest | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Partial<FeatureTest>;
  if (typeof t.ok !== "boolean" || typeof t.at !== "number") return null;
  return {
    ok: t.ok,
    at: t.at,
    detail: typeof t.detail === "string" ? t.detail : "",
    steps: Array.isArray(t.steps) ? t.steps.filter((x) => x && typeof x.label === "string").slice(0, 20) : [],
  };
}

/** Stored features → a complete, valid record (unknown keys dropped, missing ones filled). */
export function normalizeFeatures(raw: unknown, fallback = defaultFeatures()): Record<Feature, FeatureState> {
  const src = raw && typeof raw === "object" ? (raw as Record<string, Partial<FeatureState>>) : {};
  const out = {} as Record<Feature, FeatureState>;
  for (const f of FEATURES) {
    const v = src[f];
    const base = fallback[f];
    out[f] = v
      ? { on: v.on === true, live: v.on === true && v.live === true, test: cleanTest(v.test) }
      : { ...base };
  }
  return out;
}

/**
 * Features for a row saved before features existed. Behaviour is unchanged:
 * mode "live" kept every module acting, Shadow kept only `liveModules` acting.
 * Everything was on (the old engine always ran every module), except the 1:1
 * guide, which had its own off switch. Modules that were already acting count as
 * tested (they were proven live before per-feature tests existed).
 */
export function migrateLegacyFeatures(stored: Partial<Settings>, now = Date.now()): Record<Feature, FeatureState> {
  const out = {} as Record<Feature, FeatureState>;
  const mode = stored.mode ?? "setup";
  const liveList = Array.isArray(stored.liveModules) ? stored.liveModules : [];
  const guideMode = stored.guide?.mode ?? "off";
  for (const f of FEATURES) {
    const on = f === "guide" ? guideMode !== "off" : true;
    const live = on && mode !== "setup" && (mode === "live" || liveList.includes(f));
    out[f] = {
      on,
      live,
      test: live
        ? { ok: true, at: now, detail: "Already live before per-feature tests (migrated)", steps: [] }
        : null,
    };
  }
  return out;
}

/** Old 10-step wizard position → the 8-step standalone wizard. */
export function migrateSetupStep(oldStep: number, mode: Settings["mode"]): number {
  if (mode !== "setup") return WIZARD_STEP_COUNT;
  const map: Record<number, number> = { 1: 1, 2: 3, 3: 3, 4: 4, 5: 6, 6: 6, 7: 6, 8: 6, 9: 7, 10: 8 };
  return map[Math.max(1, Math.min(10, Math.round(oldStep || 1)))] ?? 1;
}

const humanize = (id: string) => {
  const t = id.replace(/[-_]+/g, " ").trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : id;
};

/**
 * Offers for a row saved before offers were user-defined. Derived only from the row's own
 * data: the offer ids its intake answers use, its per-offer links, its "offer-<id>" channel
 * mappings and the interest roles its answers grant. Offers only reachable from gate
 * questions become gated by every gate the questionnaire asks. Labels are the ids, humanized;
 * the owner renames them on the Customize page.
 */
export function deriveLegacyOffers(stored: Partial<Settings>): { offers: OfferDef[]; routing: { defaultPrimary: string; defaultSecondary: string | null } } | null {
  const questions = Array.isArray(stored.questions) ? stored.questions : [];
  const order: string[] = [];
  const add = (id: unknown) => {
    if (typeof id === "string" && id.trim() && id !== NO_OFFER && !order.includes(id)) order.push(id);
  };
  const onPlain = new Set<string>();
  const roleOf = new Map<string, string>();
  const gatesAsked = new Set<GateKind>();
  for (const q of questions) {
    const gate = q && Array.isArray(q.options) ? gateOf(q) : null;
    if (gate) gatesAsked.add(gate);
    for (const o of q?.options ?? []) {
      add(o.offer);
      if (o.offer && o.offer !== NO_OFFER) {
        if (!gate) onPlain.add(o.offer);
        if (o.role && !roleOf.has(o.offer)) roleOf.set(o.offer, o.role);
      }
    }
  }
  for (const id of Object.keys(stored.offerLinks ?? {})) add(id);
  const chan = (stored.channelMap ?? {}) as Record<string, string>;
  for (const k of Object.keys(chan)) if (k.startsWith("offer-")) add(k.slice(6));
  if (!order.length) return null;
  const offers: OfferDef[] = order.map((id) => {
    const gated = !onPlain.has(id) && gatesAsked.size > 0 && questions.some((q) => gateOf(q) && q.options.some((o) => o.offer === id));
    return {
      id,
      label: humanize(id),
      step: `${humanize(id)}: {where}`,
      channelId: chan[`offer-${id}`] ?? null,
      link: stored.offerLinks?.[id] ?? null,
      roleKey: roleOf.get(id) ?? null,
      gates: gated ? ([...gatesAsked] as GateKind[]) : [],
      fallback: null,
      secondary: null,
      keywords: [],
      checklist: [],
    };
  });
  const open = offers.filter((o) => !o.gates.length);
  const primary = (open[0] ?? offers[0]!).id;
  const secondary = (open.find((o) => o.id !== primary) ?? null)?.id ?? null;
  return { offers, routing: { defaultPrimary: primary, defaultSecondary: secondary } };
}

/**
 * Upgrade a stored settings row in memory. Rows without `setupVersion` were saved by the
 * pre-standalone plugin: their account id, channel / role ids, questions and welcome DM are
 * kept as-is — they become that install's saved config. Rows without `offers` get offers
 * derived from their own answers (deriveLegacyOffers).
 */
export function migrateStoredSettings(stored: Partial<Settings>, now = Date.now()): Partial<Settings> {
  const legacy = Object.keys(stored).length > 0;
  if (!legacy) return stored;
  let out = stored;
  if (!Array.isArray(stored.offers)) {
    const derived = deriveLegacyOffers(stored);
    if (derived) {
      // Interest roles mapped under the old "interest-<x>" keys keep working (roleKey points at them),
      // and the old "offer-<x>" channel keys are folded into the offers.
      const channelMap = Object.fromEntries(Object.entries(stored.channelMap ?? {}).filter(([k]) => !k.startsWith("offer-")));
      out = { ...out, offers: derived.offers, routing: stored.routing ?? derived.routing, channelMap, template: out.template ?? "custom" };
      // Before this version the financial-claims filter always ran.
      if (stored.moderation && stored.moderation.financialClaims === undefined) out = { ...out, moderation: { ...stored.moderation, financialClaims: true } };
    }
  }
  if (stored.setupVersion && stored.setupVersion >= SETUP_VERSION) return out;
  const mode = stored.mode ?? "setup";
  return {
    ...out,
    accountId: stored.accountId || DEFAULT_ACCOUNT_ID,
    features: stored.features ? normalizeFeatures(stored.features) : migrateLegacyFeatures(stored, now),
    setupStep: migrateSetupStep(stored.setupStep ?? 1, mode),
    greetingIntro: stored.greetingIntro ?? "",
    greetingLinks: stored.greetingLinks ?? [],
    setupVersion: SETUP_VERSION,
  };
}

export const featuresOf = (s: Pick<Settings, "features">): Record<Feature, FeatureState> =>
  s.features ? normalizeFeatures(s.features) : defaultFeatures();

/** mode + liveModules derived from features (keeps older readers right). */
export function derivedMode(s: Pick<Settings, "mode" | "features">): { mode: Settings["mode"]; liveModules: Feature[] } {
  const f = featuresOf(s);
  const live = FEATURES.filter((x) => f[x].on && f[x].live);
  if (s.mode === "setup") return { mode: "setup", liveModules: [] };
  const on = FEATURES.filter((x) => f[x].on);
  return { mode: on.length > 0 && live.length === on.length ? "live" : "shadow", liveModules: live };
}

export type ActWhy = "live" | "shadow" | "paused" | "setup" | "off";

/**
 * Whether a module acts on Discord right now. Order: pause beats everything, setup runs
 * nothing, an off feature is skipped, a live feature acts, anything else is test mode.
 * Calls without a module (rare plumbing) follow the global mode.
 */
export function featureActState(s: Settings, module?: Feature): { act: boolean; why: ActWhy } {
  if (s.paused) return { act: false, why: "paused" };
  if (s.mode === "setup") return { act: false, why: "setup" };
  if (!module) return s.mode === "live" ? { act: true, why: "live" } : { act: false, why: s.mode };
  const f = featuresOf(s)[module];
  if (!f.on) return { act: false, why: "off" };
  if (f.live) return { act: true, why: "live" };
  // Test mode = the old "shadow": log what it would do, touch nothing.
  return { act: false, why: "shadow" };
}

/** The mapped id for a channel requirement (any-of groups resolve to the first mapped). */
export function resolveChannelNeed(s: Pick<Settings, "channelMap">, need: ChannelPurpose | ChannelPurpose[]): string | null {
  const list = Array.isArray(need) ? need : [need];
  for (const p of list) if (s.channelMap[p]) return s.channelMap[p] ?? null;
  return null;
}

const purposeLabel = (p: ChannelPurpose) => CHANNEL_PURPOSES.find((x) => x.id === p)?.label ?? p;

/** What still has to be mapped before `feature` can run. */
export function featureMappingIssues(s: Pick<Settings, "channelMap" | "roleMap" | "compliance">, feature: Feature): string[] {
  const meta = FEATURE_META[feature];
  const out: string[] = [];
  for (const need of meta.channels) {
    if (!resolveChannelNeed(s, need)) {
      const list = Array.isArray(need) ? need : [need];
      out.push(`Pick a channel for "${list.map(purposeLabel).join(" or ")}".`);
    }
  }
  for (const r of meta.roles as RolePurpose[]) if (!s.roleMap[r]) out.push(`Pick a role for "${r}".`);
  if (feature === "disclaimer" && !s.compliance.tradingChannelIds.length) out.push("Tag at least one trading channel.");
  return out;
}

/** Channel purposes a set of features needs (for the mapping step: "needed" badges). */
export function neededPurposes(features: Record<Feature, FeatureState>): Set<ChannelPurpose> {
  const out = new Set<ChannelPurpose>();
  for (const f of FEATURES) {
    if (!features[f].on) continue;
    for (const need of FEATURE_META[f].channels) out.add(Array.isArray(need) ? need[0]! : need);
  }
  return out;
}

/** Needed purposes still unmapped (an any-of group counts as met when any member is mapped). */
export function unmetPurposes(features: Record<Feature, FeatureState>, channelMap: Settings["channelMap"]): Set<ChannelPurpose> {
  const out = new Set<ChannelPurpose>();
  for (const f of FEATURES) {
    if (!features[f].on) continue;
    for (const need of FEATURE_META[f].channels) if (!resolveChannelNeed({ channelMap }, need)) out.add(Array.isArray(need) ? need[0]! : need);
  }
  return out;
}

export function neededRoles(features: Record<Feature, FeatureState>): Set<RolePurpose> {
  const out = new Set<RolePurpose>();
  for (const f of FEATURES) if (features[f].on) for (const r of FEATURE_META[f].roles) out.add(r);
  return out;
}

/** Where "Send a test" posts: Bot test → Staff → Mod log. */
export function testChannelId(s: Pick<Settings, "channelMap">): string | null {
  return s.channelMap.test ?? s.channelMap.staff ?? s.channelMap["mod-log"] ?? null;
}

/** Why a feature can't go live yet (empty = it can). */
export function goLiveBlockers(s: Settings, feature: Feature): string[] {
  const f = featuresOf(s)[feature];
  const out: string[] = [];
  if (s.mode === "setup") out.push("Finish the setup wizard first.");
  if (!f.on) out.push("Turn the feature on first.");
  out.push(...featureMappingIssues(s, feature));
  if (!f.test?.ok) out.push("Send a test and check it worked first.");
  return out;
}

// ── Discord permissions per feature (invite link + checks) ────────────────

export const P = {
  kick: 1n << 1n,
  ban: 1n << 2n,
  administrator: 1n << 3n,
  manageChannels: 1n << 4n,
  addReactions: 1n << 6n,
  view: 1n << 10n,
  send: 1n << 11n,
  manageMessages: 1n << 13n,
  embed: 1n << 14n,
  attach: 1n << 15n,
  history: 1n << 16n,
  mentionEveryone: 1n << 17n,
  manageRoles: 1n << 28n,
  manageThreads: 1n << 34n,
  createPrivateThreads: 1n << 36n,
  sendInThreads: 1n << 38n,
  moderate: 1n << 40n,
} as const;

const BASE = P.view | P.send | P.embed | P.history;
const THREADS = P.createPrivateThreads | P.sendInThreads | P.manageThreads;

export const FEATURE_PERMISSIONS: Record<Feature, bigint> = {
  greeting: BASE,
  onboarding: BASE | P.manageRoles | THREADS,
  moderation: BASE | P.manageMessages | P.moderate | P.kick | P.ban,
  disclaimer: BASE,
  tickets: BASE | THREADS,
  campaigns: BASE | P.mentionEveryone,
  guide: BASE | P.manageRoles | THREADS,
  autoreplies: BASE,
};

/** Only while setting up: create missing channels / roles from the wizard. */
export const SETUP_EXTRA_PERMISSIONS = P.manageChannels | P.manageRoles;

/** Permission integer for the invite link: what the chosen features need (+ setup extras). */
export function invitePermissions(features: Record<Feature, FeatureState>, opts: { setup?: boolean } = {}): string {
  let bits = BASE;
  for (const f of FEATURES) if (features[f].on) bits |= FEATURE_PERMISSIONS[f];
  if (opts.setup !== false) bits |= SETUP_EXTRA_PERMISSIONS;
  return bits.toString();
}

/** What the bot needs inside one mapped channel (null = only has to see it). */
export function channelPermissionNeeds(purpose: ChannelPurpose): bigint {
  switch (purpose) {
    case "support":
    case "onboarding-desk":
    case "guide":
      return P.view | P.send | THREADS;
    case "start-here":
    case "welcome":
    case "announcements":
    case "mod-log":
    case "test":
      return P.view | P.send | P.embed;
    case "staff":
    case "help":
      return P.view | P.send;
    default:
      return P.view;
  }
}

export const PERMISSION_LABELS: Array<[bigint, string]> = [
  [P.view, "View Channel"],
  [P.send, "Send Messages"],
  [P.embed, "Embed Links"],
  [P.history, "Read Message History"],
  [P.manageMessages, "Manage Messages"],
  [P.mentionEveryone, "Mention Everyone"],
  [P.manageRoles, "Manage Roles"],
  [P.manageChannels, "Manage Channels"],
  [P.manageThreads, "Manage Threads"],
  [P.createPrivateThreads, "Create Private Threads"],
  [P.sendInThreads, "Send Messages in Threads"],
  [P.moderate, "Timeout Members"],
  [P.kick, "Kick Members"],
  [P.ban, "Ban Members"],
];

export function permissionNames(bits: bigint): string[] {
  return PERMISSION_LABELS.filter(([b]) => (bits & b) === b).map(([, n]) => n);
}

/**
 * The bot's effective permissions in a channel (Discord's documented order):
 * @everyone role | bot roles → Administrator short-circuit → @everyone overwrite →
 * role overwrites (deny then allow, combined) → member overwrite.
 */
export function effectiveChannelPermissions(input: {
  guildId: string;
  botUserId: string;
  botRoleIds: string[];
  roles: Array<{ id: string; permissions: string }>;
  overwrites: Array<{ id: string; type: number; allow: string; deny: string }>;
}): bigint {
  const big = (v: string | undefined) => {
    try {
      return BigInt(v ?? "0");
    } catch {
      return 0n;
    }
  };
  const roleById = new Map(input.roles.map((r) => [r.id, big(r.permissions)]));
  let perms = roleById.get(input.guildId) ?? 0n;
  for (const id of input.botRoleIds) perms |= roleById.get(id) ?? 0n;
  if ((perms & P.administrator) === P.administrator) return ~0n & ((1n << 52n) - 1n);
  const everyone = input.overwrites.find((o) => o.type === 0 && o.id === input.guildId);
  if (everyone) perms = (perms & ~big(everyone.deny)) | big(everyone.allow);
  let allow = 0n;
  let deny = 0n;
  for (const o of input.overwrites) {
    if (o.type === 0 && o.id !== input.guildId && input.botRoleIds.includes(o.id)) {
      allow |= big(o.allow);
      deny |= big(o.deny);
    }
  }
  perms = (perms & ~deny) | allow;
  const member = input.overwrites.find((o) => o.type === 1 && o.id === input.botUserId);
  if (member) perms = (perms & ~big(member.deny)) | big(member.allow);
  return perms;
}

// ── Auto-detect (channel + role names → purposes) ─────────────────────────

const CHANNEL_PATTERNS: Array<[ChannelPurpose, RegExp]> = [
  ["test", /(bot[-_ ]?test|bot[-_ ]?sandbox|^test(ing)?$|sandbox)/i],
  ["mod-log", /(mod[-_ ]?logs?|audit|^logs?$|mod[-_ ]?actions)/i],
  ["onboarding-desk", /(onboard(ing)?[-_ ]?desk|onboarders?|lead[-_ ]?desk|^leads?$)/i],
  ["start-here", /(start[-_ ]?here|^rules|verify|read[-_ ]?me|get[-_ ]?started)/i],
  ["welcome", /welcome/i],
  ["announcements", /(announce|news|updates)/i],
  ["support", /(support|tickets?|open[-_ ]?a[-_ ]?ticket)/i],
  ["faq", /faq/i],
  ["help", /help/i],
  ["introductions", /intro/i],
  ["lives", /(lives?$|events?|stage)/i],
  ["guide", /guide/i],
  ["staff", /(staff|team[-_ ]?chat|admins?$|mod[-_ ]?chat|moderators?$)/i],
];

const ROLE_PATTERNS: Array<[RolePurpose, RegExp]> = [
  ["unverified", /(unverified|not[-_ ]?verified|guest|newcomer|new member)/i],
  ["verified", /^(verified|members?|community)$/i],
  ["onboarder", /onboard/i],
  ["moderator", /^(mods?|moderators?)$/i],
  ["staff", /(staff|admins?$|team$)/i],
  ["tester", /(tester|test[-_ ]?role|beta)/i],
];

/**
 * Best guesses for unmapped purposes from channel / role names. Existing mappings are
 * never changed; one channel / role is never suggested for two purposes.
 */
export function suggestMapping(
  current: Pick<Settings, "channelMap" | "roleMap">,
  discovery: { channels: Array<{ id: string; name: string; type: number | string }>; roles: Array<{ id: string; name: string; managed: boolean }> },
): { channelMap: Settings["channelMap"]; roleMap: Settings["roleMap"]; suggested: string[] } {
  const channelMap = { ...current.channelMap };
  const roleMap = { ...current.roleMap };
  const suggested: string[] = [];
  const text = discovery.channels.filter((c) => c.type === 0 || c.type === 5 || c.type === "text" || c.type === "announcement");
  const usedC = new Set(Object.values(channelMap));
  for (const [purpose, re] of CHANNEL_PATTERNS) {
    if (channelMap[purpose]) continue;
    const hit = text.find((c) => !usedC.has(c.id) && re.test(c.name.replace(/[^\w -]/g, "").trim()));
    if (hit) {
      channelMap[purpose] = hit.id;
      usedC.add(hit.id);
      suggested.push(`channel:${purpose}`);
    }
  }
  const usedR = new Set(Object.values(roleMap));
  for (const [purpose, re] of ROLE_PATTERNS) {
    if (roleMap[purpose]) continue;
    const hit = discovery.roles.find((r) => !r.managed && !usedR.has(r.id) && r.name !== "@everyone" && re.test(r.name.trim()));
    if (hit) {
      roleMap[purpose] = hit.id;
      usedR.add(hit.id);
      suggested.push(`role:${purpose}`);
    }
  }
  return { channelMap, roleMap, suggested };
}

/** Names + privacy for the "Create missing channel" button. */
export const CREATE_CHANNEL_DEFAULTS: Record<ChannelPurpose, { name: string; private: boolean; topic: string }> = {
  "start-here": { name: "start-here", private: false, topic: "Read the rules, then press Verify." },
  welcome: { name: "welcome", private: false, topic: "Say hi to new members." },
  announcements: { name: "announcements", private: false, topic: "News and scheduled posts." },
  help: { name: "help", private: false, topic: "Ask anything." },
  support: { name: "support", private: false, topic: "Press Get help to open a private ticket." },
  "onboarding-desk": { name: "onboarding-desk", private: true, topic: "Private lead threads for onboarders." },
  "mod-log": { name: "mod-log", private: true, topic: "Every moderation action is logged here." },
  staff: { name: "staff", private: true, topic: "Staff only." },
  introductions: { name: "introductions", private: false, topic: "Introduce yourself." },
  faq: { name: "faq", private: false, topic: "Frequently asked questions." },
  lives: { name: "lives", private: false, topic: "Live events." },
  guide: { name: "guide", private: false, topic: "Private 1:1 guide threads open here." },
  test: { name: "bot-test", private: true, topic: "Community Manager test messages land here. Staff only." },
};

export const CREATE_ROLE_DEFAULTS: Record<string, { name: string; color: number }> = {
  unverified: { name: "Unverified", color: 0x95a5a6 },
  verified: { name: "Verified", color: 0x2ecc71 },
  staff: { name: "Staff", color: 0xd4af37 },
  onboarder: { name: "Onboarder", color: 0x3498db },
  moderator: { name: "Moderator", color: 0xe67e22 },
  tester: { name: "Community tester", color: 0x9b59b6 },
};

/** Channel name / privacy / topic for "Create missing": the community's structure, then the defaults. */
export function channelCreateSpec(s: Partial<Pick<Settings, "structure">>, purpose: ChannelPurpose): { name: string; private: boolean; topic: string } {
  const base = CREATE_CHANNEL_DEFAULTS[purpose] ?? { name: purpose, private: false, topic: "" };
  const own = s.structure?.channels?.[purpose];
  return own && own.name?.trim() ? { name: own.name.trim(), private: own.private === true, topic: own.topic ?? "" } : base;
}

/** Role name / colour for "Create missing": the structure, the offer's label for interest roles, then the defaults. */
export function roleCreateSpec(s: Partial<Pick<Settings, "structure" | "offers">>, purpose: string): { name: string; color: number } {
  const own = s.structure?.roles?.[purpose];
  if (own && own.name?.trim()) return { name: own.name.trim(), color: Number(own.color) || 0 };
  if (CREATE_ROLE_DEFAULTS[purpose]) return CREATE_ROLE_DEFAULTS[purpose]!;
  const offer = (s.offers ?? []).find((o) => (o.roleKey || `interest-${o.id}`) === purpose);
  if (offer) return { name: `Interest: ${offer.label}`, color: 0 };
  return { name: humanize(purpose.replace(/^interest-/, "Interest: ")), color: 0 };
}
