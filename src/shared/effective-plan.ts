/**
 * THE effective-plan check: one answer to "does this member's plan already
 * include X?" that every upsell, lock, nudge, upgrade gate and checkout CTA
 * reads before it shows anything.
 *
 * Pure and dependency-free so the gateway (src/), the Cloud functions
 * (src/saas/cloud) and the control UI (ui/src, which imports it by relative
 * path) all run the very same table.
 *
 * Plan names reach us from three vocabularies; each has its own reader so a
 * name that means different things in two of them can never be mixed up:
 *
 *   ladder / Whop  free | starter | cloud | pro | agency
 *                  plus every alias ("Pro", "infinibot_pro", "plan:ceo", "vip" …)
 *                  → {@link canonicalTier}
 *   fleet          tenants.plan ids: free | starter (= the Cloud machine) |
 *                  pro | business | scale (= Agency) | ceo/owner (operator)
 *                  → {@link fleetTier}
 *   KV licence     the desktop/KinglyVault JWT plan: free | starter | ceo | vip
 *                  → {@link licenceTier}
 *
 * The alias table matches resolveEffectivePlan()/canonicalTier() on the
 * desktop release line (src/plugins/entitlements/effective-plan.ts), so both
 * lines map every plan name onto the same ladder.
 */

export type PlanTier = "free" | "starter" | "cloud" | "pro" | "agency";

export const PLAN_TIERS: readonly PlanTier[] = ["free", "starter", "cloud", "pro", "agency"];

export const TIER_RANK: Readonly<Record<PlanTier, number>> = {
  free: 0,
  starter: 1,
  cloud: 2,
  pro: 3,
  agency: 4,
};

export const TIER_NAMES: Readonly<Record<PlanTier, string>> = {
  free: "Free",
  starter: "Starter",
  cloud: "Cloud",
  pro: "Pro",
  agency: "Agency",
};

const TIER_ALIASES: Readonly<Record<string, PlanTier>> = {
  free: "free",
  none: "free",
  trial: "free",
  // Courses only
  starter: "starter",
  learn: "starter",
  courses: "starter",
  // Cloud (and its older names)
  cloud: "cloud",
  "cloud-starter": "cloud",
  "cloud-starter-legacy": "cloud",
  // Pro (and its older names)
  pro: "pro",
  ceo: "pro",
  gold: "pro",
  business: "pro",
  team: "pro",
  // Agency (and its older names, Cloud "scale", the operator)
  agency: "agency",
  scale: "agency",
  vip: "agency",
  founder: "agency",
  lifetime: "agency",
  owner: "agency",
  admin: "agency",
  operator: "agency",
  internal: "agency",
  unlimited: "agency",
};

function clean(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let v = raw.trim().toLowerCase().replace(/\s+/g, "_");
  if (!v) return null;
  v = v
    .replace(/^plan:/, "")
    .replace(/^infinibot[_-]/, "")
    .replace(/[_-]plan$/, "");
  return v.replace(/_/g, "-");
}

/**
 * Any ladder / Whop / KV plan name → ladder tier. Case, whitespace,
 * `infinibot_` / `plan:` prefixes and `_plan` suffixes are ignored. Unknown
 * strings are Free (never unlock by accident).
 */
export function canonicalTier(raw: unknown): PlanTier {
  const v = clean(raw);
  return (v && TIER_ALIASES[v]) || "free";
}

/**
 * Fleet `tenants.plan` id → ladder tier. Differs from {@link canonicalTier}
 * where the fleet kept historic ids: `starter` is the Cloud machine and the
 * operator's own `ceo` plan is above every public tier.
 */
export function fleetTier(raw: unknown): PlanTier {
  const v = clean(raw);
  if (!v) return "free";
  switch (v) {
    case "starter":
      return "cloud";
    case "ceo":
      return "agency";
    default:
      return TIER_ALIASES[v] ?? "free";
  }
}

/** KinglyVault licence plan (free | starter | ceo | vip, or a ladder name) → ladder tier. */
export function licenceTier(raw: unknown): PlanTier {
  return canonicalTier(raw);
}

/** The KinglyVault licence plan whose feature list a ladder tier includes. */
export type LicencePlan = "free" | "starter" | "ceo" | "vip";

export function licencePlanForTier(tier: PlanTier): LicencePlan {
  switch (tier) {
    case "starter":
    case "cloud":
      return "starter";
    case "pro":
      return "ceo";
    case "agency":
      return "vip";
    default:
      return "free";
  }
}

export function maxTier(...tiers: Array<PlanTier | null | undefined>): PlanTier {
  let best: PlanTier = "free";
  for (const t of tiers) if (t && TIER_RANK[t] > TIER_RANK[best]) best = t;
  return best;
}

/** True when a member on `have` already has everything `need` unlocks. */
export function planIncludes(have: PlanTier | null | undefined, need: PlanTier): boolean {
  return TIER_RANK[have ?? "free"] >= TIER_RANK[need];
}

/**
 * THE upsell decision. Which plan (if any) may we offer a member on `have` for
 * a feature that needs `need`?
 *
 *   null  no upsell: the plan already includes it (or nothing is gated here)
 *   tier  the plan to offer (always above `have`)
 */
export function upsellFor(
  have: PlanTier | null | undefined,
  need: PlanTier,
  opts: { ungated?: boolean } = {},
): PlanTier | null {
  if (opts.ungated) return null;
  if (planIncludes(have, need)) return null;
  // A "free" requirement the member somehow lacks is a sign-up, sold as Cloud.
  return need === "free" ? "cloud" : need;
}

/** The next public tier above `have` (capacity caps), or null at the top. */
export function nextTierAbove(have: PlanTier | null | undefined): PlanTier | null {
  const i = TIER_RANK[have ?? "free"];
  // Starter is courses only: more capacity always means a machine (Cloud).
  const next = PLAN_TIERS.slice(i + 1).find((t) => t !== "starter");
  return next ?? null;
}

// ── Checkout ─────────────────────────────────────────────────────────────────

/**
 * Fleet checkout ids in upgrade order (POST /api/whop-checkout {plan}). Finer
 * than the ladder: Business sits between Pro and Scale on the fleet.
 */
export const FLEET_CHECKOUT_ORDER = ["free", "starter", "pro", "business", "scale"] as const;

const OPERATOR_PLANS = new Set(["ceo", "owner", "operator", "internal", "unlimited"]);

/** Rank of a fleet plan id for checkout comparisons (ladder names accepted). */
export function fleetCheckoutRank(raw: unknown): number {
  const v = clean(raw);
  if (!v) return 0;
  const direct = (FLEET_CHECKOUT_ORDER as readonly string[]).indexOf(v);
  if (direct >= 0) return direct;
  // The operator's own plan is above every checkout.
  if (OPERATOR_PLANS.has(v)) return FLEET_CHECKOUT_ORDER.length;
  switch (fleetTier(v)) {
    case "cloud":
      return 1;
    case "pro":
      return 2;
    case "agency":
      return 4;
    default:
      return 0;
  }
}

/**
 * May a member on fleet plan `current` be sent to checkout for `target`?
 * False when `current` already is (or is above) `target` — the
 * checkout_already_owned case. Ladder keys (cloud / agency) are accepted for
 * `target` and mapped onto the fleet ids first.
 */
export function canCheckout(current: unknown, target: unknown): boolean {
  const t = clean(target);
  if (!t || t === "free") return false;
  const targetRank = fleetCheckoutRank(t === "cloud" ? "starter" : t === "agency" ? "scale" : t);
  return targetRank > fleetCheckoutRank(current);
}

/**
 * Same check from the UI side, where the member's plan is a ladder tier (the
 * effective plan) rather than a fleet id.
 */
export function canCheckoutTier(have: PlanTier | null | undefined, target: unknown): boolean {
  return canCheckout(checkoutIdForTier(have ?? "free") ?? "free", target);
}

/** Ladder tier → the fleet checkout id that sells it. */
export function checkoutIdForTier(tier: PlanTier): "starter" | "pro" | "scale" | null {
  switch (tier) {
    case "cloud":
      return "starter";
    case "pro":
      return "pro";
    case "agency":
      return "scale";
    default:
      return null;
  }
}
