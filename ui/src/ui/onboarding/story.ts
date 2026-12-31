/**
 * The one onboarding story, shared by the desktop / local wizard
 * (views/onboarding-flow.ts) and the InfiniBot Cloud first-run
 * (views/saas-onboarding.ts):
 *
 *   1 Welcome   "InfiniBot is your AI team. Learn it, then it does the work."
 *   2 AI brain  your Claude / ChatGPT / Grok / Google login first, API keys second
 *   3 Goal      pick your goal → we start the matching course + show the matching plugin
 *   4 First win one real task done in under 5 minutes (+ optional extras)
 *   5 Plan      Free / Starter / Pro / Agency (Pro first on Cloud)
 *
 * Pure data + pure functions (no DOM, no Lit, no gateway) so the mapping and
 * the plan ladder are unit-tested. Copy is plain (about a 5th-grade reading
 * level), no emoji, and never says "Vault" or "KinglyVault".
 */
import type { UseCaseId } from "./use-cases";
import { LADDER_KEYS, PLANS } from "../../../../src/open-core/hosted-compat/plans/ladder";

// ── Chapters ───────────────────────────────────────────────────────────────

export type ChapterId = "welcome" | "brain" | "goal" | "win" | "plan";

export interface Chapter {
  id: ChapterId;
  n: number;
  label: string;
  /** Short line under the label on the progress rail. */
  hint: string;
}

export const STORY_CHAPTERS: readonly Chapter[] = [
  { id: "welcome", n: 1, label: "Welcome", hint: "Meet your AI team" },
  { id: "brain", n: 2, label: "AI brain", hint: "Use your AI login" },
  { id: "goal", n: 3, label: "Your goal", hint: "Course + plugin" },
  { id: "win", n: 4, label: "First win", hint: "Done in 5 minutes" },
  { id: "plan", n: 5, label: "Finish", hint: "Review and go" },
];

export const STORY_HEADLINE = "InfiniBot is your AI team. Learn it, then it does the work.";

export function chapterById(id: ChapterId): Chapter {
  return STORY_CHAPTERS.find((c) => c.id === id) ?? STORY_CHAPTERS[0]!;
}

// ── Plans (the only ladder) ────────────────────────────────────────────────

export type PlanKey = "free" | "starter" | "cloud" | "pro" | "agency";
/** What /api/me/entitlements may answer (grandfathered Cloud Starter members keep their plan). */
export type EntitlementPlan = PlanKey | "cloud-starter-legacy";

export interface PlanCard {
  key: PlanKey;
  name: string;
  /** US dollars per month (0 = free), e.g. 18.99. */
  price: number;
  /** Small print under the price. */
  priceNote: string;
  /** One plain sentence: who it's for. */
  pitch: string;
  /** What you get, short lines, most important first. */
  includes: string[];
  /** Icon name from ui/src/ui/icons.ts. */
  icon: string;
}

/** Copy + icon per plan. Names and prices come from src/saas/plans/ladder.ts (prices.json): never typed here. */
const CARD_COPY: Record<PlanKey, Omit<PlanCard, "key" | "name" | "price" | "priceNote"> & { note: string }> = {
  free: { note: "forever", pitch: "Run InfiniBot on your own computer.", includes: ["InfiniBot on your computer", "Free starter lessons", "Free plugins"], icon: "monitor" },
  starter: {
    note: "Billed monthly · desktop app only",
    pitch: "Learn it. Every course, plus the full app on your own computer.",
    includes: ["Every course and the learning path", "Every resource, games and the community", "Use the full app with your own computer"],
    icon: "book",
  },
  cloud: {
    note: "Billed monthly",
    pitch: "Every course plus a cloud that works for you. It sleeps when you're away and wakes when you need it.",
    includes: ["Every course, resource and Learn project", "Your own InfiniBot in the cloud", "Wakes for you, your messages and schedules"],
    icon: "monitor",
  },
  pro: {
    note: "Billed monthly",
    pitch: "The system, always on. Your AI team works 24/7 with every Pro tool.",
    includes: ["Everything in Cloud", "Always on, 24/7", "Every Pro plugin + priority support"],
    icon: "rocket",
  },
  agency: {
    note: "Billed monthly",
    pitch: "Run InfiniBot for your clients under your own brand.",
    includes: ["Everything in Pro", "Client workspaces", "Your brand and your own domain"],
    icon: "briefcase",
  },
};

export const PLAN_LADDER: readonly PlanCard[] = LADDER_KEYS.map((k) => ({
  key: k,
  name: PLANS[k].name,
  price: PLANS[k].priceUsdMonth ?? 0,
  priceNote: k === "free" || PLANS[k].priceUsdMonth ? CARD_COPY[k].note : "See infinibotos.com/pricing",
  pitch: CARD_COPY[k].pitch,
  includes: CARD_COPY[k].includes,
  icon: CARD_COPY[k].icon,
}));

export function planCard(key: PlanKey): PlanCard {
  return PLAN_LADDER.find((p) => p.key === key) ?? PLAN_LADDER[0]!;
}

export function priceLabel(p: PlanCard): string {
  if (p.price) return `$${p.price}`;
  return p.key === "free" ? "$0" : "Paid";
}

/** Plan order, for "is this plan enough?" checks. */
const RANK: Record<PlanKey, number> = { free: 0, starter: 1, cloud: 2, pro: 3, agency: 4 };

/** Map any entitlement plan onto the ladder (legacy Cloud = a hosted workspace, ranked as Pro for Cloud features). */
export function ladderPlan(plan: EntitlementPlan | string | null | undefined): PlanKey {
  // Legacy Cloud Starter = Cloud now (same plan, same sleeping machine).
  if (plan === "cloud-starter-legacy" || plan === "cloud-starter") return "cloud";
  if (plan === "starter" || plan === "cloud" || plan === "pro" || plan === "agency") return plan;
  // Old names that may still come back from older backends.
  if (plan === "ceo" || plan === "business" || plan === "scale") return plan === "scale" ? "agency" : "pro";
  return "free";
}

export function planIncludes(have: PlanKey, need: PlanKey): boolean {
  return RANK[have] >= RANK[need];
}

/**
 * The card to highlight. Cloud: Pro (the always-on workspace). Desktop: the
 * plan one step above what you have (Starter on Free, so the courses unlock),
 * and Pro for anyone already on Starter. Never a plan you already have.
 */
export function recommendedPlan(opts: { cloud: boolean; current: PlanKey }): PlanKey {
  // Cloud-first: the cloud entry (Cloud) leads, then Pro, then Agency.
  if (opts.cloud) return !planIncludes(opts.current, "cloud") ? "cloud" : !planIncludes(opts.current, "pro") ? "pro" : "agency";
  if (opts.current === "free") return "starter";
  if (opts.current === "starter") return "cloud";
  if (opts.current === "cloud") return "pro";
  return "agency";
}

/** "I want the system" / "I want to learn" — the switch at the top of the plan picker. */
export type PlanIntent = "system" | "learn";

/**
 * The card the switch highlights. System → Pro (the always-on system), never
 * forced through Starter. Learn → Starter (every course). Already have it or
 * more: the next plan up.
 */
export function highlightFor(intent: PlanIntent, current: PlanKey, cloud = false): PlanKey {
  // Courses-only is a desktop-app plan (ladder 2026-12-12): on Cloud, learning = Cloud.
  const want: PlanKey = intent === "system" || cloud ? "cloud" : "starter";
  if (!planIncludes(current, want)) return want;
  return current === "agency" || current === "pro" ? "agency" : current === "cloud" ? "pro" : "cloud";
}

/**
 * Card order. Cloud is Cloud-first: Cloud leads (every course + Cloud), then Pro, Agency and
 * Free as the smaller option; courses-only is never sold on Cloud (ladder 2026-12-12).
 * Desktop keeps the natural ladder, courses-only included.
 */
export function planOrder(cloud: boolean): PlanKey[] {
  return cloud ? ["cloud", "pro", "agency", "free"] : ["free", "starter", "cloud", "pro", "agency"];
}

// ── Goals → a real course + a plugin ───────────────────────────────────────

export interface GoalCourse {
  /** Course slug in the shared InfiniBot course catalog (/api/content/courses/:slug). */
  slug: string;
  title: string;
  /** One plain sentence. */
  blurb: string;
  /** Lowest plan that opens the whole course. */
  plan: PlanKey;
}

/** The course's cover picture (null when unknown; the card then draws its own art). */
export function courseCover(_slug: string): string | null {
  return null;
}

export interface GoalPick {
  course: GoalCourse;
  /** First-party plugin id worth turning on, or null when it's built in. */
  plugin: string | null;
  pluginName: string | null;
  /** "free" plugins ship to everyone; "pro" ones come with Pro. */
  pluginTier: "free" | "pro" | null;
}

/** The free course everyone can start, whatever they pick. */
export const START_HERE: GoalCourse = {
  slug: "start-here-infinibot",
  title: "Your AI Assistant in 20 Minutes",
  blurb: "Get InfiniBot running and get your first win today.",
  plan: "free",
};

/**
 * Slugs are real published courses (checked against the catalog on
 * 2026-11-27); onboarding-story.test.ts pins them so a rename shows up.
 */
export const GOAL_PICKS: Record<UseCaseId, GoalPick> = {
  business: {
    course: { slug: "infinibot-operator", title: "Run Your Business From One AI", blurb: "Hand daily jobs to AI helpers and get a morning brief.", plan: "starter" },
    plugin: "business-agency",
    pluginName: "Business & Agency",
    pluginTier: "free",
  },
  content: {
    course: { slug: "content-studio-flypic", title: "AI Content That Posts Itself", blurb: "Plan posts, make AI images and videos, then line them up to post.", plan: "starter" },
    plugin: "content-studio",
    pluginName: "Content Studio",
    pluginTier: "pro",
  },
  coding: {
    course: { slug: "ai-automation-masterclass", title: "Build Your First AI Agent", blurb: "Make real AI helpers step by step.", plan: "starter" },
    plugin: "infinicode",
    pluginName: "InfiniCode",
    pluginTier: "pro",
  },
  assistant: {
    course: { slug: "infinibot-operator", title: "Run Your Business From One AI", blurb: "Hand daily jobs to AI helpers and get a morning brief.", plan: "starter" },
    plugin: "discipline",
    pluginName: "Discipline",
    pluginTier: "free",
  },
  research: {
    course: { slug: "mastering-aeo-optimize-for-answer-engines-mq9kga38", title: "Get Recommended by ChatGPT", blurb: "Help AI answer engines find you and talk about you.", plan: "free" },
    plugin: "canvas-library",
    pluginName: "Canvas Library",
    pluginTier: "free",
  },
  trading: {
    course: START_HERE,
    plugin: "infinitrade",
    pluginName: "Infinitrade",
    pluginTier: "pro",
  },
  voice: {
    course: { slug: "infinibot-device-setup", title: "InfiniBot on Every Device", blurb: "Set it up on your computer, phone, voice and chat apps.", plan: "starter" },
    plugin: null,
    pluginName: null,
    pluginTier: null,
  },
  phones: {
    course: { slug: "droid-swarm-social-ops", title: "Let Your Phones Post for You", blurb: "Connect Android phones and post on a safe schedule.", plan: "starter" },
    plugin: "droid-swarm",
    pluginName: "Droid Swarm",
    pluginTier: "pro",
  },
  media: {
    course: { slug: "faceless-content-creation", title: "Faceless Videos That Get Watched", blurb: "Make short videos with AI pictures and voices.", plan: "free" },
    plugin: "flypic",
    pluginName: "FlyPic",
    pluginTier: "pro",
  },
  clinic: {
    course: { slug: "ai-business-use-cases", title: "6 AI Builds Real Businesses Need", blurb: "One real business build in every lesson.", plan: "starter" },
    plugin: "omniclinic",
    pluginName: "OmniClinic",
    pluginTier: "pro",
  },
  exploring: {
    course: START_HERE,
    plugin: null,
    pluginName: null,
    pluginTier: null,
  },
};

export function goalPick(id: UseCaseId | null | undefined): GoalPick {
  return (id && GOAL_PICKS[id]) || GOAL_PICKS.exploring;
}

/**
 * The course we start right away. Your goal's course when your plan opens
 * it; otherwise the free Start Here course now (the goal course is shown with
 * the plan that unlocks it, never silently dropped).
 */
export function courseToStart(goal: UseCaseId | null | undefined, plan: PlanKey): { start: GoalCourse; locked: GoalCourse | null } {
  const c = goalPick(goal).course;
  if (planIncludes(plan, c.plan)) return { start: c, locked: null };
  return { start: START_HERE, locked: c };
}

/** In-app route for a course (shared by desktop + Cloud). */
export function courseRoute(slug: string): string {
  return `/learn/${encodeURIComponent(slug)}`;
}

// ── Learning preference ────────────────────────────────────────────────────

/**
 * "on": courses and lesson prompts are part of the app. "light": the person
 * wants the system, not lessons; Courses and Resources fold into one "Learn"
 * entry and lesson prompts stay off the home screen. Set by the goal step,
 * changeable in Settings.
 */
export type LearningPref = "on" | "light";
export const LEARNING_PREF_KEY = "infinibot.learning.v1";
export const LEARNING_PREF_EVENT = "ib:learning-pref";

export function parseLearningPref(v: unknown): LearningPref {
  return v === "light" ? "light" : "on";
}

export function getLearningPref(storage: Pick<Storage, "getItem"> | null = safeStorage()): LearningPref {
  try {
    return parseLearningPref(storage?.getItem(LEARNING_PREF_KEY));
  } catch {
    return "on";
  }
}

export function setLearningPref(pref: LearningPref, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(LEARNING_PREF_KEY, pref);
  } catch {
    /* storage blocked */
  }
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(LEARNING_PREF_EVENT, { detail: { learning: pref } }));
  } catch {
    /* no window */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// ── Funnel events ──────────────────────────────────────────────────────────

export type FunnelEventName =
  | "ib.onboarding.step_view"
  | "ib.onboarding.goal_pick"
  | "ib.onboarding.course_start"
  | "ib.onboarding.first_win"
  | "ib.onboarding.complete"
  | "ib.onboarding.learning_pref"
  | "ib.promo.shown"
  | "ib.gate.shown"
  | "ib.gate.upgrade_click"
  | "ib.checkout.start"
  | "ib.learn.lesson_view"
  | "ib.learn.do_in_infinibot";

export interface FunnelEvent {
  name: FunnelEventName;
  props: Record<string, string | number | boolean | null>;
  at: number;
}

/** Fired on window for every funnel event (the business hub / analytics bridge listens). */
export const FUNNEL_EVENT = "ib:funnel";
export const FUNNEL_QUEUE_KEY = "infinibot.funnel.queue.v1";
const QUEUE_MAX = 100;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** Append to the bounded local queue (newest last). Pure over the storage passed in. */
export function queueFunnelEvent(storage: StorageLike | null, ev: FunnelEvent): FunnelEvent[] {
  let list: FunnelEvent[] = [];
  try {
    const raw = storage?.getItem(FUNNEL_QUEUE_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    if (Array.isArray(v)) list = v as FunnelEvent[];
  } catch {
    list = [];
  }
  list.push(ev);
  if (list.length > QUEUE_MAX) list = list.slice(list.length - QUEUE_MAX);
  try {
    storage?.setItem(FUNNEL_QUEUE_KEY, JSON.stringify(list));
  } catch {
    /* storage full / blocked */
  }
  return list;
}

type FunnelSink = (ev: FunnelEvent) => void | Promise<unknown>;
let sink: FunnelSink | null = null;

/** The host wires the real transport (gateway RPC / Cloud API) once it exists. */
export function setFunnelSink(fn: FunnelSink | null): void {
  sink = fn;
}

export function trackFunnel(name: FunnelEventName, props: FunnelEvent["props"] = {}): FunnelEvent {
  const ev: FunnelEvent = { name, props, at: Date.now() };
  let storage: StorageLike | null = null;
  try {
    storage = typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    storage = null;
  }
  queueFunnelEvent(storage, ev);
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FUNNEL_EVENT, { detail: ev }));
  } catch {
    /* no window (tests) */
  }
  try {
    void Promise.resolve(sink?.(ev)).catch(() => undefined);
  } catch {
    /* a broken sink never breaks onboarding */
  }
  return ev;
}

// ── Entitlements (read side; Cloud is the source of truth) ─────────────────

export interface Entitlements {
  plan: EntitlementPlan;
  courses: boolean;
  resources: boolean;
  plugins: string[] | "all";
  source: string;
}

export const FREE_ENTITLEMENTS: Entitlements = { plan: "free", courses: false, resources: false, plugins: [], source: "default" };

/** Accept only the documented shape; anything else reads as Free (never unlocks by accident). */
export function parseEntitlements(raw: unknown): Entitlements {
  const v = raw as Partial<Entitlements> | null;
  if (!v || typeof v !== "object") return FREE_ENTITLEMENTS;
  // "cloud" must be listed here or it reads as Free.
  const plans: EntitlementPlan[] = ["free", "starter", "cloud", "pro", "agency", "cloud-starter-legacy"];
  const plan = plans.includes(v.plan as EntitlementPlan) ? (v.plan as EntitlementPlan) : "free";
  const plugins = v.plugins === "all" ? "all" : Array.isArray(v.plugins) ? v.plugins.filter((x): x is string => typeof x === "string") : [];
  return {
    plan,
    courses: v.courses === true,
    resources: v.resources === true,
    plugins,
    source: typeof v.source === "string" ? v.source : "api",
  };
}
