/**
 * Pinned sidebar modules ("Add to sidebar" under Apps).
 *
 * Server-side per-user preference (`ui.modules.get` / `.set` / `.pin`,
 * src/gateway/server-methods/ui-modules.ts) stored next to ui.mode, so the
 * user's apps follow them across devices. localStorage is only a first-paint
 * cache. With nothing stored, the gateway answers with the onboarding goal's
 * defaults (money → Business + Content Studio, automate → Automations +
 * Inbox & Channels, basics → none).
 */

import {
  NAV_MODULES,
  isModuleId,
  isNavGoal,
  pagePinId,
  sanitizePinIds,
  tabOfPagePin,
  type ModuleId,
  type PinId,
  type NavGoal,
  type NavModule,
} from "../../../../src/shared/nav-model.js";

type Client = { request: <T = unknown>(method: string, params?: unknown) => Promise<T> };

export const NAV_MODULES_CACHE_KEY = "infinibot.navModules.v1";
export const NAV_MODULES_EVENT = "infinibot:nav-modules";

interface Snapshot {
  /** Module ids and "page:<tab>" pins (Pin to Simple view), one list. */
  pinned: PinId[];
  goal: NavGoal;
}

function readCache(): Snapshot | null {
  try {
    const raw = globalThis.localStorage?.getItem(NAV_MODULES_CACHE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { pinned?: unknown; goal?: unknown };
    return { pinned: sanitizePinIds(v.pinned), goal: isNavGoal(v.goal) ? v.goal : "basics" };
  } catch {
    return null;
  }
}

function writeCache(s: Snapshot): void {
  try {
    globalThis.localStorage?.setItem(NAV_MODULES_CACHE_KEY, JSON.stringify(s));
  } catch {
    /* private mode — the gateway copy is the source of truth */
  }
}

let _snap: Snapshot = readCache() ?? { pinned: [], goal: "basics" };
let _localVersion = 0;

function emit(): void {
  try {
    globalThis.dispatchEvent?.(new CustomEvent(NAV_MODULES_EVENT, { detail: { ..._snap } }));
  } catch {
    /* non-DOM test env */
  }
}

function apply(next: Snapshot): void {
  const changed = next.goal !== _snap.goal || next.pinned.join() !== _snap.pinned.join();
  _snap = { pinned: [...next.pinned], goal: next.goal };
  writeCache(_snap);
  if (changed) emit();
}

export function pinnedModuleIds(): ModuleId[] {
  return _snap.pinned.filter(isModuleId);
}

/** Single pages pinned to the Simple view, in the user's order. */
export function pinnedPageTabs(): string[] {
  return _snap.pinned.map((id) => tabOfPagePin(id)).filter((t): t is string => !!t);
}

export function isPagePinned(tab: string): boolean {
  return _snap.pinned.includes(pagePinId(tab));
}

export function pinnedModules(): NavModule[] {
  const set = new Set(_snap.pinned);
  return NAV_MODULES.filter((m) => set.has(m.id));
}

export function isModulePinned(id: string): boolean {
  return _snap.pinned.includes(id as ModuleId);
}

export function navGoal(): NavGoal {
  return _snap.goal;
}

function gatewayClient(client?: Client | null): Client | null {
  return client ?? ((globalThis as { __infinibotGatewayClient?: Client }).__infinibotGatewayClient || null);
}

/** Load the server-side pins (once per connect). Older gateways keep the cache. */
export async function hydrateNavModules(client: Client | null | undefined): Promise<ModuleId[]> {
  if (!client) return pinnedModuleIds();
  const startedAt = _localVersion;
  try {
    const res = await client.request<{ pinned?: unknown; goal?: unknown }>("ui.modules.get", {});
    if (startedAt === _localVersion) {
      apply({ pinned: sanitizePinIds(res?.pinned), goal: isNavGoal(res?.goal) ? res.goal : "basics" });
    }
  } catch {
    /* gateway without ui.modules.*: local cache only */
  }
  return pinnedModuleIds();
}

/** "Add to sidebar" / "Remove from sidebar": optimistic, then saved per user. */
export async function setModulePinned(id: ModuleId, pinned: boolean, client?: Client | null): Promise<boolean> {
  if (!isModuleId(id)) return false;
  _localVersion++;
  const next = pinned ? [..._snap.pinned, id] : _snap.pinned.filter((m) => m !== id);
  apply({ pinned: sanitizePinIds(next), goal: _snap.goal });
  return pinRemote(id, pinned, client);
}

async function pinRemote(id: PinId, pinned: boolean, client?: Client | null): Promise<boolean> {
  const c = gatewayClient(client);
  if (!c) return false;
  try {
    await c.request("ui.modules.pin", { id, pinned });
    return true;
  } catch (err) {
    console.warn("[nav-modules] ui.modules.pin failed (kept locally):", err);
    return false;
  }
}

/** "Pin to Simple view" / "Unpin": one page, same store as modules. */
export async function setPagePinned(tab: string, pinned: boolean, client?: Client | null): Promise<boolean> {
  const id = pagePinId(tab);
  if (!sanitizePinIds([id]).length) return false;
  _localVersion++;
  const next = pinned ? [..._snap.pinned.filter((p) => p !== id), id] : _snap.pinned.filter((p) => p !== id);
  apply({ pinned: sanitizePinIds(next), goal: _snap.goal });
  return pinRemote(id, pinned, client);
}

/** Reorder pinned pages (drag in the Simple sidebar): saved with ui.modules.set. */
export async function reorderPagePins(tabs: readonly string[], client?: Client | null): Promise<boolean> {
  _localVersion++;
  const mods = _snap.pinned.filter(isModuleId);
  const want = tabs.map((t) => pagePinId(t)).filter((id) => _snap.pinned.includes(id));
  const rest = _snap.pinned.filter((p) => !isModuleId(p) && !want.includes(p as never));
  apply({ pinned: sanitizePinIds([...mods, ...want, ...rest]), goal: _snap.goal });
  const c = gatewayClient(client);
  if (!c) return false;
  try {
    await c.request("ui.modules.set", { pinned: _snap.pinned });
    return true;
  } catch (err) {
    console.warn("[nav-modules] ui.modules.set failed (kept locally):", err);
    return false;
  }
}

export function onNavModulesChange(fn: () => void): () => void {
  const h = () => fn();
  globalThis.addEventListener?.(NAV_MODULES_EVENT, h);
  return () => globalThis.removeEventListener?.(NAV_MODULES_EVENT, h);
}

/** Test hook. */
export function __resetNavModulesForTests(pinned: PinId[] = [], goal: NavGoal = "basics"): void {
  _snap = { pinned: [...pinned], goal };
  _localVersion = 0;
}
