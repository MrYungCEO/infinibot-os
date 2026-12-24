/**
 * <ib-user-input-card> — an agent's ask_user question rendered INLINE in the
 * chat (Simple and advanced webchat, group chat): choice pills (single), toggle
 * pills + Send (multi), Yes / No (confirm) or a short text box (text), plus an
 * "Other" box when the question allows it.
 *
 * Answering calls user_input.answer, which resolves the waiting ask_user /
 * wait_user_input tool call — that answer IS the user's reply to the agent, so
 * nothing extra is posted into the transcript (that would start a second turn).
 *
 * Light DOM on purpose: it inherits the chat's glass tokens like the chip/modal.
 */
import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icons } from "../icons";
import { answerUserInput, cancelUserInput, defaultAnswer, focusUserInput, getUserInputState, USER_INPUT_EVENT, type UserInputRecord } from "./store";

export const USER_INPUT_CARD_CSS = /* css */ `
ib-user-input-card { display: block; }
.uic { position: relative; margin: 6px 0 10px; padding: 14px 16px 14px; border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--wg-gold, #d9b45a) 34%, rgba(255,255,255,0.08));
  background:
    radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--wg-gold, #d9b45a) 9%, transparent), transparent 55%),
    color-mix(in srgb, var(--glass-base, #0f1115) 88%, transparent);
  box-shadow: 0 10px 30px rgba(0,0,0,0.28), inset 0 1px 0 rgba(255,255,255,0.04);
  animation: uic-in 260ms cubic-bezier(.2,.8,.2,1) both; max-height: 46vh; overflow: auto; }
@keyframes uic-in { from { opacity: 0; transform: translateY(6px); } }
.uic-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.uic-ico { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 9px;
  color: var(--wg-gold, #d9b45a); background: color-mix(in srgb, var(--wg-gold, #d9b45a) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--wg-gold, #d9b45a) 30%, transparent); }
.uic-ico svg { width: 15px; height: 15px; }
.uic-kicker { font: 600 10px/1 var(--font-mono, ui-monospace, monospace); letter-spacing: .16em; text-transform: uppercase; color: var(--wg-gold, #d9b45a); }
.uic-title { font-size: 14.5px; font-weight: 620; color: var(--wg-fg, #ece8df); letter-spacing: -0.01em; }
.uic-from { margin-left: auto; font-size: 11px; color: var(--wg-fg-3, #9a968c); white-space: nowrap; }
.uic-prompt { margin: 4px 0 10px; font-size: 13.5px; line-height: 1.55; color: var(--wg-fg-2, #d6d2c8); white-space: pre-wrap; word-break: break-word; }
.uic-opts { display: flex; flex-wrap: wrap; gap: 8px; }
.uic-opt { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; flex-direction: column; gap: 2px;
  min-height: 36px; padding: 8px 14px; border-radius: 12px; max-width: 100%;
  border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.035); color: var(--wg-fg, #ece8df);
  font-size: 13px; font-weight: 560; transition: border-color 140ms, background 140ms, transform 140ms; }
.uic-opt:hover { border-color: color-mix(in srgb, var(--wg-gold, #d9b45a) 55%, transparent); background: color-mix(in srgb, var(--wg-gold, #d9b45a) 8%, transparent); }
.uic-opt:active { transform: scale(0.98); }
.uic-opt:focus-visible { outline: 2px solid var(--wg-gold, #d9b45a); outline-offset: 2px; }
.uic-opt[data-on] { border-color: var(--wg-gold, #d9b45a); background: color-mix(in srgb, var(--wg-gold, #d9b45a) 16%, transparent); color: var(--wg-gold-hi, #ecd28a); }
.uic-opt small { font-size: 11.5px; font-weight: 450; color: var(--wg-fg-3, #9a968c); }
.uic-opt[disabled] { opacity: .5; cursor: default; }
.uic-opt--yes { border-color: color-mix(in srgb, var(--wg-gold, #d9b45a) 50%, transparent); }
.uic-row { display: flex; gap: 8px; margin-top: 10px; align-items: stretch; }
.uic-input { flex: 1; min-width: 0; box-sizing: border-box; height: 38px; padding: 0 12px; border-radius: 11px;
  border: 1px solid rgba(255,255,255,0.12); background: rgba(0,0,0,0.25); color: var(--wg-fg, #ece8df); font: inherit; font-size: 13.5px; outline: none; }
textarea.uic-input { height: auto; min-height: 76px; padding: 9px 12px; resize: vertical; }
.uic-input:focus { border-color: color-mix(in srgb, var(--wg-gold, #d9b45a) 60%, transparent); }
.uic-send { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; padding: 0 14px; height: 38px; border-radius: 11px;
  background: linear-gradient(180deg, var(--wg-gold-hi, #ecd28a), var(--wg-gold, #d9b45a)); color: #17130a; font-size: 13px; font-weight: 650; }
.uic-send svg { width: 14px; height: 14px; }
.uic-send[disabled] { opacity: .45; cursor: default; }
.uic-foot { display: flex; gap: 14px; margin-top: 10px; align-items: center; }
.uic-link { all: unset; cursor: pointer; font-size: 11.5px; color: var(--wg-fg-3, #9a968c); }
.uic-link:hover { color: var(--wg-fg, #ece8df); text-decoration: underline; }
.uic-err { font-size: 12px; color: var(--danger, #f87171); }
.uic-done { display: flex; align-items: center; gap: 8px; margin: 6px 0 10px; padding: 9px 12px; border-radius: 12px; font-size: 12.5px;
  color: var(--wg-fg-2, #d6d2c8); border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.03); }
.uic-done svg { width: 14px; height: 14px; color: var(--wg-gold, #d9b45a); }
.uic-done b { color: var(--wg-gold-hi, #ecd28a); font-weight: 600; }
`;

const askIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>`;

@customElement("ib-user-input-card")
export class UserInputCard extends LitElement {
  @property({ attribute: false }) record: UserInputRecord | null = null;
  @state() private picked: string[] = [];
  @state() private other = "";
  @state() private busy = false;
  @state() private error: string | null = null;
  private seededFor: string | null = null;

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = () => {
    const s = getUserInputState();
    if (this.busy !== s.busy) this.busy = s.busy;
    this.error = s.error;
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(USER_INPUT_EVENT, this.onState);
  }

  disconnectedCallback(): void {
    window.removeEventListener(USER_INPUT_EVENT, this.onState);
    super.disconnectedCallback();
  }

  protected willUpdate(): void {
    const rec = this.record;
    if (rec && this.seededFor !== rec.id) {
      this.seededFor = rec.id;
      const d = defaultAnswer(rec.question);
      this.picked = Array.isArray(d) ? d : d && rec.question?.type !== "text" ? [d] : [];
      this.other = rec.question?.type === "text" && typeof d === "string" ? d : "";
    }
  }

  private async send(answer: string | string[]) {
    const rec = this.record;
    if (!rec || this.busy) return;
    const ok = await answerUserInput(rec.id, answer);
    if (ok) {
      const shown = Array.isArray(answer) ? answer.map((v) => this.labelOf(v)).join(", ") : this.labelOf(answer);
      this.dispatchEvent(new CustomEvent("ib-user-input-answered", { detail: { id: rec.id, title: rec.title, answer: shown }, bubbles: true, composed: true }));
    }
  }

  private labelOf(v: string): string {
    const o = this.record?.question?.options?.find((x) => x.value === v);
    return o?.label || v;
  }

  private toggle(v: string) {
    this.picked = this.picked.includes(v) ? this.picked.filter((x) => x !== v) : [...this.picked, v];
  }

  render() {
    const rec = this.record;
    if (!rec || rec.kind !== "question") return nothing;
    const q = rec.question ?? { type: "text" as const };
    const opts = q.options ?? [];
    const from = rec.requester.label || rec.requester.agentId || "";
    const onKey = (e: KeyboardEvent, submit: () => void) => {
      if (e.key === "Enter" && !e.shiftKey && !(q.multiline && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault();
        submit();
      }
    };
    const sendText = () => {
      const v = this.other.trim();
      if (!v) return;
      if (q.type === "multi") void this.send([...this.picked, v]);
      else void this.send(v);
    };
    const textBox = (placeholder: string) =>
      html`<div class="uic-row">
        ${q.multiline
          ? html`<textarea class="uic-input" .value=${this.other} placeholder=${placeholder} ?disabled=${this.busy}
              @input=${(e: Event) => (this.other = (e.target as HTMLTextAreaElement).value)}
              @keydown=${(e: KeyboardEvent) => onKey(e, sendText)}></textarea>`
          : html`<input class="uic-input" .value=${this.other} placeholder=${placeholder} ?disabled=${this.busy}
              @input=${(e: Event) => (this.other = (e.target as HTMLInputElement).value)}
              @keydown=${(e: KeyboardEvent) => onKey(e, sendText)} />`}
        ${q.type !== "multi" || !opts.length
          ? html`<button class="uic-send" ?disabled=${this.busy || !this.other.trim()} @click=${sendText}>${icons.send} Send</button>`
          : nothing}
      </div>`;

    let body: unknown;
    if (q.type === "single" || q.type === "confirm") {
      body = html`<div class="uic-opts" role="group" aria-label=${rec.title}>
          ${opts.map(
            (o) => html`<button class="uic-opt ${q.type === "confirm" && o.value === "yes" ? "uic-opt--yes" : ""}" ?disabled=${this.busy}
              data-uic-value=${o.value} @click=${() => void this.send(o.value)}>
              <span>${o.label || o.value}</span>${o.description ? html`<small>${o.description}</small>` : nothing}
            </button>`,
          )}
        </div>
        ${q.allowOther ? textBox(q.placeholder || "Something else…") : nothing}`;
    } else if (q.type === "multi") {
      const all = this.other.trim() ? [...this.picked, this.other.trim()] : this.picked;
      body = html`<div class="uic-opts" role="group" aria-label=${rec.title}>
          ${opts.map(
            (o) => html`<button class="uic-opt" ?data-on=${this.picked.includes(o.value)} aria-pressed=${this.picked.includes(o.value)}
              ?disabled=${this.busy} data-uic-value=${o.value} @click=${() => this.toggle(o.value)}>
              <span>${o.label || o.value}</span>${o.description ? html`<small>${o.description}</small>` : nothing}
            </button>`,
          )}
        </div>
        ${q.allowOther ? textBox(q.placeholder || "Add another…") : nothing}
        <div class="uic-row"><button class="uic-send" ?disabled=${this.busy || all.length === 0} @click=${() => void this.send(all)}>
          ${icons.send} Send ${all.length ? `(${all.length})` : ""}</button></div>`;
    } else {
      body = textBox(q.placeholder || "Type your answer…");
    }

    return html`<div class="uic" role="group" aria-label="Question from your agent" data-uic-id=${rec.id}>
      <div class="uic-head">
        <span class="uic-ico">${askIcon}</span>
        <div>
          <div class="uic-kicker">Question for you</div>
          <div class="uic-title">${rec.title}</div>
        </div>
        ${from ? html`<span class="uic-from">from ${from}</span>` : nothing}
      </div>
      ${rec.prompt && rec.prompt !== rec.title ? html`<p class="uic-prompt">${rec.prompt}</p>` : nothing}
      ${body}
      <div class="uic-foot">
        ${this.error ? html`<span class="uic-err">${this.error}</span>` : nothing}
        <button class="uic-link" @click=${() => focusUserInput(rec.id)}>Open in a dialog</button>
        <button class="uic-link" ?disabled=${this.busy} @click=${() => void cancelUserInput(rec.id)}>Skip</button>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-user-input-card": UserInputCard;
  }
}
