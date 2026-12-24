/**
 * <voice-chat-transcript> — the Voice page's transcript, drawn exactly like the
 * Chat page (<webchat-view>): the same turn renderers (chat/wc-turns.ts: user
 * bubble, brand avatar + name + Agent/Call badges, markdown blocks with rich
 * previews, streaming caret, "Thinking…" dots, tool chips) styled by the same
 * stylesheet (views/webchat-styles.ts), so theme, typography, spacing and
 * animations match the Chat page.
 *
 * Rendered by <voice-session-view> in its transcript panel; it gets the turns
 * from voice-chat-model.ts.
 */

import { LitElement, css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";

import { handleRichLinkClick } from "../../chat/rich-overlay.js";
import { handleSnippetCopy } from "../../chat/snippet-copy.js";
import { renderWcAgentHead, renderWcMarkdownBlock, renderWcStatusRow, renderWcUserBubble, renderWcVoiceTools, wcCaret } from "../../chat/wc-turns.js";
import "../../chat/message-translate.js";
import { webchatStyles } from "../webchat-styles.js";
import type { VoiceChatTurn } from "./voice-chat-model.js";

/** Split a hypothesis into its stable leading words and the tentative rest (null when they disagree). */
export function splitStable(text: string, stable: string): { stable: string; tail: string } | null {
  const words = text.trim().split(/\s+/);
  const stableWords = stable.trim().split(/\s+/).filter(Boolean);
  if (!stableWords.length || stableWords.length > words.length) return null;
  const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  for (let i = 0; i < stableWords.length; i++) if (norm(words[i]) !== norm(stableWords[i])) return null;
  return { stable: words.slice(0, stableWords.length).join(" "), tail: words.slice(stableWords.length).join(" ") };
}

@customElement("voice-chat-transcript")
export class VoiceChatTranscript extends LitElement {
  @property({ attribute: false }) turns: VoiceChatTurn[] = [];
  @property() agentName = "Agent";

  /** Live partial: stable words (already sent to the model) solid, the tentative tail dimmed. */
  private renderInterimBubble(text: string, stable?: string) {
    const split = stable ? splitStable(text, stable) : null;
    if (!split) return renderWcUserBubble(text);
    return html`<div class="wc-bubble" data-testid="voice-chat-partial"
      ><span class="vct-stable" data-testid="voice-chat-stable">${split.stable}</span>${split.tail
        ? html` <span class="vct-tentative" data-testid="voice-chat-tentative">${split.tail}</span>`
        : nothing}</div
    >`;
  }

  private renderTurn(t: VoiceChatTurn, isLastReply: boolean) {
    if (t.kind === "user") {
      return html`<div class="wc-user ${t.interim ? "vct-interim" : ""}" data-testid=${t.interim ? "voice-chat-interim" : "voice-chat-user"}>
        ${t.interim ? this.renderInterimBubble(t.text, t.stable) : renderWcUserBubble(t.text)}
        ${t.interim
          ? html`<div class="wc-user-route">${renderWcStatusRow("Listening…", "vct-status")}</div>`
          : html`<ib-message-translate .text=${t.text}></ib-message-translate>`}
      </div>`;
    }
    if (t.kind === "listening") {
      return html`<div class="wc-user vct-listening" data-testid="voice-chat-listening">${renderWcStatusRow("Listening…", "vct-status")}</div>`;
    }
    const fullText = t.texts.join("\n\n");
    return html`<div class="wc-asst" data-testid="voice-chat-reply">
      <div class="wc-asst-head">${renderWcAgentHead({ name: this.agentName, streaming: t.streaming || t.thinking, live: isLastReply, voice: true })}</div>
      <div class="wc-asst-body">
        ${t.texts.map((text) => renderWcMarkdownBlock(text, { streaming: t.streaming, interactive: false }))}
        ${renderWcVoiceTools(t.tools)}
        ${t.thinking ? renderWcStatusRow("Thinking…") : nothing}
        ${t.streaming ? wcCaret : nothing}
        ${!t.streaming && !t.thinking && fullText.trim() ? html`<ib-message-translate .text=${fullText}></ib-message-translate>` : nothing}
      </div>
    </div>`;
  }

  render() {
    const lastReply = [...this.turns].reverse().find((t) => t.kind === "assistant");
    return html`<div class="wc-scroll vct-scroll" @click=${(e: MouseEvent) => handleRichLinkClick(e) || handleSnippetCopy(e)}>
      <div class="wc-col" data-testid="voice-chat-thread">
        ${repeat(this.turns, (t) => t.key, (t) => this.renderTurn(t, t === lastReply))}
      </div>
    </div>`;
  }

  static styles = [
    webchatStyles,
    // Layout only: sit inside the Voice transcript panel (which scrolls) instead of filling a page.
    css`
      /* The Chat page's type (webchat :host glass font, styles/base.css size), not the Voice HUD's inherited mono/caps. */
      :host { display: block; height: auto; min-height: 0; font: 400 14px/1.55 var(--glass-font, var(--font-body)); letter-spacing: -0.02em; text-transform: none; text-shadow: none; text-align: start; }
      .vct-scroll { flex: none; overflow: visible; -webkit-mask-image: none; mask-image: none; }
      .wc-scroll.vct-scroll .wc-col { max-width: none; padding: 6px 4px 10px; gap: 18px; }
      .wc-col > .wc-user, .wc-col > .wc-asst { content-visibility: visible; }
      .vct-interim .wc-bubble { opacity: 0.72; border-style: dashed; }
      .vct-interim .wc-bubble:has(.vct-stable) { opacity: 1; }
      .vct-stable { color: inherit; box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--gold, #d4af37) 55%, transparent); }
      .vct-tentative { opacity: 0.5; font-style: italic; }
      .vct-status { justify-content: flex-end; font-size: 12px; }
      .vct-status .wc-typing { padding: 2px 0; }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-chat-transcript": VoiceChatTranscript;
  }
}
