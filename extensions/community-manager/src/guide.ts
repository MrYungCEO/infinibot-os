/**
 * 1:1 guide threads — the pure part (no I/O, no Node imports; the control UI may import it).
 *
 *   criteria  → detectMessageTrigger (help / how-to, buying intent, interest in a gated offer,
 *               qualified signals such as a purchase) + StuckTracker ("asked twice,
 *               nobody answered") + intake-complete / manual / guide.signal from the engine
 *   guards    → evaluateGuideGuards: mode off / staff test mode, trigger switched off, staff,
 *               role allow/deny lists, channel allow/deny lists, opt-out, a human thread already
 *               exists, a guide already open, per-member lifetime cap, cooldown, daily cap
 *   copy      → welcome / route / hand-off / closing texts and the transcript summary, all built
 *               on routing.ts so the funnel rule holds: everyone is pointed somewhere, gated
 *               offers only for members who pass their gates
 *
 * The engine (guide-runner.ts) does the Discord side through the same shadow/live/paused gate as
 * every other module.
 */

import type {
  ChannelPurpose,
  GuideDecision,
  GuideSession,
  GuideSettings,
  GuideTrigger,
  IntakeQuestion,
  RolePurpose,
  Settings,
} from "./contract.js";
import { GUIDE_TRIGGER_LABELS, GUIDE_TRIGGERS, NO_OFFER } from "./contract.js";
import { defaultGuideSettings } from "./defaults.js";
import { gateOf, offerLabels, offersOf, offerStep, roleKeyOf, routeReasonLabel, type OfferRoute } from "./routing.js";

// ── settings ───────────────────────────────────────────────────────────────

const phraseList = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "").trim().slice(0, 80)).filter(Boolean))].slice(0, 50) : [];

const ARCHIVE_CHOICES = [60, 1440, 4320, 10080] as const;
const SNOWFLAKE = /^\d{3,25}$/;

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};
const ids = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "").trim()).filter((x) => SNOWFLAKE.test(x)))].slice(0, 100) : [];
const oneId = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return SNOWFLAKE.test(s) ? s : null;
};

/** Any stored / submitted shape → a complete, clamped GuideSettings (unknown keys dropped). */
export function normalizeGuideSettings(raw: unknown, prev?: GuideSettings): GuideSettings {
  const base = prev ?? defaultGuideSettings();
  if (!raw || typeof raw !== "object") return { ...base, triggers: { ...base.triggers } };
  const r = raw as Record<string, unknown>;
  const mode = r.mode === "off" || r.mode === "test" || r.mode === "on" ? r.mode : base.mode;
  const triggers = { ...base.triggers };
  if (r.triggers && typeof r.triggers === "object") {
    for (const t of GUIDE_TRIGGERS) {
      const v = (r.triggers as Record<string, unknown>)[t];
      if (typeof v === "boolean") triggers[t] = v;
    }
  }
  // Discord only accepts these four values: anything else keeps the previous / default one.
  const archive = Number(r.autoArchiveMinutes);
  return {
    mode,
    testRoleId: "testRoleId" in r ? oneId(r.testRoleId) : base.testRoleId,
    testUserIds: "testUserIds" in r ? ids(r.testUserIds) : base.testUserIds,
    triggers,
    minIntakeScore: clampInt(r.minIntakeScore, 0, 100, base.minIntakeScore),
    cooldownHours: clampInt(r.cooldownHours, 1, 24 * 90, base.cooldownHours),
    maxThreadsPerDay: clampInt(r.maxThreadsPerDay, 1, 500, base.maxThreadsPerDay),
    maxThreadsPerMember: clampInt(r.maxThreadsPerMember, 1, 50, base.maxThreadsPerMember),
    maxAiTurns: clampInt(r.maxAiTurns, 0, 50, base.maxAiTurns),
    autoArchiveMinutes: (ARCHIVE_CHOICES as readonly number[]).includes(archive)
      ? (archive as GuideSettings["autoArchiveMinutes"])
      : base.autoArchiveMinutes,
    idleCloseHours: clampInt(r.idleCloseHours, 1, 24 * 30, base.idleCloseHours),
    stuckWindowMinutes: clampInt(r.stuckWindowMinutes, 2, 24 * 60, base.stuckWindowMinutes),
    allowChannelIds: "allowChannelIds" in r ? ids(r.allowChannelIds) : base.allowChannelIds,
    denyChannelIds: "denyChannelIds" in r ? ids(r.denyChannelIds) : base.denyChannelIds,
    allowRoleIds: "allowRoleIds" in r ? ids(r.allowRoleIds) : base.allowRoleIds,
    denyRoleIds: "denyRoleIds" in r ? ids(r.denyRoleIds) : base.denyRoleIds,
    staffRoleIds: "staffRoleIds" in r ? ids(r.staffRoleIds) : base.staffRoleIds,
    summaryChannelId: "summaryChannelId" in r ? oneId(r.summaryChannelId) : base.summaryChannelId,
    aiReplies: typeof r.aiReplies === "boolean" ? r.aiReplies : base.aiReplies,
    buyingKeywords: phraseList(r.buyingKeywords),
    gatedKeywords: phraseList(r.gatedKeywords),
    qualifiedKeywords: phraseList(r.qualifiedKeywords),
  };
}

/** The guide settings of a Settings row (older rows have none → defaults = OFF). */
export function guideOf(s: Pick<Settings, "guide">): GuideSettings {
  return normalizeGuideSettings(s.guide ?? null);
}

/** Parent channel for guide threads: Guide → Help → Start here (members must be able to see it). */
export function guideChannelId(s: Pick<Settings, "channelMap">): string | null {
  const order: ChannelPurpose[] = ["guide", "help", "start-here"];
  for (const p of order) if (s.channelMap[p]) return s.channelMap[p]!;
  return null;
}

/** Where transcript summaries go: explicit → Staff → Mod log. */
export function guideSummaryChannelId(s: Pick<Settings, "channelMap" | "guide">): string | null {
  return guideOf(s).summaryChannelId ?? s.channelMap.staff ?? s.channelMap["mod-log"] ?? null;
}

/** Staff role ids: the guide's own list + the mapped staff / onboarder / moderator roles. */
export function staffRoleIds(s: Pick<Settings, "roleMap" | "guide">): string[] {
  const mapped = (["staff", "onboarder", "moderator"] as RolePurpose[]).map((p) => s.roleMap[p]).filter((x): x is string => !!x);
  return [...new Set([...guideOf(s).staffRoleIds, ...mapped])];
}

// ── criteria ───────────────────────────────────────────────────────────────

const QUALIFIED_RE =
  /\b(just )?(bought|purchased|subscribed to|upgraded to|paid for|joined) (the |my |a )?(pro|plan|premium|course|plugin|membership|subscription|tier)\b/i;
const BUY_RE =
  /\b(price|pricing|how much|cost|costs|buy|purchase|subscribe|subscription|upgrade|licen[cs]e|checkout|sign ?up|download)\b/i;
const PRODUCT_RE = /\b(plugins?|course|courses|plan|plans|app|membership|premium|tier|subscription|product)\b/i;

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A whole-phrase regex for a list of words (null when the list is empty). */
export function phraseRegex(words: Array<string | null | undefined>): RegExp | null {
  const list = [...new Set(words.map((w) => String(w ?? "").trim().toLowerCase()).filter((w) => w.length >= 2))];
  if (!list.length) return null;
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${list.map(esc).join("|")})($|[^\\p{L}\\p{N}])`, "iu");
}

/** The community's vocabulary for the guide criteria: its offers, their keywords and its own extra phrases. */
export type GuideVocab = { product: RegExp | null; gated: RegExp | null; qualified: RegExp | null };
export function guideVocab(s?: Partial<Pick<Settings, "offers" | "guide">> | null): GuideVocab {
  const offers = s?.offers ? offersOf(s) : [];
  const g = s?.guide;
  const gated = offers.filter((o) => o.gates.length);
  return {
    product: phraseRegex([...offers.flatMap((o) => [o.label, ...o.keywords]), ...(g?.buyingKeywords ?? [])]),
    gated: phraseRegex([...gated.flatMap((o) => [o.label, ...o.keywords]), ...(g?.gatedKeywords ?? [])]),
    qualified: phraseRegex(g?.qualifiedKeywords ?? []),
  };
}

const HELP_RE =
  /\b(how (do|can|to|does|would)|where (do|can|is|are)|what('?s| is) the (best )?way|help|stuck|can'?t (find|get|figure|seem)|doesn'?t work|not working|get(ting)? started|set ?up|install|confused|lost)\b/i;

/** A question-like message ("?" or an interrogative opener). */
export function isQuestion(content: string): boolean {
  const t = content.trim();
  if (!t) return false;
  return /\?\s*$/.test(t) || /\?/.test(t) || /^(how|where|what|why|can|could|does|do|is|are|anyone|any1|who|which)\b/i.test(t);
}

/** Phrases that ask for a person (member side). */
export function wantsHuman(content: string): boolean {
  return /\b(human|real person|a person|someone (real|from (the )?team)|staff|moderator|admin|talk to (a|an|someone)|speak to (a|an|someone)|support team)\b/i.test(content);
}

/** Member wants the guide to stop. */
export function wantsStop(content: string): boolean {
  return /^\s*(stop|unsubscribe|opt ?out|leave me alone|no thanks?|not interested)\s*[.!]*\s*$/i.test(content) ||
    /\b(stop (guiding|messaging|dm'?ing) me|leave me alone|opt me out)\b/i.test(content);
}

/** Frustration inside the thread (two of these → hand-off). */
export function soundsStuck(content: string): boolean {
  return /\b(still (stuck|confused|lost|not working|doesn'?t work|broken)|(doesn'?t|does not|not) (work|help)|this (isn'?t|is not) helping|makes no sense|useless|i (don'?t|do not) understand)\b/i.test(content);
}

/**
 * The trigger a PUBLIC message carries (or null). Priority: qualified signal > buying intent >
 * trading / funding > help / how-to. Only enabled triggers count. `detail` is the matched phrase.
 */
export function detectMessageTrigger(
  content: string,
  triggers: GuideSettings["triggers"],
  vocab: GuideVocab = { product: null, gated: null, qualified: null },
): { trigger: GuideTrigger; detail: string } | null {
  const text = String(content ?? "").slice(0, 2000);
  if (!text.trim()) return null;
  const hit = (re: RegExp | null) => (re ? (text.match(re)?.[0]?.trim() ?? null) : null);
  const q = hit(QUALIFIED_RE) ?? hit(vocab.qualified);
  if (q && triggers["qualified-signal"]) return { trigger: "qualified-signal", detail: q };
  const buy = hit(BUY_RE);
  if (buy && (PRODUCT_RE.test(text) || vocab.product?.test(text) || isQuestion(text)) && triggers["buying-intent"]) return { trigger: "buying-intent", detail: buy };
  const trade = hit(vocab.gated);
  if (trade && (isQuestion(text) || /\b(want|interested|join|how|get)\b/i.test(text)) && triggers["trading-intent"]) {
    return { trigger: "trading-intent", detail: trade };
  }
  const help = hit(HELP_RE);
  if (help && isQuestion(text) && triggers["help-request"]) return { trigger: "help-request", detail: help };
  return null;
}

/**
 * "Asked twice, no reply": per public channel, remembers the last unanswered question. Another
 * person speaking in the channel counts as a reply; the same member asking again inside the
 * window is "stuck". In memory (a restart forgets; the next double-ask catches it again).
 */
export class StuckTracker {
  private last = new Map<string, { memberId: string; at: number; count: number }>();

  /** Feed one public message; true when this message makes its author "stuck". */
  note(channelId: string, authorId: string, content: string, now: number, windowMs: number): boolean {
    const cur = this.last.get(channelId);
    const question = isQuestion(content);
    if (!cur || cur.memberId !== authorId) {
      if (question) this.last.set(channelId, { memberId: authorId, at: now, count: 1 });
      else this.last.delete(channelId);
      return false;
    }
    if (!question) return false;
    if (now - cur.at > windowMs) {
      this.last.set(channelId, { memberId: authorId, at: now, count: 1 });
      return false;
    }
    cur.count += 1;
    cur.at = now;
    if (cur.count >= 2) {
      this.last.delete(channelId);
      return true;
    }
    return false;
  }

  /** Housekeeping: drop entries older than `maxAgeMs`. */
  prune(now: number, maxAgeMs: number): void {
    for (const [k, v] of this.last) if (now - v.at > maxAgeMs) this.last.delete(k);
  }
}

// ── guards ─────────────────────────────────────────────────────────────────

export type GuideGuardInput = {
  settings: Pick<Settings, "roleMap" | "channelMap" | "compliance" | "guide">;
  trigger: GuideTrigger;
  member: { id: string; bot?: boolean };
  /** The member's role ids (null = unknown; role rules then fail closed). */
  roleIds: string[] | null;
  /** Public channel the trigger came from (message triggers only). */
  channelId?: string | null;
  /** Active team members (always staff). */
  teamIds: Set<string>;
  prefs: { optedOutAt: number | null; lastOpenedAt: number | null; threadsTotal: number };
  /** A guide session is open for this member. */
  openSession: boolean;
  /** An open ticket or a human-claimed lead thread exists for this member. */
  humanThread: boolean;
  /** Guide threads opened in the last 24 h (server-wide). */
  threadsLast24h: number;
  /** Lead score (intake-complete only). */
  score?: number;
  now: number;
};

const block = (reason: string, trigger: GuideTrigger | null): GuideDecision => ({ open: false, reason, trigger });

/**
 * Every guard, in order; the first that fails wins. `manual` (staff opened it) skips the
 * channel rules, cooldown and caps, but never opt-out, staff, test mode or an existing thread.
 */
export function evaluateGuideGuards(i: GuideGuardInput): GuideDecision {
  const g = guideOf(i.settings);
  const t = i.trigger;
  const manual = t === "manual";
  if (g.mode === "off") return block("guide is off", t);
  if (!g.triggers[t]) return block(`trigger "${GUIDE_TRIGGER_LABELS[t]}" is switched off`, t);
  if (!guideChannelId(i.settings)) return block("no guide channel mapped (Guide, Help or Start here)", t);
  if (i.member.bot) return block("bots are never guided", t);
  const roles = i.roleIds;
  const staffRoles = staffRoleIds(i.settings);
  if (i.teamIds.has(i.member.id)) return block("staff (team member) are never guided", t);
  if (roles && roles.some((r) => staffRoles.includes(r))) return block("staff role: never guided", t);
  if (g.mode === "test") {
    const tester = g.testUserIds.includes(i.member.id) || (!!g.testRoleId && !!roles?.includes(g.testRoleId));
    if (!tester) return block(roles === null && g.testRoleId ? "test mode: member roles unknown" : "test mode: member is not on the test role", t);
  }
  if (g.denyRoleIds.length && roles?.some((r) => g.denyRoleIds.includes(r))) return block("member has a deny-listed role", t);
  if (g.allowRoleIds.length) {
    if (roles === null) return block("role allowlist set but member roles unknown", t);
    if (!roles.some((r) => g.allowRoleIds.includes(r))) return block("member has none of the allowlisted roles", t);
  }
  if (!manual && i.channelId) {
    const s = i.settings;
    const never = new Set(
      [s.channelMap.staff, s.channelMap["mod-log"], s.channelMap["onboarding-desk"], s.channelMap.support, ...g.denyChannelIds].filter(Boolean),
    );
    if (never.has(i.channelId)) return block("channel never triggers a guide", t);
    // Trading channels carry the compliance disclaimer; a funding question there is normal chatter.
    if (s.compliance.tradingChannelIds.includes(i.channelId) && t !== "qualified-signal") return block("trading channel", t);
    if (g.allowChannelIds.length && !g.allowChannelIds.includes(i.channelId)) return block("channel not on the allowlist", t);
  }
  if (i.prefs.optedOutAt) return block("member opted out", t);
  if (i.humanThread) return block("a human staff thread already exists", t);
  if (i.openSession) return block("a guide thread is already open", t);
  if (!manual) {
    if (i.prefs.threadsTotal >= g.maxThreadsPerMember) return block(`member already had ${i.prefs.threadsTotal} guide threads`, t);
    if (i.prefs.lastOpenedAt && i.now - i.prefs.lastOpenedAt < g.cooldownHours * 3_600_000) return block("cooldown", t);
    if (i.threadsLast24h >= g.maxThreadsPerDay) return block("daily guide-thread cap reached", t);
    if (t === "intake-complete" && (i.score ?? 0) < g.minIntakeScore) return block(`score ${i.score ?? 0} below ${g.minIntakeScore}`, t);
  }
  return { open: true, reason: "ok", trigger: t };
}

// ── qualify ────────────────────────────────────────────────────────────────

/**
 * The questions the guide still needs before it can route: the interest question (first
 * non-gate question that names an offer) and, for interest in a gated offer, the gate questions.
 * Returns [] when the member can be routed now.
 */
export function guideQuestionsLeft(
  questions: IntakeQuestion[],
  answers: Record<string, string>,
  gatedInterest: boolean,
  s?: Partial<Pick<Settings, "offers">> | null,
): IntakeQuestion[] {
  const interestQ = questions.find((q) => !gateOf(q) && q.options.some((o) => o.offer && o.offer !== NO_OFFER));
  const left: IntakeQuestion[] = [];
  if (interestQ && !(interestQ.id in answers)) left.push(interestQ);
  const picked = interestQ ? interestQ.options.find((o) => o.value === answers[interestQ.id]) : undefined;
  const gated = offersOf(s).filter((o) => o.gates.length);
  const tradingInterest =
    gatedInterest || gated.some((o) => picked?.offer === o.id || (picked?.role != null && picked.role === roleKeyOf(o)));
  if (tradingInterest) for (const q of questions) if (gateOf(q) && !(q.id in answers)) left.push(q);
  return left;
}

// ── copy ───────────────────────────────────────────────────────────────────

export const GUIDE_BUTTON = "g";

/** Action row on every guide message: talk to a human / I'm sorted / stop guiding me. */
export function guideButtons(sessionId: string): unknown[] {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 1, label: "Talk to a human", custom_id: `cm:a=${GUIDE_BUTTON};s=${sessionId};c=human` },
        { type: 2, style: 3, label: "I'm sorted", custom_id: `cm:a=${GUIDE_BUTTON};s=${sessionId};c=done` },
        { type: 2, style: 2, label: "Stop guiding me", custom_id: `cm:a=${GUIDE_BUTTON};s=${sessionId};c=stop` },
      ],
    },
  ];
}

/** Select menu for one qualifying question inside a guide thread. */
export function guideQuestionComponents(sessionId: string, q: IntakeQuestion): unknown[] {
  return [
    {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: `cmsel:g=${sessionId};q=${q.id}`,
          placeholder: q.label.slice(0, 150),
          min_values: 1,
          max_values: 1,
          options: q.options.slice(0, 25).map((o) => ({ label: o.label.slice(0, 100), value: o.value.slice(0, 100) })),
        },
      ],
    },
  ];
}

const OPENERS: Record<GuideTrigger, (where: string) => string> = {
  "intake-complete": () => "you finished the onboarding questions, so let's get you set up properly.",
  "help-request": (w) => `I saw your question${w} — let's sort it out here, one-on-one.`,
  stuck: (w) => `looks like your question${w} didn't get an answer yet — sorry about that. Let's sort it here.`,
  "buying-intent": (w) => `you asked about getting started${w} — I'll point you to the right option and the direct links.`,
  "trading-intent": (w) => `you asked about something with a few requirements${w}. Quick check first so I point you to the right place.`,
  "qualified-signal": () => "congrats! Let's make sure you have everything you're entitled to unlocked.",
  manual: () => "a team member asked me to help you get the most out of the community.",
};

/** First message in the thread (≤ ~700 chars; mentions only the member). */
export function guideWelcome(name: string, memberId: string, trigger: GuideTrigger, sourceChannelId?: string | null): string {
  const where = sourceChannelId ? ` in <#${sourceChannelId}>` : "";
  return [
    `Hey <@${memberId}>, this is your private 1:1 space — only you, the guide and our staff can see it.`,
    `${name ? `${name}, ` : ""}${OPENERS[trigger](where)}`,
    "Ask me anything here. Press **Talk to a human** any time, or **Stop guiding me** if you'd rather not.",
  ].join("\n");
}

/** The route, with direct links, as the member sees it. Never empty (routing.ts guarantees a CTA). */
export function guideRouteText(
  route: Pick<OfferRoute, "primaryOffer" | "secondaryOffer" | "cta" | "reason">,
  roleNames: string[],
  s?: Partial<Pick<Settings, "offers" | "routing" | "compliance">> | null,
): string {
  const labels = offerLabels(s);
  const lines = [`**Your best next step: ${labels[route.primaryOffer]}**`, route.cta];
  const gateFail = /^gate-(age|region|capital)-(fail|unknown)$/.exec(route.reason);
  if (gateFail) {
    const what = gateFail[1] === "age" ? "a minimum age" : gateFail[1] === "region" ? "an allowed region" : "a few requirements";
    lines.push(`One option here needs ${what} first, so we start you with ${labels[route.primaryOffer]}: it's the right foundation.`);
  } else if (route.reason === "gate-qualified") {
    lines.push("A team member will confirm your eligibility before access.");
    const d = s?.compliance?.disclaimer?.trim();
    // `-#` footer: the outbound compliance check skips it, so the disclaimer can't trip the banned-claims filter.
    if (d) lines.push(`-# ${d.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  if (roleNames.length) lines.push(`Unlocked for you: ${roleNames.join(", ")}.`);
  lines.push("Questions about any of this? Just ask here.");
  return lines.join("\n");
}

export function guideHandoffText(staffRoleIdsToPing: string[]): string {
  const ping = staffRoleIdsToPing.length ? `${staffRoleIdsToPing.map((r) => `<@&${r}>`).join(" ")} ` : "";
  return `${ping}A team member will pick this up here shortly. I've passed on what we covered so you don't have to repeat yourself.`;
}

export function guideClosingText(reason: "idle" | "done" | "stop" | "staff"): string {
  switch (reason) {
    case "done":
      return "Glad you're sorted! I'm closing this thread — you can always ask in the server or open a ticket from #start-here.";
    case "stop":
      return "No problem — I won't open guide threads for you again. You can still ask staff or open a ticket any time.";
    case "staff":
      return "This guide thread was closed by the team. Ask in the server or open a ticket any time.";
    default:
      return "Closing this thread for now since it went quiet. Ask in the server or open a ticket from #start-here any time.";
  }
}

/** Plain-text transcript summary for staff (deterministic; an AI gist may be appended). */
export function guideSummary(
  session: Pick<GuideSession, "memberId" | "username" | "trigger" | "triggerDetail" | "primaryOffer" | "secondaryOffer" | "routeReason" | "rolesGranted" | "aiTurns" | "memberMessages" | "humanJoined" | "handoffReason" | "threadId" | "createdAt">,
  transcript: Array<{ role: string; text: string }>,
  closedBecause: string,
  now: number,
  s?: Partial<Pick<Settings, "offers" | "routing">> | null,
): string {
  const labels = offerLabels(s);
  const route = session.primaryOffer
    ? `${labels[session.primaryOffer]}${session.secondaryOffer ? ` → ${labels[session.secondaryOffer]}` : ""}${session.routeReason ? ` (${routeReasonLabel(session.routeReason)})` : ""}`
    : "not routed yet (the default route applies)";
  const lastMember = [...transcript].reverse().find((m) => m.role === "member")?.text ?? "";
  const mins = Math.max(1, Math.round((now - session.createdAt) / 60_000));
  return [
    `**1:1 guide closed** · <@${session.memberId}> (@${session.username}) · ${closedBecause} · ${mins} min`,
    `Trigger: ${GUIDE_TRIGGER_LABELS[session.trigger]}${session.triggerDetail ? ` — "${session.triggerDetail.slice(0, 80)}"` : ""}`,
    `Route: ${route}`,
    `Roles unlocked: ${session.rolesGranted.length ? session.rolesGranted.join(", ") : "none"}`,
    `Messages: member ${session.memberMessages} · AI replies ${session.aiTurns} · staff joined ${session.humanJoined ? "yes" : "no"}`,
    `Hand-off: ${session.handoffReason ?? "none"}`,
    session.threadId ? `Thread: <#${session.threadId}>` : "",
    lastMember ? `Last from member: "${lastMember.replace(/\s+/g, " ").slice(0, 200)}"` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** System prompt for free-text replies: the community's offers, persona and knowledge, plus the safety rules. */
export function guideSystemPrompt(
  s: Partial<Pick<Settings, "channelMap" | "offerLinks" | "guildName" | "offers" | "routing" | "persona" | "knowledge" | "moderation">>,
  session: Pick<GuideSession, "username" | "trigger" | "primaryOffer" | "secondaryOffer" | "routeReason">,
): string {
  const offers = offersOf(s);
  const labels = offerLabels(s);
  const p = s.persona;
  const gate = (o: (typeof offers)[number]) =>
    o.gates.length ? ` (only for members who pass: ${o.gates.map((g) => (g === "capital" ? "eligibility" : g)).join(", ")}; otherwise ${o.fallback ? labels[o.fallback] : "the default route"})` : "";
  const knowledge = (s.knowledge ?? [])
    .filter((k) => k && (k.content?.trim() || k.url))
    .slice(0, 12)
    .map((k) => `### ${k.title || "Note"}${k.url ? ` (${k.url})` : ""}\n${String(k.content ?? "").trim().slice(0, 1500)}`);
  return [
    `You are ${p?.name?.trim() || "the 1:1 guide"} for the ${s.guildName ?? "community"} Discord, talking privately with @${session.username} in a thread.`,
    `Tone: ${p?.tone?.trim() || "friendly and concise"}. Keep replies short (2-5 sentences) and concrete.${p?.language && p.language !== "en" ? ` Always reply in this language: ${p.language}.` : ""}`,
    p?.instructions?.trim() ? `Owner's instructions: ${p.instructions.trim().slice(0, 1500)}` : "",
    "",
    "Rules (always follow):",
    "- Everyone is pointed somewhere; there is never 'no next step'. Use the offers below.",
    "- Gated offers are only for members who pass their requirements; everyone else gets the fallback.",
    s.moderation?.financialClaims !== false ? "- Never give financial advice, never promise returns or use words like guaranteed / risk-free." : "- Never promise results.",
    "- Never invent links, prices or features. Only use the links and notes below; if you don't know, say a team member will confirm.",
    "- Payments, refunds, account problems, legal questions, or when you are not confident: say a team member will take over and end your reply with the exact token [HANDOFF].",
    "",
    "Offers and next steps:",
    ...offers.map((o) => `- ${o.label}: ${offerStep(o.id, s)}${gate(o)}`),
    ...(knowledge.length ? ["", "Knowledge (answer from this when it helps):", ...knowledge] : []),
    "",
    session.primaryOffer
      ? `This member is routed to ${labels[session.primaryOffer]}${session.secondaryOffer ? ` (then ${labels[session.secondaryOffer]})` : ""}.`
      : "This member has not been routed yet; if unsure, use the first offer above.",
    `Why they are here: ${GUIDE_TRIGGER_LABELS[session.trigger]}.`,
    "Do not use @everyone, @here or role mentions.",
  ]
    .filter((l, i, arr) => l !== "" || arr[i - 1] !== "")
    .join("\n");
}

/** Strip mass mentions, the hand-off token and overlong text from a model reply. */
export function cleanAiReply(text: string): { text: string; handoff: boolean } {
  const handoff = /\[HANDOFF\]/i.test(text);
  const out = text
    .replace(/\[HANDOFF\]/gi, "")
    .replace(/@(everyone|here)/gi, "@​$1")
    .replace(/<@&\d+>/g, "")
    .trim()
    .slice(0, 1500);
  return { text: out, handoff };
}
