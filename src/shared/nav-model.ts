/**
 * One navigation definition for every InfiniBot surface — desktop (Electron),
 * Cloud web, the mobile web shell and the gateway (prefs RPC, ui_navigate).
 *
 * Three layers instead of two modes (docs: nav-reduction-plan-2026-12-17):
 *   1. Essentials — eight plain-word entries, always in the sidebar.
 *   2. Modules    — ~10 opt-in groups of pages a user pins under "Apps"
 *                   ("Add to sidebar"; per-user, server-side: ui.modules.*).
 *   3. Everything — ⌘K, the Apps page's "All features" list and every deep
 *                   link still open any page. Nothing is removed.
 *
 * "Show everything" (ui.mode = "advanced") is the old Advanced sidebar.
 *
 * Pure data + pure functions over plain string tab ids: no DOM, no Lit and no
 * gateway imports, so the UI, the gateway and tests all read the same table.
 */

// ── Layer 1: essentials ─────────────────────────────────────────────────────

export type EssentialId =
  | "chat"
  | "voice"
  | "tasks"
  | "agents"
  | "memory"
  | "files"
  | "apps"
  | "workspace";

export interface NavEssential {
  id: EssentialId;
  label: string;
  /** Icon name from ui/src/ui/icons.ts (SVG, never emoji). */
  icon: string;
  /** Tab the entry opens. */
  tab: string;
  /** Pages shown as tabs inside this essential (first = default). */
  tabs: readonly string[];
  /** Labels for those in-page tabs. */
  tabLabels?: Readonly<Record<string, string>>;
  /** Other routes that light this entry up (retired/legacy ids, sub-pages). */
  also?: readonly string[];
  /** One plain line (tooltips, mobile "More" sheet). */
  blurb: string;
}

export const NAV_ESSENTIALS: readonly NavEssential[] = [
  {
    id: "chat",
    label: "Chat",
    icon: "messageSquare",
    tab: "webchat",
    tabs: ["webchat"],
    also: ["chat", "grid", "sessions"],
    blurb: "Talk to your AI. Every conversation starts here.",
  },
  {
    id: "voice",
    label: "Voice",
    icon: "mic",
    tab: "voice",
    tabs: ["voice"],
    also: ["voicecommands", "robovoice"],
    blurb: "Talk out loud — one tap from anywhere.",
  },
  {
    id: "tasks",
    label: "Tasks",
    icon: "squareCheck",
    tab: "projects",
    tabs: ["projects", "schedule"],
    tabLabels: { projects: "Projects & board", schedule: "Schedule" },
    also: ["cron", "databases"],
    blurb: "Things your AI is working on: projects, the task board and the schedule.",
  },
  {
    id: "agents",
    label: "Agents",
    icon: "bot",
    tab: "agents",
    tabs: ["agents", "mesh", "activity"],
    tabLabels: { agents: "Your agents", mesh: "Live map", activity: "Activity" },
    blurb: "Your AI team, what each one is doing and a live map of them.",
  },
  {
    // Internal id/tab stay "workspace" (routes, RPCs, storage keys); the label is App Builder.
    id: "workspace",
    label: "App Builder",
    icon: "fileCode",
    tab: "workspace",
    tabs: ["workspace"],
    also: ["vcs"],
    blurb: "Build and preview apps with an AI coder: file tree, code, live preview.",
  },
  {
    id: "memory",
    label: "Memory",
    icon: "brain",
    tab: "memory",
    // The Memory page already has its own Agents / Memory / Knowledge graph
    // sub-tabs (/knowledge-graph → /memory?view=graph): no second strip.
    tabs: ["memory"],
    also: ["knowledge-graph"],
    blurb: "What your AI knows about you and your business.",
  },
  {
    id: "files",
    label: "Files",
    icon: "folder",
    tab: "notes",
    tabs: ["notes", "files"],
    tabLabels: { notes: "Documents", files: "Files" },
    also: ["directories", "documents"],
    blurb: "Documents, notes and files in one place.",
  },
  {
    id: "apps",
    label: "Apps",
    icon: "layoutGrid",
    tab: "modules",
    tabs: ["modules"],
    blurb: "Your apps, plus every other feature InfiniBot has.",
  },
];

/** Mobile bottom tab bar: four essentials + More (the rest open in a sheet). */
export const MOBILE_TAB_BAR: readonly (EssentialId | "more")[] = [
  "chat",
  "voice",
  "tasks",
  "agents",
  "more",
];

// ── Layer 2: modules ────────────────────────────────────────────────────────

export type ModuleId =
  | "automations"
  | "content"
  | "business"
  | "inbox"
  | "research"
  | "coding"
  | "computer"
  | "local-ai"
  | "plugins"
  | "home"
  | "owner";

export interface NavModule {
  id: ModuleId;
  label: string;
  icon: string;
  /** One line under the name on the Apps page. */
  blurb: string;
  /** Pages, the first is what "Open" lands on. */
  tabs: readonly string[];
  /** Routes that belong to the module but aren't listed (legacy ids, sub-views). */
  also?: readonly string[];
  /** Tab id prefixes that belong here (plugin pages: infinitrade-*, solatrix-*). */
  prefixes?: readonly string[];
  /** Lines drawn on the module's mockup preview card. */
  preview: readonly string[];
  /** Owner/agency tooling: listed last, never a default pick. */
  owner?: boolean;
}

export const NAV_MODULES: readonly NavModule[] = [
  {
    id: "automations",
    label: "Automations",
    icon: "automation",
    blurb: "Workflows, autonomous goals and prompts that run on their own.",
    tabs: ["workflows", "autonomy", "prompt-templates"],
    preview: ["Every morning 8:00", "Summarise inbox", "Post to Telegram"],
  },
  {
    id: "content",
    label: "Content Studio",
    icon: "clapperboard",
    blurb: "Pages, content intelligence, images, video and sites.",
    tabs: [
      "content-pages",
      "content-intel",
      "content-journal",
      "flypic",
      "apps",
      "sites",
      "design",
      "storyboard",
      "canvas",
      "whiteboard",
      "monsoon-studio",
    ],
    also: ["image-studio"],
    preview: ["3 reels scheduled", "Top hook: 41% retention", "New carousel draft"],
  },
  {
    id: "business",
    label: "Business",
    icon: "briefcase",
    blurb: "Leads, CRM, campaigns and revenue in one hub.",
    tabs: [
      "hub",
      "business-hq",
      "business",
      "command-ceo",
      "clients",
      "funnels",
      "opportunities",
      "products",
      "people-network",
    ],
    also: [
      "leads",
      "pipeline",
      "campaigns",
      "qualifier",
      "command-ops",
      "agency-daily",
      "agency-operations",
      "agency-topology",
      "decisions",
      "risks",
      "commitments",
      "people",
      "product-portfolio",
    ],
    preview: ["12 new leads today", "Pipeline $18,400", "Campaign: 4.2% reply"],
  },
  {
    id: "inbox",
    label: "Inbox & Channels",
    icon: "inbox",
    blurb: "Email plus Telegram, Discord, WhatsApp and more, answered by AI.",
    tabs: ["inbox", "channels"],
    also: ["email", "emails", "reply-inbox", "comms", "messages"],
    preview: ["Inbox: 3 need you", "Telegram connected", "Draft reply ready"],
  },
  {
    id: "research",
    label: "Research & Reports",
    icon: "search",
    blurb: "Deep research with sources, and the reports your agents write.",
    tabs: ["research", "reports"],
    preview: ["Market scan: 24 sources", "Weekly report ready", "PDF exported"],
  },
  {
    id: "coding",
    label: "Coding",
    icon: "terminal",
    blurb: "Terminals, coding agents, repos and the Dev Officer (App Builder is in the sidebar).",
    tabs: ["terminals", "cdo", "issues", "repos"],
    also: ["inficode", "coders"],
    preview: ["claude-code: tests pass", "3 repos, 1 deploy ready", "Dev Officer: verified"],
  },
  {
    id: "computer",
    label: "Browser & Computer",
    icon: "monitor",
    blurb: "Let AI drive a browser, your desktop and Android devices.",
    tabs: ["browser", "android-ops"],
    preview: ["Browser tab attached", "Filling the form…", "Screenshot saved"],
  },
  {
    id: "local-ai",
    label: "Local AI",
    icon: "server",
    blurb: "Local models, Ollama, hardware and your other machines.",
    tabs: ["federation", "local-models", "ollama", "hardware", "instances", "nodes"],
    also: ["robopark"],
    preview: ["GPU 62% · 14 GB free", "qwen local: 480 tok/s", "2 devices linked"],
  },
  {
    id: "plugins",
    label: "Plugins",
    icon: "puzzle",
    blurb: "Add-ons for trading, clinics, crypto, CAD and more.",
    tabs: [
      "plugins",
      "infinitrade",
      "omniclinic",
      "solatrix",
      "solidcraft",
      "droid-swarm",
      "community",
      "blackvault",
      "part-scan",
      "discipline",
      "vault",
    ],
    also: ["focus", "kinglyvault"],
    prefixes: ["infinitrade-", "solatrix-", "oc-"],
    preview: ["Infinitrade: 2 signals", "OmniClinic connected", "Marketplace: 40 add-ons"],
  },
  {
    id: "home",
    label: "Dashboard & Learn",
    icon: "house",
    blurb: "Your dashboard, daily review, guided lessons and docs.",
    tabs: ["dashboard", "daily-review", "learn", "docs"],
    also: ["overview", "systems"],
    preview: ["Today: 6 tasks done", "Lesson 2 of 5", "Daily review ready"],
  },
  {
    id: "owner",
    label: "Owner & Pro tools",
    icon: "crown",
    blurb: "Launch panel, run reviews, logs and debug.",
    tabs: ["launch-panel", "reviews", "logs", "config"],
    also: ["oversight", "subagents", "debug", "components"],
    preview: ["Run review: 98% verified", "Launch panel armed", "Logs: 0 errors"],
    owner: true,
  },
];

// ── Settings: 12 sections → 4 ───────────────────────────────────────────────

export type SettingsSectionId = "account" | "ai" | "connections" | "data";

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  icon: string;
  blurb: string;
  /** Pages in this section, in order (first = where the section opens). */
  tabs: readonly string[];
  tabLabels: Readonly<Record<string, string>>;
  also?: readonly string[];
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: "account",
    label: "Account & plan",
    icon: "person",
    blurb: "Your profile, usage and plan, and who else can use it.",
    tabs: ["profiles", "credits", "access", "users"],
    tabLabels: {
      profiles: "Profile",
      credits: "Usage & plans",
      access: "Team & access",
      users: "Users",
    },
    also: ["budget", "storage"],
  },
  {
    id: "ai",
    label: "AI & models",
    icon: "sparkles",
    blurb: "Sign in with Claude, ChatGPT and other AI accounts, API keys and model choice.",
    tabs: ["setup", "apikeys"],
    tabLabels: { setup: "AI connections & models", apikeys: "API keys" },
  },
  {
    id: "connections",
    label: "Connections",
    icon: "plug",
    blurb: "Channels, MCP servers, skills and your phone.",
    tabs: ["channels", "mcp", "skills", "mobile"],
    tabLabels: {
      channels: "Channels",
      mcp: "MCP servers",
      skills: "Skills",
      mobile: "Devices & mobile",
    },
    also: ["mobilepage"],
  },
  {
    id: "data",
    label: "Data & backup",
    icon: "database",
    blurb: "Backups, moving to another computer, and how InfiniBot looks.",
    tabs: ["transfer", "appearance"],
    tabLabels: { transfer: "Backup & transfer", appearance: "Appearance" },
    also: ["backups"],
  },
];

/** The Settings hub route (the gear button). */
export const SETTINGS_HOME_TAB = "settings";

// ── Onboarding goal → starting modules ──────────────────────────────────────

export type NavGoal = "money" | "automate" | "basics";

export const GOAL_DEFAULT_MODULES: Readonly<Record<NavGoal, readonly ModuleId[]>> = {
  money: ["business", "content"],
  automate: ["automations", "inbox"],
  basics: [],
};

const MONEY_USE_CASES = new Set(["business", "content", "media", "trading", "phones", "clinic"]);
const AUTOMATE_USE_CASES = new Set(["assistant", "coding", "research"]);

export function isNavGoal(v: unknown): v is NavGoal {
  return v === "money" || v === "automate" || v === "basics";
}

/**
 * The goal a user's onboarding answers add up to. A literal goal id (the /ai
 * quiz writes "money" / "automate" / "basics") wins; otherwise the first
 * use case that maps to one; nothing picked → basics.
 */
export function goalForUseCases(useCases: readonly string[] | null | undefined): NavGoal {
  const list = useCases ?? [];
  const literal = list.find(isNavGoal);
  if (literal) return literal;
  for (const u of list) {
    if (MONEY_USE_CASES.has(u)) return "money";
    if (AUTOMATE_USE_CASES.has(u)) return "automate";
  }
  return "basics";
}

export function defaultModulesForGoal(goal: NavGoal): ModuleId[] {
  return [...GOAL_DEFAULT_MODULES[goal]];
}

const MODULE_IDS = new Set<string>(NAV_MODULES.map((m) => m.id));

export function isModuleId(v: unknown): v is ModuleId {
  return typeof v === "string" && MODULE_IDS.has(v);
}

/** Known module ids only, de-duplicated, registry order. */
export function sanitizeModuleIds(raw: unknown): ModuleId[] {
  if (!Array.isArray(raw)) return [];
  const want = new Set(raw.filter(isModuleId));
  return NAV_MODULES.map((m) => m.id).filter((id) => want.has(id));
}

// ── Page pins ("Pin to Simple view") ───────────────────────────────────────
//
// The same per-user store as modules (ui.modules.*): a pinned single page is
// stored as "page:<tab>" next to the module ids, so "Add to sidebar" on the
// Apps page and "Pin to Simple view" in the full menu are one mechanism.

export const PAGE_PIN_PREFIX = "page:";
export type PagePinId = `page:${string}`;
export type PinId = ModuleId | PagePinId;
/** Most single pages one user can pin (keeps the Simple sidebar calm). */
export const MAX_PAGE_PINS = 12;

const PAGE_PIN_RE = /^page:[a-z0-9][a-z0-9-]{0,63}$/;

export function isPagePinId(v: unknown): v is PagePinId {
  return typeof v === "string" && PAGE_PIN_RE.test(v);
}

export function isPinId(v: unknown): v is PinId {
  return isModuleId(v) || isPagePinId(v);
}

export function pagePinId(tab: string): PagePinId {
  return `${PAGE_PIN_PREFIX}${tab}` as PagePinId;
}

export function tabOfPagePin(id: string): string | null {
  return isPagePinId(id) ? id.slice(PAGE_PIN_PREFIX.length) : null;
}

/**
 * Modules (registry order) then pinned pages (the user's order), known ids
 * only, de-duplicated, at most MAX_PAGE_PINS pages.
 */
export function sanitizePinIds(raw: unknown): PinId[] {
  if (!Array.isArray(raw)) return [];
  const pages: PagePinId[] = [];
  for (const v of raw) {
    if (isPagePinId(v) && !pages.includes(v) && pages.length < MAX_PAGE_PINS) pages.push(v);
  }
  return [...sanitizeModuleIds(raw), ...pages];
}

export function moduleById(id: string): NavModule | undefined {
  return NAV_MODULES.find((m) => m.id === id);
}

export function essentialById(id: string): NavEssential | undefined {
  return NAV_ESSENTIALS.find((e) => e.id === id);
}

export function settingsSectionById(id: string): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((s) => s.id === id);
}

// ── Redirect map: every route → its home in the new nav ─────────────────────

export type NavHome =
  | { kind: "essential"; id: EssentialId }
  | { kind: "settings"; id: SettingsSectionId | "home" }
  | { kind: "module"; id: ModuleId };

/**
 * Where a page lives in the new nav: the essential, Settings section or module
 * whose entry lights up (and whose "Open in X · Pin to sidebar" chip shows).
 * Essentials win over Settings, Settings over modules. Null = not catalogued
 * (the route-coverage test keeps that list empty for every Tab id).
 */
export function navHomeForTab(tab: string): NavHome | null {
  for (const e of NAV_ESSENTIALS) {
    if (e.tab === tab || e.tabs.includes(tab) || e.also?.includes(tab))
      return { kind: "essential", id: e.id };
  }
  if (tab === SETTINGS_HOME_TAB) return { kind: "settings", id: "home" };
  for (const s of SETTINGS_SECTIONS) {
    if (s.tabs.includes(tab) || s.also?.includes(tab)) return { kind: "settings", id: s.id };
  }
  for (const m of NAV_MODULES) {
    if (
      m.tabs.includes(tab) ||
      m.also?.includes(tab) ||
      m.prefixes?.some((p) => tab.startsWith(p))
    ) {
      return { kind: "module", id: m.id };
    }
  }
  return null;
}

/** The module a page belongs to (null for essentials, Settings and unknown pages). */
export function moduleForTab(tab: string): NavModule | null {
  const home = navHomeForTab(tab);
  return home?.kind === "module" ? (moduleById(home.id) ?? null) : null;
}

/**
 * New plain-word URLs. Each resolves to an existing tab, so old links keep
 * working and the new names work too. Roots must already be app routes
 * (tasks, settings) so the Cloud's legacy-redirect list doesn't change.
 */
export const NAV_ALIAS_PATHS: Readonly<Record<string, string>> = {
  "/tasks": "projects",
  "/settings/account": "profiles",
  "/settings/ai": "setup",
  "/settings/connections": "channels",
  "/settings/data": "transfer",
  "/app-builder": "workspace",
};
