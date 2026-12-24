import { html, nothing } from "lit";

import { formatToolDetail, resolveToolDisplay } from "../tool-display";
import { icons } from "../icons";
import type { ToolCard } from "../types/chat-types";
import { TOOL_INLINE_THRESHOLD } from "./constants";
import {
  formatToolOutputForSidebar,
  getTruncatedPreview,
} from "./tool-helpers";
import { isToolResultMessage } from "./message-normalizer";
import { extractTextCached } from "./message-extract";
import { isCanvasToolResult, renderCanvasPreview } from "./canvas-preview";
import { ensureToolStackCss, renderToolStack } from "./tool-stack";
import "./rich-content";
import { extractPanelRef, renderChatPanelRef } from "../chat-panels";
import { isBrowserNotConnected } from "../components/browser-reconnect-chip";

export function extractToolCards(message: unknown): ToolCard[] {
  const m = message as Record<string, unknown>;
  const content = normalizeContent(m.content);
  const cards: ToolCard[] = [];

  for (const item of content) {
    const kind = String(item.type ?? "").toLowerCase();
    const isToolCall =
      ["toolcall", "tool_call", "tooluse", "tool_use"].includes(kind) ||
      (typeof item.name === "string" && item.arguments != null);
    if (isToolCall) {
      cards.push({
        kind: "call",
        name: (item.name as string) ?? "tool",
        args: coerceArgs(item.arguments ?? item.args ?? item.input),
        id: str(item.id) ?? str(item.toolCallId),
      });
    }
  }

  for (const item of content) {
    const kind = String(item.type ?? "").toLowerCase();
    if (kind !== "toolresult" && kind !== "tool_result") continue;
    const text = extractToolText(item);
    const name = typeof item.name === "string" ? item.name : "tool";
    cards.push({
      kind: "result",
      name,
      text,
      id: str(item.tool_use_id) ?? str(item.toolCallId) ?? str(m.toolCallId) ?? str(m.tool_call_id),
      isError: failed(item) || failed(m),
    });
  }

  if (
    isToolResultMessage(message) &&
    !cards.some((card) => card.kind === "result")
  ) {
    const name =
      (typeof m.toolName === "string" && m.toolName) ||
      (typeof m.tool_name === "string" && m.tool_name) ||
      "tool";
    const text = extractTextCached(message) ?? undefined;
    cards.push({ kind: "result", name, text, id: str(m.toolCallId) ?? str(m.tool_call_id), isError: failed(m) });
  }

  return cards;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

function failed(m: Record<string, unknown>): boolean {
  return m.isError === true || m.is_error === true;
}

/** Fold each result into the call it answers, so one call is one line. */
export function pairToolCards(cards: readonly ToolCard[]): ToolCard[] {
  const out: ToolCard[] = [];
  for (const card of cards) {
    const i = card.kind === "result" && card.id ? out.findIndex((c) => c.kind === "call" && c.id === card.id) : -1;
    if (i < 0) out.push(card);
    else out[i] = { ...card, name: out[i]!.name, args: out[i]!.args };
  }
  return out;
}

/** Live panels, canvas previews and "connect the browser" prompts stay in view, never in the stack. */
export function toolCardStandsAlone(card: ToolCard): boolean {
  return card.kind === "result" && Boolean(extractPanelRef(card.text) || isCanvasToolResult(card.name) || isBrowserNotConnected(card.text));
}

/** Open stacks, by first call. Kept here so a re-render or a finished reply doesn't close them. */
const openStacks = new Set<string>();

/** A run of tool calls as one collapsed line (chat/tool-stack.ts); pictures they made stay under it. */
export function renderToolCardStack(cards: readonly ToolCard[], key: string, onOpenSidebar?: (content: string) => void) {
  ensureToolStackCss();
  const shown = cards[cards.length - 1]!;
  return html`${renderToolStack({
    tools: cards.map((c, i) => ({ id: c.id ?? `${key}:${i}`, name: resolveToolDisplay({ name: c.name, args: c.args }).label, pending: c.pending, isError: c.isError })),
    open: openStacks.has(key),
    onToggle: (open) => {
      if (open) openStacks.add(key);
      else openStacks.delete(key);
    },
    target: formatToolDetail(resolveToolDisplay({ name: shown.name, args: shown.args })),
    eager: true,
    body: () => cards.map((c) => renderToolCardSidebar(c, onOpenSidebar)),
  })}${cards.map((c) =>
    c.kind === "result" && c.text ? html`<ib-chat-rich mode="media" .text=${c.text.slice(0, 20000)}></ib-chat-rich>` : nothing,
  )}`;
}

// Store requestUpdate callback for canvas preview
let _requestUpdate: (() => void) | null = null;

export function setToolCardRequestUpdate(fn: () => void): void {
  _requestUpdate = fn;
}

export function renderToolCardSidebar(
  card: ToolCard,
  onOpenSidebar?: (content: string) => void,
) {
  // Agent-invokable chat panel (show_panel) → live inline card.
  if (card.kind === "result") {
    const panel = extractPanelRef(card.text);
    if (panel) return renderChatPanelRef(panel);
  }
  // Special handling for Canvas/Excalidraw MCP tools
  if (card.kind === "result" && isCanvasToolResult(card.name)) {
    return renderCanvasPreview(card.name, card.text, _requestUpdate || (() => {}));
  }

  const display = resolveToolDisplay({ name: card.name, args: card.args });
  const detail = formatToolDetail(display);
  const hasText = Boolean(card.text?.trim());

  const canClick = Boolean(onOpenSidebar);
  const handleClick = canClick
    ? () => {
        if (hasText) {
          onOpenSidebar!(formatToolOutputForSidebar(card.text!));
          return;
        }
        const info = `## ${display.label}\n\n${
          detail ? `**Command:** \`${detail}\`\n\n` : ""
        }*${card.pending ? "Still running." : card.isError ? "The tool failed without a message." : "No output — tool completed successfully."}*`;
        onOpenSidebar!(info);
      }
    : undefined;

  const isShort = hasText && (card.text?.length ?? 0) <= TOOL_INLINE_THRESHOLD;
  const showCollapsed = hasText && !isShort;
  const showInline = hasText && isShort;
  const isEmpty = !hasText;

  return html`
    <div
      class="chat-tool-card ${canClick ? "chat-tool-card--clickable" : ""}"
      @click=${handleClick}
      role=${canClick ? "button" : nothing}
      tabindex=${canClick ? "0" : nothing}
      @keydown=${canClick
        ? (e: KeyboardEvent) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            handleClick?.();
          }
        : nothing}
    >
      <div class="chat-tool-card__header">
        <div class="chat-tool-card__title">
          <span class="chat-tool-card__icon">${icons[display.icon]}</span>
          <span>${display.label}</span>
        </div>
        ${canClick
          ? html`<span class="chat-tool-card__action">${card.isError ? "Failed" : hasText ? "View" : ""} ${card.pending ? icons.loader : card.isError ? icons.alertCircle : icons.check}</span>`
          : nothing}
        ${isEmpty && !canClick ? html`<span class="chat-tool-card__status">${icons.check}</span>` : nothing}
      </div>
      ${detail
        ? html`<div class="chat-tool-card__detail">${detail}</div>`
        : nothing}
      ${isEmpty
        ? html`<div class="chat-tool-card__status-text muted">${card.pending ? "Running" : card.isError ? "Failed" : "Completed"}</div>`
        : nothing}
      ${showCollapsed
        ? html`<div class="chat-tool-card__preview mono">${getTruncatedPreview(card.text!)}</div>`
        : nothing}
      ${showInline
        ? html`<div class="chat-tool-card__inline mono">${card.text}</div>`
        : nothing}
      ${card.kind === "result" && isBrowserNotConnected(card.text)
        ? html`<ib-browser-reconnect-chip></ib-browser-reconnect-chip>`
        : nothing}
    </div>
  `;
}

function normalizeContent(content: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(content)) return [];
  return content.filter(Boolean) as Array<Record<string, unknown>>;
}

function coerceArgs(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function extractToolText(item: Record<string, unknown>): string | undefined {
  if (typeof item.text === "string") return item.text;
  if (typeof item.content === "string") return item.content;
  return undefined;
}
