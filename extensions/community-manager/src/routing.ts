/**
 * Offer routing — pure, no LLM, no I/O. The rule:
 *
 *   everyone is directed somewhere: there is never "no next step".
 *
 * Offers are the community's own (Settings.offers): a product, a course, a role, a channel.
 * An intake answer can name an offer (`IntakeOption.offer`). An offer can be gated
 * (age / region / eligibility); members who fail a gate go to the offer's fallback.
 * Members with no clear interest get the default route (Settings.routing).
 *
 * Every lead gets a primary AND a secondary offer (the same one when the community has a
 * single offer) and a concrete next step. The control UI imports this file, so it stays
 * free of Node imports.
 */

import {
  NO_OFFER,
  type GateKind,
  type IntakeQuestion,
  type Offer,
  type OfferDef,
  type RoutedOffer,
  type RoutingSettings,
  type Settings,
} from "./contract.js";

export type { GateKind } from "./contract.js";
export type GateState = "pass" | "fail" | "unknown";

/**
 * interest          — went where their answer pointed
 * gate-<kind>-fail  — wanted a gated offer, failed that gate → the offer's fallback
 * gate-<kind>-unknown — wanted a gated offer, gate not answered → the offer's fallback
 * default           — no clear interest / incomplete intake → the default route
 * (Leads saved by older versions may carry other reason strings; labels fall back to the raw text.)
 */
export type RouteReason = string;

export function routeReasonLabel(reason: string, offers?: OfferDef[] | null): string {
  if (reason === "interest") return "Stated interest";
  if (reason === "gate-qualified") return "Gated offer · every gate passed";
  if (reason === "default") return "No clear interest / incomplete → default route";
  const m = /^gate-(age|region|capital)-(fail|unknown)$/.exec(reason);
  if (m) {
    const what = m[1] === "age" ? "age" : m[1] === "region" ? "region" : "eligibility";
    return m[2] === "fail" ? `Gated offer · ${what} not met → fallback` : `Gated offer · ${what} not confirmed → fallback`;
  }
  void offers;
  return reason;
}

export type OfferRoute = {
  primaryOffer: RoutedOffer;
  secondaryOffer: RoutedOffer;
  /** What the member is told to do next (never empty). */
  cta: string;
  reason: RouteReason;
  /** Qualification gates as answered (unknown = not answered / not asked). */
  gates: Record<GateKind, GateState>;
};

type RouteSettings = Partial<Pick<Settings, "channelMap" | "offerLinks" | "compliance" | "offers" | "routing">> | null | undefined;

const norm = (s: unknown) => String(s ?? "").toLowerCase();

/** A safe offer id from any label ("My Course!" → "my-course"). */
export function offerIdFrom(label: string): string {
  const id = norm(label).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return id || "offer";
}

/** The neutral offer every community falls back to when none is configured. */
export function startOffer(): OfferDef {
  return {
    id: "get-started",
    label: "Get started",
    step: "Read the rules and say hi in {where}",
    channelId: null,
    link: null,
    roleKey: null,
    gates: [],
    fallback: null,
    secondary: null,
    keywords: [],
    checklist: ["Welcome them", "Point them to the rules", "Ask what brought them here"],
  };
}

/** The community's offers, cleaned (never empty: an empty list becomes the neutral "Get started"). */
export function offersOf(s: RouteSettings): OfferDef[] {
  const raw = Array.isArray(s?.offers) ? s!.offers : [];
  const seen = new Set<string>();
  const out: OfferDef[] = [];
  for (const o of raw) {
    if (!o || typeof o !== "object" || typeof o.id !== "string" || !o.id.trim() || o.id === NO_OFFER || seen.has(o.id)) continue;
    seen.add(o.id);
    out.push({
      ...startOffer(),
      ...o,
      label: String(o.label || o.id),
      step: typeof o.step === "string" ? o.step : "",
      gates: Array.isArray(o.gates) ? o.gates.filter((g): g is GateKind => g === "age" || g === "region" || g === "capital") : [],
      keywords: Array.isArray(o.keywords) ? o.keywords.filter((k) => typeof k === "string" && k.trim()) : [],
      checklist: Array.isArray(o.checklist) ? o.checklist.filter((k) => typeof k === "string" && k.trim()) : [],
    });
  }
  return out.length ? out : [startOffer()];
}

export function offerById(s: RouteSettings, id: string | null | undefined): OfferDef | null {
  if (!id) return null;
  return offersOf(s).find((o) => o.id === id) ?? null;
}

/** id → label for every offer (unknown ids, e.g. from deleted offers, read as their id). */
export function offerLabels(s: RouteSettings): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of offersOf(s)) out[o.id] = o.label;
  return new Proxy(out, { get: (t, k) => (typeof k === "string" ? (t[k] ?? k) : undefined) });
}

export function offerLabel(s: RouteSettings, id: string): string {
  return offerById(s, id)?.label ?? id;
}

/** The default route, resolved against the offers that exist. */
export function defaultRoute(s: RouteSettings): { primaryOffer: RoutedOffer; secondaryOffer: RoutedOffer } {
  const offers = offersOf(s);
  const ids = offers.map((o) => o.id);
  const r: Partial<RoutingSettings> = s?.routing ?? {};
  const open = offers.filter((o) => !o.gates.length);
  const primary = r.defaultPrimary && ids.includes(r.defaultPrimary) ? r.defaultPrimary : (open[0] ?? offers[0]!).id;
  const secondary =
    r.defaultSecondary && ids.includes(r.defaultSecondary) && r.defaultSecondary !== primary
      ? r.defaultSecondary
      : (open.find((o) => o.id !== primary) ?? offers.find((o) => o.id !== primary) ?? offers[0]!).id;
  return { primaryOffer: primary, secondaryOffer: secondary };
}

/** Which qualification gate a question is (explicit `gate`, else inferred from id/label). */
export function gateOf(q: IntakeQuestion): GateKind | null {
  if (q.gate) return q.gate;
  const id = norm(q.id);
  const label = norm(q.label);
  if (id === "age" || /\b18\b|\bhow old\b|\bage\b/.test(label)) return "age";
  if (id === "region" || id === "country" || /\b(region|country|where do you live)\b/.test(label)) return "region";
  if (["capital", "funded", "eligibility", "broker", "trading"].includes(id) || /\b(funded|broker|capital|eligib\w*)\b|\$\s?\d+/.test(label)) {
    return "capital";
  }
  return null;
}

/** Whether an answer passes its gate (explicit `pass`, else inferred, failing closed). */
export function optionPasses(gate: GateKind, opt: { value: string; label: string; pass?: boolean }, blockedRegions: string[] = []): boolean {
  if (typeof opt.pass === "boolean") return opt.pass;
  const text = `${norm(opt.value)} ${norm(opt.label)}`;
  if (gate === "age") {
    if (/\bunder\b|<\s*\d|\bminor\b|\bno\b|\bnot\b|n't\b/.test(text)) return false;
    return /\byes\b|\d+\s*\+|\bover \d+\b|\badult\b|\bor older\b/.test(text);
  }
  if (gate === "region") {
    const blocked = blockedRegions.map(norm);
    if (blocked.includes(norm(opt.value)) || blocked.includes(norm(opt.label))) return false;
    return !/\bblocked\b|\bnot\b|\bno\b|n't\b|\bunsure\b/.test(text);
  }
  // eligibility: any negation or doubt fails closed.
  if (/\bno\b|\bnot\b|n't\b|\bnever\b|\bnone\b|\bunsure\b/.test(text)) return false;
  return /\$\s?\d+|\bcapital\b|\bactive\b|\bfunded\b|\byes\b|\beligible\b|\bready\b/.test(text);
}

function gateStates(questions: IntakeQuestion[], answers: Record<string, string>, blockedRegions: string[]): Record<GateKind, GateState> {
  const gates: Record<GateKind, GateState> = { age: "unknown", region: "unknown", capital: "unknown" };
  let regionAsked = false;
  for (const q of questions) {
    const g = gateOf(q);
    if (!g) continue;
    if (g === "region") regionAsked = true;
    const opt = q.options.find((o) => o.value === answers[q.id]);
    if (!opt) continue;
    const ok = optionPasses(g, opt, blockedRegions);
    // Any failing answer for a gate wins (fail closed).
    if (gates[g] !== "fail") gates[g] = ok ? "pass" : "fail";
  }
  // No region question configured: staff confirm the region by hand, so it doesn't block routing.
  if (!regionAsked && gates.region === "unknown") gates.region = "pass";
  return gates;
}

/** The interest the member stated: first answered option that names an existing offer. */
export function statedInterest(questions: IntakeQuestion[], answers: Record<string, string>, s?: RouteSettings): Offer {
  const ids = new Set(offersOf(s).map((o) => o.id));
  for (const q of questions) {
    const opt = q.options.find((o) => o.value === answers[q.id]);
    if (opt?.offer && (!s || ids.has(opt.offer))) return opt.offer;
  }
  return NO_OFFER;
}

/** Interest role key of an offer ("interest-<id>" unless the owner picked another key). */
export const roleKeyOf = (o: OfferDef): string => o.roleKey || `interest-${o.id}`;

/**
 * The route for a member. Total over every input: any questions, any (or no) answers,
 * any settings → a primary + secondary offer + a CTA.
 */
export function routeOffer(
  questions: IntakeQuestion[] | null | undefined,
  answers: Record<string, string> | null | undefined,
  settings?: RouteSettings,
): OfferRoute {
  const qs = Array.isArray(questions) ? questions.filter((q) => q && Array.isArray(q.options)) : [];
  const ans = answers && typeof answers === "object" ? answers : {};
  const offers = offersOf(settings);
  const gates = gateStates(qs, ans, settings?.compliance?.blockedRegions ?? []);
  const fallback = defaultRoute(settings);
  let interest = statedInterest(qs, ans, settings);
  // A signal for a gated offer (an answer tagged with it, or granting its interest role) wins over a
  // stated interest that is only that offer's fallback (or nothing): the gates then decide.
  const gated = offers.filter((o) => o.gates.length);
  for (const g of gated) {
    const signal = qs.some((q) => {
      const o = q.options.find((x) => x.value === ans[q.id]);
      return o?.offer === g.id || (o?.role != null && o.role === roleKeyOf(g));
    });
    if (signal && (interest === NO_OFFER || interest === (g.fallback ?? fallback.primaryOffer))) {
      interest = g.id;
      break;
    }
  }
  const target = offers.find((o) => o.id === interest) ?? null;
  let primary: string;
  let secondary: string | null = null;
  let reason: RouteReason;
  if (!target) {
    primary = fallback.primaryOffer;
    secondary = fallback.secondaryOffer;
    reason = "default";
  } else if (target.gates.length) {
    const failed = target.gates.find((g) => gates[g] !== "pass");
    if (failed) {
      primary = offers.some((o) => o.id === target.fallback) ? target.fallback! : fallback.primaryOffer;
      if (primary === target.id) primary = fallback.primaryOffer;
      reason = `gate-${failed}-${gates[failed] === "fail" ? "fail" : "unknown"}`;
    } else {
      primary = target.id;
      secondary = target.secondary ?? target.fallback;
      reason = "gate-qualified";
    }
  } else {
    primary = target.id;
    secondary = target.secondary;
    reason = "interest";
  }
  const primaryDef = offers.find((o) => o.id === primary);
  const pick = (id: string | null | undefined) => {
    const o = offers.find((x) => x.id === id && x.id !== primary);
    // Never suggest a gated offer as "also for you" unless its gates passed.
    return o && (!o.gates.length || o.gates.every((g) => gates[g] === "pass")) ? o.id : null;
  };
  const secondaryId =
    pick(secondary) ??
    pick(primaryDef?.secondary) ??
    pick(fallback.primaryOffer) ??
    pick(fallback.secondaryOffer) ??
    offers.find((o) => o.id !== primary && !o.gates.length)?.id ??
    primary;
  return { primaryOffer: primary, secondaryOffer: secondaryId, reason, gates, cta: buildCta(primary, secondaryId, settings) };
}

/** True when the member may get the interest role of this gated offer (age gate confirmed when required). */
export function mayGetGatedRole(route: OfferRoute, offer: OfferDef): boolean {
  return !offer.gates.includes("age") || route.gates.age === "pass";
}

function where(offer: OfferDef, settings?: RouteSettings): string {
  const link = (offer.link ?? settings?.offerLinks?.[offer.id] ?? "").trim();
  const channel = offer.channelId ? `<#${offer.channelId}>` : settings?.channelMap?.["start-here"] ? `<#${settings.channelMap["start-here"]}>` : "";
  if (channel && link) return `${channel} · ${link}`;
  return channel || link || "#start-here";
}

/** One-line next step for an offer (the owner's own copy; links come from settings only). */
export function offerStep(offerId: RoutedOffer, settings?: RouteSettings): string {
  const offer = offerById(settings, offerId) ?? { ...startOffer(), id: offerId, label: offerId };
  const at = where(offer, settings);
  const tpl = offer.step?.trim() || `${offer.label}: {where}`;
  return tpl.includes("{where}") ? tpl.replace(/\{where\}/g, at) : `${tpl}: ${at}`;
}

export function buildCta(primary: RoutedOffer, secondary: RoutedOffer, settings?: RouteSettings): string {
  const first = offerStep(primary, settings);
  return secondary && secondary !== primary ? `${first}\nAlso for you: ${offerStep(secondary, settings)}` : first;
}

/** Footer appended to the welcome DM so even members who never finish intake have a route. */
export function defaultRouteFooter(settings?: RouteSettings): string {
  const r = defaultRoute(settings);
  const first = `Not sure where to start? ${offerStep(r.primaryOffer, settings)}`;
  return r.secondaryOffer !== r.primaryOffer ? `${first}\nAnd: ${offerStep(r.secondaryOffer, settings)}` : first;
}

/**
 * Welcome DM text: `{offers}` places the default route, `{name}` and `{server}` are filled in.
 * Anything without `{offers}` gets the default route appended, unless it already names every
 * default offer's label.
 */
export function renderWelcomeDm(template: string, name: string, settings?: (RouteSettings & { guildName?: string | null }) | null): string {
  const footer = defaultRouteFooter(settings);
  const body = (template || "").replace(/\{name\}/g, name).replace(/\{server\}/g, settings?.guildName || "the server");
  if (body.includes("{offers}")) return body.replace(/\{offers\}/g, footer);
  const r = defaultRoute(settings);
  const labels = [r.primaryOffer, r.secondaryOffer].map((id) => offerLabel(settings, id).toLowerCase());
  if (labels.every((l) => body.toLowerCase().includes(l))) return body;
  return `${body.trim()}\n\n${footer}`;
}

/** The member-facing intake completion message (always names an offer + next step). */
export function intakeCompleteMessage(route: Pick<OfferRoute, "primaryOffer" | "cta">, hot: boolean, labels: Record<RoutedOffer, string>): string {
  const label = labels[route.primaryOffer] ?? route.primaryOffer;
  const head = hot ? `You're all set! Someone from the team will reach out shortly about ${label}.` : `You're all set! Your best next step is ${label}.`;
  return `${head}\n${route.cta}`;
}

export type MatrixRow = { id: string; who: string; route: OfferRoute };

/**
 * "Who goes where" for the current questionnaire: synthetic members per offer (and, for gated
 * offers, per failed gate), run through the real router. The last row is the fallback.
 */
export function routingMatrix(questions: IntakeQuestion[], settings?: RouteSettings): MatrixRow[] {
  const blocked = settings?.compliance?.blockedRegions ?? [];
  const offers = offersOf(settings);
  const interestAnswer = (offer: OfferDef): Record<string, string> | null => {
    const ordered = [...questions.filter((q) => !gateOf(q)), ...questions.filter((q) => gateOf(q))];
    for (const q of ordered) {
      const o = q.options.find((x) => x.offer === offer.id);
      if (o) return { [q.id]: o.value };
    }
    for (const q of ordered) {
      const o = q.options.find((x) => x.role === roleKeyOf(offer));
      if (o) return { [q.id]: o.value };
    }
    return null;
  };
  const gateAnswers = (want: Partial<Record<GateKind, boolean>>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const q of questions) {
      const g = gateOf(q);
      if (!g || want[g] === undefined) continue;
      const o = q.options.find((x) => optionPasses(g, x, blocked) === want[g]);
      if (o) out[q.id] = o.value;
    }
    return out;
  };
  const out: MatrixRow[] = [];
  for (const offer of offers) {
    const interest = interestAnswer(offer);
    if (!interest) continue;
    if (!offer.gates.length) {
      out.push({ id: offer.id, who: `Interested in ${offer.label}`, route: routeOffer(questions, interest, settings) });
      continue;
    }
    const all = Object.fromEntries(offer.gates.map((g) => [g, true])) as Partial<Record<GateKind, boolean>>;
    out.push({ id: `${offer.id}:ok`, who: `${offer.label} · every gate passed`, route: routeOffer(questions, { ...interest, ...gateAnswers(all) }, settings) });
    const asked = new Set(questions.map(gateOf).filter(Boolean));
    for (const g of offer.gates) {
      if (!asked.has(g)) continue;
      out.push({
        id: `${offer.id}:${g}`,
        who: `${offer.label} · ${g === "capital" ? "eligibility" : g} not met`,
        route: routeOffer(questions, { ...interest, ...gateAnswers({ ...all, [g]: false }) }, settings),
      });
    }
  }
  out.push({ id: "fallback", who: "Fallback · unknown, low score or incomplete intake", route: routeOffer(questions, {}, settings) });
  return out;
}
