/**
 * <ib-user-input-modal> — the custom chat modals for agent → user requests:
 *   • Secret: masked input, provider hint + "Get a key" link, where it is
 *     stored, "Check key" (providers), Store / Later / Decline.
 *   • Q&A: text (single / multi-line), single choice, multi choice, yes/no,
 *     with the agent's default pre-filled.
 * Mounted once in app-render.ts, above everything (like the exec approval
 * card). <ib-user-input-chip session-key="…"> is the inline reminder shown in
 * the chat for requests from that session, so a dismissed or reloaded request
 * is always one click away.
 *
 * The secret value lives only in the <input> element: it is read on submit,
 * sent once, and the field is cleared right after (success or not).
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { GLASS_TOOLS_CSS } from "../views/glass-tools-shared";
import { icons } from "../icons";
import { CARD_CHROME_CSS, bindCardViews, renderCardChrome } from "../chat/card-dismiss";
import {
  USER_INPUT_EVENT,
  activeRequest,
  answerReady,
  answerUserInput,
  cancelUserInput,
  checkProviderKey,
  defaultAnswer,
  dismissUserInput,
  focusUserInput,
  getUserInputState,
  pendingForSession,
  provideSecret,
  storageLabel,
  type UserInputRecord,
  type UserInputState,
} from "./store";
import { USER_INPUT_CARD_CSS } from "./user-input-card";
import "./user-input-card";

const UI_CSS = /* css */ `
.uin-overlay {
  position: fixed; inset: 0; z-index: 100460;
  display: flex; align-items: center; justify-content: center; padding: 20px;
  background:
    radial-gradient(ellipse 60% 50% at 50% 42%, color-mix(in srgb, var(--g-primary) 10%, transparent), transparent 70%),
    color-mix(in srgb, var(--bg, #050505) 72%, transparent);
  -webkit-backdrop-filter: blur(10px) saturate(140%); backdrop-filter: blur(10px) saturate(140%);
}
:root[data-theme="light"] .uin-overlay { background: rgba(244, 244, 245, 0.62); }
.uin-card { width: min(560px, 100%); max-height: calc(100dvh - 40px); overflow: auto; border-radius: 22px; padding: 0; animation: uin-in 420ms var(--gt-ease) both; }
@keyframes uin-in { from { opacity: 0; transform: translateY(14px) scale(0.98); } }
.uin-head { display: flex; gap: 14px; align-items: center; padding: 24px 24px 14px; }
.uin-icon { flex: none; width: 46px; height: 46px; display: grid; place-items: center; border-radius: 50%;
  color: var(--gt-gold-ink);
  background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--gt-gold) 32%, transparent), color-mix(in srgb, var(--gt-gold) 6%, transparent) 72%);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gt-gold) 35%, transparent); }
.uin-icon svg { width: 20px; height: 20px; }
.uin-titles { flex: 1; min-width: 0; }
.uin-title { margin: 4px 0 2px; font-size: 18px; font-weight: 650; letter-spacing: -0.015em; color: var(--gt-fg); }
.uin-sub { font: 500 12px/1.3 var(--mono); color: var(--gt-dim); }
.uin-body { padding: 0 24px 6px; display: grid; gap: 12px; }
.uin-prompt { margin: 0; color: var(--gt-fg); font-size: 14px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.uin-label { font: 600 10px/1 var(--mono); letter-spacing: 0.18em; text-transform: uppercase; color: var(--gt-faint); }
.uin-field { display: grid; gap: 8px; }
.uin-row { display: flex; gap: 8px; align-items: center; }
.uin-row .gt-input { flex: 1; min-width: 0; }
.uin-card .gt-input { width: 100%; box-sizing: border-box; }
.uin-card textarea.gt-input { min-height: 96px; resize: vertical; font-family: inherit; }
.uin-hint { margin: 0; font-size: 12px; color: var(--gt-dim); line-height: 1.5; }
.uin-hint a { color: var(--gt-gold-ink); }
.uin-store { display: flex; gap: 10px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--gt-line);
  background: color-mix(in srgb, var(--bg, #050505) 45%, transparent); font-size: 12px; color: var(--gt-dim); line-height: 1.5; }
.uin-store svg { flex: none; width: 15px; height: 15px; margin-top: 2px; color: var(--gt-gold-ink); }
.uin-opts { display: grid; gap: 8px; }
.uin-opt { display: flex; gap: 10px; align-items: flex-start; padding: 11px 12px; border-radius: 12px; cursor: pointer;
  border: 1px solid var(--gt-line); background: color-mix(in srgb, var(--bg, #050505) 40%, transparent); transition: border-color 160ms, background 160ms; }
.uin-opt:hover { border-color: color-mix(in srgb, var(--gt-gold) 35%, transparent); }
.uin-opt[data-on] { border-color: color-mix(in srgb, var(--gt-gold) 60%, transparent); background: var(--gt-gold-faint); }
.uin-opt input { margin-top: 3px; accent-color: var(--gt-gold); }
.uin-opt-t { font-size: 13.5px; color: var(--gt-fg); font-weight: 560; }
.uin-opt-d { font-size: 12px; color: var(--gt-dim); margin-top: 2px; }
.uin-msg { margin: 0; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; }
.uin-msg[data-tone="danger"] { border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent); background: var(--danger-subtle); color: var(--danger); }
.uin-msg[data-tone="ok"] { border: 1px solid color-mix(in srgb, var(--ok) 35%, transparent); background: var(--ok-subtle); color: var(--ok); }
.uin-actions { margin-top: 16px; padding: 16px 24px 20px; display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap;
  border-top: 1px solid var(--gt-line); background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--gt-gold) 4%, transparent)); border-radius: 0 0 22px 22px; }
.uin-actions .gt-btn { height: 42px; border-radius: 13px; font-size: 13px; text-transform: none; letter-spacing: 0; padding: 0 16px; }
.uin-actions .uin-spacer { flex: 1; }
@media (max-width: 520px) {
  .uin-overlay { align-items: flex-end; padding: 10px; }
  .uin-head { padding: 18px 16px 12px; } .uin-body { padding: 0 16px 4px; }
  .uin-actions { padding: 12px 16px 16px; position: sticky; bottom: 0; background: var(--gt-surface-solid); }
  .uin-actions .gt-btn { flex: 1; }
  .uin-actions .uin-spacer { display: none; }
}
@media (prefers-reduced-motion: reduce) { .uin-card { animation: none; } }
:root.perf-mode .uin-overlay { -webkit-backdrop-filter: none; backdrop-filter: none; }
.uin-chip-wrap { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
.uin-chip { display: inline-flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 999px; cursor: pointer;
  border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 40%, transparent);
  background: color-mix(in srgb, var(--gt-gold, #fbbf24) 10%, transparent);
  color: var(--gt-gold-ink, #fde68a); font: 600 12.5px/1 var(--font-body, inherit); }
.uin-chip svg { width: 14px; height: 14px; }
`;

const keyIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="3.5"/><path d="M10 13l9-9M16 7l2 2M14 9l2 2"/></svg>`;
const askIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.6 1.3c0 1.7-2.1 2-2.1 3.2"/><path d="M12 17h.01"/></svg>`;
const checkIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const lockIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;

function remaining(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`;
}

function who(rec: UserInputRecord): string {
  return rec.requester.label || (rec.requester.agentId ? `agent ${rec.requester.agentId}` : "An agent");
}

@customElement("ib-user-input-modal")
export class UserInputModal extends LitElement {
  @state() private s: UserInputState = getUserInputState();
  /** Draft answer for the active question (keyed by request id). */
  @state() private draft: { id: string; value: string | string[]; other: string } | null = null;
  @state() private reveal = false;
  private tick: ReturnType<typeof setInterval> | null = null;

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = (e: Event) => {
    this.s = (e as CustomEvent<UserInputState>).detail;
  };

  private readonly onKey = (e: KeyboardEvent) => {
    const rec = activeRequest(this.s);
    if (e.key === "Escape" && rec && !this.s.busy) dismissUserInput(rec.id);
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(USER_INPUT_EVENT, this.onState);
    window.addEventListener("keydown", this.onKey);
    this.tick = setInterval(() => this.requestUpdate(), 15_000);
  }

  disconnectedCallback(): void {
    window.removeEventListener(USER_INPUT_EVENT, this.onState);
    window.removeEventListener("keydown", this.onKey);
    if (this.tick) clearInterval(this.tick);
    super.disconnectedCallback();
  }

  private secretInput(): HTMLInputElement | null {
    return this.querySelector<HTMLInputElement>("input.uin-secret");
  }

  private clearSecret(): void {
    const el = this.secretInput();
    if (el) el.value = "";
    this.reveal = false;
  }

  private answerFor(rec: UserInputRecord): { value: string | string[]; other: string } {
    if (this.draft?.id === rec.id) return this.draft;
    return { value: defaultAnswer(rec.question), other: "" };
  }

  private setDraft(rec: UserInputRecord, value: string | string[], other?: string): void {
    this.draft = { id: rec.id, value, other: other ?? this.answerFor(rec).other };
  }

  private async submitSecret(rec: UserInputRecord): Promise<void> {
    const el = this.secretInput();
    const value = el?.value.trim() ?? "";
    if (!value) return;
    const ok = await provideSecret(rec.id, value);
    // Drop the value from the DOM either way; a rejected key is re-typed.
    this.clearSecret();
    if (ok) this.draft = null;
  }

  private async check(rec: UserInputRecord): Promise<void> {
    const value = this.secretInput()?.value.trim() ?? "";
    if (!value || !rec.secret?.provider) return;
    await checkProviderKey(rec.id, rec.secret.provider, value);
  }

  private async submitAnswer(rec: UserInputRecord): Promise<void> {
    const { value, other } = this.answerFor(rec);
    let answer: string | string[] = value;
    if (rec.question?.allowOther && other.trim()) {
      answer = rec.question.type === "multi" ? [...(Array.isArray(value) ? value : []), other.trim()] : other.trim();
    }
    if (!answerReady(rec.question, answer)) return;
    if (await answerUserInput(rec.id, answer)) this.draft = null;
  }

  private renderQuestion(rec: UserInputRecord) {
    const q = rec.question!;
    const { value, other } = this.answerFor(rec);
    if (q.type === "text") {
      const v = typeof value === "string" ? value : "";
      return q.multiline
        ? html`<textarea class="gt-input" .value=${v} placeholder=${q.placeholder ?? "Type your answer"}
            @input=${(e: Event) => this.setDraft(rec, (e.target as HTMLTextAreaElement).value)}></textarea>`
        : html`<input class="gt-input" .value=${v} placeholder=${q.placeholder ?? "Type your answer"} autofocus
            @input=${(e: Event) => this.setDraft(rec, (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && void this.submitAnswer(rec)} />`;
    }
    const multi = q.type === "multi";
    const chosen = new Set(Array.isArray(value) ? value : value ? [value] : []);
    return html`<div class="uin-opts" role=${multi ? "group" : "radiogroup"}>
        ${(q.options ?? []).map(
          (o) => html`<label class="uin-opt" ?data-on=${chosen.has(o.value)}>
            <input type=${multi ? "checkbox" : "radio"} name=${`uin-${rec.id}`} .checked=${chosen.has(o.value)}
              @change=${() => {
                if (!multi) return this.setDraft(rec, o.value, "");
                const next = new Set(chosen);
                if (next.has(o.value)) next.delete(o.value);
                else next.add(o.value);
                this.setDraft(rec, [...next]);
              }} />
            <span><div class="uin-opt-t">${o.label ?? o.value}</div>${o.description ? html`<div class="uin-opt-d">${o.description}</div>` : nothing}</span>
          </label>`,
        )}
      </div>
      ${q.allowOther
        ? html`<input class="gt-input" placeholder="Or type your own answer" .value=${other}
            @input=${(e: Event) => this.setDraft(rec, multi ? value : "", (e.target as HTMLInputElement).value)} />`
        : nothing}`;
  }

  private renderSecret(rec: UserInputRecord) {
    const sp = rec.secret!;
    const check = this.s.check?.id === rec.id ? this.s.check : null;
    return html`
      <div class="uin-field">
        <span class="uin-label">${sp.target === "provider" ? `${sp.provider} API key` : sp.name}</span>
        <div class="uin-row">
          <input class="gt-input uin-secret mono" type=${this.reveal ? "text" : "password"} autocomplete="off" spellcheck="false"
            autocapitalize="off" placeholder=${sp.target === "provider" ? "Paste the key" : "Paste the secret"} autofocus
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && void this.submitSecret(rec)} />
          <button class="gt-btn" type="button" @click=${() => (this.reveal = !this.reveal)} aria-label=${this.reveal ? "Hide" : "Show"}>
            ${this.reveal ? "Hide" : "Show"}
          </button>
        </div>
        ${sp.hint || sp.helpUrl
          ? html`<p class="uin-hint">${sp.hint ?? ""} ${sp.helpUrl
              ? html`<a href=${sp.helpUrl} target="_blank" rel="noopener noreferrer">Get a key ↗</a>`
              : nothing}</p>`
          : nothing}
      </div>
      <div class="uin-store">${lockIcon}<span>${storageLabel(sp, rec.requester.agentId)}</span></div>
      ${check ? html`<p class="uin-msg" data-tone=${check.ok ? "ok" : "danger"}>${check.message}</p>` : nothing}
    `;
  }

  render() {
    const rec = activeRequest(this.s);
    if (!rec) return nothing;
    const secret = rec.kind === "secret";
    const left = rec.expiresAt - Date.now();
    const count = this.s.pending.length;
    const ready = secret || answerReady(rec.question, (() => {
      const a = this.answerFor(rec);
      return rec.question?.allowOther && a.other.trim() ? a.other : a.value;
    })());
    return html`
      <style>${GLASS_TOOLS_CSS}${UI_CSS}</style>
      <div class="uin-overlay gt-scope" role="dialog" aria-modal="true" aria-labelledby="uin-title"
        @click=${(e: Event) => e.target === e.currentTarget && !this.s.busy && dismissUserInput(rec.id)}>
        <div class="uin-card gt-glass" data-kind=${rec.kind}>
          <div class="uin-head">
            <span class="uin-icon">${secret ? keyIcon : askIcon}</span>
            <div class="uin-titles">
              <span class="gt-eyebrow">${secret ? "Secure request" : "Question"} · ${who(rec)}</span>
              <div class="uin-title" id="uin-title">${rec.title}</div>
              <div class="uin-sub">${left > 0 ? `expires in ${remaining(left)}` : "expired"}${count > 1 ? ` · ${count} waiting` : ""}</div>
            </div>
          </div>
          <div class="uin-body">
            ${rec.prompt && rec.prompt !== rec.title ? html`<p class="uin-prompt">${rec.prompt}</p>` : nothing}
            ${secret ? this.renderSecret(rec) : this.renderQuestion(rec)}
            ${this.s.error && !(secret && this.s.check?.id === rec.id && !this.s.check.ok)
              ? html`<p class="uin-msg" data-tone="danger" role="alert">${this.s.error}</p>`
              : nothing}
          </div>
          <div class="uin-actions">
            <button class="gt-btn gt-danger" ?disabled=${this.s.busy}
              @click=${() => { this.clearSecret(); void cancelUserInput(rec.id); }}>Decline</button>
            <span class="uin-spacer"></span>
            <button class="gt-btn" ?disabled=${this.s.busy} @click=${() => { this.clearSecret(); dismissUserInput(rec.id); }}>Later</button>
            ${secret && rec.secret?.target === "provider"
              ? html`<button class="gt-btn" ?disabled=${this.s.busy} @click=${() => void this.check(rec)}>Check key</button>`
              : nothing}
            <button class="gt-btn gt-primary" ?disabled=${this.s.busy || !ready}
              @click=${() => void (secret ? this.submitSecret(rec) : this.submitAnswer(rec))}>
              ${secret ? "Store securely" : "Send answer"}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}

/** Inline reminder in the chat for requests asked from this session. */
@customElement("ib-user-input-chip")
export class UserInputChip extends LitElement {
  @property({ attribute: "session-key" }) sessionKey = "";
  @state() private s: UserInputState = getUserInputState();

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = (e: Event) => {
    this.s = (e as CustomEvent<UserInputState>).detail;
  };

  private readonly views = bindCardViews(this);

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(USER_INPUT_EVENT, this.onState);
    this.views.connect();
  }

  disconnectedCallback(): void {
    window.removeEventListener(USER_INPUT_EVENT, this.onState);
    this.views.disconnect();
    super.disconnectedCallback();
  }

  /** Question ids already shown inline here (the modal stays closed for them). */
  private inlined = new Set<string>();
  @state() private answered: { id: string; title: string; answer: string } | null = null;
  private answeredTimer: ReturnType<typeof setTimeout> | null = null;

  protected updated(): void {
    // Questions render as an inline card in this chat, so don't ALSO pop the
    // modal over it ("Open in a dialog" on the card still brings it up).
    for (const r of pendingForSession(this.s, this.sessionKey)) {
      if (r.kind !== "question" || this.inlined.has(r.id)) continue;
      this.inlined.add(r.id);
      if (!this.s.dismissed.includes(r.id) && this.s.focusId !== r.id) dismissUserInput(r.id);
    }
  }

  private readonly onAnswered = (e: Event) => {
    this.answered = (e as CustomEvent<{ id: string; title: string; answer: string }>).detail;
    if (this.answeredTimer) clearTimeout(this.answeredTimer);
    this.answeredTimer = setTimeout(() => (this.answered = null), 6000);
  };

  render() {
    const mine = pendingForSession(this.s, this.sessionKey);
    const questions = mine.filter((r) => r.kind === "question");
    const secrets = mine.filter((r) => r.kind !== "question");
    if (!mine.length && !this.answered) return nothing;
    // Dismiss / collapse only hides the card here; the request stays pending
    // (the modal and the agent still have it).
    const key = (r: UserInputRecord) => r.requester.sessionKey || this.sessionKey;
    return html`<style>${UI_CSS}${USER_INPUT_CARD_CSS}${CARD_CHROME_CSS}</style>
      ${questions.map((r) =>
        renderCardChrome(
          { family: "question", id: r.id, sessionKey: key(r), resolved: false, title: r.title, status: "Question for you", statusTone: "gold", icon: icons.messageSquare, noun: "question" },
          () => html`<ib-user-input-card .record=${r} @ib-user-input-answered=${this.onAnswered}></ib-user-input-card>`,
        ),
      )}
      ${this.answered && !questions.some((r) => r.id === this.answered?.id)
        ? html`<div class="uic-done" role="status">${checkIcon} You answered <b>${this.answered.answer}</b> — ${this.answered.title}</div>`
        : nothing}
      ${secrets.length
        ? html`<div class="uin-chip-wrap" role="status">
            ${secrets.map((r) =>
              renderCardChrome(
                { family: "secret", id: r.id, sessionKey: key(r), resolved: false, title: r.title, status: "Key needed", statusTone: "gold", icon: icons.key, noun: "key request" },
                () => html`<button class="uin-chip" @click=${() => focusUserInput(r.id)}>
                  ${keyIcon} Waiting for you: ${r.title}
                </button>`,
              ),
            )}
          </div>`
        : nothing}`;
  }
}
