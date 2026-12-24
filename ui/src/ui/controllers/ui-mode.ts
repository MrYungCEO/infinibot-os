/**
 * "Simple view" on / off (stored as "simple" / "advanced").
 *
 * Simple view on ("simple") is the calm sidebar: New chat, chat history, the
 * eight essentials (Chat, Voice, Tasks, Agents, App Builder, Memory, Files, Apps), the
 * user's pinned modules under Apps, and Settings — src/shared/nav-model.ts.
 * Simple view off ("advanced") is the full sidebar (every section, plugin
 * page and tool). In both, every page opens from ⌘K, Apps and deep links.
 *
 * The choice is a per-user server-side preference (`ui.mode.get` /
 * `ui.mode.set`, src/gateway/server-methods/ui-mode.ts) so it follows the
 * user across devices. localStorage is only a cache for the first paint.
 * Default is Simple for everyone; Advanced only when the user picks it.
 */

import type { Tab } from "../navigation";
import type { IconName } from "../icons";
import {
  NAV_ESSENTIALS,
  SETTINGS_HOME_TAB,
  SETTINGS_SECTIONS,
  type EssentialId,
  type ModuleId,
} from "../../../../src/shared/nav-model.js";

export type UiMode = "simple" | "advanced";

type ModeClient = { request: <T = unknown>(method: string, params?: unknown) => Promise<T> };

export const UI_MODE_CACHE_KEY = "infinibot.uiMode.v1";
export const UI_MODE_EVENT = "infinibot:ui-mode";

export function isUiMode(value: unknown): value is UiMode {
  return value === "simple" || value === "advanced";
}

function readCache(): UiMode | null {
  try {
    const v = globalThis.localStorage?.getItem(UI_MODE_CACHE_KEY);
    return isUiMode(v) ? v : null;
  } catch {
    return null;
  }
}

function writeCache(mode: UiMode): void {
  try {
    globalThis.localStorage?.setItem(UI_MODE_CACHE_KEY, mode);
  } catch {
    /* private mode / quota — the server copy is the source of truth */
  }
}

let _mode: UiMode | null = readCache();
let _hydrated = false;
/** Bumped by every local switch: a slower in-flight ui.mode.get must not undo it. */
let _localVersion = 0;
const _listeners = new Set<(mode: UiMode) => void>();

function emit(mode: UiMode): void {
  for (const fn of _listeners) {
    try {
      fn(mode);
    } catch {
      /* listener errors must not break the switch */
    }
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent(UI_MODE_EVENT, { detail: { mode } }));
  } catch {
    /* non-DOM test env */
  }
}

/**
 * Current mode. Before the gateway answers on a browser with no cache, the
 * calm Simple shell is shown (the handshake is ~100 ms locally); an existing
 * user's answer then flips it to Advanced once and the cache keeps it there.
 */
export function getUiMode(): UiMode {
  return _mode ?? "simple";
}

export function isSimpleMode(): boolean {
  return getUiMode() === "simple";
}

/** True once the gateway answered (or turned out not to know the method). */
export function uiModeHydrated(): boolean {
  return _hydrated;
}

export function onUiModeChange(fn: (mode: UiMode) => void): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

function isUnknownMethod(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? "").toLowerCase();
  return (
    msg.includes("unknown method") ||
    msg.includes("method not found") ||
    msg.includes("not allowed")
  );
}

/** Load the server-side preference (called once per connect). */
export async function hydrateUiMode(client: ModeClient | null | undefined): Promise<UiMode> {
  if (!client) return getUiMode();
  const startedAt = _localVersion;
  try {
    const res = await client.request<{ mode?: unknown }>("ui.mode.get", {});
    if (isUiMode(res?.mode) && startedAt === _localVersion) applyMode(res.mode);
  } catch (err) {
    // A gateway from before this feature: keep whatever the cache says, else
    // Simple (the default for everyone since 2026-12-11).
    if (isUnknownMethod(err) && !_mode && startedAt === _localVersion) applyMode("simple");
  } finally {
    _hydrated = true;
  }
  return getUiMode();
}

function applyMode(mode: UiMode): void {
  const changed = mode !== _mode;
  _mode = mode;
  writeCache(mode);
  if (changed) emit(mode);
}

/** Switch mode: optimistic locally, then persisted on the gateway. */
export async function setUiMode(mode: UiMode, client?: ModeClient | null): Promise<boolean> {
  _localVersion++;
  applyMode(mode);
  const c =
    client ??
    ((globalThis as { __infinibotGatewayClient?: ModeClient }).__infinibotGatewayClient || null);
  if (!c) return false;
  try {
    await c.request("ui.mode.set", { mode });
    return true;
  } catch (err) {
    console.warn("[ui-mode] ui.mode.set failed (kept locally):", err);
    return false;
  }
}

/** Test hook. */
export function __resetUiModeForTests(mode: UiMode | null = null): void {
  _mode = mode;
  _hydrated = false;
  _listeners.clear();
}

// ── Essentials nav ──────────────────────────────────────────────────────
//
// "simple" is now the Essentials sidebar (src/shared/nav-model.ts): seven
// plain-word entries, the user's pinned modules under Apps, Settings. Every
// other page still opens from ⌘K, the Apps page ("All features") and deep
// links — with no "You're in Simple mode" banner. "advanced" is "Show
// everything": the full sidebar.

export interface SimpleNavItem {
  /** Essential id (chat, voice, tasks, agents, memory, files, apps). */
  id: EssentialId;
  tab: Tab;
  label: string;
  icon: IconName;
}

/** The eight essentials, in sidebar order (plus pinned modules, Settings around them). */
export const SIMPLE_NAV_ITEMS: readonly SimpleNavItem[] = NAV_ESSENTIALS.map((e) => ({
  id: e.id,
  tab: e.tab as Tab,
  label: e.label,
  icon: e.icon as IconName,
}));

/** Tab the Settings gear opens: the 4-section Settings hub. */
export const SIMPLE_SETTINGS_TAB: Tab = SETTINGS_HOME_TAB as Tab;

/**
 * Pages that belong to the essentials (every tab inside an essential) and to
 * Settings. Used for filtering lists; nothing is ever hidden from ⌘K, Apps
 * or deep links.
 */
export const SIMPLE_TABS: ReadonlySet<Tab> = new Set<Tab>([
  ...NAV_ESSENTIALS.flatMap((e) => [e.tab, ...e.tabs, ...(e.also ?? [])] as Tab[]),
  SIMPLE_SETTINGS_TAB,
  ...SETTINGS_SECTIONS.flatMap((s) => [...s.tabs, ...(s.also ?? [])] as Tab[]),
]);

export function isSimpleTab(tab: Tab): boolean {
  return SIMPLE_TABS.has(tab);
}

/** Filter for any tab list in the given mode. */
export function filterTabsForMode<T extends Tab>(
  tabs: readonly T[],
  mode: UiMode = getUiMode(),
): T[] {
  return mode === "advanced" ? [...tabs] : tabs.filter((t) => isSimpleTab(t));
}

/**
 * The old "You're in Simple mode" banner. Retired with the essentials nav:
 * every page opens cleanly; module pages get the quieter "Pin to sidebar"
 * chip instead (renderModulePinChip). Kept so older callers compile.
 */
export function showSimpleModeBanner(_tab: Tab, _mode: UiMode = getUiMode()): boolean {
  return false;
}

// ── Discovery ───────────────────────────────────────────────────────────

export interface AdvancedFeature {
  id: string;
  /** Short name used in "Open <label>" chips. */
  label: string;
  /** One line for the Explore panel. */
  blurb: string;
  tab: Tab;
  /** Module the page lives in (its "Open in X · Pin to sidebar" chip). Null = an essential. */
  module: ModuleId | null;
  /** Words in a chat message that mean the user wants this feature. */
  match: RegExp;
}

/** Features chat can surface ("Open in X · Pin to sidebar"), most specific first. */
export const ADVANCED_FEATURES: readonly AdvancedFeature[] = [
  {
    id: "workflows",
    label: "Automations",
    blurb: "Workflows and schedules that run on their own.",
    tab: "workflows",
    module: "automations",
    match: /\b(automat\w*|workflows?|every (day|morning|week|hour)|recurring|cron)\b/i,
  },
  {
    id: "phones",
    label: "Phone calls",
    blurb: "An AI receptionist that answers and makes calls.",
    tab: "voice",
    module: null,
    match:
      /\b(phone calls?|call (me|my|people|customers)|receptionist|cold call\w*|phone numbers?|robovoice)\b/i,
  },
  {
    id: "trading",
    label: "Trading",
    blurb: "Charts, signals and broker accounts for markets.",
    tab: "infinitrade",
    module: "plugins",
    match: /\b(trad(e|es|ing)|stocks?|forex|futures|options trading|broker|tradingview)\b/i,
  },
  {
    id: "crypto",
    label: "Crypto",
    blurb: "Solana wallets, tokens and on-chain alerts.",
    tab: "solatrix",
    module: "plugins",
    match: /\b(crypto|solana|memecoins?|tokens? launch|crypto wallets?|on-?chain)\b/i,
  },
  {
    id: "business",
    label: "Business Hub",
    blurb: "Leads, clients, pipeline and campaigns in one place.",
    tab: "hub",
    module: "business",
    match: /\b(leads?|crm|clients?|sales pipeline|campaigns?|funnels?)\b/i,
  },
  {
    id: "inbox",
    label: "Inbox",
    blurb: "Read and answer your email with AI.",
    tab: "inbox",
    module: "inbox",
    match: /\b(e-?mails?|inbox|gmail)\b/i,
  },
  {
    id: "channels",
    label: "Channels",
    blurb: "Chat with InfiniBot on Telegram, WhatsApp, Discord and more.",
    tab: "channels",
    module: "inbox",
    match: /\b(telegram|whatsapp|discord|slack|imessage|sms)\b/i,
  },
  {
    id: "images",
    label: "Image & video studio",
    blurb: "Generate images and videos.",
    tab: "flypic",
    module: "content",
    match:
      /\b(generate (an? )?(image|picture|photo|video)s?|image studio|make (a|an) (video|image|picture))\b/i,
  },
  {
    id: "research",
    label: "Research",
    blurb: "Deep research reports with sources.",
    tab: "research",
    module: "research",
    match: /\b(deep research|research report)\b/i,
  },
  {
    id: "terminals",
    label: "Coding & terminals",
    blurb: "Coding agents, terminals and repos.",
    tab: "terminals",
    module: "coding",
    match: /\b(terminals?|shell|coding agents?|codex|claude code|git repo)\b/i,
  },
  {
    id: "plugins",
    label: "Plugins",
    blurb: "Add-ons for trading, business, content and more.",
    tab: "plugins",
    module: "plugins",
    match: /\b(plugins?|add-?ons?|marketplace)\b/i,
  },
];

/**
 * The feature a chat message is asking for, if any — Essentials mode only
 * (with Simple view off the sidebar already lists it) and never for a module already pinned.
 */
export function discoverFeature(
  text: string,
  mode: UiMode = getUiMode(),
  pinned: readonly string[] = [],
): AdvancedFeature | null {
  if (mode !== "simple") return null;
  const t = String(text ?? "");
  if (!t.trim()) return null;
  return (
    ADVANCED_FEATURES.find((f) => f.match.test(t) && (!f.module || !pinned.includes(f.module))) ?? null
  );
}

export function featureForTab(tab: Tab): AdvancedFeature | null {
  return ADVANCED_FEATURES.find((f) => f.tab === tab) ?? null;
}
