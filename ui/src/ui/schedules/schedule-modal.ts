/**
 * <ib-schedule-modal> — the custom schedule chat modal. When an agent (native,
 * sub-agent, any CLI brain or MCP client) calls `schedule_propose`, this opens
 * over the chat: review / edit the cadence (presets, daily / weekdays / weekly
 * / monthly / interval / once / raw cron), time + timezone with a live "next
 * runs" preview, and what runs (agent prompt, saved workflow, reminder); then
 * Confirm or Decline. Also opens read-only for schedule cards ("Open").
 *
 * <ib-schedule-cards session-key="…"> — inline schedule cards in the chat for
 * that session (schedule_show results, schedules created / changed / listed by
 * the cron or scheduled_task tools, and proposals waiting for a confirm).
 *
 * Mounted once in app-render.ts (modal) and in webchat next to the composer
 * (cards), like the user-input modal + chip.
 */

import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { formatAt, relTime, SOURCE_LABEL, type ScheduleEntry } from "../controllers/schedules";
import { GLASS_TOOLS_CSS } from "../views/glass-tools-shared";
import { icons } from "../icons";
import { CARD_CHROME_CSS, bindCardViews, renderCardChrome } from "../chat/card-dismiss";
import {
  DAY_SHORT,
  FORM_PRESETS,
  SCHEDULE_CHAT_EVENT,
  activeRecord,
  cadenceFromForm,
  cancelProposal,
  confirmProposal,
  dismissScheduleRecord,
  draftIssue,
  focusScheduleRecord,
  formFromCadence,
  getLiveSchedules,
  getScheduleChatState,
  listWorkflowsForPicker,
  nextRunState,
  refreshLiveSchedules,
  SCHEDULE_LIVE_EVENT,
  previewCadence,
  recordsForSession,
  type DraftTarget,
  type FormMode,
  type ScheduleChatRecord,
  type ScheduleChatState,
  type ScheduleDraft,
  type ScheduleForm,
  type SchedulePreview,
} from "./store";

const CSS = /* css */ `
.sch-m-overlay { position: fixed; inset: 0; z-index: 100455; display: flex; align-items: center; justify-content: center; padding: 20px;
  background: radial-gradient(ellipse 60% 50% at 50% 42%, color-mix(in srgb, var(--g-primary) 10%, transparent), transparent 70%),
    color-mix(in srgb, var(--bg, #050505) 72%, transparent);
  -webkit-backdrop-filter: blur(10px) saturate(140%); backdrop-filter: blur(10px) saturate(140%); }
:root[data-theme="light"] .sch-m-overlay { background: rgba(244, 244, 245, 0.62); }
:root.perf-mode .sch-m-overlay { -webkit-backdrop-filter: none; backdrop-filter: none; }
.sch-m-card { width: min(640px, 100%); max-height: calc(100dvh - 40px); overflow: auto; border-radius: 22px; padding: 0; animation: sch-m-in 380ms var(--gt-ease) both; }
@keyframes sch-m-in { from { opacity: 0; transform: translateY(14px) scale(0.98); } }
@media (prefers-reduced-motion: reduce) { .sch-m-card { animation: none; } }
.sch-m-head { display: flex; gap: 14px; align-items: center; padding: 22px 24px 12px; }
.sch-m-icon { flex: none; width: 46px; height: 46px; display: grid; place-items: center; border-radius: 50%; color: var(--gt-gold-ink);
  background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--gt-gold) 32%, transparent), color-mix(in srgb, var(--gt-gold) 6%, transparent) 72%);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gt-gold) 35%, transparent); }
.sch-m-icon svg { width: 20px; height: 20px; }
.sch-m-titles { flex: 1; min-width: 0; }
.sch-m-title { margin: 4px 0 2px; font-size: 18px; font-weight: 650; letter-spacing: -0.015em; color: var(--gt-fg); }
.sch-m-sub { font: 500 12px/1.3 var(--mono); color: var(--gt-dim); }
.sch-m-body { padding: 0 24px 6px; display: grid; gap: 14px; }
.sch-m-note { margin: 0; color: var(--gt-fg); font-size: 13.5px; line-height: 1.55; white-space: pre-wrap; }
.sch-m-label { font: 600 10px/1 var(--mono); letter-spacing: 0.18em; text-transform: uppercase; color: var(--gt-faint); }
.sch-m-field { display: grid; gap: 7px; min-width: 0; }
.sch-m-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.sch-m-card .gt-input { width: 100%; box-sizing: border-box; }
.sch-m-card textarea.gt-input { min-height: 84px; resize: vertical; font-family: inherit; }
.sch-m-sec { display: grid; gap: 10px; padding: 14px; border-radius: 16px; border: 1px solid var(--gt-line); background: color-mix(in srgb, var(--bg, #050505) 40%, transparent); }
.sch-m-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.sch-m-chip { padding: 6px 11px; border-radius: 999px; cursor: pointer; font: 560 12px/1 var(--font-body, inherit);
  border: 1px solid var(--gt-line); background: transparent; color: var(--gt-dim); transition: border-color 140ms, color 140ms, background 140ms; }
.sch-m-chip:hover { color: var(--gt-fg); border-color: color-mix(in srgb, var(--gt-gold) 35%, transparent); }
.sch-m-chip[aria-pressed="true"] { color: var(--gt-gold-ink); border-color: color-mix(in srgb, var(--gt-gold) 60%, transparent); background: var(--gt-gold-faint); }
.sch-m-seg { display: flex; flex-wrap: wrap; gap: 4px; padding: 3px; border-radius: 12px; border: 1px solid var(--gt-line); width: fit-content; max-width: 100%; }
.sch-m-seg button { padding: 6px 10px; border-radius: 9px; border: 0; cursor: pointer; background: transparent; color: var(--gt-dim); font: 560 12px/1 var(--font-body, inherit); }
.sch-m-seg button[aria-pressed="true"] { background: var(--gt-gold-faint); color: var(--gt-gold-ink); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gt-gold) 40%, transparent); }
.sch-m-days { display: flex; gap: 4px; flex-wrap: wrap; }
.sch-m-days button { width: 42px; height: 32px; border-radius: 9px; cursor: pointer; border: 1px solid var(--gt-line); background: transparent; color: var(--gt-dim); font: 600 11.5px/1 var(--mono); }
.sch-m-days button[aria-pressed="true"] { color: var(--gt-gold-ink); border-color: color-mix(in srgb, var(--gt-gold) 60%, transparent); background: var(--gt-gold-faint); }
.sch-m-preview { display: grid; gap: 4px; padding: 10px 12px; border-radius: 12px; border: 1px dashed color-mix(in srgb, var(--gt-gold) 30%, transparent); font-size: 12.5px; color: var(--gt-dim); }
.sch-m-preview b { color: var(--gt-gold-ink); font-weight: 650; font-size: 13.5px; }
.sch-m-preview[data-bad] { border-color: color-mix(in srgb, var(--danger) 40%, transparent); color: var(--danger); }
.sch-m-check { display: flex; gap: 8px; align-items: center; font-size: 13px; color: var(--gt-fg); }
.sch-m-check input { accent-color: var(--gt-gold); }
.sch-m-msg { margin: 0; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; }
.sch-m-msg[data-tone="danger"] { border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent); background: var(--danger-subtle); color: var(--danger); }
.sch-m-msg[data-tone="ok"] { border: 1px solid color-mix(in srgb, var(--ok) 35%, transparent); background: var(--ok-subtle); color: var(--ok); }
.sch-m-actions { margin-top: 14px; padding: 14px 24px 20px; display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap;
  border-top: 1px solid var(--gt-line); background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--gt-gold) 4%, transparent)); border-radius: 0 0 22px 22px; }
.sch-m-actions .gt-btn { height: 42px; border-radius: 13px; font-size: 13px; text-transform: none; letter-spacing: 0; padding: 0 16px; }
.sch-m-spacer { flex: 1; }
.sch-row { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; align-items: baseline; padding: 9px 0; border-top: 1px solid var(--gt-line); }
.sch-row:first-child { border-top: 0; }
.sch-row__name { font-size: 13.5px; font-weight: 600; color: var(--gt-fg); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sch-row__cad { font: 600 12px/1.3 var(--mono); color: var(--gt-gold-ink); text-align: right; white-space: nowrap; }
.sch-row__meta { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 11.5px; color: var(--gt-dim); }
.sch-row__meta [data-off] { color: var(--gt-faint); }
.sch-row__meta [data-err] { color: var(--danger); }
.sch-pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font: 600 10.5px/1.5 var(--mono); letter-spacing: 0.04em;
  border: 1px solid var(--gt-line); color: var(--gt-dim); }
.sch-pill[data-tone="gold"] { color: var(--gt-gold-ink); border-color: color-mix(in srgb, var(--gt-gold) 45%, transparent); }
.sch-pill[data-tone="ok"] { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
.sch-pill[data-tone="danger"] { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 40%, transparent); }
.sch-cards { display: grid; gap: 8px; margin: 8px 0; min-width: 0; max-width: 100%; }
.sch-ccard, .sch-ccard * { min-width: 0; overflow-wrap: anywhere; }
.sch-ccard__head .sch-pill { flex: none; white-space: nowrap; }
.sch-ccard { padding: 12px 14px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 28%, var(--gt-line, rgba(255,255,255,.08)));
  background: linear-gradient(160deg, color-mix(in srgb, var(--gt-gold, #fbbf24) 7%, transparent), color-mix(in srgb, var(--bg, #050505) 55%, transparent)); }
.sch-ccard__head { display: flex; gap: 10px; align-items: center; }
.sch-ccard__icon { flex: none; width: 30px; height: 30px; display: grid; place-items: center; border-radius: 50%; color: var(--gt-gold-ink, #fde68a);
  background: color-mix(in srgb, var(--gt-gold, #fbbf24) 14%, transparent); }
.sch-ccard__icon svg { width: 15px; height: 15px; }
.sch-ccard__title { flex: 1; min-width: 0; font-size: 13.5px; font-weight: 650; color: var(--gt-fg, #fafafa); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sch-ccard__note { margin: 6px 0 0; font-size: 12.5px; color: var(--gt-dim, #a1a1aa); }
.sch-ccard__rows { margin-top: 6px; }
.sch-ccard__foot { display: flex; gap: 8px; justify-content: flex-end; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.sch-ccard__more { flex: 1; font-size: 11.5px; color: var(--gt-dim, #a1a1aa); }
.sch-ccard .gt-btn { height: 32px; border-radius: 10px; font-size: 12px; text-transform: none; letter-spacing: 0; padding: 0 12px; }
@media (max-width: 520px) {
  .sch-m-overlay { align-items: flex-end; padding: 10px; }
  .sch-m-head { padding: 18px 16px 10px; } .sch-m-body { padding: 0 16px 4px; }
  .sch-m-actions { padding: 12px 16px 16px; position: sticky; bottom: 0; background: var(--gt-surface-solid); }
  .sch-m-actions .gt-btn { flex: 1; } .sch-m-spacer { display: none; }
}
`;

const clockIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
const calIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`;

const MODES: Array<{ id: FormMode; label: string }> = [
  { id: "daily", label: "Daily" },
  { id: "weekdays", label: "Weekdays" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "interval", label: "Interval" },
  { id: "once", label: "Once" },
  { id: "cron", label: "Cron" },
];

const COMMON_TZ = ["UTC", "America/Los_Angeles", "America/New_York", "Europe/London", "Europe/Berlin", "Asia/Bangkok", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];

function who(rec: ScheduleChatRecord): string {
  return rec.requester.label || (rec.requester.agentId ? `agent ${rec.requester.agentId}` : "An agent");
}

function statusPill(rec: ScheduleChatRecord): TemplateResult | typeof nothing {
  if (rec.kind === "card") return nothing;
  const tone = rec.status === "confirmed" ? "ok" : rec.status === "pending" ? "gold" : "danger";
  const label =
    rec.status === "confirmed" ? (rec.result?.edited ? "Saved with your edits" : "Saved") : rec.status === "pending" ? "Needs your OK" : rec.status;
  return html`<span class="sch-pill" data-tone=${tone}>${label}</span>`;
}

/**
 * One schedule row (card + modal read-only view). The "Next" label is the
 * LIVE next run (schedules.list), not the snapshot taken when the card was
 * posted, and a past next run shows what really happened (missed / failed).
 */
export function renderEntryRow(snap: ScheduleEntry, now = Date.now(), postedAt = 0): TemplateResult {
  const st = nextRunState(snap, getLiveSchedules(), now, postedAt);
  const e = st.entry;
  const lastBad = e.lastStatus === "error";
  return html`<div class="sch-row" data-live=${st.isLive ? "1" : "0"}>
    <span class="sch-row__name" title=${e.name}>${e.name}</span>
    <span class="sch-row__cad">${e.cadenceLabel}</span>
    <div class="sch-row__meta">
      <span>${SOURCE_LABEL[e.source] ?? e.source}</span>
      <span data-testid="sch-next" data-tone=${st.tone} ?data-off=${st.tone === "dim"} ?data-err=${st.tone === "danger"}
        title=${e.nextRunAtMs ? formatAt(e.nextRunAtMs, e.tz) : ""}>${st.text}</span>
      ${e.lastRunAtMs
        ? html`<span ?data-err=${lastBad}>${lastBad ? "Last failed" : "Last"} ${relTime(e.lastRunAtMs, now)}${e.lastStatus && !lastBad ? ` · ${e.lastStatus}` : ""}</span>`
        : nothing}
      ${e.owner ? html`<span>${e.owner}</span>` : nothing}
      ${e.lastError ? html`<span data-err>${e.lastError}</span>` : nothing}
    </div>
  </div>`;
}

@customElement("ib-schedule-modal")
export class ScheduleModal extends LitElement {
  @state() private s: ScheduleChatState = getScheduleChatState();
  /** Editable copy of the active proposal (keyed by record id). */
  @state() private edit: { id: string; draft: ScheduleDraft; form: ScheduleForm } | null = null;
  @state() private preview: SchedulePreview | null = null;
  @state() private workflows: Array<{ id: string; name: string }> | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private previewKey = "";

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = (e: Event) => {
    this.s = (e as CustomEvent<ScheduleChatState>).detail;
  };

  private readonly onKey = (e: KeyboardEvent) => {
    const rec = activeRecord(this.s);
    if (e.key === "Escape" && rec && !this.s.busy) this.close(rec);
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(SCHEDULE_CHAT_EVENT, this.onState);
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    window.removeEventListener(SCHEDULE_CHAT_EVENT, this.onState);
    window.removeEventListener("keydown", this.onKey);
    if (this.previewTimer) clearTimeout(this.previewTimer);
    super.disconnectedCallback();
  }

  /** Page-started proposals ("You") are cancelled on close; agent ones wait in the chat card. */
  private close(rec: ScheduleChatRecord): void {
    if (rec.kind === "proposal" && rec.status === "pending" && rec.requester.label === "You" && !rec.requester.sessionKey) {
      void cancelProposal(rec.id);
    }
    dismissScheduleRecord(rec.id);
    this.edit = null;
  }

  private editable(rec: ScheduleChatRecord): { draft: ScheduleDraft; form: ScheduleForm } | null {
    if (rec.kind !== "proposal" || rec.status !== "pending" || rec.action === "delete" || !rec.draft) return null;
    if (this.edit?.id === rec.id) return this.edit;
    return { draft: rec.draft, form: formFromCadence(rec.draft.cadence, rec.ownerTz) };
  }

  /** Seed the editable copy when a new proposal becomes active (never during render). */
  protected willUpdate(): void {
    const rec = activeRecord(this.s);
    if (!rec) {
      if (this.edit) this.edit = null;
      return;
    }
    if (this.edit?.id === rec.id) return;
    const e = this.editable(rec);
    this.edit = e ? { id: rec.id, ...e } : null;
    this.previewKey = "";
    this.preview = null;
    if (e && e.draft.target.kind === "workflow" && this.workflows === null) void this.loadWorkflows();
  }

  protected updated(): void {
    if (this.edit) this.schedulePreview(this.edit.form);
  }

  private async loadWorkflows(): Promise<void> {
    this.workflows = [];
    this.workflows = await listWorkflowsForPicker();
  }

  private patchForm(patch: Partial<ScheduleForm>): void {
    if (!this.edit) return;
    this.edit = { ...this.edit, form: { ...this.edit.form, ...patch } };
  }

  private patchDraft(patch: Partial<ScheduleDraft>): void {
    if (!this.edit) return;
    this.edit = { ...this.edit, draft: { ...this.edit.draft, ...patch } };
  }

  private patchTarget(patch: Partial<DraftTarget> & { kind?: DraftTarget["kind"] }): void {
    if (!this.edit) return;
    const cur = this.edit.draft.target;
    let next: DraftTarget;
    if (patch.kind && patch.kind !== cur.kind) {
      const text = cur.kind === "prompt" ? cur.message : cur.kind === "reminder" ? cur.text : "";
      next =
        patch.kind === "workflow"
          ? { kind: "workflow", workflowId: "" }
          : patch.kind === "reminder"
            ? { kind: "reminder", text }
            : { kind: "prompt", message: text };
      if (patch.kind === "workflow" && this.workflows === null) void this.loadWorkflows();
    } else {
      next = { ...cur, ...patch } as DraftTarget;
    }
    this.patchDraft({ target: next });
  }

  private schedulePreview(form: ScheduleForm): void {
    const c = cadenceFromForm(form);
    const key = JSON.stringify(c);
    if (key === this.previewKey) return;
    this.previewKey = key;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    if (!c.cadence) {
      this.preview = { ok: false, error: c.error, label: "", bucket: "custom", upcoming: [], ownerTz: form.tz };
      return;
    }
    const cadence = c.cadence;
    this.previewTimer = setTimeout(async () => {
      const p = await previewCadence(cadence);
      if (key === this.previewKey) this.preview = p;
    }, 250);
  }

  private async confirm(rec: ScheduleChatRecord): Promise<void> {
    if (rec.action === "delete") {
      await confirmProposal(rec.id);
      return;
    }
    const e = this.editable(rec);
    if (!e) return;
    const c = cadenceFromForm(e.form);
    if (!c.cadence) return;
    const draft = { ...e.draft, cadence: c.cadence };
    if (draftIssue(draft)) return;
    if (await confirmProposal(rec.id, draft)) this.edit = null;
  }

  private renderCadence(form: ScheduleForm) {
    const timeField = html`<label class="sch-m-field"><span class="sch-m-label">Time</span>
      <input class="gt-input" type="time" .value=${form.time} @input=${(ev: Event) => this.patchForm({ time: (ev.target as HTMLInputElement).value })} /></label>`;
    return html`
      <div class="sch-m-chips" role="group" aria-label="Presets">
        ${FORM_PRESETS.map((p) => {
          const on =
            p.form.mode === form.mode &&
            (p.form.time === undefined || p.form.time === form.time) &&
            (p.form.days === undefined || p.form.days.join() === form.days.join()) &&
            (p.form.dom === undefined || p.form.dom === form.dom) &&
            (p.form.everyMinutes === undefined || p.form.everyMinutes === form.everyMinutes);
          return html`<button type="button" class="sch-m-chip" aria-pressed=${on ? "true" : "false"} @click=${() => this.patchForm(p.form)}>${p.label}</button>`;
        })}
      </div>
      <div class="sch-m-seg" role="group" aria-label="Repeat">
        ${MODES.map((m) => html`<button type="button" aria-pressed=${form.mode === m.id ? "true" : "false"} @click=${() => this.patchForm({ mode: m.id })}>${m.label}</button>`)}
      </div>
      ${form.mode === "weekly"
        ? html`<div class="sch-m-days" role="group" aria-label="Days">
            ${DAY_SHORT.map((d, i) => {
              const on = form.days.includes(i);
              return html`<button type="button" aria-pressed=${on ? "true" : "false"}
                @click=${() => this.patchForm({ days: on ? form.days.filter((x) => x !== i) : [...form.days, i] })}>${d}</button>`;
            })}
          </div>`
        : nothing}
      <div class="sch-m-grid">
        ${form.mode === "daily" || form.mode === "weekdays" || form.mode === "weekly" ? timeField : nothing}
        ${form.mode === "monthly"
          ? html`<label class="sch-m-field"><span class="sch-m-label">Day of month</span>
              <input class="gt-input" type="number" min="1" max="31" .value=${String(form.dom)} @input=${(ev: Event) => this.patchForm({ dom: Number((ev.target as HTMLInputElement).value) })} /></label>
              ${timeField}`
          : nothing}
        ${form.mode === "interval"
          ? html`<label class="sch-m-field"><span class="sch-m-label">Every (minutes)</span>
              <input class="gt-input" type="number" min="1" .value=${String(form.everyMinutes)} @input=${(ev: Event) => this.patchForm({ everyMinutes: Number((ev.target as HTMLInputElement).value) })} /></label>`
          : nothing}
        ${form.mode === "once"
          ? html`<label class="sch-m-field"><span class="sch-m-label">Date &amp; time</span>
              <input class="gt-input" type="datetime-local" .value=${form.atLocal} @input=${(ev: Event) => this.patchForm({ atLocal: (ev.target as HTMLInputElement).value })} /></label>`
          : nothing}
        ${form.mode === "cron"
          ? html`<label class="sch-m-field"><span class="sch-m-label">Cron (min hour day month weekday)</span>
              <input class="gt-input mono" .value=${form.expr} placeholder="0 9 * * 1" @input=${(ev: Event) => this.patchForm({ expr: (ev.target as HTMLInputElement).value })} /></label>`
          : nothing}
        ${form.mode !== "interval" && form.mode !== "once"
          ? html`<label class="sch-m-field"><span class="sch-m-label">Timezone</span>
              <input class="gt-input mono" list="sch-m-tz" .value=${form.tz} @input=${(ev: Event) => this.patchForm({ tz: (ev.target as HTMLInputElement).value })} />
              <datalist id="sch-m-tz">${[...new Set([form.tz, ...COMMON_TZ])].map((z) => html`<option value=${z}></option>`)}</datalist></label>`
          : nothing}
      </div>
      ${this.preview
        ? html`<div class="sch-m-preview" ?data-bad=${!this.preview.ok} role="status" aria-live="polite">
            ${this.preview.ok
              ? html`<b>${this.preview.label}</b><span>Next: ${this.preview.upcoming.slice(0, 3).map((t) => formatAt(t, this.preview!.ownerTz)).join("  ·  ") || "—"}</span>`
              : html`<span>${this.preview.error}</span>`}
          </div>`
        : nothing}
    `;
  }

  private renderTarget(t: DraftTarget) {
    return html`
      <div class="sch-m-seg" role="group" aria-label="What runs">
        ${(["prompt", "workflow", "reminder"] as const).map(
          (k) => html`<button type="button" aria-pressed=${t.kind === k ? "true" : "false"} @click=${() => this.patchTarget({ kind: k })}>
            ${k === "prompt" ? "Agent prompt" : k === "workflow" ? "Workflow" : "Reminder"}</button>`,
        )}
      </div>
      ${t.kind === "prompt"
        ? html`<label class="sch-m-field"><span class="sch-m-label">The agent should</span>
            <textarea class="gt-input" .value=${t.message} @input=${(ev: Event) => this.patchTarget({ message: (ev.target as HTMLTextAreaElement).value })}></textarea></label>
            <div class="sch-m-grid">
              <label class="sch-m-field"><span class="sch-m-label">Agent</span>
                <input class="gt-input mono" .value=${t.agentId ?? ""} placeholder="default" @input=${(ev: Event) => this.patchTarget({ agentId: (ev.target as HTMLInputElement).value || undefined })} /></label>
              <label class="sch-m-field"><span class="sch-m-label">Deliver to</span>
                <select class="gt-input" .value=${t.channel ?? ""} @change=${(ev: Event) => this.patchTarget({ channel: (ev.target as HTMLSelectElement).value || undefined })}>
                  ${["", "last", "telegram", "discord", "slack", "whatsapp", "signal", "imessage"].map((c) => html`<option value=${c} ?selected=${(t.channel ?? "") === c}>${c || "— chat only —"}</option>`)}
                </select></label>
            </div>`
        : t.kind === "workflow"
          ? html`<label class="sch-m-field"><span class="sch-m-label">Workflow</span>
              <select class="gt-input" @change=${(ev: Event) => {
                const id = (ev.target as HTMLSelectElement).value;
                this.patchTarget({ workflowId: id, workflowName: this.workflows?.find((w) => w.id === id)?.name });
              }}>
                <option value="" ?selected=${!t.workflowId}>${this.workflows === null || this.workflows.length ? "— pick a workflow —" : "No workflows found"}</option>
                ${t.workflowId && !this.workflows?.some((w) => w.id === t.workflowId)
                  ? html`<option value=${t.workflowId} selected>${t.workflowName ?? t.workflowId}</option>`
                  : nothing}
                ${(this.workflows ?? []).map((w) => html`<option value=${w.id} ?selected=${w.id === t.workflowId}>${w.name}</option>`)}
              </select></label>
              <label class="sch-m-field"><span class="sch-m-label">Inputs (optional)</span>
                <input class="gt-input" .value=${t.inputs ?? ""} @input=${(ev: Event) => this.patchTarget({ inputs: (ev.target as HTMLInputElement).value || undefined })} /></label>`
          : html`<label class="sch-m-field"><span class="sch-m-label">Reminder (posted in the main chat)</span>
              <textarea class="gt-input" .value=${t.text} @input=${(ev: Event) => this.patchTarget({ text: (ev.target as HTMLTextAreaElement).value })}></textarea></label>`}
    `;
  }

  render() {
    const rec = activeRecord(this.s);
    if (!rec) return nothing;
    const e = this.editable(rec);
    const pending = rec.kind === "proposal" && rec.status === "pending";
    const left = rec.expiresAt - Date.now();
    const formCadence = e ? cadenceFromForm(e.form) : null;
    const issue = e ? (formCadence?.error ?? draftIssue({ ...e.draft, cadence: formCadence!.cadence! })) : null;
    const verb = rec.action === "delete" ? "Delete" : rec.action === "update" ? "Save changes" : "Create schedule";
    return html`
      <style>${GLASS_TOOLS_CSS}${CSS}</style>
      <div class="sch-m-overlay gt-scope" role="dialog" aria-modal="true" aria-labelledby="sch-m-title"
        @click=${(ev: Event) => ev.target === ev.currentTarget && !this.s.busy && this.close(rec)}>
        <div class="sch-m-card gt-glass">
          <div class="sch-m-head">
            <span class="sch-m-icon">${rec.kind === "card" ? calIcon : clockIcon}</span>
            <div class="sch-m-titles">
              <span class="gt-eyebrow">${rec.kind === "card" ? "Schedules" : rec.action === "delete" ? "Delete schedule" : rec.action === "update" ? "Change schedule" : "New schedule"} · ${who(rec)}</span>
              <div class="sch-m-title" id="sch-m-title">${rec.title}</div>
              <div class="sch-m-sub">${rec.ownerTz}${pending ? ` · ${left > 0 ? `waits ${Math.max(1, Math.round(left / 60_000))}m` : "expired"}` : ""} ${statusPill(rec)}</div>
            </div>
          </div>
          <div class="sch-m-body">
            ${rec.note ? html`<p class="sch-m-note">${rec.note}</p>` : nothing}
            ${e
              ? html`
                  <label class="sch-m-field"><span class="sch-m-label">Name</span>
                    <input class="gt-input" .value=${e.draft.name} @input=${(ev: Event) => this.patchDraft({ name: (ev.target as HTMLInputElement).value })} /></label>
                  <section class="sch-m-sec" aria-label="When"><span class="sch-m-label">When</span>${this.renderCadence(e.form)}</section>
                  <section class="sch-m-sec" aria-label="What runs"><span class="sch-m-label">What runs</span>${this.renderTarget(e.draft.target)}</section>
                  <label class="sch-m-check"><input type="checkbox" .checked=${e.draft.enabled} @change=${(ev: Event) => this.patchDraft({ enabled: (ev.target as HTMLInputElement).checked })} /> Active right away</label>`
              : html`<div>${(rec.entries ?? []).length
                  ? (rec.entries ?? []).map((x) => renderEntryRow(x, Date.now(), rec.resolvedAt ?? rec.createdAt))
                  : html`<p class="sch-m-note">${rec.kind === "card" ? "No schedules matched." : rec.draft ? rec.draft.name : ""}</p>`}</div>`}
            ${this.s.error ? html`<p class="sch-m-msg" data-tone="danger" role="alert">${this.s.error}</p>` : nothing}
            ${!pending && rec.kind === "proposal" && rec.result?.reason ? html`<p class="sch-m-msg" data-tone="danger">${rec.result.reason}</p>` : nothing}
          </div>
          <div class="sch-m-actions">
            ${pending
              ? html`
                  <button class="gt-btn gt-danger" ?disabled=${this.s.busy} @click=${() => void cancelProposal(rec.id).then(() => (this.edit = null))}>Decline</button>
                  <span class="sch-m-spacer"></span>
                  <button class="gt-btn" ?disabled=${this.s.busy} @click=${() => this.close(rec)}>Later</button>
                  <button class="gt-btn gt-primary" ?disabled=${this.s.busy || Boolean(issue) || (this.preview !== null && !this.preview.ok && rec.action !== "delete")}
                    title=${issue ?? ""} @click=${() => void this.confirm(rec)}>${this.s.busy ? "Saving…" : verb}</button>`
              : html`<span class="sch-m-spacer"></span>
                  <a class="gt-btn" href="/schedule?tab=all" @click=${() => dismissScheduleRecord(rec.id)}>Open Schedule page</a>
                  <button class="gt-btn gt-primary" @click=${() => this.close(rec)}>Close</button>`}
          </div>
        </div>
      </div>
    `;
  }
}

/** Inline schedule cards in the chat for this session (dismiss X + collapse-to-chip, live next run). */
@customElement("ib-schedule-cards")
export class ScheduleCards extends LitElement {
  @property({ attribute: "session-key" }) sessionKey = "";
  @state() private s: ScheduleChatState = getScheduleChatState();
  private readonly views = bindCardViews(this);
  private tick: ReturnType<typeof setInterval> | null = null;

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = (e: Event) => {
    this.s = (e as CustomEvent<ScheduleChatState>).detail;
    // A card posted after the last live load: refresh so it shows its real next run.
    const loadedAt = getLiveSchedules().loadedAt;
    if (this.s.records.some((r) => (r.resolvedAt ?? r.createdAt) > loadedAt)) void refreshLiveSchedules(0);
  };

  private readonly onLive = () => this.requestUpdate();

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(SCHEDULE_CHAT_EVENT, this.onState);
    window.addEventListener(SCHEDULE_LIVE_EVENT, this.onLive);
    this.views.connect();
    this.s = getScheduleChatState();
    void refreshLiveSchedules();
    // Keep "Next in 3h" honest while the chat stays open.
    this.tick = setInterval(() => {
      if (!recordsForSession(this.s, this.sessionKey).length) return;
      void refreshLiveSchedules(55_000);
      this.requestUpdate();
    }, 60_000);
  }

  disconnectedCallback(): void {
    window.removeEventListener(SCHEDULE_CHAT_EVENT, this.onState);
    window.removeEventListener(SCHEDULE_LIVE_EVENT, this.onLive);
    this.views.disconnect();
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    super.disconnectedCallback();
  }

  /** Rows for a card: its snapshot, or the live job a saved proposal created. */
  private rowsFor(r: ScheduleChatRecord): ScheduleEntry[] {
    const rows = r.entries ?? [];
    if (rows.length) return rows;
    const jobId = r.result?.jobId ?? r.jobId;
    const hit = jobId ? getLiveSchedules().byId[`cron:${jobId}`] : undefined;
    return hit && r.status === "confirmed" ? [hit] : [];
  }

  render() {
    const mine = recordsForSession(this.s, this.sessionKey);
    if (!mine.length) return nothing;
    const now = Date.now();
    const cards = mine.map((r) => {
      const rows = this.rowsFor(r);
      const pending = r.kind === "proposal" && r.status === "pending" && r.expiresAt > now;
      const postedAt = r.resolvedAt ?? r.createdAt;
      const first = rows[0] ? nextRunState(rows[0], getLiveSchedules(), now, postedAt) : null;
      const chipStatus = pending
        ? "Needs your OK"
        : r.kind === "proposal" && r.status !== "confirmed"
          ? r.status
          : rows.length === 1 && first
            ? first.text
            : r.kind === "card"
              ? `${rows.length} schedule${rows.length === 1 ? "" : "s"}`
              : r.result?.edited
                ? "Saved with your edits"
                : "Saved";
      const tone = pending ? "gold" : first?.tone === "danger" ? "danger" : r.kind === "proposal" && r.status !== "confirmed" ? "danger" : r.status === "confirmed" ? "ok" : "dim";
      return renderCardChrome(
        {
          family: "schedule",
          id: r.id,
          sessionKey: r.requester.sessionKey || this.sessionKey,
          resolved: !pending,
          title: r.title,
          status: chipStatus,
          statusTone: tone,
          icon: r.kind === "card" ? icons.calendar : icons.clock,
          noun: r.kind === "card" ? "schedule card" : "schedule proposal",
        },
        () => html`<article class="sch-ccard" role="listitem" data-kind=${r.kind} data-status=${r.status}>
          <div class="sch-ccard__head">
            <span class="sch-ccard__icon">${r.kind === "card" ? calIcon : clockIcon}</span>
            <span class="sch-ccard__title">${r.title}</span>
            ${statusPill(r)}
          </div>
          ${r.note ? html`<p class="sch-ccard__note">${r.note}</p>` : nothing}
          ${pending && r.draft && !rows.length
            ? html`<p class="sch-ccard__note">${r.draft.name}</p>`
            : html`<div class="sch-ccard__rows">${rows.slice(0, 3).map((x) => renderEntryRow(x, now, postedAt))}</div>`}
          <div class="sch-ccard__foot">
            <span class="sch-ccard__more">${rows.length > 3 ? `+${rows.length - 3} more` : r.kind === "card" && !rows.length ? "No schedules matched" : ""}</span>
            <button class=${`gt-btn ${pending ? "gt-primary" : ""}`} @click=${() => focusScheduleRecord(r.id)}>
              ${pending ? "Review & confirm" : "Open"}
            </button>
          </div>
        </article>`,
      );
    });
    return html`<style>${GLASS_TOOLS_CSS}${CSS}${CARD_CHROME_CSS}</style>
      <div class="sch-cards gt-scope" role="list" aria-label="Schedules in this chat">${cards}</div>`;
  }
}
