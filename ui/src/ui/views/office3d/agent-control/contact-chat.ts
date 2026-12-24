/**
 * <office-contact-chat> — the office modal's Chat tab: a full one-to-one chat
 * with the agent on its ONE stable contact session (`agent:<id>:contact`) —
 * the same session the sidebar agent contact (chat/agent-contacts.ts) opens,
 * so the sidebar, the Chat page, the 3D world and the office share one
 * conversation (voice notes from the proximity-voice branch included).
 *
 * Drawn by <ib-chat-thread> — the Chat page's own turn renderers (user
 * bubble, brand avatar + name, markdown + code blocks, tool-call cards,
 * "Thinking…", streaming caret) and the Chat page stylesheet. History is
 * loaded in full (and cached per agent, so reopening is instant), new turns
 * from ANY surface stream in live, attachments use the Chat page's
 * chat.send payload (toApiAttachments), and errors show inline with Retry.
 * Reconnect-safe: the event subscription follows the client, and a light
 * history poll heals any turn missed while the socket was down.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { icons } from "../../../icons";
import "../../../chat/chat-thread";
import { extractText } from "../../../chat/message-extract";
import { agentContactSessionKey } from "../../../chat/agent-contacts-store";
import { toApiAttachments } from "../../../controllers/chat";
import { HistoryCache, IDLE_STREAM, applyChatEvent, pendingResolved, type ContactStream } from "./contact-chat-model";

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (fn: (evt: { event: string; payload?: unknown }) => void) => () => void;
} | null;

interface Attachment {
  dataUrl: string;
  mimeType: string;
  fileName: string;
  size: number;
}

const cache = new HistoryCache<unknown>();
const HISTORY_LIMIT = 200;
const MAX_FILE = 10_000_000;

function textOf(m: unknown): string {
  return extractText(m) ?? "";
}

export function contactKeyFor(agentId: string): string | null {
  try {
    return agentContactSessionKey(agentId);
  } catch {
    return null;
  }
}

@customElement("office-contact-chat")
export class OfficeContactChat extends LitElement {
  @property({ attribute: false }) client: Client = null;
  @property() agentId = "";
  @property() agentName = "Agent";

  @state() private raw: unknown[] = [];
  @state() private loading = false;
  @state() private loadError: string | null = null;
  @state() private live: ContactStream = IDLE_STREAM;
  @state() private sendError: string | null = null;
  @state() private pending: string | null = null;
  @state() private draft = "";
  @state() private atts: Attachment[] = [];

  @query("input[type=file]") private fileInput?: HTMLInputElement;
  private unsub: (() => void) | null = null;
  private subscribedTo: Client = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private loadSeq = 0;
  private lastFailedSend: { text: string; atts: Attachment[] } | null = null;

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      --g-primary: var(--gold, #d4af37);
    }
    ib-chat-thread {
      flex: 1 1 auto;
      min-height: 0;
    }
    .above {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 0 12px 8px;
    }
    .above:empty {
      display: none;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      max-width: 220px;
      padding: 4px 6px 4px 10px;
      border-radius: 999px;
      font-size: 11.5px;
      border: 1px solid color-mix(in srgb, var(--g-primary) 34%, transparent);
      background: color-mix(in srgb, var(--g-primary) 9%, transparent);
      color: #ece6d6;
    }
    .chip span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chip button,
    .attach,
    .err button {
      all: unset;
      cursor: pointer;
      display: inline-grid;
      place-items: center;
      border-radius: 8px;
    }
    .chip button {
      width: 18px;
      height: 18px;
      opacity: 0.7;
    }
    .chip button:hover {
      opacity: 1;
    }
    .chip svg,
    .attach svg {
      width: 15px;
      height: 15px;
    }
    .attach {
      width: 34px;
      height: 34px;
      color: rgba(236, 230, 214, 0.7);
    }
    .attach:hover,
    .attach:focus-visible {
      color: var(--g-primary);
      background: color-mix(in srgb, var(--g-primary) 12%, transparent);
    }
    @media (pointer: coarse) {
      .attach {
        width: 44px;
        height: 44px;
      }
    }
    .err {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      color: #ffb3b3;
      background: rgba(255, 90, 90, 0.1);
      border: 1px solid rgba(255, 90, 90, 0.35);
    }
    .err span {
      flex: 1;
    }
    .err button {
      gap: 6px;
      padding: 5px 10px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #ece6d6;
      font-size: 12px;
    }
    .err button svg {
      width: 14px;
      height: 14px;
    }
    .empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 48px 18px 20px;
      text-align: center;
      color: rgba(236, 230, 214, 0.62);
      font-size: 13px;
    }
    .empty strong {
      color: #ece6d6;
      font-size: 15px;
    }
  `;

  private get sessionKey(): string | null {
    return contactKeyFor(this.agentId);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.poll = setInterval(() => {
      if (!document.hidden && !this.live.busy) void this.load(true);
    }, 15_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsub = null;
    this.subscribedTo = null;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }

  override willUpdate(changed: PropertyValues): void {
    if (changed.has("agentId")) {
      const key = this.sessionKey;
      this.raw = (key && cache.get(key)) || [];
      this.live = IDLE_STREAM;
      this.pending = null;
      this.sendError = null;
      this.loadError = null;
      this.atts = [];
      this.draft = "";
    }
  }

  override updated(changed: PropertyValues): void {
    if (changed.has("client") && this.client !== this.subscribedTo) this.resubscribe();
    if (changed.has("agentId") || changed.has("client")) void this.load(this.raw.length > 0);
  }

  private resubscribe(): void {
    this.unsub?.();
    this.unsub = null;
    this.subscribedTo = this.client;
    if (!this.client?.subscribe) return;
    this.unsub = this.client.subscribe((evt) => {
      if (evt.event !== "chat") return;
      const key = this.sessionKey;
      if (!key) return;
      const { next, reload } = applyChatEvent(this.live, evt.payload as never, key, extractText);
      this.live = next;
      if (reload) void this.load(true);
    });
  }

  private async load(quiet = false): Promise<void> {
    const key = this.sessionKey;
    if (!key || !this.client) return;
    const seq = ++this.loadSeq;
    if (!quiet) this.loading = true;
    try {
      const res = await this.client.request<{ messages?: unknown[] }>("chat.history", { sessionKey: key, limit: HISTORY_LIMIT });
      if (seq !== this.loadSeq || key !== this.sessionKey) return;
      const rows = Array.isArray(res?.messages) ? res.messages : [];
      this.raw = rows;
      cache.set(key, rows);
      this.loadError = null;
      if (pendingResolved(this.pending, rows, textOf)) this.pending = null;
    } catch (err) {
      if (seq !== this.loadSeq) return;
      // Keep whatever history we already show; say what failed with Retry.
      this.loadError = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.loadSeq) this.loading = false;
    }
  }

  private async send(text: string, atts: Attachment[] = this.atts): Promise<void> {
    const key = this.sessionKey;
    const msg = text.trim();
    if (!key || !this.client || (!msg && !atts.length)) return;
    this.sendError = null;
    this.pending = msg || (atts.length ? `[${atts.length} attachment${atts.length > 1 ? "s" : ""}]` : null);
    this.draft = "";
    this.atts = [];
    this.live = { stream: null, busy: true, error: null };
    try {
      await this.client.request("chat.send", {
        sessionKey: key,
        message: msg,
        idempotencyKey: `office-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        ...(atts.length ? { attachments: toApiAttachments(atts as never) } : {}),
      });
      this.lastFailedSend = null;
    } catch (err) {
      this.live = IDLE_STREAM;
      this.pending = null;
      this.draft = msg;
      this.atts = atts;
      this.lastFailedSend = { text: msg, atts };
      this.sendError = err instanceof Error ? err.message : String(err);
    }
  }

  private pickFiles(): void {
    this.fileInput?.click();
  }

  private async onFiles(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    const next: Attachment[] = [];
    for (const f of files) {
      if (f.size > MAX_FILE) {
        this.sendError = `${f.name} is larger than 10 MB`;
        continue;
      }
      const dataUrl = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(f);
      }).catch(() => "");
      if (dataUrl) next.push({ dataUrl, mimeType: f.type || "application/octet-stream", fileName: f.name, size: f.size });
    }
    this.atts = [...this.atts, ...next].slice(0, 8);
  }

  override render() {
    const key = this.sessionKey;
    if (!key) return html`<div class="empty"><strong>No chat line</strong>This occupant has no agent contact to chat with.</div>`;
    const err = this.sendError ?? this.live.error;
    return html`
      <ib-chat-thread
        data-testid="office-contact-chat"
        data-session=${key}
        .messages=${this.raw}
        .agentName=${this.agentName}
        .placeholder=${`Message ${this.agentName}…`}
        .draft=${this.draft}
        .pendingText=${this.pending}
        .streamText=${this.live.stream}
        .thinking=${this.live.busy && !this.live.stream}
        .loading=${this.loading && this.raw.length === 0}
        .disabled=${!this.client}
        .tools=${html`<button class="attach" type="button" title="Attach files" aria-label="Attach files" data-testid="office-chat-attach" @click=${() => this.pickFiles()}>${icons.paperclip}</button>`}
        .empty=${html`<div class="empty"><strong>Start a conversation with ${this.agentName}</strong>This is the same chat as ${this.agentName} in your sidebar Agents — history, voice notes and replies stay in one place.</div>`}
        @draft-change=${(e: CustomEvent<{ value: string }>) => (this.draft = e.detail.value)}
        @thread-send=${(e: CustomEvent<{ text: string }>) => void this.send(e.detail.text)}
      >
        <div slot="above-composer" class="above">${this.atts.length
          ? html`<div class="chips">${this.atts.map(
              (a, i) => html`<span class="chip" title=${a.fileName}>${icons.paperclip}<span>${a.fileName}</span><button type="button" aria-label=${`Remove ${a.fileName}`} @click=${() => (this.atts = this.atts.filter((_, j) => j !== i))}>${icons.x}</button></span>`,
            )}</div>`
          : nothing}${err
          ? html`<div class="err" role="alert" data-testid="office-chat-error"><span>${err}</span><button type="button" @click=${() => {
              if (this.lastFailedSend) void this.send(this.lastFailedSend.text, this.lastFailedSend.atts);
              else {
                this.live = IDLE_STREAM;
                void this.load();
              }
            }}>${icons.refresh}Retry</button></div>`
          : this.loadError && this.raw.length
            ? html`<div class="err" role="status"><span>Reconnecting — showing saved history (${this.loadError})</span><button type="button" @click=${() => void this.load()}>${icons.refresh}Retry</button></div>`
            : this.loadError
              ? html`<div class="err" role="alert"><span>${this.loadError}</span><button type="button" @click=${() => void this.load()}>${icons.refresh}Retry</button></div>`
              : nothing}</div>
      </ib-chat-thread>
      <input type="file" multiple hidden @change=${(e: Event) => void this.onFiles(e)} />
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-contact-chat": OfficeContactChat;
  }
}
