/**
 * Lead qualification rules: operators, AND/OR groups, weighted points,
 * hot/warm/cold grading and instant disqualify. Pure functions — shared by the
 * engine (scoring real leads), the RPC "test this rule" preview and tests.
 *
 * Back-compat: legacy rules ({questionId, op: eq|ne|gte|lte|contains|in,
 * value, points, disqualify}) evaluate exactly as before.
 */

import type {
  AiQualifyConfig,
  LeadGrade,
  Qualification,
  QualifyCondition,
  QualifyOp,
  QualifyRule,
} from "./types.js";

export const QUALIFY_OPS: readonly QualifyOp[] = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "regex",
  "in",
  "not_in",
  "any_of",
  "all_of",
  "none_of",
  "answered",
  "blank",
  "business_email",
  "email_domain",
];
const OP_SET = new Set<string>(QUALIFY_OPS);
const NUMERIC_OPS = new Set<QualifyOp>(["gt", "gte", "lt", "lte", "between"]);
const LIST_OPS = new Set<QualifyOp>(["in", "not_in", "any_of", "all_of", "none_of"]);
const NO_VALUE_OPS = new Set<QualifyOp>(["answered", "blank", "business_email"]);

/** Pseudo question id: the invitee's own email address. */
export const EMAIL_FIELD = "$email";

/** Free / consumer mailbox domains — "business email only" rejects these. */
const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "hotmail.com",
  "hotmail.co.uk",
  "outlook.com",
  "live.com",
  "msn.com",
  "aol.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "yandex.ru",
  "qq.com",
  "163.com",
  "126.com",
  "tutanota.com",
  "hey.com",
  "fastmail.com",
  "mail.ru",
  "inbox.com",
  "web.de",
]);

const MAX_REGEX_LEN = 200;
const MAX_REGEX_INPUT = 2000;

/**
 * Parse a number out of a free-form answer: "5000", "$5,000", "5k", "1.2m",
 * "USD 7,500.50". Null when there is no number.
 */
export function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v == null) return null;
  const s = String(v).trim().toLowerCase().replace(/,/g, "");
  if (!s) return null;
  const m = /(-?\d+(?:\.\d+)?)\s*([km])?\b/.exec(s);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2] === "k") n *= 1_000;
  else if (m[2] === "m") n *= 1_000_000;
  return n;
}

/**
 * Compile an owner-supplied regex with safety bounds: length cap, no
 * backreferences, no nested quantifiers (the classic catastrophic-backtracking
 * shapes like (a+)+ or (a|a)*). Returns null when the pattern is rejected.
 */
export function safeRegex(pattern: string): RegExp | null {
  if (typeof pattern !== "string" || !pattern || pattern.length > MAX_REGEX_LEN) return null;
  if (/\\[1-9]|\\k</.test(pattern)) return null;
  // A quantified group that itself contains a quantifier or alternation.
  if (/\((?:[^()\\]|\\.)*(?:[+*}]|\|)(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d*,?\d*\})/.test(pattern))
    return null;
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

/** Why a regex is not accepted (null = fine). Used by the editor + validation. */
export function regexProblem(pattern: string): string | null {
  if (!pattern) return "enter a pattern";
  if (pattern.length > MAX_REGEX_LEN) return `keep patterns under ${MAX_REGEX_LEN} characters`;
  if (/\\[1-9]|\\k</.test(pattern)) return "back-references are not allowed";
  try {
    new RegExp(pattern, "i");
  } catch {
    return "not a valid pattern";
  }
  if (!safeRegex(pattern)) return "nested repeats like (a+)+ are not allowed (too slow)";
  return null;
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((x) => String(x).trim()).filter(Boolean)
    : typeof v === "string"
      ? v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : [];

const lc = (s: string) => s.toLowerCase();

function emailDomain(s: string): string | null {
  const m = /@([^\s@]+)$/.exec(s.trim().toLowerCase());
  return m ? m[1].replace(/\.$/, "") : null;
}

/** Answers + the invitee email, the shape rules evaluate against. */
export type RuleInput = { answers: Record<string, string>; email?: string | null };

function answerOf(c: { questionId: string }, input: RuleInput): string {
  if (c.questionId === EMAIL_FIELD) return String(input.email ?? "").trim();
  const v = input.answers[c.questionId];
  return v == null ? "" : String(v).trim();
}

/**
 * Evaluate one condition. Legacy semantics preserved: every op except
 * blank / not_in / none_of / ne-on-blank is false when the answer is empty.
 */
export function conditionMatches(c: QualifyCondition, input: RuleInput): boolean {
  const a = answerOf(c, input);
  const op = c.op;
  if (op === "answered") return a !== "";
  if (op === "blank") return a === "";
  if (op === "none_of") {
    const parts = a ? a.split(",").map((x) => lc(x.trim())) : [];
    const want = listOf(c.value).map(lc);
    return !parts.some((p) => want.includes(p));
  }
  if (op === "not_in") {
    if (!a) return true;
    return !listOf(c.value).map(lc).includes(lc(a));
  }
  if (a === "") return false;
  switch (op) {
    case "eq": {
      const n = parseNumber(a);
      const want = c.value;
      if (typeof want === "number" && n != null) return n === want;
      return a === String(want ?? "");
    }
    case "ne": {
      const want = c.value;
      if (typeof want === "number") {
        const n = parseNumber(a);
        return n == null || n !== want;
      }
      return a !== String(want ?? "");
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte":
    case "between": {
      const n = parseNumber(a);
      const v = parseNumber(c.value);
      if (n == null || v == null) return false;
      if (op === "gt") return n > v;
      if (op === "gte") return n >= v;
      if (op === "lt") return n < v;
      if (op === "lte") return n <= v;
      const hi = parseNumber(c.value2);
      if (hi == null) return false;
      return n >= Math.min(v, hi) && n <= Math.max(v, hi);
    }
    case "contains":
      // Legacy: substring, case-sensitive (also matches comma-joined multiselect).
      return a.includes(String(c.value ?? "")) || lc(a).includes(lc(String(c.value ?? "")));
    case "not_contains":
      return !lc(a).includes(lc(String(c.value ?? "")));
    case "starts_with":
      return lc(a).startsWith(lc(String(c.value ?? "")));
    case "ends_with":
      return lc(a).endsWith(lc(String(c.value ?? "")));
    case "regex": {
      const re = safeRegex(String(c.value ?? ""));
      return re ? re.test(a.slice(0, MAX_REGEX_INPUT)) : false;
    }
    case "in":
      return listOf(c.value).includes(a) || listOf(c.value).map(lc).includes(lc(a));
    case "any_of": {
      const parts = a.split(",").map((x) => lc(x.trim()));
      return listOf(c.value)
        .map(lc)
        .some((w) => parts.includes(w));
    }
    case "all_of": {
      const parts = a.split(",").map((x) => lc(x.trim()));
      const want = listOf(c.value).map(lc);
      return want.length > 0 && want.every((w) => parts.includes(w));
    }
    case "business_email": {
      const d = emailDomain(a);
      return Boolean(d && d.includes(".") && !FREE_EMAIL_DOMAINS.has(d));
    }
    case "email_domain": {
      const d = emailDomain(a);
      if (!d) return false;
      return listOf(c.value)
        .map((x) => lc(x).replace(/^@/, ""))
        .some((w) => d === w || d.endsWith(`.${w}`));
    }
    default:
      return false;
  }
}

/** A rule matches on its group (AND / OR) when it has conditions, else on itself. */
export function ruleMatches(rule: QualifyRule, input: RuleInput): boolean {
  if (rule.conditions && rule.conditions.length) {
    return rule.match === "any"
      ? rule.conditions.some((c) => conditionMatches(c, input))
      : rule.conditions.every((c) => conditionMatches(c, input));
  }
  return conditionMatches(rule, input);
}

export function ruleLabel(rule: QualifyRule, idx: number): string {
  if (rule.label) return rule.label;
  if (rule.conditions?.length) return `Rule ${idx + 1} (${rule.conditions.length} conditions)`;
  return `Rule ${idx + 1} (${rule.questionId} ${rule.op})`;
}

export type RuleScore = {
  score: number;
  status: "qualified" | "disqualified" | "partial";
  grade: LeadGrade | null;
  disqualifiedReason: string | null;
  tags: string[];
  matches: Array<{ label: string; points: number; disqualify?: boolean }>;
  /** Sum of all positive points (for 0-100 normalisation). */
  maxPoints: number;
};

export function thresholdsOf(q: Qualification): { hot: number; warm: number } {
  const hot = q.hotThreshold ?? q.qualifyThreshold;
  const warm = q.warmThreshold ?? Math.floor(hot / 2);
  return { hot, warm: Math.min(warm, hot) };
}

export function gradeFor(score: number, hot: number, warm: number): "hot" | "warm" | "cold" {
  return score >= hot ? "hot" : score >= warm ? "warm" : "cold";
}

/** Score answers against a qualification config. */
export function scoreRules(q: Qualification | null | undefined, input: RuleInput): RuleScore {
  const empty: RuleScore = {
    score: 0,
    status: "partial",
    grade: null,
    disqualifiedReason: null,
    tags: [],
    matches: [],
    maxPoints: 0,
  };
  if (!q || !q.rules.length) return empty;
  let score = 0;
  const matches: RuleScore["matches"] = [];
  const maxPoints = q.rules.reduce((s, r) => s + Math.max(0, r.points || 0), 0);
  for (let i = 0; i < q.rules.length; i++) {
    const rule = q.rules[i];
    if (!ruleMatches(rule, input)) continue;
    const label = ruleLabel(rule, i);
    if (rule.disqualify) {
      matches.push({ label, points: 0, disqualify: true });
      return {
        score: -1,
        status: "disqualified",
        grade: "disqualified",
        disqualifiedReason: rule.label
          ? `Disqualified: ${rule.label}`
          : `Disqualified by "${rule.questionId || label}"`,
        tags: [],
        matches,
        maxPoints,
      };
    }
    score += rule.points;
    matches.push({ label, points: rule.points });
  }
  const { hot, warm } = thresholdsOf(q);
  if (q.disqualifyThreshold != null && score <= q.disqualifyThreshold)
    return {
      score,
      status: "disqualified",
      grade: "disqualified",
      disqualifiedReason: "Below qualifying score",
      tags: [],
      matches,
      maxPoints,
    };
  const grade = gradeFor(score, hot, warm);
  if (score >= q.qualifyThreshold)
    return {
      score,
      status: "qualified",
      grade,
      disqualifiedReason: null,
      tags: q.qualifyTags ?? [],
      matches,
      maxPoints,
    };
  return {
    score,
    status: "partial",
    grade,
    disqualifiedReason: null,
    tags: [],
    matches,
    maxPoints,
  };
}

/** Rule points → 0-100 (share of the maximum positive points). */
export function normalizedRuleScore(r: RuleScore): number {
  if (r.maxPoints <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((r.score / r.maxPoints) * 100)));
}

/**
 * Final score + grade given the rule result, the AI config and (optionally)
 * the AI score. Rule disqualify always wins.
 */
export function finalGrade(
  rules: RuleScore,
  ai: AiQualifyConfig | null | undefined,
  aiScore: number | null,
): { score: number | null; grade: LeadGrade | null } {
  if (rules.grade === "disqualified") return { score: rules.score, grade: "disqualified" };
  const mode = ai?.enabled ? ai.mode : "rules";
  if (mode === "rules" || !ai)
    return { score: rules.grade ? rules.score : null, grade: rules.grade };
  if (aiScore == null) {
    // AI not back yet: show the rule grade for now (if any).
    return { score: rules.grade ? rules.score : null, grade: rules.grade };
  }
  const score =
    mode === "ai" || rules.maxPoints <= 0
      ? aiScore
      : Math.round((normalizedRuleScore(rules) + aiScore) / 2);
  return { score, grade: gradeFor(score, ai.hotThreshold, ai.warmThreshold) };
}

// ── cleaning (owner input → stored config) ──────────────────────────────────

const s = (v: unknown, max = 300): string =>
  typeof v === "string" ? v.trim().slice(0, max) : v == null ? "" : String(v).trim().slice(0, max);

function cleanCondition(raw: Record<string, unknown>): QualifyCondition | null {
  const questionId = s(raw.questionId, 80);
  const op = s(raw.op, 30) as QualifyOp;
  if (!questionId || !OP_SET.has(op)) return null;
  if (NO_VALUE_OPS.has(op)) return { questionId, op };
  if (LIST_OPS.has(op) || op === "email_domain")
    return {
      questionId,
      op,
      value: listOf(raw.value)
        .slice(0, 50)
        .map((x) => x.slice(0, 200)),
    };
  if (NUMERIC_OPS.has(op)) {
    const v = parseNumber(raw.value);
    if (v == null) return null;
    const out: QualifyCondition = { questionId, op, value: v };
    if (op === "between") {
      const v2 = parseNumber(raw.value2);
      if (v2 == null) return null;
      out.value2 = v2;
    }
    return out;
  }
  if (op === "regex") {
    const pattern = s(raw.value, MAX_REGEX_LEN + 1);
    const problem = regexProblem(pattern);
    if (problem) throw new Error(`regex rule: ${problem}`);
    return { questionId, op, value: pattern };
  }
  if ((op === "eq" || op === "ne") && typeof raw.value === "number")
    return { questionId, op, value: raw.value };
  return { questionId, op, value: s(raw.value, 300) };
}

/** Clean owner-supplied rules (legacy and new shapes). Invalid rules are dropped. */
export function cleanRules(rules: unknown): QualifyRule[] {
  if (!Array.isArray(rules)) return [];
  const out: QualifyRule[] = [];
  for (const r of rules as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") continue;
    const points = Math.max(-1000, Math.min(1000, Math.round(Number(r.points) || 0)));
    const base = {
      id: s(r.id, 40) || undefined,
      label: s(r.label, 120) || undefined,
      points,
      disqualify: Boolean(r.disqualify),
    };
    if (Array.isArray(r.conditions) && r.conditions.length) {
      const conditions = (r.conditions as Record<string, unknown>[])
        .map((c) => (c && typeof c === "object" ? cleanCondition(c) : null))
        .filter((c): c is QualifyCondition => Boolean(c))
        .slice(0, 10);
      if (!conditions.length) continue;
      out.push({
        ...base,
        questionId: conditions[0].questionId,
        op: conditions[0].op,
        value: conditions[0].value ?? "",
        conditions,
        match: r.match === "any" ? "any" : "all",
      });
      continue;
    }
    const c = cleanCondition(r);
    if (!c) continue;
    out.push({ ...base, ...c, value: c.value ?? "" });
  }
  return out.slice(0, 50);
}

export function cleanAiConfig(raw: unknown, cur: AiQualifyConfig | null | undefined) {
  if (raw === null) return null;
  if (raw === undefined) return cur ?? null;
  const a = (raw ?? {}) as Record<string, unknown>;
  const mode = a.mode === "ai" || a.mode === "blended" || a.mode === "rules" ? a.mode : "blended";
  const n = (v: unknown, d: number) =>
    Number.isFinite(Number(v)) && v !== "" && v != null
      ? Math.max(0, Math.min(100, Math.round(Number(v))))
      : d;
  const hot = n(a.hotThreshold, cur?.hotThreshold ?? 70);
  const warm = Math.min(hot, n(a.warmThreshold, cur?.warmThreshold ?? 40));
  return {
    enabled: a.enabled !== undefined ? Boolean(a.enabled) : (cur?.enabled ?? false),
    mode,
    idealCustomer: s(a.idealCustomer ?? cur?.idealCustomer ?? "", 2000),
    hotThreshold: hot,
    warmThreshold: warm,
    notifyHot: a.notifyHot !== undefined ? Boolean(a.notifyHot) : (cur?.notifyHot ?? true),
  } satisfies AiQualifyConfig;
}
