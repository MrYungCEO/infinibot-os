/**
 * Plan picker plumbing for onboarding: read the account's plan (the Cloud
 * entitlement contract, GET /api/me/entitlements) and start a checkout for a
 * plan on the ladder. Every start fires `ib.checkout.start {plan, from}`.
 *
 * Checkout is Whop only. Cloud, Pro and Agency on InfiniBot Cloud use the in-app
 * Whop flow (cloud/upgrade.ts; Agency = Cloud tier "scale"). Courses-only (`starter`)
 * is sold ONLY in the desktop app: off Cloud, starter and
 * Cloud open the Cloud app's checkout straight away (/app/?checkout=<plan>&ck_build=desktop,
 * sign in once, then Whop). On Cloud a starter ask sells Cloud (every course + Cloud).
 */
import type { GatewayBrowserClient } from "../gateway";
import { cloudApiBase, isCloudBuild } from "../cloud/cloud-env";
import { getClerkToken } from "../saas-clerk";
import { openUpgrade } from "../cloud/upgrade";
import { desktopCheckoutUrl } from "../learn-content/plans";
import { FREE_ENTITLEMENTS, parseEntitlements, trackFunnel, type Entitlements, type PlanKey } from "./story";

/** Ladder plan → Cloud checkout key (Cloud, Pro, Agency = "scale"). Courses-only is desktop-only. */
export const CLOUD_CHECKOUT_TIER: Partial<Record<PlanKey, "cloud" | "pro" | "scale">> = { cloud: "cloud", pro: "pro", agency: "scale" };

export const PUBLIC_PRICING_URL = "https://infinibotos.com/pricing";

export function pricingUrlFor(plan: PlanKey, from: string, onCloud = cloud()): string {
  const base = onCloud && typeof window !== "undefined" ? new URL("/pricing/", window.location.origin).toString() : PUBLIC_PRICING_URL;
  const u = new URL(base);
  u.searchParams.set("plan", plan);
  u.searchParams.set("from", from);
  return u.toString();
}

function cloud(): boolean {
  try {
    return isCloudBuild();
  } catch {
    return false;
  }
}

/** The signed-in account's entitlements; Free when unknown (never unlocks by accident). */
export async function loadEntitlements(client: GatewayBrowserClient | null, timeoutMs = 4000): Promise<Entitlements> {
  const withTimeout = <T,>(p: Promise<T>) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs))]);
  if (cloud()) {
    try {
      const token = await getClerkToken();
      const res = await withTimeout(fetch(`${cloudApiBase()}/me/entitlements`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
      if (res.ok) return parseEntitlements(await res.json());
    } catch {
      /* fall through */
    }
  }
  // Desktop / self-host: the gateway caches the account's entitlements (device link).
  const supported = (c: GatewayBrowserClient) => typeof (c as { supports?: unknown }).supports !== "function" || (c as { supports: (m: string) => boolean }).supports("account.entitlements");
  if (client && supported(client)) {
    try {
      return parseEntitlements(await withTimeout(client.request("account.entitlements", {})));
    } catch {
      /* older gateway: Free */
    }
  }
  return FREE_ENTITLEMENTS;
}

export type CheckoutResult = { ok: true; via: "upgrade" | "pricing" | "none" } | { ok: false; error: string };

/** Call straight from the click (tabs open synchronously so popup blockers allow them). */
export async function openPlanCheckout(plan: PlanKey, from: string): Promise<CheckoutResult> {
  if (plan === "free") return { ok: true, via: "none" };
  const onCloud = cloud();
  // Courses-only is never sold on the web: a starter ask on Cloud sells Cloud (every course + Cloud).
  if (onCloud && plan === "starter") plan = "cloud";
  trackFunnel("ib.checkout.start", { plan, from });
  // Cloud checkout tiers: Pro → "pro", Agency → "scale" (labelled Agency everywhere in the UI).
  const tier = CLOUD_CHECKOUT_TIER[plan];
  if (onCloud && tier) {
    const r = await openUpgrade(tier, { source: from });
    return r.ok ? { ok: true, via: "upgrade" } : { ok: false, error: r.error };
  }
  try {
    const url = !onCloud && (plan === "starter" || plan === "cloud") ? desktopCheckoutUrl(plan, from) : pricingUrlFor(plan, from);
    window.open(url, "_blank", "noopener,noreferrer");
    return { ok: true, via: "pricing" };
  } catch {
    return { ok: false, error: "The plan page didn't open. Try again." };
  }
}
