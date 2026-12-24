/**
 * <ib-chat-thread> — a compact chat (thread + composer) drawn exactly like the
 * Chat page (<webchat-view>): the same turn renderers (chat/wc-turns.ts — user
 * bubble, brand avatar + name + Agent badge, markdown + code blocks with copy,
 * rich previews, "Thinking…" dots, streaming caret), the same tool-call cards
 * (`details.wc-tool`), the same composer markup (`.wc-composer` / `.wc-input` /
 * `.wc-send`) and the same stylesheet (views/webchat-styles.ts).
 *
 * Used by the project workspace's agent chat (views/workspace.ts). Feed it raw
 * `chat.history` messages; it builds turns the way the Chat page does
 * (chat/wc-history.ts helpers).
 */
import { LitElement, css, html, nothing, unsafeCSS, type PropertyValues, type TemplateResult } from "lit";
import { LIVE_ACTIVITY_CSS, editDiff, toolTarget } from "./live-activity";
import { customElement, property, query, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";

import "../components/chat-attachment-chip";
import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import type { ChatAttachment } from "../ui-types";
import {
  CHAT_ATTACHMENT_ACCEPT,
  isSupportedChatFile,
  normalizedFileMime,
  prepareChatAttachment,
  type AttachmentPreparationProgress,
} from "./attachments";
import { webchatStyles } from "../views/webchat-styles";
import { cleanUserText } from "./chat-sessions";
import { extractText } from "./message-extract";
import { handleRichLinkClick } from "./rich-overlay";
import { handleSnippetCopy } from "./snippet-copy";
import { StickToBottom } from "./stick-to-bottom";
import { renderToolStack, stackBlocks } from "./tool-stack";
import { contentArray, formatArgs, isToolCallItem, isToolResultMsg, toolResultText } from "./wc-history";
import { renderWcAgentHead, renderWcMarkdownBlock, renderWcStatusRow, renderWcUserBubble, wcCaret } from "./wc-turns";

export interface ThreadTool {
  id: string;
  name: string;
  args?: unknown;
  result?: string;
  pending?: boolean;
  isError?: boolean;
}

export type ThreadBlock = { kind: "text"; text: string } | { kind: "tool"; tool: ThreadTool };

export type ThreadTurn =
  | { role: "user"; id: string; text: string; images?: string[] }
  | { role: "assistant"; id: string; blocks: ThreadBlock[]; model?: string };

/** Image blocks of a user message as <img> sources (same shapes the Chat page reads). */
export function userImageSources(m: Record<string, unknown>): string[] {
  return contentArray(m)
    .filter((c) => c.type === "image")
    .map((c) => {
      const src = c.source as Record<string, unknown> | undefined;
      const data = typeof src?.data === "string" ? src.data : typeof c.data === "string" ? c.data : "";
      if (!data) return "";
      if (data.startsWith("data:")) return data;
      const mime = (src?.media_type as string) || (c.mimeType as string) || "image/png";
      return `data:${mime};base64,${data}`;
    })
    .filter(Boolean);
}

/** Attachments still being read/uploaded, or failed: the turn must not go out yet. */
export function attachmentsBlockSend(atts: ChatAttachment[]): string | null {
  if (atts.some((a) => a.extractionStatus === "reading" || a.extractionStatus === "uploading")) {
    return "Wait for attachments to finish uploading.";
  }
  if (atts.some((a) => a.extractionStatus === "failed")) return "Retry or remove failed attachments before sending.";
  return null;
}

function toolFailed(m: Record<string, unknown>): boolean {
  return m.isError === true || m.is_error === true;
}

/**
 * The saved tools a reply still in progress ends with. The live block draws
 * them in its own stack, so one run of tools is one line, not a saved and a
 * live one.
 */
export function trailingTools(messages: unknown[]): ThreadTool[] {
  const last = buildThreadTurns(messages).at(-1);
  if (last?.role !== "assistant") return [];
  const out: ThreadTool[] = [];
  for (const b of [...last.blocks].reverse()) {
    if (b.kind !== "tool") break;
    out.unshift(b.tool);
  }
  return out;
}

/** chat.history messages → Chat-page turns (text + tool-call blocks; tool results folded into their call). */
export function buildThreadTurns(messages: unknown[]): ThreadTurn[] {
  const msgs = (messages ?? []).filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === "object");
  const results = new Map<string, string>();
  for (const m of msgs) if (isToolResultMsg(m) && typeof m.toolCallId === "string") results.set(m.toolCallId, toolResultText(m));
  const failed = new Set(msgs.filter((m) => isToolResultMsg(m) && toolFailed(m)).map((m) => m.toolCallId));
  const consumed = new Set<string>();
  const turns: ThreadTurn[] = [];
  const asst = (id: string): Extract<ThreadTurn, { role: "assistant" }> => {
    const last = turns[turns.length - 1];
    if (last?.role === "assistant") return last;
    const t: ThreadTurn = { role: "assistant", id, blocks: [] };
    turns.push(t);
    return t;
  };
  msgs.forEach((m, i) => {
    const role = String(m.role ?? "").toLowerCase();
    const id = String(m.id ?? m.runId ?? `${i}-${m.timestamp ?? ""}`);
    if (role === "user") {
      const text = cleanUserText(extractText(m) ?? "");
      const images = userImageSources(m);
      if (text.trim() || images.length) turns.push({ role: "user", id, text, ...(images.length ? { images } : {}) });
      return;
    }
    if (isToolResultMsg(m)) {
      const callId = typeof m.toolCallId === "string" ? m.toolCallId : "";
      if (callId && consumed.has(callId)) return;
      asst(id).blocks.push({ kind: "tool", tool: { id: callId || id, name: String(m.toolName ?? m.tool_name ?? "tool"), result: toolResultText(m), isError: toolFailed(m) } });
      return;
    }
    if (role !== "assistant") return;
    const turn = asst(id);
    if (typeof m.model === "string" && m.model && m.provider !== "infinibot") {
      turn.model = typeof m.provider === "string" && m.provider ? `${m.provider}/${m.model}` : m.model;
    }
    const items = contentArray(m);
    if (!items.length) {
      const text = extractText(m);
      if (text?.trim()) turn.blocks.push({ kind: "text", text });
      return;
    }
    let buf: string[] = [];
    const flush = () => {
      const joined = extractText({ role: "assistant", content: buf.join("\n") }) ?? "";
      if (joined.trim()) turn.blocks.push({ kind: "text", text: joined });
      buf = [];
    };
    for (const item of items) {
      if (item.type === "text" && typeof item.text === "string") buf.push(item.text);
      else if (isToolCallItem(item)) {
        flush();
        const callId = String(item.id ?? item.toolCallId ?? "");
        if (callId) consumed.add(callId);
        turn.blocks.push({
          kind: "tool",
          tool: {
            id: callId || `${id}-${turn.blocks.length}`,
            name: String(item.name ?? "tool"),
            args: item.arguments ?? item.args ?? item.input,
            result: callId ? results.get(callId) : undefined,
            isError: Boolean(callId) && failed.has(callId),
          },
        });
      }
    }
    flush();
  });
  return turns.filter((t) => t.role === "user" || t.blocks.length > 0);
}

@customElement("ib-chat-thread")
export class ChatThread extends LitElement {
  /** Raw chat.history messages. */
  @property({ attribute: false }) messages: unknown[] = [];
  @property() agentName = "Agent";
  @property() placeholder = "Message…";
  @property() draft = "";
  /** Optimistic user message not yet in history. */
  @property() pendingText: string | null = null;
  /** Live streamed reply text (drawn as a streaming assistant turn with the caret). */
  @property() streamText: string | null = null;
  /** Agent is answering (shows the Chat page's "Thinking…" row). */
  @property({ type: Boolean }) thinking = false;
  @property({ type: Boolean }) loading = false;
  @property({ type: Boolean }) disabled = false;
  /** Shown when there are no turns. */
  @property({ attribute: false }) empty: TemplateResult | null = null;
  /** Extra composer-row buttons (left side), e.g. attach element / screenshot. */
  @property({ attribute: false }) tools: TemplateResult | null = null;
  /** Live activity block (tool cards + status line) drawn under the turns. */
  @property({ attribute: false }) live: TemplateResult | null = null;
  /**
   * Gateway client + session: when set, the composer takes files (attach
   * button, paste, drag-drop) exactly like the Chat page — uploaded to
   * chat-uploads via prepareChatAttachment and sent with `thread-send`.
   */
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property() sessionKey = "";
  /** Thumbnails of the just-sent message's images (not in history yet). */
  @property({ attribute: false }) pendingImages: string[] = [];

  @state() private attachments: ChatAttachment[] = [];
  @state() private notice: string | null = null;
  @query(".ct-file") private fileInput?: HTMLInputElement;

  /** Which stacks and calls are open. The host may hand in its own set so the live block and the saved reply agree. */
  @property({ attribute: false }) openTools = new Set<string>();
  /** Saved tools the live block draws instead (see trailingTools). */
  @property({ attribute: false }) carried: readonly ThreadTool[] = [];
  @query(".wc-scroll") private scroller?: HTMLElement;
  @query(".wc-input") private input?: HTMLTextAreaElement;
  /** Shared follow-the-newest controller (see ./stick-to-bottom.ts). */
  private stick = new StickToBottom({
    anchorSelector: ":scope > .wc-user, :scope > .wc-asst",
    onChange: (s) => {
      if (s.showJump !== this.showJump) this.showJump = s.showJump;
    },
  });
  @state() private showJump = false;

  private emitDraft(v: string) {
    this.dispatchEvent(new CustomEvent("draft-change", { detail: { value: v }, bubbles: true, composed: true }));
  }
  private send() {
    const text = (this.input?.value ?? this.draft).trim();
    const attachments = this.attachments;
    if ((!text && !attachments.length) || this.disabled) return;
    const blocked = attachmentsBlockSend(attachments);
    if (blocked) {
      this.flash(blocked);
      return;
    }
    this.attachments = [];
    this.dispatchEvent(
      new CustomEvent("thread-send", { detail: { text, attachments }, bubbles: true, composed: true }),
    );
  }

  private flash(text: string) {
    this.notice = text;
    setTimeout(() => {
      if (this.notice === text) this.notice = null;
    }, 4000);
  }

  private patchAttachment(id: string, next: Partial<ChatAttachment>) {
    this.attachments = this.attachments.map((a) => (a.id === id ? { ...a, ...next } : a));
  }

  private async prepareFile(file: File, existingId?: string) {
    const client = this.client;
    if (!client) return;
    const id = existingId ?? `att-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    if (!existingId) {
      this.attachments = [
        ...this.attachments,
        { id, dataUrl: "", mimeType: normalizedFileMime(file), fileName: file.name, size: file.size, sourceFile: file, extractionStatus: "reading", uploadProgress: 0 },
      ];
    } else this.patchAttachment(id, { extractionStatus: "reading", uploadProgress: 0, error: undefined });
    const onProgress = (p: AttachmentPreparationProgress) =>
      this.patchAttachment(id, {
        extractionStatus: p.phase === "error" ? "failed" : p.phase,
        uploadProgress: p.total ? Math.round((p.loaded / p.total) * 100) : undefined,
        error: p.message,
      });
    try {
      const ready = await prepareChatAttachment({ file, client, sessionKey: this.sessionKey, onProgress });
      this.attachments = this.attachments.map((a) => (a.id === id ? { ...ready, id } : a));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.patchAttachment(id, { extractionStatus: "failed", error: message });
      this.flash(message);
    }
  }

  /** Add files to the composer (attach button, paste, drop, or a host such as the workspace screenshot button). */
  addFiles(files: FileList | File[] | null | undefined): void {
    if (!files || !this.client) return;
    for (const file of Array.from(files)) {
      if (!isSupportedChatFile(file)) {
        this.flash(`Unsupported file: ${file.name}. Use PDF, DOCX, XLSX, PPTX, TXT/MD, CSV, image, or video.`);
        continue;
      }
      void this.prepareFile(file);
    }
  }

  /** Attachments currently in the composer (read-only view for hosts/tests). */
  get pendingAttachments(): readonly ChatAttachment[] {
    return this.attachments;
  }

  private onPaste(e: ClipboardEvent) {
    if (!this.client) return;
    const files = Array.from(e.clipboardData?.files ?? []).filter(isSupportedChatFile);
    if (files.length) {
      e.preventDefault();
      this.addFiles(files);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stick.detach();
  }

  protected updated(changed: PropertyValues) {
    this.stick.attach(this.scroller, this.scroller?.querySelector<HTMLElement>(":scope > .wc-col") ?? null);
    // Sending is the reader asking for the newest; everything else only
    // follows while they're already at the bottom.
    if (changed.has("pendingText") && this.pendingText) this.stick.stick();
    else if (changed.has("messages") || changed.has("thinking") || changed.has("streamText") || changed.has("live") || changed.has("loading")) this.stick.follow();
    if (changed.has("draft") && this.input) this.autosize(this.input);
  }

  private autosize(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  private setOpen(id: string, open: boolean) {
    if (open === this.openTools.has(id)) return;
    if (open) this.openTools.add(id);
    else this.openTools.delete(id);
    this.requestUpdate();
  }

  private renderStack(tools: ThreadTool[]) {
    const id = `stack:${tools[0]!.id}`;
    const last = tools[tools.length - 1]!;
    return renderToolStack({
      tools,
      open: this.openTools.has(id),
      onToggle: (open) => this.setOpen(id, open),
      target: toolTarget(last.name, last.args),
      body: () => tools.map((tool) => this.renderTool(tool)),
    });
  }

  private renderTool(tool: ThreadTool) {
    const open = this.openTools.has(tool.id);
    const args = open ? formatArgs(tool.args) : "";
    return html`<details class="wc-tool ${tool.pending ? "wc-tool--pending" : ""}" ?open=${open}
      @toggle=${(e: Event) => this.setOpen(tool.id, (e.target as HTMLDetailsElement).open)}>
      <summary>
        <span class="wc-tool-ico">${tool.pending ? icons.loader : icons.wrench}</span>
        <span class="wc-tool-name">${tool.name}</span>
        ${toolTarget(tool.name, tool.args) ? html`<code class="la-target">${toolTarget(tool.name, tool.args)}</code>` : nothing}
        <span class="wc-tool-state ${tool.isError ? "wc-tool-state--error" : ""}">${tool.isError ? "failed" : tool.result == null ? "" : "done"}</span>
        <span class="wc-chev">${icons.chevronRight}</span>
      </summary>
      ${open
        ? html`${editDiff(tool.name, tool.args) ? html`<div class="la-diff" data-testid="thread-diff">${editDiff(tool.name, tool.args)!.map((l) => html`<div class="la-dl la-dl--${l.kind}"><span>${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>${l.text}</div>`)}</div>` : nothing}
          ${args ? html`<div class="wc-tool-sec"><div class="wc-tool-lbl">Input</div><pre>${args}</pre></div>` : nothing}
          ${tool.result ? html`<div class="wc-tool-sec"><div class="wc-tool-lbl">Output</div><pre>${tool.result.length > 8000 ? `${tool.result.slice(0, 8000)}\n… (truncated)` : tool.result}</pre></div>` : nothing}`
        : nothing}
    </details>`;
  }

  private renderTurn(t: ThreadTurn, isLast: boolean) {
    if (t.role === "user") {
      return html`<div class="wc-user" data-testid="thread-user">
        ${t.images?.length
          ? html`<div class="wc-user-imgs">${t.images.map((src) => html`<span class="wc-img-wrap"><img src=${src} alt="attachment" data-testid="thread-user-image" /></span>`)}</div>`
          : nothing}
        ${t.text.trim() ? renderWcUserBubble(t.text) : nothing}
      </div>`;
    }
    const carried = new Set(this.live ? this.carried.map((c) => c.id) : []);
    // Everything of this reply so far is in the live block: no empty bubble above it.
    if (isLast && carried.size && t.blocks.every((b) => b.kind === "tool" && carried.has(b.tool.id))) return nothing;
    return html`<div class="wc-asst" data-testid="thread-reply">
      <div class="wc-asst-head">
        ${renderWcAgentHead({ name: this.agentName, streaming: isLast && this.thinking, live: isLast })}
        ${t.model ? html`<span class="wc-asst-model" title=${`Answered by ${t.model}`}>${t.model}</span>` : nothing}
      </div>
      <div class="wc-asst-body">
        ${stackBlocks(t.blocks, (b) => (b.kind === "tool" ? (isLast && carried.has(b.tool.id) ? [] : [b.tool]) : null)).map((s) =>
          s.kind === "stack"
            ? this.renderStack(s.tools)
            : s.block.kind === "text"
              ? renderWcMarkdownBlock(s.block.text, { streaming: false, interactive: false })
              : nothing)}
        ${isLast && this.thinking ? html`${renderWcStatusRow("Thinking…")}${wcCaret}` : nothing}
      </div>
    </div>`;
  }

  render() {
    const turns = buildThreadTurns(this.messages);
    if (this.pendingText || this.pendingImages.length) {
      turns.push({ role: "user", id: "pending-user", text: this.pendingText ?? "", images: this.pendingImages });
    }
    const awaiting = this.thinking && turns[turns.length - 1]?.role === "user";
    const last = turns[turns.length - 1];
    const canAttach = Boolean(this.client) && !this.disabled;
    const canSend = !this.disabled && (this.draft.trim().length > 0 || this.attachments.length > 0);
    return html`
      <div class="wc-scroll ct-scroll"
        @click=${(e: MouseEvent) => {
          const box = (e.target as Element | null)?.closest?.("summary")?.parentElement as HTMLDetailsElement | null;
          if (box && !box.open) this.stick.readerExpanded();
          return handleRichLinkClick(e) || handleSnippetCopy(e);
        }}>
        <div class="wc-col" data-testid="chat-thread">
          ${this.loading
            ? html`<div class="wc-skel"><div></div><div></div><div></div></div>`
            : turns.length === 0
              ? (this.empty ?? nothing)
              : repeat(turns, (t) => t.id, (t) => this.renderTurn(t, t === last))}
          ${this.live ? html`<div class="wc-asst" data-testid="thread-live"><div class="wc-asst-body">${this.live}</div></div>` : nothing}
          ${this.live ? nothing : this.streamText
            ? html`<div class="wc-asst" data-testid="thread-streaming">
                <div class="wc-asst-head">${renderWcAgentHead({ name: this.agentName, streaming: true, live: true })}</div>
                <div class="wc-asst-body">${renderWcMarkdownBlock(this.streamText, { streaming: true, interactive: false })}${wcCaret}</div>
              </div>`
            : awaiting
            ? html`<div class="wc-asst" data-testid="thread-thinking">
                <div class="wc-asst-head">${renderWcAgentHead({ name: this.agentName, streaming: true, live: true })}</div>
                <div class="wc-asst-body">${renderWcStatusRow("Thinking…")}</div>
              </div>`
            : nothing}
        </div>
      </div>
      <div class="ct-jump-slot">
        ${this.showJump
          ? html`<button
              class="wc-jump ${this.streamText || this.thinking ? "wc-jump--live" : ""}"
              type="button"
              aria-label="Jump to latest message"
              @click=${() => this.stick.jump()}
            >${icons.arrowDown}<span>${this.streamText || this.thinking ? "New reply" : "Latest"}</span></button>`
          : nothing}
      </div>
      <slot name="above-composer"></slot>
      <div class="wc-composer ct-composer" data-testid="chat-thread-composer"
        @dragover=${(e: DragEvent) => {
          if (canAttach && e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }
        }}
        @drop=${(e: DragEvent) => {
          if (canAttach && e.dataTransfer?.files?.length) {
            e.preventDefault();
            this.addFiles(e.dataTransfer.files);
          }
        }}>
        ${this.attachments.length
          ? html`<div class="wc-atts" data-testid="thread-attachments">
              ${this.attachments.map(
                (a) => html`<ib-chat-attachment-chip
                  data-testid="thread-attachment"
                  .attachment=${a}
                  .client=${this.client}
                  .sessionKey=${this.sessionKey}
                  @attachment-remove=${() => (this.attachments = this.attachments.filter((x) => x.id !== a.id))}
                  @attachment-update=${(e: CustomEvent<ChatAttachment>) => this.patchAttachment(a.id, e.detail)}
                  @attachment-status=${(e: CustomEvent<ChatAttachment>) => this.patchAttachment(a.id, e.detail)}
                  @attachment-retry=${() => a.sourceFile && void this.prepareFile(a.sourceFile, a.id)}
                ></ib-chat-attachment-chip>`,
              )}
            </div>`
          : nothing}
        ${this.notice ? html`<div class="ct-notice" role="status">${this.notice}</div>` : nothing}
        <textarea
          class="wc-input"
          data-ib-composer="chat-thread"
          rows="1"
          placeholder=${this.placeholder}
          .value=${this.draft}
          ?disabled=${this.disabled}
          @input=${(e: Event) => {
            const el = e.target as HTMLTextAreaElement;
            this.autosize(el);
            this.emitDraft(el.value);
          }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              this.send();
            }
          }}
          @paste=${(e: ClipboardEvent) => this.onPaste(e)}
        ></textarea>
        <div class="wc-composer-row">
          ${this.client
            ? html`<button class="wc-icon-btn" type="button" title="Attach image or file" aria-label="Attach image or file" data-testid="thread-attach"
                  ?disabled=${!canAttach} @click=${() => this.fileInput?.click()}>${icons.paperclip}</button>
                <input class="ct-file" type="file" accept=${CHAT_ATTACHMENT_ACCEPT} multiple hidden
                  @change=${(e: Event) => {
                    const el = e.target as HTMLInputElement;
                    this.addFiles(el.files);
                    el.value = "";
                  }} />`
            : nothing}
          ${this.tools ?? nothing}
          <span class="wc-hint">Enter to send · Shift+Enter for newline</span>
          <button class="wc-send" title="Send" aria-label="Send" ?disabled=${!canSend} @click=${() => this.send()}>${icons.arrowUp}</button>
        </div>
      </div>
    `;
  }

  static styles = [
    webchatStyles,
    unsafeCSS(LIVE_ACTIVITY_CSS),
    // Layout only: fill a side panel (column flex) instead of a full page.
    css`
      :host {
        display: flex; flex-direction: column; min-height: 0; height: 100%;
        font: 400 14px/1.55 var(--glass-font, var(--font-body)); letter-spacing: -0.02em; text-transform: none;
      }
      .ct-scroll { flex: 1 1 auto; min-height: 0; }
      .wc-scroll.ct-scroll .wc-col { max-width: none; padding: 14px 14px 12px; }
      .ct-composer { margin: 0 12px 12px; width: auto; max-width: none; }
      .wc-col > .wc-user, .wc-col > .wc-asst { content-visibility: visible; }
      .ct-jump-slot { position: relative; height: 0; flex: 0 0 0; }
      .wc-scroll.ct-scroll { overscroll-behavior: contain; }
      .ct-composer .wc-atts { padding: 2px 2px 6px; }
      .ct-notice { font-size: 12px; color: #f19a8c; padding: 0 4px 6px; }
      .wc-user .wc-user-imgs + .wc-bubble { margin-top: 6px; }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-chat-thread": ChatThread;
  }
}
