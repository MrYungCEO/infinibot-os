/**
 * Scheduling → lead qualification UI: visual rule builder (conditions, AND/OR
 * groups, weights, instant disqualify, hot/warm/cold thresholds) with a
 * "test this rule" preview, the AI qualification panel for the event type
 * editor, and the score / grade / AI reasoning block on lead cards.
 * Mirrors src/business-hub/scheduling/{qualify,ai-qualify}.ts.
 */

import { html, nothing, svg, type TemplateResult } from "lit";
import type { BusinessHubApp } from "../app";
import { icons } from "../icons";

// ── contract ────────────────────────────────────────────────────────────────
export type QualifyOp =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "regex"
  | "in"
  | "not_in"
  | "any_of"
  | "all_of"
  | "none_of"
  | "answered"
  | "blank"
  | "business_email"
  | "email_domain";
export type QCondition = {
  questionId: string;
  op: QualifyOp;
  value?: string | number | string[];
  value2?: number;
};
export type QRule = QCondition & {
  id?: string;
  label?: string;
  conditions?: QCondition[];
  match?: "all" | "any";
  points: number;
  disqualify?: boolean;
  value: string | number | string[];
};
export type QQualification = {
  rules: QRule[];
  qualifyThreshold: number;
  disqualifyThreshold?: number | null;
  hotThreshold?: number | null;
  warmThreshold?: number | null;
  disqualifyMessage?: string | null;
  qualifyTags?: string[];
};
export type AiConfig = {
  enabled: boolean;
  mode: "rules" | "ai" | "blended";
  idealCustomer: string;
  hotThreshold: number;
  warmThreshold: number;
  notifyHot: boolean;
};
export type LeadGrade = "hot" | "warm" | "cold" | "disqualified";
export type LeadAi = {
  status: "pending" | "done" | "error" | "skipped";
  score: number | null;
  grade: "hot" | "warm" | "cold" | null;
  reasoning: string | null;
  nextStep: string | null;
  model: string | null;
  error: string | null;
  attempts: number;
  at: number | null;
};
type QLike = { id: string; label: string; type: string; options?: string[]; currency?: string };
type EtLike = {
  id: string;
  name: string;
  questions: QLike[];
  intake:
    | ({ qualification: QQualification | null; ai?: AiConfig | null } & Record<string, unknown>)
    | null;
};
type LeadLike = {
  id: string;
  score: number;
  grade?: LeadGrade | null;
  finalScore?: number | null;
  ruleMatches?: Array<{ label: string; points: number; disqualify?: boolean }>;
  ai?: LeadAi | null;
  disqualifiedReason: string | null;
};

const KEY = "hub.scheduling";
const EMAIL = "$email";
type Ui = Record<string, unknown>;
const ui = (h: BusinessHubApp) => h.ui as Ui;

// ── icons (inline SVG, 1.6px stroke, currentColor — matches ../icons) ───────
const wrap = (body: TemplateResult) =>
  html`<svg class="i" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const qIcons = {
  beaker: () =>
    wrap(
      svg`<path d="M9 3h6M10 3v6.5L4.6 18.4A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.4-2.6L14 9.5V3"/><path d="M7.5 15h9"/>`,
    ),
  brain: () =>
    wrap(
      svg`<path d="M9.5 4.5A2.5 2.5 0 0 0 7 7a3 3 0 0 0-2 5.2A3 3 0 0 0 7.5 17 2.5 2.5 0 0 0 12 18.5V6a2 2 0 0 0-2.5-1.5z"/><path d="M14.5 4.5A2.5 2.5 0 0 1 17 7a3 3 0 0 1 2 5.2 3 3 0 0 1-2.5 4.8A2.5 2.5 0 0 1 12 18.5"/><path d="M12 10h2.5M9.5 13H12"/>`,
    ),
  snow: () =>
    wrap(
      svg`<path d="M12 2v20M4.2 6.5l15.6 11M4.2 17.5l15.6-11"/><path d="m9.5 4 2.5 2 2.5-2M9.5 20l2.5-2 2.5 2"/>`,
    ),
  thermo: () =>
    wrap(svg`<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 9v7"/>`),
  ban: () => wrap(svg`<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>`),
  layers: () => wrap(svg`<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>`),
  arrowNext: () => wrap(svg`<path d="M5 12h14M13 6l6 6-6 6"/>`),
};

// ── operators ───────────────────────────────────────────────────────────────
export const OP_LABEL: Record<QualifyOp, string> = {
  gt: "is greater than (>)",
  gte: "is at least (>=)",
  lt: "is less than (<)",
  lte: "is at most (<=)",
  between: "is between",
  eq: "equals",
  ne: "does not equal",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  regex: "matches pattern (regex)",
  in: "is one of",
  not_in: "is not one of",
  any_of: "includes any of",
  all_of: "includes all of",
  none_of: "includes none of",
  answered: "is answered",
  blank: "is blank",
  business_email: "is a business email",
  email_domain: "email domain is",
};

const NUMERIC: QualifyOp[] = ["gt", "gte", "lt", "lte", "between"];
const NO_VALUE: QualifyOp[] = ["answered", "blank", "business_email"];
const LIST: QualifyOp[] = ["in", "not_in", "any_of", "all_of", "none_of", "email_domain"];

export function opsFor(type: string | undefined): QualifyOp[] {
  switch (type) {
    case "number":
    case "currency":
      return ["gt", "gte", "lt", "lte", "between", "eq", "ne", "answered", "blank"];
    case "email":
    case EMAIL:
      return [
        "business_email",
        "email_domain",
        "eq",
        "contains",
        "ends_with",
        "not_contains",
        "answered",
        "blank",
      ];
    case "select":
      return ["in", "not_in", "eq", "ne", "answered", "blank"];
    case "multiselect":
      return ["any_of", "all_of", "none_of", "answered", "blank"];
    case "checkbox":
    case "consent":
      return ["answered", "blank"];
    default:
      return [
        "contains",
        "not_contains",
        "eq",
        "ne",
        "starts_with",
        "ends_with",
        "regex",
        "gt",
        "gte",
        "lt",
        "lte",
        "between",
        "answered",
        "blank",
      ];
  }
}

function qTypeOf(et: EtLike, id: string): string | undefined {
  if (id === EMAIL) return EMAIL;
  return et.questions.find((q) => q.id === id)?.type;
}

// ── editing model ───────────────────────────────────────────────────────────
/** Every rule is edited as a group (legacy single-condition rules become a group of one). */
export function normalizeForEdit(q: QQualification | null): QQualification | null {
  if (!q) return q;
  for (const r of q.rules) {
    if (!r.conditions || !r.conditions.length)
      r.conditions = [{ questionId: r.questionId, op: r.op, value: r.value, value2: r.value2 }];
    r.match ??= "all";
  }
  return q;
}

function condValid(c: QCondition): boolean {
  if (!c.questionId) return false;
  if (NO_VALUE.includes(c.op)) return true;
  if (c.op === "between")
    return c.value !== "" && c.value != null && c.value2 != null && !Number.isNaN(c.value2);
  if (Array.isArray(c.value)) return c.value.length > 0;
  return c.value !== "" && c.value != null;
}

/** Payload sent to eventTypes.save / qualify.test. */
export function rulesForSave(rules: QRule[]): Array<Record<string, unknown>> {
  return rules
    .map((r) => {
      const conditions = (r.conditions ?? []).filter(condValid);
      if (!conditions.length) return null;
      return {
        id: r.id,
        label: r.label?.trim() || undefined,
        points: Number(r.points) || 0,
        disqualify: Boolean(r.disqualify),
        match: r.match ?? "all",
        conditions,
        questionId: conditions[0].questionId,
        op: conditions[0].op,
        value: conditions[0].value ?? "",
      };
    })
    .filter(Boolean) as Array<Record<string, unknown>>;
}

function defaultCondition(et: EtLike): QCondition {
  const numeric = et.questions.find((q) => q.type === "number" || q.type === "currency");
  const first = numeric ?? et.questions[0];
  if (!first) return { questionId: EMAIL, op: "business_email" };
  const op = opsFor(first.type)[0];
  return { questionId: first.id, op, value: NUMERIC.includes(op) ? 0 : "" };
}

// ── rule builder ────────────────────────────────────────────────────────────
type TestOut = {
  rules: Array<{ label: string; matched: boolean; points: number; disqualify: boolean }>;
  result: {
    score: number;
    status: string;
    grade: LeadGrade | null;
    disqualifiedReason: string | null;
  };
  ai: {
    status: string;
    score?: number;
    grade?: string;
    reasoning?: string;
    nextStep?: string;
    model?: string;
    error?: string;
  } | null;
  final: { score: number | null; grade: LeadGrade | null };
};

function sample(h: BusinessHubApp): { answers: Record<string, string>; email: string } {
  const s = ui(h).schSample as { answers: Record<string, string>; email: string } | undefined;
  if (s) return s;
  const fresh = { answers: {}, email: "founder@acme.io" };
  ui(h).schSample = fresh;
  return fresh;
}

async function runTest(
  h: BusinessHubApp,
  et: EtLike,
  rules: QRule[],
  opts: { ruleIndex?: number; runAi?: boolean } = {},
) {
  const q = et.intake?.qualification;
  const s = sample(h);
  const subset = opts.ruleIndex != null ? [rules[opts.ruleIndex]] : rules;
  ui(h).schTestBusy = opts.ruleIndex != null ? `r${opts.ruleIndex}` : opts.runAi ? "ai" : "all";
  ui(h).schTestError = null;
  h.refresh();
  try {
    const out = await h.rpc<TestOut>(`${KEY}.qualify.test`, {
      eventTypeId: et.id || undefined,
      eventName: et.name,
      rules: rulesForSave(subset),
      qualification: {
        qualifyThreshold: q?.qualifyThreshold ?? 0,
        disqualifyThreshold: q?.disqualifyThreshold ?? null,
        hotThreshold: q?.hotThreshold ?? null,
        warmThreshold: q?.warmThreshold ?? null,
      },
      ai: et.intake?.ai ?? null,
      runAi: Boolean(opts.runAi),
      answers: s.answers,
      email: s.email,
    });
    if (opts.ruleIndex != null) {
      const res = (ui(h).schRuleTest as Record<string, boolean> | undefined) ?? {};
      res[String(opts.ruleIndex)] = Boolean(out.rules[0]?.matched);
      ui(h).schRuleTest = { ...res };
    } else ui(h).schTestOut = out;
  } catch (err) {
    ui(h).schTestError = err instanceof Error ? err.message : String(err);
  } finally {
    ui(h).schTestBusy = null;
    h.refresh();
  }
}

function valueInput(
  h: BusinessHubApp,
  et: EtLike,
  c: QCondition,
  idx: string,
): TemplateResult | typeof nothing {
  if (NO_VALUE.includes(c.op)) return nothing;
  const q = et.questions.find((x) => x.id === c.questionId);
  const rr = () => h.refresh();
  const cur = q?.type === "currency" ? q.currency || "USD" : null;
  if (c.op === "between")
    return html`<span class="qb-between">
      <label><span class="sr-only">From</span><input class="input" inputmode="decimal" .value=${c.value == null ? "" : String(c.value)} placeholder=${cur ? `${cur} min` : "min"} @input=${(
        e: Event,
      ) => {
        c.value = Number((e.target as HTMLInputElement).value.replace(/[^\d.-]/g, ""));
      }}></label>
      <span class="faint small">and</span>
      <label><span class="sr-only">To</span><input class="input" inputmode="decimal" .value=${c.value2 == null ? "" : String(c.value2)} placeholder=${cur ? `${cur} max` : "max"} @input=${(
        e: Event,
      ) => {
        c.value2 = Number((e.target as HTMLInputElement).value.replace(/[^\d.-]/g, ""));
      }}></label>
    </span>`;
  if (
    NUMERIC.includes(c.op) ||
    ((c.op === "eq" || c.op === "ne") && (q?.type === "number" || q?.type === "currency"))
  )
    return html`<label class="qb-val ${cur ? "qb-money" : ""}">${cur ? html`<span class="qb-cur" aria-hidden="true">${cur}</span>` : nothing}<span class="sr-only">Value</span><input class="input" inputmode="decimal" .value=${c.value == null ? "" : String(c.value)} placeholder="5000" @input=${(
      e: Event,
    ) => {
      const v = (e.target as HTMLInputElement).value.replace(/[^\d.-]/g, "");
      c.value = v === "" ? "" : Number(v);
    }}></label>`;
  if (LIST.includes(c.op) && q?.options?.length) {
    const sel = Array.isArray(c.value) ? c.value : [];
    return html`<div class="qb-opts" role="group" aria-label="Choices">${q.options.map(
      (o) =>
        html`<button type="button" class="chip ${sel.includes(o) ? "gold" : ""}" aria-pressed=${sel.includes(o)} @click=${() => {
          c.value = sel.includes(o) ? sel.filter((x) => x !== o) : [...sel, o];
          rr();
        }}>${o}</button>`,
    )}</div>`;
  }
  if (LIST.includes(c.op))
    return html`<label class="qb-val"><span class="sr-only">Values</span><input class="input" .value=${Array.isArray(c.value) ? c.value.join(", ") : String(c.value ?? "")} placeholder=${c.op === "email_domain" ? "acme.com, partner.io" : "comma separated"} @input=${(
      e: Event,
    ) => {
      c.value = (e.target as HTMLInputElement).value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    }}></label>`;
  if ((c.op === "eq" || c.op === "ne") && q?.options?.length)
    return html`<label class="qb-val"><span class="sr-only">Value</span><select class="input" @change=${(
      e: Event,
    ) => {
      c.value = (e.target as HTMLSelectElement).value;
    }}>
      <option value="">Choose…</option>${q.options.map((o) => html`<option ?selected=${c.value === o}>${o}</option>`)}</select></label>`;
  return html`<label class="qb-val"><span class="sr-only">Value</span><input class="input ${c.op === "regex" ? "mono" : ""}" .value=${String(c.value ?? "")} placeholder=${c.op === "regex" ? "^(ceo|founder)" : "text"} id=${`qbv-${idx}`} @input=${(
    e: Event,
  ) => {
    c.value = (e.target as HTMLInputElement).value;
  }}></label>`;
}

function conditionRow(
  h: BusinessHubApp,
  et: EtLike,
  r: QRule,
  c: QCondition,
  ri: number,
  ci: number,
): TemplateResult {
  const ops = opsFor(qTypeOf(et, c.questionId));
  const rr = () => h.refresh();
  return html`<div class="qb-cond">
    ${
      ci > 0
        ? html`<span class="qb-join">${r.match === "any" ? "OR" : "AND"}</span>`
        : html`
            <span class="qb-join qb-if">IF</span>
          `
    }
    <label><span class="sr-only">Question</span><select class="input" @change=${(e: Event) => {
      c.questionId = (e.target as HTMLSelectElement).value;
      const allowed = opsFor(qTypeOf(et, c.questionId));
      if (!allowed.includes(c.op)) c.op = allowed[0];
      c.value = NUMERIC.includes(c.op) ? 0 : LIST.includes(c.op) ? [] : "";
      rr();
    }}>
      <option value="" ?selected=${!c.questionId}>Pick question…</option>
      ${et.questions.map((x) => html`<option value=${x.id} ?selected=${c.questionId === x.id}>${x.label || x.id}</option>`)}
      <option value=${EMAIL} ?selected=${c.questionId === EMAIL}>Invitee email address</option>
    </select></label>
    <label><span class="sr-only">Operator</span><select class="input" @change=${(e: Event) => {
      const op = (e.target as HTMLSelectElement).value as QualifyOp;
      const wasList = LIST.includes(c.op);
      c.op = op;
      if (LIST.includes(op) !== wasList) c.value = LIST.includes(op) ? [] : "";
      rr();
    }}>
      ${ops.map((op) => html`<option value=${op} ?selected=${c.op === op}>${OP_LABEL[op]}</option>`)}
    </select></label>
    ${valueInput(h, et, c, `${ri}-${ci}`)}
    ${
      (r.conditions?.length ?? 0) > 1
        ? html`<button type="button" class="btn sm ghost icon-btn" aria-label="Remove condition ${ci + 1} of rule ${ri + 1}" @click=${() => {
            r.conditions = r.conditions!.filter((x) => x !== c);
            rr();
          }}>${icons.x()}</button>`
        : nothing
    }
  </div>`;
}

function ruleCard(
  h: BusinessHubApp,
  et: EtLike,
  q: QQualification,
  r: QRule,
  ri: number,
  setRules: (rules: QRule[]) => void,
): TemplateResult {
  const rr = () => h.refresh();
  const tested = (ui(h).schRuleTest as Record<string, boolean> | undefined)?.[String(ri)];
  const busy = ui(h).schTestBusy === `r${ri}`;
  return html`<article class="qb-rule ${r.disqualify ? "dq" : ""}">
    <header class="qb-rule-head">
      <span class="qb-num mono">${String(ri + 1).padStart(2, "0")}</span>
      <label class="qb-name"><span class="sr-only">Rule name</span><input class="input" .value=${r.label ?? ""} placeholder="Rule name (e.g. Budget over 5k)" @input=${(
        e: Event,
      ) => {
        r.label = (e.target as HTMLInputElement).value;
      }}></label>
      <button type="button" class="btn sm ghost icon-btn danger" aria-label="Remove rule ${ri + 1}" @click=${() => setRules(q.rules.filter((x) => x !== r))}>${icons.x()}</button>
    </header>
    <div class="qb-conds">${(r.conditions ?? []).map((c, ci) => conditionRow(h, et, r, c, ri, ci))}</div>
    <footer class="qb-rule-foot">
      <div class="qb-foot-left">
        <button type="button" class="btn sm ghost" @click=${() => {
          r.conditions = [...(r.conditions ?? []), defaultCondition(et)];
          rr();
        }}>${icons.plus()} Condition</button>
        ${
          (r.conditions?.length ?? 0) > 1
            ? html`<div class="qb-seg" role="radiogroup" aria-label="Match">
              <button type="button" role="radio" aria-checked=${r.match !== "any"} class=${r.match !== "any" ? "on" : ""} @click=${() => {
                r.match = "all";
                rr();
              }}>All (AND)</button>
              <button type="button" role="radio" aria-checked=${r.match === "any"} class=${r.match === "any" ? "on" : ""} @click=${() => {
                r.match = "any";
                rr();
              }}>Any (OR)</button>
            </div>`
            : nothing
        }
      </div>
      <div class="qb-foot-right">
        ${
          r.disqualify
            ? html`<span class="chip warn">${qIcons.ban()} Instant disqualify</span>`
            : html`<label class="qb-points"><span>Points</span><input class="input" type="number" min="-1000" max="1000" .value=${String(r.points)} @input=${(
                e: Event,
              ) => {
                r.points = Math.round(Number((e.target as HTMLInputElement).value) || 0);
              }} aria-label="Points for rule ${ri + 1} (negative allowed)"></label>`
        }
        <label class="check qb-dq"><input type="checkbox" .checked=${Boolean(r.disqualify)} @change=${(
          e: Event,
        ) => {
          r.disqualify = (e.target as HTMLInputElement).checked;
          rr();
        }}> Disqualify</label>
        <button type="button" class="btn sm" ?disabled=${busy} @click=${() => runTest(h, et, q.rules, { ruleIndex: ri })}>${qIcons.beaker()} ${busy ? "Testing…" : "Test this rule"}</button>
        ${tested === undefined ? nothing : html`<span class="chip ${tested ? "ok" : ""}" role="status">${tested ? html`${icons.check()} Matches sample` : "No match"}</span>`}
      </div>
    </footer>
  </article>`;
}

function gradeChip(
  g: LeadGrade | null | undefined,
  score?: number | null,
): TemplateResult | typeof nothing {
  if (!g) return nothing;
  const icon =
    g === "hot"
      ? icons.flame()
      : g === "warm"
        ? qIcons.thermo()
        : g === "cold"
          ? qIcons.snow()
          : qIcons.ban();
  const label = g === "disqualified" ? "Disqualified" : g[0].toUpperCase() + g.slice(1);
  return html`<span class="qb-grade ${g}">${icon}<span>${label}${score != null ? html` <b class="mono">${score}</b>` : nothing}</span></span>`;
}

function testPanel(h: BusinessHubApp, et: EtLike, q: QQualification): TemplateResult {
  const s = sample(h);
  const out = ui(h).schTestOut as TestOut | undefined;
  const busy = ui(h).schTestBusy as string | null | undefined;
  const err = ui(h).schTestError as string | null | undefined;
  const aiOn = Boolean(et.intake?.ai?.enabled && et.intake.ai.mode !== "rules");
  return html`<section class="qb-test" aria-label="Test with a sample lead">
    <div class="qb-test-head">${qIcons.beaker()}<b>Test with a sample lead</b><span class="faint small">Nothing is saved or sent.</span></div>
    <div class="qb-test-grid">
      <label>Invitee email<input class="input" type="email" .value=${s.email} @input=${(
        e: Event,
      ) => {
        s.email = (e.target as HTMLInputElement).value;
      }}></label>
      ${et.questions
        .filter((x) => x.label)
        .map(
          (x) =>
            html`<label>${x.label}${
              x.options?.length
                ? html`<select class="input" ?multiple=${x.type === "multiselect"} @change=${(
                    e: Event,
                  ) => {
                    const el = e.target as HTMLSelectElement;
                    s.answers[x.id] =
                      x.type === "multiselect"
                        ? Array.from(el.selectedOptions)
                            .map((o) => o.value)
                            .join(",")
                        : el.value;
                  }}>
            ${
              x.type === "multiselect"
                ? nothing
                : html`
                    <option value="">—</option>
                  `
            }${x.options.map((o) => html`<option ?selected=${(s.answers[x.id] ?? "").split(",").includes(o)}>${o}</option>`)}</select>`
                : html`<input class="input" .value=${s.answers[x.id] ?? ""} inputmode=${x.type === "number" || x.type === "currency" ? "decimal" : "text"} placeholder=${x.type === "currency" ? `${x.currency || "USD"} amount` : ""} @input=${(
                    e: Event,
                  ) => {
                    s.answers[x.id] = (e.target as HTMLInputElement).value;
                  }}>`
            }</label>`,
        )}
    </div>
    <div class="row sch-wrap">
      <button type="button" class="btn" ?disabled=${Boolean(busy)} @click=${() => runTest(h, et, q.rules)}>${qIcons.layers()} ${busy === "all" ? "Scoring…" : "Score all rules"}</button>
      ${aiOn ? html`<button type="button" class="btn" ?disabled=${Boolean(busy)} @click=${() => runTest(h, et, q.rules, { runAi: true })}>${qIcons.brain()} ${busy === "ai" ? "Asking AI…" : "Score with AI too"}</button>` : nothing}
    </div>
    ${err ? html`<p class="sch-note warn" role="alert">${icons.alert()} <span>${err}</span></p>` : nothing}
    ${
      out
        ? html`<div class="qb-test-out" role="status">
          <div class="qb-test-sum">
            ${gradeChip(out.final.grade, out.final.score)}
            <span class="faint small">Rule points <b class="mono">${out.result.score}</b> · ${out.result.status}</span>
            ${out.result.disqualifiedReason ? html`<span class="chip warn">${out.result.disqualifiedReason}</span>` : nothing}
          </div>
          <ul class="qb-test-rules">${out.rules.map(
            (r) =>
              html`<li class=${r.matched ? "hit" : ""}>${
                r.matched
                  ? icons.check()
                  : html`
                      <span class="qb-dot"></span>
                    `
              }<span>${r.label}</span><span class="mono faint">${r.disqualify ? "DQ" : `${r.points > 0 ? "+" : ""}${r.points}`}</span></li>`,
          )}</ul>
          ${
            out.ai
              ? out.ai.status === "done"
                ? html`<div class="qb-ai-out">${qIcons.brain()}<div><b>AI ${out.ai.score}/100 · ${out.ai.grade}</b><p>${out.ai.reasoning}</p><p class="qb-next">${qIcons.arrowNext()} ${out.ai.nextStep}</p><small class="faint mono">${out.ai.model}</small></div></div>`
                : html`<p class="sch-note warn">${icons.alert()} <span>AI: ${out.ai.error}</span></p>`
              : nothing
          }
        </div>`
        : nothing
    }
  </section>`;
}

export function renderQualificationBuilder(
  h: BusinessHubApp,
  d: EtLike,
  ensureIntake: () => void,
): TemplateResult {
  if (!d.intake?.qualification) {
    ensureIntake();
    d.intake!.qualification = {
      rules: [],
      qualifyThreshold: 1,
      disqualifyThreshold: null,
      disqualifyMessage: null,
      qualifyTags: [],
    };
  }
  const q = normalizeForEdit(d.intake!.qualification)!;
  const rr = () => h.refresh();
  const setRules = (rules: QRule[]) => {
    q.rules = rules;
    ui(h).schRuleTest = {};
    rr();
  };
  const numIn = (v: string) => (v.trim() === "" ? null : Math.round(Number(v)) || 0);
  const hot = q.hotThreshold ?? q.qualifyThreshold;
  const warm = q.warmThreshold ?? Math.floor(hot / 2);
  return html`<details class="sch-q-cond sch-mt qb" ?open=${q.rules.length > 0}>
    <summary class="qb-summary">${icons.target()}<span>Qualification rules</span>${
      q.rules.length
        ? html`<span class="chip gold">${q.rules.length} rule${q.rules.length > 1 ? "s" : ""}</span>`
        : html`
            <span class="faint small">off</span>
          `
    }</summary>
    <div class="sch-q-cond-body stack">
      <p class="faint small">Each rule adds (or subtracts) points when it matches. Group conditions with AND / OR. A disqualify rule rejects the lead whatever the score. Numbers are read from any answer, so "$5,000" and "5k" both work.</p>
      ${q.rules.map((r, i) => ruleCard(h, d, q, r, i, setRules))}
      <div><button type="button" class="btn sm" @click=${() => setRules([...q.rules, { questionId: "", op: "eq", value: "", points: 10, match: "all", conditions: [defaultCondition(d)] }])}>${icons.plus()} Add rule</button></div>
      <div class="qb-grades" role="group" aria-label="Grade thresholds">
        <label><span class="qb-g hot">${icons.flame()} Hot at</span><input class="input" type="number" .value=${String(hot)} @input=${(
          e: Event,
        ) => {
          q.hotThreshold = numIn((e.target as HTMLInputElement).value);
        }}><small class="faint">points or more</small></label>
        <label><span class="qb-g warm">${qIcons.thermo()} Warm at</span><input class="input" type="number" .value=${String(warm)} @input=${(
          e: Event,
        ) => {
          q.warmThreshold = numIn((e.target as HTMLInputElement).value);
        }}><small class="faint">below that: cold</small></label>
        <label><span class="qb-g">${icons.check()} Qualified at</span><input class="input" type="number" .value=${String(q.qualifyThreshold)} @input=${(
          e: Event,
        ) => {
          q.qualifyThreshold = Number((e.target as HTMLInputElement).value) || 0;
        }}><small class="faint">tags + CRM stage</small></label>
        <label><span class="qb-g">${qIcons.ban()} Disqualify at or below</span><input class="input" type="number" placeholder="off" .value=${q.disqualifyThreshold == null ? "" : String(q.disqualifyThreshold)} @input=${(
          e: Event,
        ) => {
          q.disqualifyThreshold = numIn((e.target as HTMLInputElement).value);
        }}><small class="faint">blank = off</small></label>
      </div>
      <label>Tags added to qualified leads (comma separated)<input class="input" .value=${(q.qualifyTags ?? []).join(", ")} @input=${(
        e: Event,
      ) => {
        q.qualifyTags = (e.target as HTMLInputElement).value
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      }}></label>
      <label>Disqualify message shown to the invitee<textarea class="input area sm" .value=${q.disqualifyMessage ?? ""} placeholder="Unfortunately this session isn't the right fit right now." @input=${(
        e: Event,
      ) => {
        q.disqualifyMessage = (e.target as HTMLTextAreaElement).value || null;
      }}></textarea></label>
      ${testPanel(h, d, q)}
    </div>
  </details>`;
}

// ── AI panel ────────────────────────────────────────────────────────────────
export function renderAiPanel(
  h: BusinessHubApp,
  d: EtLike,
  ensureIntake: () => void,
): TemplateResult {
  const ai: AiConfig = d.intake?.ai ?? {
    enabled: false,
    mode: "blended",
    idealCustomer: "",
    hotThreshold: 70,
    warmThreshold: 40,
    notifyHot: true,
  };
  const set = (patch: Partial<AiConfig>, refresh = true) => {
    ensureIntake();
    d.intake!.ai = { ...ai, ...patch };
    if (refresh) h.refresh();
  };
  const modes: Array<{ id: AiConfig["mode"]; label: string; hint: string }> = [
    { id: "blended", label: "Blended", hint: "Average of rules and AI" },
    { id: "ai", label: "AI only", hint: "The model's 0-100 score" },
    { id: "rules", label: "Rules only", hint: "AI off for grading" },
  ];
  return html`<section class="qb-ai ${ai.enabled ? "on" : ""}" aria-label="AI lead qualification">
    <header class="qb-ai-head">
      <span class="qb-ai-mark">${qIcons.brain()}</span>
      <div><b>AI lead qualification</b><p class="faint small">Scores every booked lead 0-100 against your ideal customer and writes a short reason and next step.</p></div>
      <label class="qb-switch"><input type="checkbox" role="switch" .checked=${ai.enabled} @change=${(e: Event) => set({ enabled: (e.target as HTMLInputElement).checked })}><span aria-hidden="true"></span><span class="sr-only">AI qualification</span></label>
    </header>
    ${
      ai.enabled
        ? html`<div class="stack">
          <label>Ideal customer<textarea class="input area" rows="3" .value=${ai.idealCustomer} placeholder="e.g. Small businesses that need help with a specific problem." @input=${(e: Event) => set({ idealCustomer: (e.target as HTMLTextAreaElement).value }, false)}></textarea></label>
          <div class="qb-seg qb-modes" role="radiogroup" aria-label="Scoring mode">
            ${modes.map((m) => html`<button type="button" role="radio" aria-checked=${ai.mode === m.id} class=${ai.mode === m.id ? "on" : ""} @click=${() => set({ mode: m.id })}><b>${m.label}</b><small>${m.hint}</small></button>`)}
          </div>
          ${
            ai.mode !== "rules"
              ? html`<div class="qb-grades two">
                <label><span class="qb-g hot">${icons.flame()} Hot at</span><input class="input" type="number" min="0" max="100" .value=${String(ai.hotThreshold)} @input=${(e: Event) => set({ hotThreshold: Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)) }, false)}><small class="faint">of 100</small></label>
                <label><span class="qb-g warm">${qIcons.thermo()} Warm at</span><input class="input" type="number" min="0" max="100" .value=${String(ai.warmThreshold)} @input=${(e: Event) => set({ warmThreshold: Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)) }, false)}><small class="faint">of 100</small></label>
              </div>`
              : nothing
          }
          <label class="checkline"><input type="checkbox" .checked=${ai.notifyHot} @change=${(e: Event) => set({ notifyHot: (e.target as HTMLInputElement).checked })}> Telegram me when a lead grades hot</label>
          <p class="sch-note">${icons.shield()} <span>Runs in the background after a booking, on this gateway's configured model, so it never slows down or blocks a booking. The model gets no tools, and visitor answers are treated as untrusted data. If it fails, the error shows on the lead.</span></p>
        </div>`
        : nothing
    }
  </section>`;
}

// ── lead card block ─────────────────────────────────────────────────────────
export function renderLeadQualification(
  h: BusinessHubApp,
  l: LeadLike,
  aiAvailable: boolean,
): TemplateResult {
  const ai = l.ai;
  return html`<div class="qb-lead">
    <div class="qb-lead-top">
      ${gradeChip(l.grade, l.finalScore)}
      <span class="faint small">Rules <b class="mono">${l.score}</b> pts</span>
      ${ai?.status === "done" ? html`<span class="faint small">AI <b class="mono">${ai.score}</b>/100</span>` : nothing}
    </div>
    ${
      l.ruleMatches?.length
        ? html`<div class="chips qb-hits" aria-label="Matched rules">${l.ruleMatches.map((m) => html`<span class="chip ${m.disqualify ? "warn" : m.points < 0 ? "" : "gold"}">${m.label}${m.disqualify ? "" : html` <b class="mono">${m.points > 0 ? "+" : ""}${m.points}</b>`}</span>`)}</div>`
        : nothing
    }
    ${
      ai
        ? html`<div class="qb-ai-out ${ai.status}">
          ${qIcons.brain()}
          <div>
            ${
              ai.status === "pending"
                ? html`
                    <b>AI is qualifying this lead…</b>
                  `
                : nothing
            }
            ${ai.status === "done" ? html`<p>${ai.reasoning}</p><p class="qb-next">${qIcons.arrowNext()} ${ai.nextStep}</p><small class="faint mono">${ai.model}</small>` : nothing}
            ${ai.status === "error" ? html`<b class="bad">AI qualification failed</b><p class="small">${ai.error}</p>` : nothing}
            ${ai.status === "skipped" ? html`<p class="faint small">${ai.error ?? "AI skipped"}</p>` : nothing}
          </div>
          ${aiAvailable && ai.status !== "pending" ? html`<button class="btn sm ghost" @click=${() => h.act(`${KEY}.leads.requalify`, { id: l.id }, "AI re-qualified the lead", KEY)}>${icons.refresh()} Re-run AI</button>` : nothing}
        </div>`
        : aiAvailable
          ? html`<div class="qb-ai-out"><span class="faint small">Not AI-qualified yet.</span><button class="btn sm ghost" @click=${() => h.act(`${KEY}.leads.requalify`, { id: l.id }, "AI qualified the lead", KEY)}>${qIcons.brain()} Run AI</button></div>`
          : nothing
    }
  </div>`;
}

export const QUALIFY_STYLES = `
  .qb > summary.qb-summary { display: flex; gap: 8px; align-items: center; font-size: 13.5px; font-weight: 600; color: var(--bh-ink, inherit); }
  .qb-rule { display: grid; gap: 10px; padding: 12px; border-radius: 14px; border: 1px solid rgba(212, 175, 55, .18); background: linear-gradient(180deg, rgba(255,255,255,.035), rgba(0,0,0,.18)); backdrop-filter: blur(10px); }
  .qb-rule.dq { border-color: rgba(255, 120, 90, .35); }
  .qb-rule-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: center; }
  .qb-num { font-size: 11px; letter-spacing: .08em; color: #d4af37; padding: 3px 7px; border: 1px solid rgba(212,175,55,.35); border-radius: 8px; }
  .qb-conds { display: grid; gap: 8px; }
  .qb-cond { display: grid; grid-template-columns: 44px minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1.2fr) auto; gap: 8px; align-items: center; }
  .qb-join { font-size: 10.5px; font-weight: 700; letter-spacing: .1em; text-align: center; padding: 4px 0; border-radius: 7px; color: #d4af37; background: rgba(212,175,55,.08); border: 1px solid rgba(212,175,55,.22); }
  .qb-join.qb-if { color: var(--bh-muted, #aaa); background: transparent; border-color: rgba(255,255,255,.1); }
  .qb-between { display: grid; grid-template-columns: minmax(0,1fr) auto minmax(0,1fr); gap: 6px; align-items: center; }
  .qb-val { display: block; min-width: 0; }
  .qb-money { position: relative; }
  .qb-money .qb-cur { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); font-size: 11px; font-weight: 700; letter-spacing: .06em; color: #d4af37; pointer-events: none; }
  .qb-money .input { padding-left: 46px; }
  .qb-opts { display: flex; flex-wrap: wrap; gap: 6px; }
  .qb-rule-foot { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; }
  .qb-foot-left, .qb-foot-right { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .qb-points { display: inline-flex; gap: 6px; align-items: center; font-size: 12.5px; }
  .qb-points .input { width: 86px; min-height: 32px; padding: 4px 10px; }
  .qb-seg { display: inline-flex; padding: 3px; gap: 3px; border-radius: 10px; border: 1px solid rgba(255,255,255,.1); background: rgba(0,0,0,.25); }
  .qb-seg button { border: 0; background: transparent; color: inherit; font: inherit; font-size: 12px; padding: 6px 10px; border-radius: 8px; cursor: pointer; min-height: 30px; }
  .qb-seg button.on { background: linear-gradient(180deg, rgba(212,175,55,.28), rgba(212,175,55,.12)); color: #f3d77a; box-shadow: inset 0 0 0 1px rgba(212,175,55,.4); }
  .qb-modes { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); width: 100%; }
  .qb-modes button { display: grid; gap: 2px; text-align: left; padding: 8px 10px; }
  .qb-modes small { font-size: 11px; opacity: .7; }
  .qb-grades { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 10px; }
  .qb-grades.two { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .qb-grades label { display: grid; gap: 4px; font-size: 12.5px; }
  .qb-g { display: inline-flex; gap: 6px; align-items: center; font-weight: 600; }
  .qb-g.hot { color: #f3c454; } .qb-g.warm { color: #e0a96d; }
  .qb-test { display: grid; gap: 10px; padding: 14px; border-radius: 14px; border: 1px dashed rgba(212,175,55,.3); background: rgba(212,175,55,.03); }
  .qb-test-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; color: #f3d77a; }
  .qb-test-head .faint { color: var(--bh-muted, #999); }
  .qb-test-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px 12px; }
  .qb-test-grid label { display: grid; gap: 4px; font-size: 12.5px; min-width: 0; }
  .qb-test-out { display: grid; gap: 10px; }
  .qb-test-sum { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .qb-test-rules { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  .qb-test-rules li { display: grid; grid-template-columns: 18px minmax(0,1fr) auto; gap: 8px; align-items: center; font-size: 13px; opacity: .6; }
  .qb-test-rules li.hit { opacity: 1; color: #f3d77a; }
  .qb-dot { width: 7px; height: 7px; border-radius: 50%; border: 1px solid currentColor; margin-left: 4px; }
  .qb-grade { display: inline-flex; gap: 6px; align-items: center; padding: 5px 11px; border-radius: 999px; font-size: 12.5px; font-weight: 600; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.04); }
  .qb-grade.hot { color: #1a1406; background: linear-gradient(180deg, #f6d878, #c9992b); border-color: #e7c35a; box-shadow: 0 0 18px rgba(212,175,55,.35); }
  .qb-grade.warm { color: #f0c58a; border-color: rgba(224,169,109,.45); background: rgba(224,169,109,.08); }
  .qb-grade.cold { color: #9fb6c9; border-color: rgba(159,182,201,.35); background: rgba(159,182,201,.06); }
  .qb-grade.disqualified { color: #ff9d86; border-color: rgba(255,120,90,.4); background: rgba(255,120,90,.07); }
  .qb-ai { display: grid; gap: 12px; padding: 14px; margin-top: 12px; border-radius: 16px; border: 1px solid rgba(255,255,255,.08); background: linear-gradient(135deg, rgba(212,175,55,.06), rgba(0,0,0,.2)); }
  .qb-ai.on { border-color: rgba(212,175,55,.35); box-shadow: 0 0 0 1px rgba(212,175,55,.08), 0 10px 30px rgba(0,0,0,.25); }
  .qb-ai-head { display: grid; grid-template-columns: auto minmax(0,1fr) auto; gap: 12px; align-items: center; }
  .qb-ai-head p { margin: 2px 0 0; }
  .qb-ai-mark { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 11px; color: #f3d77a; background: radial-gradient(circle at 30% 25%, rgba(243,215,122,.35), rgba(212,175,55,.08)); border: 1px solid rgba(212,175,55,.35); }
  .qb-switch { position: relative; display: inline-block; width: 44px; height: 26px; flex: none; }
  .qb-switch input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; z-index: 1; }
  .qb-switch span[aria-hidden] { position: absolute; inset: 0; border-radius: 999px; background: rgba(255,255,255,.12); border: 1px solid rgba(255,255,255,.18); transition: background .2s; }
  .qb-switch span[aria-hidden]::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #ddd; transition: transform .2s; }
  .qb-switch input:checked + span[aria-hidden] { background: linear-gradient(180deg, #e7c35a, #b48a22); border-color: #e7c35a; }
  .qb-switch input:checked + span[aria-hidden]::after { transform: translateX(18px); background: #140f04; }
  .qb-switch input:focus-visible + span[aria-hidden] { outline: 2px solid #e7c35a; outline-offset: 2px; }
  .qb-lead { display: grid; gap: 8px; padding: 10px 12px; border-radius: 12px; background: rgba(0,0,0,.18); border: 1px solid rgba(255,255,255,.06); }
  .qb-lead-top { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .qb-ai-out { display: grid; grid-template-columns: auto minmax(0,1fr) auto; gap: 10px; align-items: start; font-size: 13px; }
  .qb-ai-out > .i { color: #d4af37; margin-top: 2px; }
  .qb-ai-out p { margin: 0 0 4px; line-height: 1.45; overflow-wrap: anywhere; }
  .qb-ai-out.error > .i { color: #ff9d86; }
  .qb-next { display: flex; gap: 6px; align-items: flex-start; color: #f3d77a; }
  .qb-next .i { flex: none; margin-top: 2px; }
  @media (max-width: 720px) {
    .qb-cond { grid-template-columns: 40px minmax(0,1fr) auto; }
    .qb-cond > label:nth-of-type(2), .qb-cond > .qb-val, .qb-cond > .qb-between, .qb-cond > .qb-opts { grid-column: 2 / -1; }
    .qb-cond > label:nth-of-type(1) { grid-column: 2 / 3; }
    .qb-grades { grid-template-columns: repeat(2, minmax(0,1fr)); }
    .qb-test-grid { grid-template-columns: minmax(0,1fr); }
    .qb-modes { grid-template-columns: minmax(0,1fr); }
    .qb-rule-foot, .qb-foot-right { width: 100%; }
    .qb-foot-right .btn { flex: 1 1 auto; min-height: 40px; }
    .qb-ai-out { grid-template-columns: auto minmax(0,1fr); }
    .qb-ai-out > .btn { grid-column: 1 / -1; }
  }
`;
