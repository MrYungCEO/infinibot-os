/**
 * The one promo config the app reads (onboarding plan picker, the app banner,
 * locked gates). None built in; a host can
 * swap in what the Cloud serves with setActivePromos() (e.g. after reading
 * /api/promo), otherwise these built-in values apply.
 *
 * Rules: a promo shows only while now < endsAt and hides by itself after.
 * No invented "was" price: we only ever show the real price.
 */

export interface Promo {
  id: string;
  /** Plan key on the ladder this promo applies to. */
  plan: "free" | "starter" | "pro" | "agency";
  badge: string;
  /** One plain line. */
  headline: string;
  /** Real price in whole dollars per month. */
  price: number;
  /** ISO time the promo ends (UTC). */
  endsAt: string;
}

/** Built-in promos: none. */
let promos: Promo[] = [];

export function setActivePromos(list: readonly Promo[]): void {
  promos = list.filter((p) => p && typeof p.endsAt === "string" && Number.isFinite(Date.parse(p.endsAt)));
}

/** The live promo for a plan, or null (ended, or none). */
export function promoFor(plan: string, now = Date.now()): Promo | null {
  return promos.find((p) => p.plan === plan && now < Date.parse(p.endsAt)) ?? null;
}

/** "3d 4h left", "5h 12m left", "12m left"; "" once ended. */
export function countdownLabel(endsAt: string, now = Date.now()): string {
  const ms = Date.parse(endsAt) - now;
  if (!(ms > 0)) return "";
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d}d ${h}h left`;
  if (h > 0) return `${h}h ${mm}m left`;
  return `${Math.max(1, mm)}m left`;
}
