/**
 * Community Manager contract: RPC names, request/response shapes and the
 * shared enums. The control UI (ui/src/ui/views/community/*) imports this file
 * for types and the static tables, so it must stay free of Node imports.
 *
 * Secrets: no response type ever carries the bot token. Token state is
 * reported as `{ configured, source }` only.
 */

export const PLUGIN_ID = "community-manager";
/**
 * Dedicated Discord account (channels.discord.accounts.<id>) for the community bot on a
 * new install. Every community saves its own account id (one bot can serve many servers,
 * or each community can use its own bot). Rows saved before the plugin went standalone
 * keep whatever account id they stored.
 */
export const DEFAULT_ACCOUNT_ID = "community";
/** Id of the first community (its data lives in community.db, so older installs keep theirs). */
export const DEFAULT_COMMUNITY_ID = "default";
/** Persistent roster agent bound to the community guild. */
export const AGENT_ID = "community";

/** Setup-time permission integer (includes Manage Channels for the template). */
export const SETUP_PERMISSIONS = "19095693552886";
/** Least-privilege run set (Manage Channels removed). */
export const RUN_PERMISSIONS = "19095693552870";

export const RPC = {
  status: "community-manager.status",
  setupState: "community-manager.setup.state",
  validateToken: "community-manager.setup.validateToken",
  saveToken: "community-manager.setup.saveToken",
  guilds: "community-manager.setup.guilds",
  selectGuild: "community-manager.setup.selectGuild",
  discovery: "community-manager.setup.discovery",
  saveMapping: "community-manager.setup.saveMapping",
  saveQuestions: "community-manager.setup.saveQuestions",
  savePreset: "community-manager.setup.savePreset",
  saveTeam: "community-manager.setup.saveTeam",
  testRun: "community-manager.setup.testRun",
  goLive: "community-manager.setup.goLive",
  simulate: "community-manager.setup.simulate",
  pause: "community-manager.control.pause",
  liveModules: "community-manager.control.liveModules",
  activity: "community-manager.activity.list",
  leads: "community-manager.leads.list",
  leadUpdate: "community-manager.leads.update",
  modQueue: "community-manager.mod.queue",
  tickets: "community-manager.tickets.list",
  ticketUpdate: "community-manager.tickets.update",
  campaigns: "community-manager.campaigns.list",
  campaignCreate: "community-manager.campaigns.create",
  campaignCancel: "community-manager.campaigns.cancel",
  analytics: "community-manager.analytics.summary",
  guideConfig: "community-manager.guide.config",
  guideSaveConfig: "community-manager.guide.saveConfig",
  guideSessions: "community-manager.guide.sessions",
  guideSignal: "community-manager.guide.signal",
  guideClose: "community-manager.guide.close",
  guideOptOut: "community-manager.guide.optOut",
  // Standalone setup + manage (features, checks, tests, undo).
  check: "community-manager.setup.check",
  suggestMapping: "community-manager.setup.suggestMapping",
  createChannel: "community-manager.setup.createChannel",
  createRole: "community-manager.setup.createRole",
  inviteUrl: "community-manager.setup.inviteUrl",
  saveFeatures: "community-manager.features.save",
  featureTest: "community-manager.features.test",
  featureGoLive: "community-manager.features.goLive",
  actions: "community-manager.actions.recent",
  undo: "community-manager.actions.undo",
  enableDiscord: "community-manager.setup.enableDiscord",
  // Communities (one per server, each with its own settings + data) and customization.
  communities: "community-manager.communities.list",
  communityCreate: "community-manager.communities.create",
  communitySelect: "community-manager.communities.select",
  communityRename: "community-manager.communities.rename",
  communityDelete: "community-manager.communities.delete",
  templates: "community-manager.templates.list",
  applyTemplate: "community-manager.templates.apply",
  customization: "community-manager.customize.get",
  saveCustomization: "community-manager.customize.save",
  previewRouting: "community-manager.customize.previewRouting",
} as const;

export type RpcScope = "read" | "write" | "admin";
/** Scope per RPC (setup + kill switch are admin, ops are write, reads are read). */
export const RPC_SCOPES: Record<(typeof RPC)[keyof typeof RPC], RpcScope> = {
  [RPC.status]: "read",
  [RPC.setupState]: "admin",
  [RPC.validateToken]: "admin",
  [RPC.saveToken]: "admin",
  [RPC.guilds]: "admin",
  [RPC.selectGuild]: "admin",
  [RPC.discovery]: "admin",
  [RPC.saveMapping]: "admin",
  [RPC.saveQuestions]: "admin",
  [RPC.savePreset]: "admin",
  [RPC.saveTeam]: "admin",
  [RPC.testRun]: "admin",
  [RPC.goLive]: "admin",
  [RPC.simulate]: "admin",
  [RPC.pause]: "admin",
  [RPC.liveModules]: "admin",
  [RPC.activity]: "read",
  [RPC.leads]: "read",
  [RPC.leadUpdate]: "write",
  [RPC.modQueue]: "read",
  [RPC.tickets]: "read",
  [RPC.ticketUpdate]: "write",
  [RPC.campaigns]: "read",
  [RPC.campaignCreate]: "write",
  [RPC.campaignCancel]: "write",
  [RPC.analytics]: "read",
  [RPC.guideConfig]: "read",
  [RPC.guideSaveConfig]: "admin",
  [RPC.guideSessions]: "read",
  [RPC.guideSignal]: "write",
  [RPC.guideClose]: "write",
  [RPC.guideOptOut]: "write",
  [RPC.check]: "admin",
  [RPC.suggestMapping]: "admin",
  [RPC.createChannel]: "admin",
  [RPC.createRole]: "admin",
  [RPC.inviteUrl]: "admin",
  [RPC.saveFeatures]: "admin",
  [RPC.featureTest]: "admin",
  [RPC.featureGoLive]: "admin",
  [RPC.actions]: "read",
  [RPC.undo]: "admin",
  [RPC.enableDiscord]: "admin",
  [RPC.communities]: "read",
  [RPC.communityCreate]: "admin",
  [RPC.communitySelect]: "admin",
  [RPC.communityRename]: "admin",
  [RPC.communityDelete]: "admin",
  [RPC.templates]: "read",
  [RPC.applyTemplate]: "admin",
  [RPC.customization]: "read",
  [RPC.saveCustomization]: "admin",
  [RPC.previewRouting]: "read",
};

// ── Enums ────────────────────────────────────────────────────────────────

/** setup = wizard not finished; shadow = log only; live = acts. `paused` is a separate kill switch. */
export type Mode = "setup" | "shadow" | "live";
/**
 * Parts of the engine that can run LIVE on their own while the plugin is in Shadow
 * (`Settings.liveModules`). Mode `live` runs every module; `paused` stops every module.
 *   greeting   — public welcome post in #welcome + the one welcome DM
 *   onboarding — Unverified/Verified roles, intake roles, lead threads, owner pings
 *   moderation — deletes, timeouts, warnings, approved bans/kicks, mod-log mirror
 *   disclaimer — risk disclaimer re-posts in trading channels
 *   tickets    — Get help ticket threads
 *   campaigns  — scheduled posts + DM batches
 *   guide      — private 1:1 guide threads (also needs `guide.mode` ≠ "off"; see GuideSettings)
 *   autoreplies — keyword auto-responses (Settings.autoResponses)
 */
export type LiveModule = "greeting" | "onboarding" | "moderation" | "disclaimer" | "tickets" | "campaigns" | "guide" | "autoreplies";
export const LIVE_MODULES: LiveModule[] = ["greeting", "onboarding", "moderation", "disclaimer", "tickets", "campaigns", "guide", "autoreplies"];
export const LIVE_MODULE_LABELS: Record<LiveModule, string> = {
  greeting: "Welcome greeting",
  onboarding: "Verify + intake",
  moderation: "Moderation",
  disclaimer: "Risk disclaimer",
  tickets: "Tickets",
  campaigns: "Campaigns",
  guide: "1:1 guide threads",
  autoreplies: "Auto-responses",
};
/**
 * What an intake answer can point at: the id of one of the community's own offers
 * (Settings.offers — a product, a course, a role, a channel, anything the owner defines).
 * `none` is only an answer tag ("no preference") — a lead is never routed to it.
 */
export type Offer = string;
/** Offers a lead can actually be routed to (primary / secondary): an OfferDef id. */
export type RoutedOffer = string;
export const NO_OFFER = "none";

/** Qualification gates a gated offer can require (answered by gate questions). */
export type GateKind = "age" | "region" | "capital";
export const GATE_LABELS: Record<GateKind, string> = {
  age: "Age (meets the minimum age)",
  region: "Region (not in a blocked region)",
  capital: "Funds / eligibility (has what the offer needs)",
};

/**
 * One next step members can be routed to. Everything here is the owner's own copy:
 * nothing is invented — links come only from `link`, channels only from `channelId`.
 */
export type OfferDef = {
  /** Stable id (lowercase, a-z 0-9 -). Intake answers reference it. */
  id: string;
  label: string;
  /** Member-facing next step. `{where}` is replaced by the channel and/or link. */
  step: string;
  /** Discord channel the step points to. */
  channelId: string | null;
  /** Optional https link shown next to the channel. */
  link: string | null;
  /** roleMap key of the interest role granted with this offer (e.g. "interest-<id>"). */
  roleKey: string | null;
  /** Gates a member must pass to be routed here (empty = open to everyone). */
  gates: GateKind[];
  /** Where members go when they fail a gate (default: the default route). */
  fallback: string | null;
  /** Shown as "Also for you" (default: the default route's other offer). */
  secondary: string | null;
  /** Words that signal interest in this offer (1:1 guide buying-intent trigger). */
  keywords: string[];
  /** Steps the onboarder walks a hot lead through in the lead thread. */
  checklist: string[];
};

/** Where every member without a clear interest goes (there is never "no next step"). */
export type RoutingSettings = { defaultPrimary: string; defaultSecondary: string | null };

export type LeadTier = "hot" | "warm" | "nurture";
export type LeadStage = "new" | "contacted" | "call_booked" | "offer_sent" | "converted" | "lost";
export const LEAD_STAGES: LeadStage[] = [
  "new",
  "contacted",
  "call_booked",
  "offer_sent",
  "converted",
  "lost",
];

export type ChannelPurpose =
  | "start-here"
  | "welcome"
  | "announcements"
  | "help"
  | "support"
  | "onboarding-desk"
  | "mod-log"
  | "staff"
  | "introductions"
  | "faq"
  | "lives"
  | "guide"
  | "test";

export const CHANNEL_PURPOSES: Array<{ id: ChannelPurpose; label: string; hint: string; required: boolean }> = [
  { id: "start-here", label: "Start here / rules", hint: "Where new members read the rules and press Verify", required: true },
  { id: "welcome", label: "Welcome", hint: "Public welcome posts", required: false },
  { id: "announcements", label: "Announcements", hint: "Scheduled posts and campaigns", required: true },
  { id: "help", label: "Help", hint: "FAQ answers and the Get help button", required: false },
  { id: "support", label: "Support", hint: "Private ticket threads open under this channel", required: true },
  { id: "onboarding-desk", label: "Onboarding desk", hint: "Private lead threads for onboarders", required: true },
  { id: "mod-log", label: "Mod log", hint: "Every moderation action is mirrored here", required: true },
  { id: "staff", label: "Staff", hint: "Daily staff digest", required: false },
  { id: "introductions", label: "Introductions", hint: "Where the welcome greeting asks new members to say hi", required: false },
  { id: "faq", label: "FAQ", hint: "Linked from the welcome greeting next to tickets", required: false },
  { id: "lives", label: "Lives", hint: "Where live events happen (linked from the welcome greeting)", required: false },
  { id: "guide", label: "1:1 guide", hint: "Members can see it; private 1:1 guide threads open here (falls back to Help, then Start here)", required: false },
  { id: "test", label: "Bot test channel", hint: "Staff-only channel where every \"Send a test\" lands (falls back to Staff, then Mod log)", required: false },
];

export type BuiltinRolePurpose = "unverified" | "verified" | "staff" | "onboarder" | "moderator" | "tester";
/** Built-in role purposes plus one interest role per offer ("interest-<offer id>" or any custom key). */
export type RolePurpose = BuiltinRolePurpose | `interest-${string}`;

export const ROLE_PURPOSES: Array<{ id: RolePurpose; label: string; required: boolean }> = [
  { id: "unverified", label: "Unverified", required: true },
  { id: "verified", label: "Verified", required: true },
  { id: "staff", label: "Staff", required: false },
  { id: "onboarder", label: "Onboarder", required: false },
  { id: "moderator", label: "Moderator", required: false },
  { id: "tester", label: "Tester (staff test mode)", required: false },
];

export type IntakeOption = {
  value: string;
  label: string;
  /** 0–100: how strongly this answer signals a qualified lead. */
  points: number;
  /** The interest this answer signals (first matching answer wins; routing.ts turns it into offers). */
  offer?: Offer;
  /** Interest role granted for this answer (a roleMap key). */
  role?: RolePurpose | string;
  /** For gate questions: whether this answer passes (inferred from the text when unset, failing closed). */
  pass?: boolean;
};

export type IntakeQuestion = {
  id: string;
  label: string;
  type: "single";
  /** Share of the 0–100 score; all weights add up to 100. */
  weight: number;
  options: IntakeOption[];
  /** Qualification gate this question answers for gated offers (inferred from id/label when unset). */
  gate?: "age" | "region" | "capital";
};

export type ModPreset = "relaxed" | "standard" | "strict";

export type ModerationSettings = {
  preset: ModPreset;
  /** Accounts younger than this go to manual review instead of auto-verify. */
  minAccountAgeDays: number;
  /** Joins per 60 s that trigger lockdown + an owner alert. */
  raidJoinsPerMinute: number;
  /** Delete invite links outside staff channels. */
  blockInvites: boolean;
  /** Extra phrases on top of the built-in banned-claims list. */
  extraBannedClaims: string[];
  /** Extra scam domains on top of the built-in list. */
  extraScamDomains: string[];
  /** Also delete the built-in banned financial claims ("guaranteed profit" …). Trading-style communities. */
  financialClaims?: boolean;
  /** Members with any of these roles are never auto-moderated (staff, trusted). */
  exemptRoleIds?: string[];
};

export type ComplianceSettings = {
  /** Disclaimer text (the owner's own; re-posted in the tagged channels). */
  disclaimer: string;
  /** Channels that carry the disclaimer (historically "trading" channels). */
  tradingChannelIds: string[];
  /** Re-post the disclaimer every N messages in a trading channel. */
  repostEvery: number;
  minAge: number;
  blockedRegions: string[];
};

export type TeamMember = {
  discordId: string;
  name: string;
  role: "onboarder" | "moderator" | "manager";
  offers: Offer[];
  active: boolean;
};

// ── 1:1 guide threads ────────────────────────────────────────────────────

/**
 * off  — never opens a guide thread (default; nothing reaches members).
 * test — only members with `testRoleId` (or listed in `testUserIds`) are guided: staff test mode.
 * on   — every eligible member (guards still apply).
 * Acting on Discord additionally needs the `guide` module live (mode "live", or "guide" in liveModules
 * while in Shadow) — otherwise every decision is only logged.
 */
export type GuideMode = "off" | "test" | "on";

/** Why a guide thread is opened (each one can be switched off). */
export type GuideTrigger =
  /** Finished the onboarding questions (intake). */
  | "intake-complete"
  /** Asked for help / how-to in a public channel. */
  | "help-request"
  /** Buying intent for one of the community's offers (price, plan, buy, join …). */
  | "buying-intent"
  /** Interest in a gated offer (one with age / region / eligibility gates, e.g. trading). */
  | "trading-intent"
  /** Asked twice in a public channel and nobody answered. */
  | "stuck"
  /** Funded proof, plan purchase or another qualified-funnel signal (message or `guide.signal`). */
  | "qualified-signal"
  /** Staff / agent opened it by hand. */
  | "manual";

export const GUIDE_TRIGGERS: GuideTrigger[] = [
  "intake-complete",
  "help-request",
  "buying-intent",
  "trading-intent",
  "stuck",
  "qualified-signal",
  "manual",
];

export const GUIDE_TRIGGER_LABELS: Record<GuideTrigger, string> = {
  "intake-complete": "Finished onboarding questions",
  "help-request": "Asked for help / how-to in public",
  "buying-intent": "Buying intent (price, plan, join, one of your offers)",
  "trading-intent": "Interest in a gated offer (age / region / eligibility)",
  stuck: "Stuck: asked twice, no reply",
  "qualified-signal": "Qualified signal (funded proof, plan purchase)",
  manual: "Opened by staff / agent",
};

export type GuideSettings = {
  mode: GuideMode;
  /** Staff test mode: members with this role are guided while mode is "test". */
  testRoleId: string | null;
  /** Staff test mode: extra member ids guided while mode is "test". */
  testUserIds: string[];
  triggers: Record<GuideTrigger, boolean>;
  /** intake-complete only opens a thread at or above this lead score (0 = everyone who finishes). */
  minIntakeScore: number;
  /** No new guide thread for the same member within this many hours. */
  cooldownHours: number;
  /** Guide threads opened per day across the server (raid / cost cap). */
  maxThreadsPerDay: number;
  /** Lifetime guide threads per member (so it never repeats endlessly). */
  maxThreadsPerMember: number;
  /** AI replies per thread before the guide hands off to a human. */
  maxAiTurns: number;
  /** Discord auto-archive for the thread (minutes). */
  autoArchiveMinutes: 60 | 1440 | 4320 | 10080;
  /** The engine closes (archives + summarises) a thread after this many idle hours. */
  idleCloseHours: number;
  /** "Stuck": the same member asks again within this many minutes with no reply from anyone else. */
  stuckWindowMinutes: number;
  /** Public channels whose messages can trigger a guide (empty = every channel except staff / mod-log / trading). */
  allowChannelIds: string[];
  /** Channels that never trigger a guide. */
  denyChannelIds: string[];
  /** When set, a member needs one of these roles to be guided. */
  allowRoleIds: string[];
  /** Members with any of these roles are never guided. */
  denyRoleIds: string[];
  /** Staff roles: never guided, pinged on hand-off (besides the mapped staff / onboarder / moderator roles). */
  staffRoleIds: string[];
  /** Where transcript summaries go (default: the mapped Staff channel, then Mod log). */
  summaryChannelId: string | null;
  /** Free-text replies in the thread use the owner's default model (false = buttons + fixed replies only). */
  aiReplies: boolean;
  /** Extra phrases that count as buying intent (on top of the generic ones and the offers' keywords). */
  buyingKeywords?: string[];
  /** Extra phrases that count as interest in a gated offer (on top of the gated offers' keywords). */
  gatedKeywords?: string[];
  /** Extra phrases that count as a qualified signal (e.g. "got funded", "passed the exam"). */
  qualifiedKeywords?: string[];
};

export type GuideState = "qualifying" | "routed" | "handoff" | "closed";

export type GuideSession = {
  id: string;
  guildId: string;
  memberId: string;
  username: string;
  threadId: string | null;
  trigger: GuideTrigger;
  /** Short why (e.g. the matched phrase, or the signal source). */
  triggerDetail: string;
  state: GuideState;
  primaryOffer: RoutedOffer | null;
  secondaryOffer: RoutedOffer | null;
  routeReason: string | null;
  rolesGranted: string[];
  aiTurns: number;
  memberMessages: number;
  /** True when a human staff member has replied in the thread (the AI then stays quiet). */
  humanJoined: boolean;
  handoffReason: string | null;
  summary: string | null;
  createdAt: number;
  updatedAt: number;
  lastMemberAt: number | null;
  closedAt: number | null;
};

export type GuideDecision = {
  open: boolean;
  /** Guard that blocked it (when open is false). */
  reason: string;
  trigger: GuideTrigger | null;
};

// ── Features (standalone plugin: choose → test → go live, one at a time) ──

/** A feature is one engine module; each is switched on, tested and taken live on its own. */
export type Feature = LiveModule;
export const FEATURES: Feature[] = LIVE_MODULES;

export type FeatureMeta = {
  id: Feature;
  label: string;
  /** One plain-English line for the wizard. */
  oneLiner: string;
  /** What it does in more detail (dashboard settings). */
  detail: string;
  /** Channels this feature needs mapped before it can go live (any-of groups: first that is mapped wins). */
  channels: Array<ChannelPurpose | ChannelPurpose[]>;
  roles: RolePurpose[];
  /** On by default for a brand-new install. */
  defaultOn: boolean;
};

export const FEATURE_META: Record<Feature, FeatureMeta> = {
  greeting: {
    id: "greeting",
    label: "Welcome greeting",
    oneLiner: "Says hi to every new member in your welcome channel and sends them one friendly DM.",
    detail: "One public post per new member (bursts are combined into one post) with links to your start, introductions and help channels, plus a single welcome DM. Closed DMs are skipped.",
    channels: ["welcome"],
    roles: [],
    defaultOn: true,
  },
  onboarding: {
    id: "onboarding",
    label: "Verify, questions & leads",
    oneLiner: "New members press Verify, answer a few questions, and the best leads go to your team.",
    detail: "Unverified role on join, a Verify button in your start channel, up to 5 select-menu questions, a lead score, interest roles and a next step for everyone. Hot leads get a private thread with an onboarder.",
    channels: ["start-here", "onboarding-desk"],
    roles: ["unverified", "verified"],
    defaultOn: false,
  },
  moderation: {
    id: "moderation",
    label: "Moderation",
    oneLiner: "Deletes scam links and banned claims in seconds; bans and kicks always wait for your OK.",
    detail: "Scam links, lookalike domains, banned financial claims and (optionally) invite links are deleted, the author gets a 1 hour timeout and a ban request waits for your approval. Every action is mirrored to your mod log.",
    channels: ["mod-log"],
    roles: [],
    defaultOn: true,
  },
  disclaimer: {
    id: "disclaimer",
    label: "Risk disclaimer",
    oneLiner: "Re-posts your risk disclaimer in trading channels so nobody misses it.",
    detail: "Every bot message in a channel you tag as \"trading\" carries the disclaimer, and it is re-posted every N member messages. Only useful if your server talks about trading or investing.",
    channels: [],
    roles: [],
    defaultOn: false,
  },
  tickets: {
    id: "tickets",
    label: "Support tickets",
    oneLiner: "A \"Get help\" button opens a private thread between the member and your staff.",
    detail: "Each ticket is a private thread under your support channel. Track and close tickets on the Tickets tab.",
    channels: ["support"],
    roles: [],
    defaultOn: true,
  },
  campaigns: {
    id: "campaigns",
    label: "Scheduled posts",
    oneLiner: "Schedule announcements ahead of time; anything that pings @everyone waits for your OK.",
    detail: "Write a post, pick a time, and it goes out in your announcements channel. Posts that ping @everyone or @here, and DMs to more than 25 people, need your approval.",
    channels: ["announcements"],
    roles: [],
    defaultOn: false,
  },
  guide: {
    id: "guide",
    label: "1:1 guide threads",
    oneLiner: "Opens a private thread to walk a member through next steps when they ask for help or show interest.",
    detail: "Under clear rules (finished the questions, asked for help, buying interest, stuck) the AI opens a private thread, asks a couple of questions, points them to the right next step and hands off to staff. Starts in staff test mode.",
    channels: [["guide", "help", "start-here"]],
    roles: [],
    defaultOn: false,
  },
  autoreplies: {
    id: "autoreplies",
    label: "Auto-responses",
    oneLiner: "Answers common questions automatically when a message matches your keywords.",
    detail: "You write the keywords and the reply. Each rule can be limited to some channels and has a cooldown so it never spams. Replies never ping anyone.",
    channels: [],
    roles: [],
    defaultOn: false,
  },
};

export type FeatureTest = {
  ok: boolean;
  at: number;
  /** Short result shown next to the feature. */
  detail: string;
  steps: Array<{ label: string; ok: boolean; detail: string }>;
};

/**
 * on   — chosen in the wizard / dashboard (off = the engine skips it entirely)
 * live — acts on Discord (otherwise it runs in test mode: logs what it would do)
 * test — last "Send a test" result; going live needs a passing test
 */
export type FeatureState = { on: boolean; live: boolean; test: FeatureTest | null };

export type CheckFix = {
  label: string;
  /** External page (Discord Developer Portal, server settings, invite link). */
  href?: string;
  /** Wizard step that fixes it. */
  step?: number;
  /** One-click in-app fix. */
  action?: "create-channel" | "create-role" | "enable-discord" | "reinvite";
  purpose?: string;
};

export type SetupCheckItem = HealthCheck & { group: "bot" | "server" | "channels" | "roles" | "features"; fix?: CheckFix };
export type SetupCheckResult = { ok: boolean; at: number; items: SetupCheckItem[] };

export type UndoKind = "delete_message" | "archive_thread" | "remove_timeout" | "unban" | "remove_role";
export type UndoableAction = {
  id: string;
  ts: number;
  feature: Feature | "setup";
  label: string;
  kind: UndoKind;
  /** e.g. { channelId, messageId } / { threadId } / { userId, roleId }. */
  ref: Record<string, string>;
  undoneAt: number | null;
  source: "test" | "engine";
};

export type TestRunStep = { id: string; label: string; ok: boolean; detail: string };
export type TestRunResult = { ok: boolean; at: number; steps: TestRunStep[] };

export type Settings = {
  accountId: string;
  guildId: string | null;
  guildName: string | null;
  memberCount: number | null;
  mode: Mode;
  paused: boolean;
  /**
   * Modules that act LIVE while `mode` is "shadow" (e.g. ["greeting"]). Empty / missing =
   * the plain global mode. Ignored in "live" (everything acts) and "setup" (nothing runs).
   */
  liveModules?: LiveModule[];
  channelMap: Partial<Record<ChannelPurpose, string>>;
  roleMap: Partial<Record<RolePurpose, string>>;
  questions: IntakeQuestion[];
  welcomeDm: string;
  /** Legacy per-offer links (rows saved before offers were user-defined). OfferDef.link wins. */
  offerLinks: Partial<Record<RoutedOffer, string>>;
  /** The community's own offers / next steps (at least one; see routing.ts). */
  offers?: OfferDef[];
  routing?: RoutingSettings;
  /** Template the community started from ("custom" once edited freely). */
  template?: TemplateId | "custom";
  rules?: RulesSettings;
  autoResponses?: AutoResponse[];
  persona?: PersonaSettings;
  knowledge?: KnowledgeSource[];
  permissions?: PermissionSettings;
  /** Channel + role names for "Create missing" (the template's structure, editable). */
  structure?: StructureSettings;
  moderation: ModerationSettings;
  compliance: ComplianceSettings;
  testRun: TestRunResult | null;
  /** Furthest wizard step saved (resume point). */
  setupStep: number;
  liveSince: number | null;
  /** 1:1 guide threads (optional in stored rows; defaults fill it in). */
  guide?: GuideSettings;
  /**
   * Per-feature on / live / last test. Always present after store.getSettings() (rows saved
   * before the plugin went standalone are migrated from `mode` + `liveModules`). `mode` and
   * `liveModules` are kept in sync with it for older callers.
   */
  features?: Record<Feature, FeatureState>;
  /** Line ① of the welcome greeting ("Read #start-here: …"). Empty = "read the rules". */
  greetingIntro?: string | null;
  /** Link buttons under the greeting (https only, max 5). Empty / unset = no buttons. */
  greetingLinks?: Array<{ label: string; url: string }> | null;
  /** Last "Check my setup" result. */
  lastCheck?: SetupCheckResult | null;
  /** Wizard layout the saved `setupStep` refers to (2 = the 8-step standalone wizard). */
  setupVersion?: number;
  version: number;
};

// ── Customization (templates, rules, auto-responses, persona, permissions) ──

export type TemplateId = "generic" | "support" | "creator" | "trading" | "gaming";
export const TEMPLATE_IDS: TemplateId[] = ["generic", "support", "creator", "trading", "gaming"];

export type RulesSettings = {
  title: string;
  /** One rule per line item (numbered when posted). */
  items: string[];
  /** Post the rules above the Verify button in the start channel. */
  showInStartHere: boolean;
};

export type AutoResponse = {
  id: string;
  /** Comma-free list of phrases; any one matching triggers the reply. */
  triggers: string[];
  /** "word" = whole words / phrases, "contains" = anywhere in the message. */
  match: "word" | "contains";
  reply: string;
  /** Empty = every channel the bot can see (except staff / mod log). */
  channelIds: string[];
  /** Minimum minutes between two replies of this rule in the same channel. */
  cooldownMinutes: number;
  enabled: boolean;
};

export type PersonaSettings = {
  /** What the bot calls itself in AI replies. */
  name: string;
  /** e.g. "friendly and concise". */
  tone: string;
  /** Extra instructions for every AI reply (what to focus on, what never to say). */
  instructions: string;
  /** Language AI replies are written in (BCP-47, e.g. "en", "es", "pt-BR"). */
  language: string;
};

export type KnowledgeSource = {
  id: string;
  title: string;
  /** Plain text the AI may answer from (FAQ, product notes, policies). */
  content: string;
  /** Optional https link the AI can point members to. */
  url: string | null;
};

export type PermissionSettings = {
  /** Roles that may claim leads and run community actions from Discord (besides the owner). */
  managerRoleIds: string[];
  /** Roles added to every new ticket thread (pinged once). */
  ticketRoleIds: string[];
  /** What the AI agent tool may do on its own (each needs the feature live too). */
  agent: { moderate: boolean; post: boolean; dm: boolean };
};

export type StructureSettings = {
  channels: Partial<Record<ChannelPurpose, { name: string; private: boolean; topic: string }>>;
  roles: Partial<Record<string, { name: string; color: number }>>;
};

export type TemplateSummary = { id: TemplateId; label: string; description: string; features: Feature[]; offers: string[] };

/** One community (one Discord server) in this install. */
export type CommunitySummary = {
  id: string;
  name: string;
  guildId: string | null;
  guildName: string | null;
  template: TemplateId | "custom";
  mode: Mode;
  active: boolean;
  createdAt: number;
};

/** Everything the Customize page edits (one call to read, one to save). */
export type Customization = Pick<
  Settings,
  "welcomeDm" | "greetingIntro" | "greetingLinks" | "questions"
> & {
  communityId: string;
  template: TemplateId | "custom";
  offers: OfferDef[];
  routing: RoutingSettings;
  rules: RulesSettings;
  autoResponses: AutoResponse[];
  persona: PersonaSettings;
  knowledge: KnowledgeSource[];
  permissions: PermissionSettings;
  structure: StructureSettings;
  moderation: ModerationSettings;
  disclaimer: string;
  guide: Pick<GuideSettings, "buyingKeywords" | "gatedKeywords" | "qualifiedKeywords">;
};

// ── Records ──────────────────────────────────────────────────────────────

export type Lead = {
  id: string;
  guildId: string;
  memberId: string;
  username: string;
  /** Same as primaryOffer (kept for older readers + the funnel). */
  offer: RoutedOffer;
  primaryOffer: RoutedOffer;
  secondaryOffer: RoutedOffer;
  /** The next step the member was given (never empty). */
  cta: string;
  /** Why this route (see routing.ts RouteReason). */
  routeReason: string;
  score: number;
  tier: LeadTier;
  breakdown: Array<{ questionId: string; answer: string; points: number; weight: number; contribution: number }>;
  stage: LeadStage;
  assigneeId: string | null;
  assigneeName: string | null;
  slaDueAt: number | null;
  threadId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type ModActionStatus = "done" | "shadow" | "pending_approval" | "approved" | "denied" | "failed" | "paused";
export type ModActionKind =
  | "warn"
  | "delete"
  | "timeout"
  | "kick"
  | "ban"
  | "mass_dm"
  | "announce_everyone";

export type ModAction = {
  id: string;
  ts: number;
  actor: string;
  targetId: string | null;
  targetName: string | null;
  action: ModActionKind;
  rule: string;
  reason: string;
  evidence: string | null;
  status: ModActionStatus;
  approvalId: string | null;
  durationMs: number | null;
};

export type TicketState = "open" | "waiting_member" | "waiting_staff" | "resolved" | "closed";
export type Ticket = {
  id: string;
  guildId: string;
  memberId: string;
  username: string;
  category: string;
  threadId: string | null;
  state: TicketState;
  createdAt: number;
  updatedAt: number;
};

export type CampaignStatus = "scheduled" | "pending_approval" | "sent" | "shadow" | "cancelled" | "denied" | "failed";
export type Campaign = {
  id: string;
  title: string;
  content: string;
  channelId: string | null;
  scheduleAt: number;
  status: CampaignStatus;
  approvalId: string | null;
  pingsEveryone: boolean;
  createdAt: number;
};

export type ActivityKind =
  | "join"
  | "leave"
  | "verify"
  | "intake"
  | "lead"
  | "mod"
  | "ticket"
  | "disclaimer"
  | "campaign"
  | "approval"
  | "guide"
  | "system";

export type Activity = {
  id: number;
  ts: number;
  kind: ActivityKind;
  text: string;
  /** True when the engine only logged what it would have done (shadow / paused). */
  dry: boolean;
};

// ── Responses ────────────────────────────────────────────────────────────

export type HealthCheck = { id: string; label: string; state: "ok" | "warn" | "fail"; detail: string };

export type TokenValidation = {
  ok: boolean;
  error?: string;
  bot?: { id: string; username: string; globalName: string | null; avatarUrl: string | null };
  application?: {
    id: string;
    name: string;
    flags: number;
    botPublic: boolean;
    intents: { guildMembers: string; messageContent: string; presence: string };
  };
  inviteUrl?: string;
  checks: HealthCheck[];
};

export type GuildSummary = {
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number | null;
  admin: boolean;
  missingPermissions: string[];
};

export type GuildDiscovery = {
  guildId: string;
  channels: Array<{ id: string; name: string; type: number | string; parentId: string | null }>;
  roles: Array<{ id: string; name: string; position: number; managed: boolean; aboveBot: boolean }>;
  botRolePosition: number | null;
  checks: HealthCheck[];
};

export type StatusResponse = {
  pluginId: string;
  /** The community this status is for (see communities.list). */
  communityId?: string;
  accountId: string;
  mode: Mode;
  paused: boolean;
  /** Modules acting LIVE while in Shadow (empty = none). */
  liveModules: LiveModule[];
  setupStep: number;
  guild: { id: string; name: string | null; memberCount: number | null } | null;
  connection: {
    tokenConfigured: boolean;
    tokenSource: string;
    accountEnabled: boolean;
    guildMembersIntent: boolean;
    discordPluginEnabled: boolean;
    lastEventAt: number | null;
    listening: boolean;
  };
  pro: { unlocked: boolean; source: string | null };
  features: Record<Feature, FeatureState>;
  kpis: Kpis;
  health: HealthCheck[];
};

export type Kpis = {
  joinsToday: number;
  verifiedPct: number | null;
  messagesToday: number;
  activeToday: number;
  hotLeadsOpen: number;
  leadsOpen: number;
  /** % of members who finished intake and have a lead with an assigned offer (target 100). */
  offerAssignedPct: number | null;
  ticketsOpen: number;
  modActions24h: number;
  pendingApprovals: number;
};

export type AnalyticsSummary = {
  days: Array<{ date: string; joins: number; verified: number; messages: number; active: number; leads: number }>;
  funnel: Array<{ offer: RoutedOffer; label?: string; joined: number; leads: number; contacted: number; converted: number }>;
  tiers: Record<LeadTier, number>;
};
