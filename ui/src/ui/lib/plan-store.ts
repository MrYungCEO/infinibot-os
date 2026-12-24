/**
 * THE plan in the UI (desktop / self-host): one cached copy of the gateway's
 * `account.plan.status` (src/plugins/entitlements/effective-plan.ts) that every
 * plan-gated surface reads — the Plugins card, the account menu, plugin locks.
 *
 * Refreshes itself on: first use, window focus / tab visible (throttled), the
 * gateway's `account.plan.changed` event, the desktop shell's account switch
 * (`window.desktopAccounts.onChanged`), a licence change and a checkout return.
 * "Refresh plan" calls {@link refreshPlan} (desktop: re-mints the active
 * account's token first, then asks the gateway to re-check every source).
 *
 * Subscribers get the new value; a window event `ib-plan-changed` lets views
 * that list per-plugin locks reload them.
 */
import type { GatewayBrowserClient } from "../gateway";
import { awaitGatewayClient, getGatewayClient } from "../gateway-client";

export type PlanTier = "free" | "starter" | "cloud" | "pro" | "agency";

export type EffectivePlanView = {
  tier: PlanTier;
  name: string;
  owner: boolean;
  source: "owner" | "account" | "kv-plugins" | "kv-licence" | "none";
  state: "valid" | "grace" | "none";
  allPlugins: boolean;
  upgrade: boolean;
  account: { email: string | null; source: string } | null;
  graceEndsAt: string | null;
  warn: string | null;
  checkedAt: string;
};

export type DesktopAccount = {
  id: string;
  email: string | null;
  name: string | null;
  avatarUrl: string | null;
  plan: string | null;
  lastRefreshAt: number | null;
  error: string | null;
  active: boolean;
};

export type DesktopAccountsView = { activeId: string | null; accounts: DesktopAccount[] };

export type DesktopAccountsBridge = {
  list: () => Promise<DesktopAccountsView>;
  add: () => Promise<{ ok: boolean; error?: string }>;
  switchTo: (id: string) => Promise<{ ok: boolean; error?: string }>;
  signOut: (id?: string) => Promise<{ ok: boolean; error?: string }>;
  refresh: () => Promise<{ ok: boolean; error?: string }>;
  onChanged?: (cb: (view: DesktopAccountsView | null) => void) => () => void;
};

const FOCUS_MIN_MS = 60_000;

let current: EffectivePlanView | null = null;
let loading: Promise<EffectivePlanView | null> | null = null;
let lastLoadAt = 0;
const listeners = new Set<(p: EffectivePlanView | null) => void>();
let installed = false;
let unsubGateway: (() => void) | null = null;
let gatewayFor: GatewayBrowserClient | null = null;

/** Desktop shell's data-source switch (electron/preload.js window.desktopDataSource). */
export type DesktopDataSourceBridge = {
  get(): Promise<{ source: "local" | "cloud" }>;
  set(source: "local" | "cloud"): Promise<{ ok: boolean; source: "local" | "cloud" }>;
  onChanged?(cb: (v: { source: "local" | "cloud" }) => void): () => void;
};

export function desktopDataSource(): DesktopDataSourceBridge | null {
  const w = window as unknown as { desktopDataSource?: DesktopDataSourceBridge };
  return w.desktopDataSource && typeof w.desktopDataSource.get === "function" ? w.desktopDataSource : null;
}

export function desktopAccounts(): DesktopAccountsBridge | null {
  const w = window as unknown as { desktopAccounts?: DesktopAccountsBridge };
  return w.desktopAccounts && typeof w.desktopAccounts.list === "function" ? w.desktopAccounts : null;
}

export function currentPlan(): EffectivePlanView | null {
  return current;
}

function emit(): void {
  for (const fn of listeners) {
    try {
      fn(current);
    } catch {
      /* listener error */
    }
  }
  window.dispatchEvent(new CustomEvent("ib-plan-changed", { detail: current }));
}

async function gw(client?: GatewayBrowserClient | null): Promise<GatewayBrowserClient | null> {
  return client ?? getGatewayClient() ?? (await awaitGatewayClient(8_000).catch(() => null));
}

function supports(c: GatewayBrowserClient, m: string): boolean {
  const s = (c as { supports?: (m: string) => boolean }).supports;
  return typeof s !== "function" || s.call(c, m);
}

function watchGateway(c: GatewayBrowserClient): void {
  if (gatewayFor === c) return;
  unsubGateway?.();
  gatewayFor = c;
  const sub = (c as { subscribe?: (fn: (evt: { event?: string }) => void) => () => void }).subscribe;
  if (typeof sub !== "function") return;
  unsubGateway = sub.call(c, (evt) => {
    if (evt?.event === "account.plan.changed") void loadPlan({ force: true });
  });
}

/** Read the plan (cached; `force` asks the gateway again). */
export async function loadPlan(
  opts: { force?: boolean; client?: GatewayBrowserClient | null } = {},
): Promise<EffectivePlanView | null> {
  installAutoRefresh();
  if (current && !opts.force) return current;
  if (loading) return loading;
  loading = (async () => {
    const c = await gw(opts.client);
    if (!c || !supports(c, "account.plan.status")) return current;
    watchGateway(c);
    try {
      const next = await c.request<EffectivePlanView>("account.plan.status", {});
      const changed = JSON.stringify(next) !== JSON.stringify(current);
      current = next ?? null;
      lastLoadAt = Date.now();
      if (changed) emit();
    } catch {
      /* keep the last known plan */
    }
    return current;
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/**
 * "Refresh plan": desktop re-mints the active account's plan token, then the
 * gateway re-checks every source; the UI updates in place.
 */
export async function refreshPlan(
  client?: GatewayBrowserClient | null,
): Promise<{ plan: EffectivePlanView | null; error: string | null }> {
  let error: string | null = null;
  const desk = desktopAccounts();
  if (desk) {
    const r = await desk.refresh().catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (!r.ok && r.error && r.error !== "No account signed in") error = r.error;
  }
  const lic = (window as unknown as { license?: { refresh?: () => Promise<unknown> } }).license;
  if (lic?.refresh) await lic.refresh().catch(() => undefined);
  const c = await gw(client);
  if (c && supports(c, "account.plan.refresh")) {
    await c.request("account.plan.refresh", {}).catch(() => undefined);
  }
  const plan = await loadPlan({ force: true, client: c });
  return { plan, error };
}

export function subscribePlan(fn: (p: EffectivePlanView | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function installAutoRefresh(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const onFocus = () => {
    if (Date.now() - lastLoadAt < FOCUS_MIN_MS) return;
    void loadPlan({ force: true });
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") onFocus();
  });
  // Desktop: account switched / added / signed out → the gateway file changed.
  desktopAccounts()?.onChanged?.(() => {
    void (async () => {
      const c = await gw();
      if (c && supports(c, "account.plan.refresh")) {
        await c.request("account.plan.refresh", {}).catch(() => undefined);
      }
      await loadPlan({ force: true });
    })();
  });
  // Desktop licence changed (sign-in callback, checkout return).
  const lic = (window as unknown as { license?: { onChanged?: (cb: () => void) => () => void } }).license;
  lic?.onChanged?.(() => void loadPlan({ force: true }));
  // Any surface that finished a checkout / redeemed something.
  window.addEventListener("ib-checkout-returned", () => void refreshPlan());
}

/** Tests only. */
export function __resetPlanStoreForTests(): void {
  current = null;
  loading = null;
  lastLoadAt = 0;
  listeners.clear();
  unsubGateway?.();
  unsubGateway = null;
  gatewayFor = null;
  installed = false;
}
