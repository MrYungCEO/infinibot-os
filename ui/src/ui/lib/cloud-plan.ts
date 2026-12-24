/**
 * The member's InfiniBot Cloud plan, as this tab learned it.
 *
 *   coarse  the fleet resolve (fleet-connect.ts): no tier name, only machine
 *           facts (daily limit = Free, always-on = Pro or above, sleeps = Cloud)
 *   exact   GET /api/me `plan` (tenants.plan), once it answers
 *
 * An exact plan is never overwritten by a later coarse guess (every wake
 * re-runs the resolve). Read through lib/effective-plan.ts — this module only
 * stores it. No Lit, no license.ts import (license.ts reads it).
 */
import { canonicalTier, fleetTier, type PlanTier } from "../../../../src/shared/effective-plan.js";

declare global {
  interface Window {
    __INFINIBOT_PLAN__?: string;
    __INFINIBOT_ENTITLEMENTS__?: { plan?: string; planName?: string; mode?: string } | null;
  }
}

/** Fired on window whenever the Cloud plan this tab knows changes. */
export const CLOUD_PLAN_EVENT = "infinibot:plan-changed";

let exactKnown = false;

/** Publish the tenant's plan id. `exact` = it came from /api/me (tenants.plan). */
export function setCloudPlan(raw: string | null | undefined, opts: { exact?: boolean } = {}): void {
  if (typeof window === "undefined" || typeof raw !== "string" || !raw.trim()) return;
  if (exactKnown && !opts.exact) return;
  if (opts.exact) exactKnown = true;
  const prev = window.__INFINIBOT_PLAN__;
  window.__INFINIBOT_PLAN__ = raw;
  if (prev !== raw) {
    try {
      window.dispatchEvent(new CustomEvent(CLOUD_PLAN_EVENT, { detail: { plan: raw } }));
    } catch {
      /* no DOM events (node tests) */
    }
  }
}

/** Ladder tier of the serverless entitlements (the $7 learning plan has no machine). */
function entitlementsTier(ent: Window["__INFINIBOT_ENTITLEMENTS__"]): PlanTier | null {
  if (!ent) return null;
  const name = ent.planName ?? "";
  if (/starter/i.test(name) && !/cloud/i.test(name)) return "starter";
  if (!ent.plan) return name ? canonicalTier(name) : null;
  return fleetTier(ent.plan);
}

/** The Cloud plan as a ladder tier, or null when this tab hasn't learned one. */
export function cloudPlanTier(): PlanTier | null {
  if (typeof window === "undefined") return null;
  const raw = window.__INFINIBOT_PLAN__;
  if (typeof raw === "string" && raw.trim()) return fleetTier(raw);
  return entitlementsTier(window.__INFINIBOT_ENTITLEMENTS__);
}

/** Test helper. */
export function __resetCloudPlanForTests(): void {
  exactKnown = false;
  if (typeof window !== "undefined") {
    delete window.__INFINIBOT_PLAN__;
    delete window.__INFINIBOT_ENTITLEMENTS__;
  }
}
