/**
 * The Customize page's data: read everything customizable in one shape, and validate a
 * submitted shape into a settings patch. Pure (the UI imports it for client-side checks).
 *
 * Validation rules: ids are slugs, links are https only, Discord ids are snowflakes, text is
 * length-capped, at least one offer always exists, the default route points at real offers,
 * gated offers' fallbacks point at real non-gated offers. Nothing is ever invented.
 */

import {
  CHANNEL_PURPOSES,
  NO_OFFER,
  TEMPLATE_IDS,
  type ChannelPurpose,
  type Customization,
  type GateKind,
  type KnowledgeSource,
  type OfferDef,
  type PermissionSettings,
  type PersonaSettings,
  type RulesSettings,
  type Settings,
  type StructureSettings,
} from "./contract.js";
import { normalizeAutoResponses } from "./autoresponder.js";
import { defaultRoute, offerIdFrom, offersOf, startOffer } from "./routing.js";
import { validateQuestions } from "./scoring.js";

const SNOWFLAKE = /^\d{3,25}$/;
const txt = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const https = (v: unknown): string | null => {
  const t = txt(v, 300);
  return /^https:\/\/[^\s<>"]+$/.test(t) ? t : null;
};
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "").trim()).filter((x) => SNOWFLAKE.test(x)))].slice(0, 50) : []);
const words = (v: unknown, max = 30): string[] =>
  Array.isArray(v) ? [...new Set(v.map((x) => txt(x, 80)).filter(Boolean))].slice(0, max) : [];

export function customizationOf(s: Settings, communityId: string): Customization {
  const r = defaultRoute(s);
  return {
    communityId,
    template: s.template ?? "custom",
    offers: offersOf(s),
    routing: { defaultPrimary: r.primaryOffer, defaultSecondary: r.secondaryOffer === r.primaryOffer ? null : r.secondaryOffer },
    questions: s.questions,
    welcomeDm: s.welcomeDm,
    greetingIntro: s.greetingIntro ?? "",
    greetingLinks: s.greetingLinks ?? [],
    rules: s.rules ?? { title: "Server rules", items: [], showInStartHere: false },
    autoResponses: s.autoResponses ?? [],
    persona: s.persona ?? { name: "Community assistant", tone: "friendly and concise", instructions: "", language: "en" },
    knowledge: s.knowledge ?? [],
    permissions: s.permissions ?? { managerRoleIds: [], ticketRoleIds: [], agent: { moderate: true, post: true, dm: true } },
    structure: s.structure ?? { channels: {}, roles: {} },
    moderation: s.moderation,
    disclaimer: s.compliance.disclaimer,
    guide: {
      buyingKeywords: s.guide?.buyingKeywords ?? [],
      gatedKeywords: s.guide?.gatedKeywords ?? [],
      qualifiedKeywords: s.guide?.qualifiedKeywords ?? [],
    },
  };
}

export type CustomizeIssue = { field: string; message: string };

function cleanOffers(raw: unknown, issues: CustomizeIssue[]): OfferDef[] {
  const list = Array.isArray(raw) ? raw.slice(0, 25) : [];
  const out: OfferDef[] = [];
  const seen = new Set<string>();
  for (const [i, o] of list.entries()) {
    if (!o || typeof o !== "object") continue;
    const x = o as Partial<OfferDef>;
    const label = txt(x.label, 80);
    if (!label) {
      issues.push({ field: `offers.${i}.label`, message: "Every offer needs a name." });
      continue;
    }
    let id = offerIdFrom(txt(x.id, 40) || label);
    if (id === NO_OFFER) id = "offer-none";
    while (seen.has(id)) id = `${id}-2`;
    seen.add(id);
    const link = x.link == null || x.link === "" ? null : https(x.link);
    if (x.link && !link) issues.push({ field: `offers.${i}.link`, message: `"${label}": links must start with https://` });
    const channelId = x.channelId && SNOWFLAKE.test(String(x.channelId)) ? String(x.channelId) : null;
    out.push({
      id,
      label,
      step: txt(x.step, 300) || `${label}: {where}`,
      channelId,
      link,
      roleKey: txt(x.roleKey, 60).replace(/[^a-z0-9_-]/gi, "-").toLowerCase() || null,
      gates: (Array.isArray(x.gates) ? x.gates : []).filter((g): g is GateKind => g === "age" || g === "region" || g === "capital"),
      fallback: txt(x.fallback, 40) || null,
      secondary: txt(x.secondary, 40) || null,
      keywords: words(x.keywords),
      checklist: words(x.checklist, 12).map((c) => c.slice(0, 120)),
    });
  }
  if (!out.length) out.push(startOffer());
  const valid = new Set(out.map((o) => o.id));
  for (const o of out) {
    if (o.fallback && (!valid.has(o.fallback) || o.fallback === o.id)) o.fallback = null;
    if (o.fallback && out.find((x) => x.id === o.fallback)?.gates.length) {
      issues.push({ field: `offers.${o.id}.fallback`, message: `"${o.label}": the fallback can't be another gated offer.` });
      o.fallback = null;
    }
    if (o.secondary && (!valid.has(o.secondary) || o.secondary === o.id)) o.secondary = null;
  }
  return out;
}

function cleanStructure(raw: unknown): StructureSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<StructureSettings>;
  const channels: StructureSettings["channels"] = {};
  const known = new Set<string>(CHANNEL_PURPOSES.map((p) => p.id));
  for (const [k, v] of Object.entries(r.channels ?? {})) {
    if (!known.has(k) || !v) continue;
    const name = txt(v.name, 90).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    if (name) channels[k as ChannelPurpose] = { name, private: v.private === true, topic: txt(v.topic, 1000) };
  }
  const roles: StructureSettings["roles"] = {};
  for (const [k, v] of Object.entries(r.roles ?? {})) {
    if (!/^[a-z0-9_-]{1,60}$/.test(k) || !v) continue;
    const name = txt(v.name, 100);
    if (name) roles[k] = { name, color: Math.max(0, Math.min(0xffffff, Math.round(Number(v.color) || 0))) };
  }
  return { channels, roles };
}

/**
 * A submitted Customization (any subset of its fields) → a settings patch + issues.
 * Fields that fail validation are left out of the patch (the rest still saves) unless `strict`.
 */
export function normalizeCustomization(raw: unknown, s: Settings): { patch: Partial<Settings>; issues: CustomizeIssue[] } {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<Customization>;
  const issues: CustomizeIssue[] = [];
  const patch: Partial<Settings> = {};
  const has = (k: keyof Customization) => Object.prototype.hasOwnProperty.call(c, k);
  const offers = has("offers") ? cleanOffers(c.offers, issues) : offersOf(s);
  if (has("offers")) patch.offers = offers;
  if (has("routing") || has("offers")) {
    const ids = offers.map((o) => o.id);
    const want = (has("routing") ? c.routing : s.routing) ?? { defaultPrimary: "", defaultSecondary: null };
    const primary = ids.includes(want.defaultPrimary) ? want.defaultPrimary : (offers.find((o) => !o.gates.length) ?? offers[0]!).id;
    if (has("routing") && want.defaultPrimary && !ids.includes(want.defaultPrimary)) issues.push({ field: "routing.defaultPrimary", message: "The default next step must be one of your offers." });
    const secondary = want.defaultSecondary && ids.includes(want.defaultSecondary) && want.defaultSecondary !== primary ? want.defaultSecondary : null;
    patch.routing = { defaultPrimary: primary, defaultSecondary: secondary };
  }
  if (has("questions")) {
    const qs = Array.isArray(c.questions) ? c.questions : [];
    const qIssues = validateQuestions(qs);
    const offerIds = new Set(offers.map((o) => o.id));
    for (const q of qs) for (const o of q.options ?? []) if (o.offer && o.offer !== NO_OFFER && !offerIds.has(o.offer)) qIssues.push({ questionId: q.id, message: `"${o.label}" points at an offer that doesn't exist.` });
    if (qIssues.length) issues.push(...qIssues.map((x) => ({ field: `questions${x.questionId ? `.${x.questionId}` : ""}`, message: x.message })));
    else patch.questions = qs;
  }
  if (has("welcomeDm")) patch.welcomeDm = txt(c.welcomeDm, 1800);
  if (has("greetingIntro")) patch.greetingIntro = txt(c.greetingIntro, 300);
  if (has("greetingLinks")) {
    const links = (Array.isArray(c.greetingLinks) ? c.greetingLinks : []).slice(0, 5);
    const ok = links.map((l) => ({ label: txt(l?.label, 80), url: https(l?.url) })).filter((l): l is { label: string; url: string } => !!l.label && !!l.url);
    if (ok.length !== links.length) issues.push({ field: "greetingLinks", message: "Greeting buttons need a label and an https:// link." });
    patch.greetingLinks = ok;
  }
  if (has("rules")) {
    const r = (c.rules ?? {}) as Partial<RulesSettings>;
    const items = Array.isArray(r.items) ? r.items.map((x) => txt(x, 300)).filter(Boolean).slice(0, 25) : [];
    patch.rules = { title: txt(r.title, 100) || "Server rules", items, showInStartHere: r.showInStartHere === true };
  }
  if (has("autoResponses")) patch.autoResponses = normalizeAutoResponses(c.autoResponses);
  if (has("persona")) {
    const p = (c.persona ?? {}) as Partial<PersonaSettings>;
    const language = txt(p.language, 16);
    patch.persona = {
      name: txt(p.name, 60) || "Community assistant",
      tone: txt(p.tone, 120) || "friendly and concise",
      instructions: txt(p.instructions, 2000),
      language: /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language) ? language : "en",
    };
  }
  if (has("knowledge")) {
    const list = Array.isArray(c.knowledge) ? c.knowledge.slice(0, 30) : [];
    const out: KnowledgeSource[] = [];
    for (const [i, k] of list.entries()) {
      const title = txt(k?.title, 120);
      const content = txt(k?.content, 6000);
      const url = k?.url ? https(k.url) : null;
      if (k?.url && !url) issues.push({ field: `knowledge.${i}.url`, message: "Knowledge links must start with https://" });
      if (!title && !content && !url) continue;
      out.push({ id: offerIdFrom(txt(k?.id, 40) || title || `note-${i + 1}`), title: title || "Note", content, url });
    }
    patch.knowledge = out;
  }
  if (has("permissions")) {
    const p = (c.permissions ?? {}) as Partial<PermissionSettings>;
    patch.permissions = {
      managerRoleIds: ids(p.managerRoleIds),
      ticketRoleIds: ids(p.ticketRoleIds),
      agent: { moderate: p.agent?.moderate !== false, post: p.agent?.post !== false, dm: p.agent?.dm !== false },
    };
  }
  if (has("structure")) patch.structure = cleanStructure(c.structure);
  if (has("moderation") && c.moderation) {
    const m = c.moderation;
    patch.moderation = {
      ...s.moderation,
      financialClaims: m.financialClaims === true,
      extraBannedClaims: words(m.extraBannedClaims, 200),
      extraScamDomains: words(m.extraScamDomains, 200).map((d) => d.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")),
      exemptRoleIds: ids(m.exemptRoleIds),
      blockInvites: typeof m.blockInvites === "boolean" ? m.blockInvites : s.moderation.blockInvites,
    };
  }
  if (has("disclaimer")) patch.compliance = { ...s.compliance, disclaimer: txt(c.disclaimer, 1500) };
  if (has("guide") && c.guide && s.guide) {
    patch.guide = { ...s.guide, buyingKeywords: words(c.guide.buyingKeywords, 50), gatedKeywords: words(c.guide.gatedKeywords, 50), qualifiedKeywords: words(c.guide.qualifiedKeywords, 50) };
  }
  if (has("template")) patch.template = c.template && (TEMPLATE_IDS as string[]).includes(c.template) ? c.template : "custom";
  else if (Object.keys(patch).length) patch.template = "custom";
  return { patch, issues };
}
