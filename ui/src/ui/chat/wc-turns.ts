/**
 * Chat page turn pieces (<webchat-view>), shared so the Voice page transcript
 * draws its turns with the very same markup as the Chat page. Styled by
 * views/webchat-styles.ts (both surfaces adopt that sheet).
 *
 * Used by views/webchat.ts (renderUserTurn / renderAssistantTurn /
 * renderThinking) and views/voice-robovoice/voice-chat-transcript.ts.
 */
import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

import { icons } from "../icons";
import { toSanitizedMarkdownHtml } from "../markdown";
import { renderBrandAvatar } from "./brand-avatar";
import { prepareChatMarkdown } from "./rich-refs";
import { withSnippetCopyButtons } from "./snippet-copy";
import "./rich-content";

/** Markdown → sanitized HTML with a copy button bolted onto every code block. */
export function wcRenderMarkdown(text: string): string {
  return withSnippetCopyButtons(toSanitizedMarkdownHtml(text));
}

/** "Call" badge on turns that came from a voice call. */
export function wcVoiceBadge(title: string): TemplateResult {
  return html`<span class="wc-route-badge wc-voice-badge" data-testid="wc-voice-badge" data-route-badge="voice" title=${title}
    ><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"
      ><rect x="9" y="3" width="6" height="11" rx="3"></rect><path d="M5 11a7 7 0 0 0 14 0M12 18v3"></path></svg
    >Call</span>`;
}

/** The user's message bubble (plain text, as typed / said). */
export function renderWcUserBubble(text: string, extraClass = ""): TemplateResult {
  return html`<div class="wc-bubble ${extraClass}">${text}</div>`;
}

/** Assistant turn header for an agent reply: brand avatar, name, "Agent" badge (+ Call badge, model). */
export function renderWcAgentHead(opts: { name: string; streaming: boolean; live: boolean; voice?: boolean; model?: TemplateResult | typeof nothing }): TemplateResult {
  return html`${renderBrandAvatar("wc-avatar", opts.name, { state: opts.streaming ? "thinking" : "idle", live: opts.streaming || opts.live })}
    <span class="wc-asst-name">${opts.name}</span>
    <span class="wc-route-badge" data-route-badge="agent">Agent</span>
    ${opts.voice ? wcVoiceBadge("Spoken on a voice call") : nothing}
    ${opts.model ?? nothing}`;
}

/** One markdown text block of an assistant reply + its rich previews (links, media, choices). */
export function renderWcMarkdownBlock(
  text: string,
  opts: { streaming: boolean; interactive: boolean; notice?: boolean; onQuickReply?: (text: string) => void },
): TemplateResult {
  return html`<div class="wc-md ${opts.notice ? "wc-md--timeout" : ""}">${unsafeHTML(wcRenderMarkdown(prepareChatMarkdown(text)))}</div>
    <ib-chat-rich
      .text=${text}
      ?streaming=${opts.streaming}
      ?interactive=${opts.interactive}
      @ib-quick-reply=${(e: CustomEvent<{ text: string }>) => opts.onQuickReply?.(e.detail.text)}
    ></ib-chat-rich>`;
}

/** Tool chips for tools a voice turn used. */
export function renderWcVoiceTools(names: string[]): TemplateResult | typeof nothing {
  if (!names.length) return nothing;
  return html`<div class="wc-voice-tools" data-testid="wc-voice-tools">${names.map((n) => html`<span class="wc-voice-tool">${icons.wrench}${n}</span>`)}</div>`;
}

/** Live status row with the Chat page's bouncing dots ("Thinking… 12s", "Listening…"). */
export function renderWcStatusRow(label: TemplateResult | string, extraClass = ""): TemplateResult {
  return html`<div class="wc-thinking ${extraClass}" aria-live="polite">
    <span class="wc-typing" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="wc-thinking-label">${label}</span>
  </div>`;
}

/** Streaming caret after the text being written. */
export const wcCaret = html`<span class="wc-caret"></span>`;
