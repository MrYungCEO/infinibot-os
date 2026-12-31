/**
 * THE plan this InfiniBot runs with — the one answer every gate reads.
 *
 * Desktop / self-host can learn the member's plan from several signed sources:
 *
 *   owner      the signed owner grant for this machine (./owner-grant.ts)
 *   account    the InfiniBot account token Cloud signs (account-entitlements.json):
 *              Starter, Cloud, Pro, Agency
 *   kv-plugins a KinglyVault plugin / plan token linked to this install
 *              (plugin-entitlements.json)
 *   kv-licence the KinglyVault plan licence the desktop shell signed in with
 *              (INFINIBOT_LICENSE_JWT), verified with the plan-licence key
 *
 * The plan is the HIGHEST tier any live source grants (a member holding an old
 * KV CEO plan and a Cloud Pro gets Pro, never less). Plan names from every
 * source go through {@link canonicalTier} so "pro", "Pro", "infinibot_pro",
 * "plan:ceo" and the Cloud tier "scale" can never disagree again.
 *
 * Served by the `account.entitlements` RPC; the Plugins page card, the plugin
 * locks (entitlementFor), Learn locks and the free nudges all read it.
 */
import {
  accountState,
  readAccountCache,
  type AccountState,
} from "../../license/account-entitlements.js";
import { resolveEntitlements, type Entitlements } from "../../open-core/hosted-compat/plans/resolve.js";
import { ownerGrantSummary } from "./owner-grant.js";
import { desktopLicenceState, readEntitlementFile, tokenState, type TokenState } from "./store.js";

export type PlanTier = "free" | "starter" | "cloud" | "pro" | "agency";

export const TIER_RANK: Record<PlanTier, number> = {
  free: 0,
  starter: 1,
  cloud: 2,
  pro: 3,
  agency: 4,
};

export const TIER_NAMES: Record<PlanTier, string> = {
  free: "Free",
  starter: "Starter",
  cloud: "Cloud",
  pro: "Pro",
  agency: "Agency",
};

const TIER_ALIASES: Record<string, PlanTier> = {
  free: "free",
  none: "free",
  trial: "free",
  starter: "starter",
  learn: "starter",
  courses: "starter",
  cloud: "cloud",
  "cloud-starter": "cloud",
  "cloud-starter-legacy": "cloud",
  pro: "pro",
  ceo: "pro",
  gold: "pro",
  business: "pro",
  team: "pro",
  agency: "agency",
  scale: "agency",
  vip: "agency",
  founder: "agency",
  lifetime: "agency",
  owner: "agency",
  admin: "agency",
};

/**
 * Any plan / tier string from any source → the ladder tier. Case, whitespace,
 * `infinibot_` / `infinibot-` / `plan:` prefixes and `_plan` suffixes are ignored.
 * Unknown strings are Free (never unlock by accident).
 */
export function canonicalTier(raw: unknown): PlanTier {
  if (typeof raw !== "string") return "free";
  let v = raw.trim().toLowerCase().replace(/\s+/g, "_");
  v = v
    .replace(/^plan:/, "")
    .replace(/^infinibot[_-]/, "")
    .replace(/[_-]plan$/, "");
  v = v.replace(/_/g, "-");
  return TIER_ALIASES[v] ?? "free";
}

export function maxTier(a: PlanTier, b: PlanTier): PlanTier {
  return TIER_RANK[b] > TIER_RANK[a] ? b : a;
}

export type PlanSourceId = "owner" | "account" | "kv-plugins" | "kv-licence";

export type PlanSourceView = {
  source: PlanSourceId;
  tier: PlanTier;
  state: "valid" | "grace" | "expired" | "invalid" | "none";
  email: string | null;
};

export type EffectivePlan = {
  tier: PlanTier;
  name: string;
  owner: boolean;
  /** Which source decided the tier ("none" = Free, nothing linked). */
  source: PlanSourceId | "none";
  state: "valid" | "grace" | "none";
  /** Every first-party Pro plugin unlocked. */
  allPlugins: boolean;
  /** Show upgrade prompts (below Pro and not the owner). */
  upgrade: boolean;
  account: { email: string | null; source: PlanSourceId } | null;
  graceEndsAt: string | null;
  warn: string | null;
  sources: PlanSourceView[];
  entitlements: Entitlements;
  checkedAt: string;
};

function tierFromKvToken(ts: TokenState): PlanTier {
  if (!("claims" in ts)) return "free";
  let tier: PlanTier = "free";
  for (const e of ts.claims.ent) {
    if (e.p !== "*") continue;
    // `plan:ceo` / `plan:vip` / `admin` / `sandbox` … — a plan-wide item is at least Pro.
    const t = canonicalTier(e.src);
    tier = maxTier(tier, t === "free" || TIER_RANK[t] < TIER_RANK.pro ? "pro" : t);
  }
  if (ts.claims.plan !== undefined) tier = maxTier(tier, canonicalTier(ts.claims.plan));
  return tier;
}

function kvView(source: PlanSourceId, ts: TokenState): PlanSourceView {
  const live = ts.state === "valid" || ts.state === "grace";
  return {
    source,
    tier: live ? tierFromKvToken(ts) : "free",
    state: ts.state,
    email: "claims" in ts ? (ts.claims.email ?? null) : null,
  };
}

function accountView(st: AccountState): PlanSourceView & { ent: Entitlements | null } {
  if (st.state === "valid" || st.state === "grace") {
    return {
      source: "account",
      tier: canonicalTier(st.entitlements.plan),
      state: st.state,
      email: st.claims.email ?? null,
      ent: st.entitlements,
    };
  }
  return {
    source: "account",
    tier: "free",
    state: st.state === "expired" ? "expired" : st.state === "invalid" ? "invalid" : "none",
    email: null,
    ent: null,
  };
}

export function resolveEffectivePlan(
  now = Date.now(),
  env: NodeJS.ProcessEnv = process.env,
): EffectivePlan {
  const owner = Boolean(ownerGrantSummary(now, env)?.active);
  const acct = accountView(accountState(readAccountCache(env).token, now));
  const kvPlugins = kvView("kv-plugins", tokenState(readEntitlementFile(env).token, now));
  const kvLicence = kvView("kv-licence", desktopLicenceState(now, env));
  const sources: PlanSourceView[] = [
    { source: acct.source, tier: acct.tier, state: acct.state, email: acct.email },
    kvPlugins,
    kvLicence,
  ];

  // Highest live tier wins; on a tie the earlier source (the Cloud account) decides.
  let winner: PlanSourceView | null = null;
  for (const s of sources) {
    if (s.state !== "valid" && s.state !== "grace") continue;
    if (s.tier === "free") continue;
    if (!winner || TIER_RANK[s.tier] > TIER_RANK[winner.tier]) winner = s;
  }
  let tier: PlanTier = winner?.tier ?? "free";

  // Entitlements object (courses / plugins / limits): Cloud's own when the
  // account decided the plan; otherwise the ladder's entitlements for the tier.
  let entitlements: Entitlements;
  if (winner?.source === "account" && acct.ent && !owner) {
    entitlements = acct.ent;
  } else {
    entitlements = resolveEntitlements(
      tier === "free" ? [] : [{ source: "kinglyvault", plan: tier }],
      { now, owner },
    );
  }
  if (owner) tier = maxTier(tier, "agency");

  const grace = sources.find((s) => s === winner && s.state === "grace");
  const graceEndsAt = grace ? graceEnd(grace.source, now, env) : null;
  return {
    tier,
    name: owner ? "Owner" : TIER_NAMES[tier],
    owner,
    source: owner ? "owner" : (winner?.source ?? "none"),
    state: winner ? (winner.state === "grace" ? "grace" : "valid") : owner ? "valid" : "none",
    allPlugins: owner || TIER_RANK[tier] >= TIER_RANK.pro || entitlements.plugins === "all",
    upgrade: !owner && TIER_RANK[tier] < TIER_RANK.pro,
    account: winner ? { email: winner.email, source: winner.source } : null,
    graceEndsAt,
    warn: grace
      ? "Offline right now. Your saved plan keeps working until InfiniBot can check it again."
      : null,
    sources,
    entitlements,
    checkedAt: new Date(now).toISOString(),
  };
}

function graceEnd(source: PlanSourceId, now: number, env: NodeJS.ProcessEnv): string | null {
  if (source === "account") {
    const st = accountState(readAccountCache(env).token, now);
    return st.state === "grace" ? new Date(st.graceEndsAt).toISOString() : null;
  }
  const ts =
    source === "kv-plugins"
      ? tokenState(readEntitlementFile(env).token, now)
      : desktopLicenceState(now, env);
  return ts.state === "grace" ? new Date(ts.graceEndsAt).toISOString() : null;
}
