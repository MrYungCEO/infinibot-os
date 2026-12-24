/**
 * Defaults the wizard starts from. Everything here is editable in the UI;
 * the disclaimer and region list are drafts each community reviews
 * before a disclaimer goes live.
 */

import {
  DEFAULT_ACCOUNT_ID,
  type ComplianceSettings,
  type GuideSettings,
  type IntakeQuestion,
  type ModerationSettings,
  type PermissionSettings,
  type Settings,
} from "./contract.js";
import { defaultFeatures, SETUP_VERSION } from "./features.js";
import { PRESETS, TEMPLATES, templatePatch } from "./templates.js";

/** Lead tiers (plan §2.1): 60+ hot, 30–59 warm, below 30 nurture. */
export const HOT_THRESHOLD = 60;
export const WARM_THRESHOLD = 30;
/** First-contact SLA on hot leads. */
export const HOT_LEAD_SLA_MS = 15 * 60_000;
/** Autonomous timeouts up to this length; longer ones need approval. */
export const MAX_AUTONOMOUS_TIMEOUT_MS = 60 * 60_000;
/** DMs to more recipients than this need approval. */
export const MASS_DM_THRESHOLD = 25;

/** Default intake for a brand-new community (the neutral "General community" template). */
export const DEFAULT_QUESTIONS: IntakeQuestion[] = TEMPLATES.generic.questions;

/** Default welcome DM. `{offers}` places the default route, `{name}` / `{server}` are filled in. */
export const DEFAULT_WELCOME_DM = TEMPLATES.generic.welcomeDm;

/** Greeting line ① for a new install. */
export const DEFAULT_GREETING_INTRO = TEMPLATES.generic.greetingIntro;

/**
 * Built-in banned financial claims. Matched case-insensitively, only when the community turns
 * `moderation.financialClaims` on (the trading template does).
 */
export const BUILTIN_BANNED_CLAIMS = [
  "guaranteed profit",
  "guaranteed profits",
  "guaranteed returns",
  "risk-free",
  "risk free",
  "can't lose",
  "cant lose",
  "100% win rate",
  "double your money",
  "financial advice",
  "dm me for signals",
  "dm for signals",
];

/** Built-in scam families + lookalike domains. */
export const BUILTIN_SCAM_DOMAINS = [
  "discord-nitro.gift",
  "dlscord.gift",
  "discordgift.site",
  "discord-app.gift",
  "steamcommunnity.com",
  "free-nitro.com",
];

export { PRESETS };

/** Neutral default; each community writes its own (the trading template has a risk disclaimer). */
export const DEFAULT_DISCLAIMER = TEMPLATES.generic.disclaimer;

export const DEFAULT_COMPLIANCE: ComplianceSettings = {
  disclaimer: DEFAULT_DISCLAIMER,
  tradingChannelIds: [],
  repostEvery: 50,
  minAge: 18,
  blockedRegions: [],
};

/**
 * 1:1 guide defaults: OFF. The owner turns on "test" (staff test role only) first, then "on".
 * Every trigger is on so that flipping the mode is the only switch needed; the guards keep it quiet.
 */
export function defaultGuideSettings(): GuideSettings {
  return {
    mode: "off",
    testRoleId: null,
    testUserIds: [],
    triggers: {
      "intake-complete": true,
      "help-request": true,
      "buying-intent": true,
      "trading-intent": true,
      stuck: true,
      "qualified-signal": true,
      manual: true,
    },
    minIntakeScore: 0,
    cooldownHours: 72,
    maxThreadsPerDay: 25,
    maxThreadsPerMember: 3,
    maxAiTurns: 8,
    autoArchiveMinutes: 1440,
    idleCloseHours: 24,
    stuckWindowMinutes: 30,
    allowChannelIds: [],
    denyChannelIds: [],
    allowRoleIds: [],
    denyRoleIds: [],
    staffRoleIds: [],
    summaryChannelId: null,
    aiReplies: true,
    buyingKeywords: [],
    gatedKeywords: [],
  };
}

export function defaultPermissions(): PermissionSettings {
  return { managerRoleIds: [], ticketRoleIds: [], agent: { moderate: true, post: true, dm: true } };
}

export function defaultSettings(): Settings {
  const base: Settings = {
    accountId: DEFAULT_ACCOUNT_ID,
    guildId: null,
    guildName: null,
    memberCount: null,
    mode: "setup",
    paused: false,
    liveModules: [],
    channelMap: {},
    roleMap: {},
    questions: [],
    welcomeDm: "",
    offerLinks: {},
    moderation: { ...PRESETS.standard, extraBannedClaims: [], extraScamDomains: [], financialClaims: false, exemptRoleIds: [] },
    compliance: { ...DEFAULT_COMPLIANCE, tradingChannelIds: [], blockedRegions: [] },
    testRun: null,
    setupStep: 1,
    liveSince: null,
    guide: defaultGuideSettings(),
    features: defaultFeatures(),
    greetingIntro: DEFAULT_GREETING_INTRO,
    greetingLinks: [],
    lastCheck: null,
    setupVersion: SETUP_VERSION,
    knowledge: [],
    permissions: defaultPermissions(),
    version: 1,
  };
  // The neutral "General community" template fills in every customizable field.
  return { ...base, ...templatePatch("generic", base) };
}
