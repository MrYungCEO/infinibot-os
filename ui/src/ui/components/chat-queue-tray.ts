/**
 * <ib-chat-queue-tray> — messages waiting for the current turn to finish.
 *
 * Sits above the chat composer. Shows a "N queued" badge and one row per
 * queued message with: drag handle (reorder), click-to-edit text, Steer
 * (inject into the running turn), Send now (interrupt + run next) and Remove.
 * Paused (after a stop) shows Resume. Pure view: it emits events, the chat
 * view calls the gateway (controllers/chat-queue.ts).
 *
 * Events (bubbling, composed):
 *   queue-remove   {id}
 *   queue-edit     {id, message}
 *   queue-reorder  {ids}
 *   queue-send-now {id, mode: "interrupt" | "steer"}
 *   queue-resume   {}
 *   queue-clear    {}
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../icons";
import type { GatewayQueueItem } from "../controllers/chat-queue";
import { moveId } from "../controllers/chat-queue";

@customElement("ib-chat-queue-tray")
export class ChatQueueTray extends LitElement {
  @property({ attribute: false }) items: GatewayQueueItem[] = [];
  @property({ type: Boolean }) paused = false;
  /** The agent is mid-turn (Steer only makes sense then). */
  @property({ type: Boolean }) busy = false;
  @state() private editingId: string | null = null;
  @state() private editText = "";
  @state() private dragId: string | null = null;
  @state() private overIndex: number | null = null;
  @state() private collapsed = false;

  private emit(name: string, detail: Record<string, unknown> = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private startEdit(item: GatewayQueueItem) {
    if (item.pending) return;
    this.editingId = item.id;
    this.editText = item.message;
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLTextAreaElement>(".q-edit");
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    });
  }

  private commitEdit() {
    const id = this.editingId;
    const text = this.editText.trim();
    this.editingId = null;
    if (!id) return;
    const item = this.items.find((i) => i.id === id);
    if (!item || !text || text === item.message) return;
    this.emit("queue-edit", { id, message: text });
  }

  private onEditKey(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this.commitEdit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.editingId = null;
    }
  }

  private onDragStart(e: DragEvent, id: string) {
    this.dragId = id;
    e.dataTransfer?.setData("text/plain", id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  private onDragOver(e: DragEvent, index: number) {
    if (!this.dragId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    this.overIndex = index;
  }

  private onDrop(e: DragEvent, index: number) {
    e.preventDefault();
    const id = this.dragId;
    this.dragId = null;
    this.overIndex = null;
    if (!id) return;
    const ids = this.items.filter((i) => !i.pending).map((i) => i.id);
    const next = moveId(ids, id, index);
    if (next.join("|") !== ids.join("|")) this.emit("queue-reorder", { ids: next });
  }

  private move(id: string, delta: number) {
    const ids = this.items.filter((i) => !i.pending).map((i) => i.id);
    const from = ids.indexOf(id);
    if (from < 0) return;
    const next = moveId(ids, id, from + delta);
    if (next.join("|") !== ids.join("|")) this.emit("queue-reorder", { ids: next });
  }

  private modeLabel(item: GatewayQueueItem) {
    if (item.mode === "steer") return "steer next";
    if (item.mode === "interrupt") return "next";
    return null;
  }

  render() {
    const n = this.items.length;
    if (!n) return nothing;
    return html`
      <section class="tray" role="region" aria-label="Queued messages" data-chat-queue>
        <header class="head">
          <span class="badge" data-queue-badge>${icons.inbox}<span>${n} queued</span></span>
          <span class="hint">
            ${this.paused
              ? html`<span class="paused">Paused after stop</span>`
              : this.busy
                ? "Runs in order after the current turn"
                : "Starting…"}
          </span>
          <span class="spacer"></span>
          ${this.paused
            ? html`<button class="act act--gold" title="Resume the queue" @click=${() => this.emit("queue-resume")}>
                ${icons.play}<span>Resume</span>
              </button>`
            : nothing}
          ${n > 1
            ? html`<button class="act" title="Remove all queued messages" @click=${() => this.emit("queue-clear")}>
                ${icons.trash}<span>Clear</span>
              </button>`
            : nothing}
          <button
            class="icon"
            title=${this.collapsed ? "Show queue" : "Hide queue"}
            aria-label=${this.collapsed ? "Show queue" : "Hide queue"}
            @click=${() => (this.collapsed = !this.collapsed)}
          >
            ${this.collapsed ? icons.chevronUp : icons.chevronDown}
          </button>
        </header>
        ${this.collapsed
          ? nothing
          : html`<ol class="list">
              ${this.items.map((item, index) => this.renderItem(item, index))}
            </ol>`}
      </section>
    `;
  }

  private renderItem(item: GatewayQueueItem, index: number) {
    const editing = this.editingId === item.id;
    const mode = this.modeLabel(item);
    const atts = item.attachmentCount ?? 0;
    return html`
      <li
        class="row ${item.pending ? "row--pending" : ""} ${this.overIndex === index ? "row--over" : ""} ${this.dragId === item.id ? "row--drag" : ""}"
        data-queue-item=${item.id}
        draggable=${item.pending || editing ? "false" : "true"}
        @dragstart=${(e: DragEvent) => this.onDragStart(e, item.id)}
        @dragend=${() => {
          this.dragId = null;
          this.overIndex = null;
        }}
        @dragover=${(e: DragEvent) => this.onDragOver(e, index)}
        @drop=${(e: DragEvent) => this.onDrop(e, index)}
      >
        <span class="grip" title="Drag to reorder" aria-hidden="true">${icons.move}</span>
        <span class="num">${index + 1}</span>
        ${editing
          ? html`<textarea
              class="q-edit"
              rows="2"
              .value=${this.editText}
              @input=${(e: Event) => (this.editText = (e.target as HTMLTextAreaElement).value)}
              @keydown=${(e: KeyboardEvent) => this.onEditKey(e)}
              @blur=${() => this.commitEdit()}
            ></textarea>`
          : html`<button
              class="text"
              title=${item.pending ? "Queuing…" : "Click to edit"}
              @click=${() => this.startEdit(item)}
            >
              <span class="msg">${item.message || "(attachment)"}</span>
              ${atts ? html`<span class="meta">${icons.paperclip}${atts}</span>` : nothing}
              ${item.backend ? html`<span class="meta">${item.backend}</span>` : nothing}
              ${mode ? html`<span class="meta meta--mode">${mode}</span>` : nothing}
              ${item.source && item.source !== "webchat" ? html`<span class="meta">${item.source}</span>` : nothing}
              ${item.pending ? html`<span class="meta">queuing…</span>` : nothing}
            </button>`}
        <span class="actions">
          ${editing
            ? html`<button class="icon" title="Save" aria-label="Save" @mousedown=${(e: Event) => e.preventDefault()} @click=${() => this.commitEdit()}>${icons.check}</button>`
            : html`
                <button class="icon" title="Edit" aria-label="Edit queued message" ?disabled=${item.pending} @click=${() => this.startEdit(item)}>${icons.penLine}</button>
                <button class="icon icon--updown" title="Move up" aria-label="Move up" ?disabled=${item.pending || index === 0} @click=${() => this.move(item.id, -1)}>${icons.chevronUp}</button>
                ${this.busy && !item.backend
                  ? html`<button
                      class="icon"
                      title="Steer — add to the running turn at its next step"
                      aria-label="Steer into the running turn"
                      ?disabled=${item.pending}
                      @click=${() => this.emit("queue-send-now", { id: item.id, mode: "steer" })}
                    >${icons.zap}</button>`
                  : nothing}
                <button
                  class="icon icon--gold"
                  title=${this.busy ? "Send now — stop the current turn and run this next" : "Send now"}
                  aria-label="Send now"
                  ?disabled=${item.pending}
                  @click=${() => this.emit("queue-send-now", { id: item.id, mode: "interrupt" })}
                >${icons.send}</button>
                <button class="icon icon--danger" title="Remove" aria-label="Remove queued message" ?disabled=${item.pending} @click=${() => this.emit("queue-remove", { id: item.id })}>${icons.x}</button>
              `}
        </span>
      </li>
    `;
  }

  static styles = css`
    :host {
      display: block;
      --q-gold: var(--g-primary, #d4af37);
      --q-surface: var(--g-surface, rgba(18, 16, 12, 0.72));
      --q-border: var(--g-border, rgba(212, 175, 55, 0.22));
      --q-text: var(--text, #f4efe2);
      --q-muted: var(--muted, rgba(244, 239, 226, 0.6));
    }
    .tray {
      margin: 0 0 8px;
      border: 1px solid var(--q-border);
      border-radius: var(--g-radius, 14px);
      background: linear-gradient(180deg, rgba(212, 175, 55, 0.07), rgba(212, 175, 55, 0.02)), var(--q-surface);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
      overflow: hidden;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px 8px 12px;
      font-size: 12px;
      color: var(--q-muted);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px 3px 8px;
      border-radius: 999px;
      border: 1px solid rgba(212, 175, 55, 0.45);
      background: rgba(212, 175, 55, 0.14);
      color: var(--q-gold);
      font-weight: 600;
      letter-spacing: 0.01em;
      white-space: nowrap;
    }
    .badge svg { width: 13px; height: 13px; }
    .hint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .paused { color: #f0b46a; }
    .spacer { flex: 1; }
    .list { list-style: none; margin: 0; padding: 0 6px 6px; display: grid; gap: 4px; max-height: 220px; overflow: auto; }
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 6px 6px 4px;
      border-radius: 10px;
      border: 1px solid transparent;
      background: rgba(255, 255, 255, 0.025);
      transition: background 0.15s, border-color 0.15s, opacity 0.15s;
    }
    .row:hover { background: rgba(255, 255, 255, 0.05); border-color: rgba(212, 175, 55, 0.18); }
    .row--pending { opacity: 0.6; }
    .row--drag { opacity: 0.4; }
    .row--over { border-color: var(--q-gold); }
    .grip { display: inline-flex; color: var(--q-muted); cursor: grab; padding: 2px; }
    .grip svg { width: 14px; height: 14px; }
    .num {
      flex: none;
      width: 18px;
      height: 18px;
      border-radius: 6px;
      display: inline-grid;
      place-items: center;
      font-size: 11px;
      font-weight: 600;
      color: var(--q-gold);
      background: rgba(212, 175, 55, 0.12);
    }
    .text {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 2px 4px;
      border: 0;
      background: none;
      color: var(--q-text);
      font: inherit;
      font-size: 13px;
      text-align: left;
      cursor: text;
    }
    .msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .meta {
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 11px;
      color: var(--q-muted);
      padding: 1px 6px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .meta svg { width: 11px; height: 11px; }
    .meta--mode { color: var(--q-gold); border-color: rgba(212, 175, 55, 0.35); }
    .q-edit {
      flex: 1;
      min-width: 0;
      resize: vertical;
      font: inherit;
      font-size: 13px;
      color: var(--q-text);
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid var(--q-gold);
      border-radius: 8px;
      padding: 6px 8px;
      outline: none;
    }
    .actions { display: inline-flex; gap: 2px; flex: none; }
    .icon, .act {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border: 1px solid transparent;
      background: none;
      color: var(--q-muted);
      border-radius: 8px;
      cursor: pointer;
      font: inherit;
      font-size: 12px;
      transition: color 0.15s, background 0.15s, border-color 0.15s;
    }
    .icon { width: 28px; height: 28px; padding: 0; }
    .act { height: 26px; padding: 0 9px; border-color: rgba(255, 255, 255, 0.1); }
    .icon svg, .act svg { width: 14px; height: 14px; }
    .icon:hover:not([disabled]), .act:hover { color: var(--q-text); background: rgba(255, 255, 255, 0.06); }
    .icon--gold:not([disabled]) { color: var(--q-gold); }
    .icon--gold:hover:not([disabled]) { background: rgba(212, 175, 55, 0.14); border-color: rgba(212, 175, 55, 0.35); }
    .icon--danger:hover:not([disabled]) { color: #ff8a80; background: rgba(255, 82, 82, 0.1); }
    .act--gold { color: var(--q-gold); border-color: rgba(212, 175, 55, 0.4); }
    .icon[disabled] { opacity: 0.35; cursor: default; }
    @media (max-width: 560px) {
      .hint { display: none; }
      .icon--updown { display: none; }
      .num { display: none; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-chat-queue-tray": ChatQueueTray;
  }
}
