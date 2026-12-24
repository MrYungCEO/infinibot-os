/**
 * <chat-completion-queue> — non-blocking "finished runs" surface in the chat.
 *
 *   • badge (above the composer, right) with the unread count — renders
 *     nothing while the queue is empty
 *   • panel the owner opens from the badge: newest first, capped list with
 *     "Show N more", per-item dismiss, Mark all read, Clear
 *   • a modal ONLY when the owner clicks an item: title, status, one findings
 *     line, runtime; Dismiss / Close / Details (opens the sub-agent detail
 *     modal for that run). Escape and the backdrop close it.
 *
 * Nothing here auto-opens, takes focus or blocks typing. The queue persists in
 * localStorage (chat/completion-queue.ts).
 */

import { LitElement, css, html, nothing, render, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";

import { COMPLETION_QUEUE_VISIBLE, completionQueue, type CompletionItem } from "../chat/completion-queue";
import { verdictTone } from "./completion-verdict";
import "./modals/modal-styles.css";

const STATUS_LABEL: Record<CompletionItem["status"], string> = {
  verified: "Verified",
  unverified: "Unverified",
  failed: "Failed",
  "timed out": "Timed out",
};

const TONE_COLOR: Record<string, string> = {
  ok: "#34d399",
  warn: "#fbbf24",
  bad: "#f87171",
  muted: "rgba(245,245,244,0.55)",
};

function toneFor(status: CompletionItem["status"]): string {
  return TONE_COLOR[verdictTone(status === "timed out" ? "failed" : status)] ?? TONE_COLOR.muted;
}

function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

// ── Item modal (opened only from a click) ─────────────────────────────────

let modalHost: HTMLDivElement | null = null;
let modalOnKey: ((e: KeyboardEvent) => void) | null = null;
let modalReturnFocus: HTMLElement | null = null;

export function closeCompletionItemModal(): void {
  if (modalOnKey) document.removeEventListener("keydown", modalOnKey, true);
  modalOnKey = null;
  if (modalHost) {
    render(nothing, modalHost);
    modalHost.remove();
  }
  modalHost = null;
  const back = modalReturnFocus;
  modalReturnFocus = null;
  if (back?.isConnected) back.focus({ preventScroll: true });
}

export function isCompletionItemModalOpen(): boolean {
  return modalHost !== null;
}

function renderItemModal(item: CompletionItem): TemplateResult {
  const color = toneFor(item.status);
  const q = completionQueue();
  return html`
    <div
      class="um-overlay ccq-overlay"
      data-completion-modal
      @click=${(e: Event) => {
        if (e.target === e.currentTarget) closeCompletionItemModal();
      }}
    >
      <div class="um-modal ccq-modal" role="dialog" aria-modal="true" aria-labelledby="ccq-modal-title">
        <div class="um-glow" aria-hidden="true"></div>
        <div class="um-header">
          <div class="um-header-main">
            <div class="um-eyebrow"><span class="um-eyebrow-dot"></span>Run finished</div>
            <h2 class="um-title ccq-title" id="ccq-modal-title">${item.title}</h2>
          </div>
          <button class="um-close" aria-label="Close" @click=${() => closeCompletionItemModal()}>×</button>
        </div>
        <div class="um-body">
          <div class="um-meta">
            <div class="um-meta-field">
              <span class="um-meta-label">Status</span>
              <span class="um-badge" style="color:${color};align-self:flex-start">
                <span class="um-badge-dot"></span>${STATUS_LABEL[item.status]}
              </span>
            </div>
            <div class="um-meta-field">
              <span class="um-meta-label">Runtime</span>
              <span class="um-meta-value">${item.runtime ?? "—"}</span>
            </div>
          </div>
          ${item.findings
            ? html`<div class="um-section">
                <div class="um-section-title">Findings</div>
                <p class="ccq-findings">${item.findings}</p>
              </div>`
            : nothing}
        </div>
        <div class="um-footer">
          <button
            class="um-btn um-btn--ghost"
            @click=${() => {
              q.dismiss(item.id);
              closeCompletionItemModal();
            }}
          >Dismiss</button>
          <span class="um-footer-spacer"></span>
          ${item.runId
            ? html`<button
                class="um-btn um-btn--primary"
                data-completion-details
                @click=${() => {
                  const runId = item.runId;
                  closeCompletionItemModal();
                  window.dispatchEvent(new CustomEvent("infinibot:subagent-open-detail", { detail: { runId } }));
                }}
              >Details</button>`
            : nothing}
        </div>
      </div>
    </div>
  `;
}

export function openCompletionItemModal(id: string): void {
  const q = completionQueue();
  const item = q.get(id);
  if (!item) return;
  closeCompletionItemModal();
  q.markRead(id);
  modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modalHost = document.createElement("div");
  modalHost.dataset.completionModalHost = "";
  document.body.appendChild(modalHost);
  render(renderItemModal(q.get(id) ?? item), modalHost);
  modalOnKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeCompletionItemModal();
    }
  };
  document.addEventListener("keydown", modalOnKey, true);
  (modalHost.querySelector(".um-close") as HTMLElement | null)?.focus({ preventScroll: true });
}

// ── Badge + panel ─────────────────────────────────────────────────────────

@customElement("chat-completion-queue")
export class ChatCompletionQueue extends LitElement {
  @state() private open = false;
  @state() private showAll = false;
  private unsub: (() => void) | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;

  static styles = css`
    :host {
      display: contents;
    }
    /* Phones (webchat): float over the bottom of the transcript, right side,
       icon + count only — never a row of its own that pushes the composer up.
       Positioned against the nearest positioned ancestor (.wc-dock). */
    :host([overlay]) .ccq {
      position: absolute;
      right: 12px;
      bottom: calc(100% + 10px);
      z-index: 3;
      padding: 0;
    }
    :host([overlay]) .badge-label {
      display: none;
    }
    :host([overlay]) .panel {
      right: 0;
      width: min(380px, calc(100vw - 36px));
    }
    :host([overlay]) .badge {
      min-height: 36px;
      padding: 0 10px;
    }
    .ccq {
      position: relative;
      display: flex;
      justify-content: flex-end;
      padding: 4px 12px 2px;
      pointer-events: none;
    }
    .ccq > * {
      pointer-events: auto;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-height: 32px;
      padding: 0 12px;
      border-radius: 999px;
      font: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      color: var(--g-primary, #fbbf24);
      background: color-mix(in srgb, var(--g-primary, #fbbf24) 10%, rgba(14, 14, 18, 0.9));
      border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 40%, transparent);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
      -webkit-backdrop-filter: blur(10px);
      backdrop-filter: blur(10px);
    }
    .badge:hover,
    .badge[aria-expanded="true"] {
      border-color: var(--g-primary, #fbbf24);
      box-shadow: 0 0 14px color-mix(in srgb, var(--g-primary, #fbbf24) 30%, transparent);
    }
    .badge:focus-visible,
    .row-main:focus-visible,
    .x:focus-visible,
    .link:focus-visible {
      outline: 2px solid var(--g-primary, #fbbf24);
      outline-offset: 2px;
    }
    .badge svg {
      width: 14px;
      height: 14px;
    }
    .count {
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      border-radius: 999px;
      display: inline-grid;
      place-items: center;
      font-size: 11px;
      font-weight: 700;
      color: #1a1208;
      background: linear-gradient(135deg, var(--g-primary, #ffd700), #f0a040);
    }
    .count.zero {
      color: rgba(245, 245, 244, 0.7);
      background: rgba(255, 255, 255, 0.1);
    }
    .panel {
      position: absolute;
      right: 12px;
      bottom: calc(100% + 4px);
      z-index: 40;
      width: min(380px, calc(100vw - 24px));
      max-height: min(420px, 60vh);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--g-fg, rgba(245, 245, 244, 0.95));
      background:
        linear-gradient(155deg, rgba(255, 215, 0, 0.05), rgba(255, 255, 255, 0.014) 50%, rgba(0, 0, 0, 0.45)),
        var(--g-bg, rgba(14, 14, 18, 0.96));
      border: 1px solid var(--g-border, rgba(255, 255, 255, 0.14));
      border-radius: 14px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 215, 0, 0.08) inset;
      -webkit-backdrop-filter: blur(14px);
      backdrop-filter: blur(14px);
    }
    .head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 14px 10px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    .head h3 {
      margin: 0;
      flex: 1;
      font-size: 10.5px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      font-family: ui-monospace, "JetBrains Mono", monospace;
      color: var(--g-primary, #fbbf24);
    }
    .link {
      background: none;
      border: none;
      padding: 4px 6px;
      border-radius: 6px;
      font: inherit;
      font-size: 11.5px;
      cursor: pointer;
      color: rgba(245, 245, 244, 0.6);
    }
    .link:hover {
      color: var(--g-primary, #fbbf24);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 6px;
      overflow-y: auto;
      scrollbar-width: thin;
    }
    li {
      display: flex;
      align-items: stretch;
      gap: 4px;
      border-radius: 10px;
    }
    li + li {
      margin-top: 4px;
    }
    li:hover {
      background: rgba(255, 255, 255, 0.04);
    }
    .row-main {
      flex: 1;
      min-width: 0;
      display: grid;
      grid-template-columns: 10px 1fr;
      gap: 3px 10px;
      padding: 9px 8px;
      text-align: left;
      font: inherit;
      color: inherit;
      background: none;
      border: none;
      border-radius: 10px;
      cursor: pointer;
    }
    .dot {
      width: 8px;
      height: 8px;
      margin-top: 5px;
      border-radius: 50%;
      background: currentColor;
      box-shadow: 0 0 8px currentColor;
    }
    .t {
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    li.unread .t::after {
      content: "";
      display: inline-block;
      width: 6px;
      height: 6px;
      margin-left: 7px;
      vertical-align: middle;
      border-radius: 50%;
      background: var(--g-primary, #fbbf24);
    }
    li.read .t {
      color: rgba(245, 245, 244, 0.7);
      font-weight: 500;
    }
    .f {
      grid-column: 2;
      font-size: 12px;
      color: rgba(245, 245, 244, 0.62);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .m {
      grid-column: 2;
      font-size: 10.5px;
      font-family: ui-monospace, monospace;
      color: rgba(245, 245, 244, 0.45);
    }
    .x {
      flex-shrink: 0;
      width: 32px;
      align-self: center;
      height: 32px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: none;
      color: rgba(245, 245, 244, 0.45);
      font-size: 16px;
      cursor: pointer;
    }
    .x:hover {
      color: #fca5a5;
      border-color: rgba(239, 68, 68, 0.35);
    }
    .more {
      display: block;
      margin: 2px auto 8px;
    }
    @media (pointer: coarse) {
      .badge {
        min-height: 44px;
      }
      .x {
        width: 44px;
        height: 44px;
      }
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsub = completionQueue().subscribe(() => this.requestUpdate());
    this.tick = setInterval(() => this.open && this.requestUpdate(), 30_000);
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsub = null;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey);
  }

  private onOutside = (e: PointerEvent) => {
    if (!this.open || isCompletionItemModalOpen()) return;
    if (!e.composedPath().includes(this)) this.open = false;
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.open && !isCompletionItemModalOpen()) this.open = false;
  };

  private renderRow(it: CompletionItem) {
    const color = toneFor(it.status);
    return html`<li class=${it.read ? "read" : "unread"} data-completion-item=${it.id}>
      <button class="row-main" @click=${() => openCompletionItemModal(it.id)} title="Open ${it.title}">
        <span class="dot" style="color:${color}" aria-hidden="true"></span>
        <span class="t">${it.title}</span>
        ${it.findings ? html`<span class="f">${it.findings}</span>` : nothing}
        <span class="m">${STATUS_LABEL[it.status]}${it.runtime ? ` · ${it.runtime}` : ""} · ${ago(it.endedAt)}</span>
      </button>
      <button class="x" aria-label="Dismiss ${it.title}" title="Dismiss" @click=${() => completionQueue().dismiss(it.id)}>×</button>
    </li>`;
  }

  render() {
    const q = completionQueue();
    const items = q.list();
    if (!items.length) return nothing;
    const unread = q.unreadCount;
    const shown = this.showAll ? items : items.slice(0, COMPLETION_QUEUE_VISIBLE);
    const hidden = items.length - shown.length;
    return html`<div class="ccq" data-completion-queue>
      <button
        class="badge"
        aria-haspopup="true"
        aria-expanded=${this.open ? "true" : "false"}
        aria-label="${unread} unread finished run${unread === 1 ? "" : "s"} — open the run queue"
        @click=${() => {
          this.open = !this.open;
          if (!this.open) this.showAll = false;
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
        <span class="badge-label">Finished runs</span>
        <span class="count ${unread ? "" : "zero"}">${unread || items.length}</span>
      </button>
      ${this.open
        ? html`<div class="panel" role="region" aria-label="Finished runs">
            <div class="head">
              <h3>Finished runs · ${items.length}</h3>
              ${unread ? html`<button class="link" @click=${() => q.markAllRead()}>Mark all read</button>` : nothing}
              <button class="link" @click=${() => q.clear()}>Clear</button>
            </div>
            <ul>
              ${shown.map((it) => this.renderRow(it))}
            </ul>
            ${hidden > 0
              ? html`<button class="link more" @click=${() => (this.showAll = true)}>Show ${hidden} more</button>`
              : nothing}
          </div>`
        : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-completion-queue": ChatCompletionQueue;
  }
}

// Modal-only extras on top of the shared um-* modal language.
const MODAL_CSS_ID = "ccq-modal-css";
if (typeof document !== "undefined" && !document.getElementById(MODAL_CSS_ID)) {
  const st = document.createElement("style");
  st.id = MODAL_CSS_ID;
  st.textContent = `
    .um-overlay.ccq-overlay .ccq-modal { width: clamp(300px, 92vw, 520px); }
    .um-overlay.ccq-overlay .ccq-title { white-space: normal; overflow-wrap: anywhere; font-size: 20px; }
    .um-overlay.ccq-overlay .ccq-findings { margin: 0; font-size: 14px; line-height: 1.5; color: rgba(245,245,244,0.86); overflow-wrap: anywhere; }
    .um-overlay.ccq-overlay .um-footer { padding: 14px 26px 20px; display: flex; gap: 10px; align-items: center; }
    @media (max-width: 480px) {
      .um-overlay.ccq-overlay { padding: 12px; }
      .um-overlay.ccq-overlay .um-header { padding: 18px 18px 12px; }
      .um-overlay.ccq-overlay .um-body { padding: 14px 18px 4px; }
      .um-overlay.ccq-overlay .um-footer { padding: 12px 18px 16px; }
    }
    @media (pointer: coarse) {
      .um-overlay.ccq-overlay .um-btn { min-height: 44px; }
      .um-overlay.ccq-overlay .um-close { width: 44px; height: 44px; }
    }
  `;
  document.head.appendChild(st);
}
