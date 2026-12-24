/**
 * "Translate" action on a chat message (or any user content: notes, docs).
 *
 * On demand only: shows the message in the UI language (or English when the
 * UI is English and the message is not) BELOW the original, with "Show
 * original" to hide it again. The stored message is never changed. The
 * translation runs on the user's own InfiniBot (gateway `i18n.translate`,
 * kind "content" → the user's own model), with the browser's on-device
 * Translator API as a fallback.
 */
import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { toSanitizedMarkdownHtml } from "../markdown";
import { getUiLocale, onUiLocaleChange, translateUserContent } from "../i18n/runtime.js";
import { UI_LOCALE_LABELS } from "../i18n/locales.js";
import { englishScore } from "../i18n/text-rules.js";

@customElement("ib-message-translate")
export class IbMessageTranslate extends LitElement {
  @property({ type: String }) text = "";
  @state() private status: "idle" | "loading" | "done" | "error" = "idle";
  @state() private translated = "";
  @state() private shown = false;
  private forLocale = "";
  private off: (() => void) | null = null;

  protected createRenderRoot() {
    return this; // light DOM: inherits the chat bubble styles
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.off = onUiLocaleChange(() => {
      // a new UI language invalidates the shown translation
      if (this.status === "done" && this.forLocale !== getUiLocale()) {
        this.status = "idle";
        this.shown = false;
        this.translated = "";
      }
      this.requestUpdate();
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.off = null;
  }

  private async run(): Promise<void> {
    if (this.status === "done") {
      this.shown = !this.shown;
      return;
    }
    if (this.status === "loading") return;
    this.status = "loading";
    const locale = getUiLocale();
    try {
      const out = await translateUserContent(this.text, locale);
      if (out && out.trim()) {
        this.translated = out;
        this.forLocale = locale;
        this.status = "done";
        this.shown = true;
      } else this.status = "error";
    } catch {
      this.status = "error";
    }
  }

  protected render() {
    if (!this.text.trim()) return nothing;
    const locale = getUiLocale();
    // English UI: only offer it on messages that are not English already.
    if (locale === "en" && this.status === "idle") {
      const sample = this.text.slice(0, 600);
      const nonLatin = (sample.match(/[^\u0000-\u024f\s\d\p{P}\p{S}]/gu) ?? []).length;
      if (nonLatin < 4 && englishScore(sample).ratio >= 0.3) return nothing;
    }
    const target = UI_LOCALE_LABELS[locale]?.native ?? "English";
    const label =
      this.status === "loading"
        ? "Translating…"
        : this.status === "done"
          ? this.shown
            ? "Show original only"
            : "Show translation"
          : this.status === "error"
            ? "Translation unavailable — try again"
            : "Translate";
    return html`
      <div class="ib-msg-translate" style="margin-top:6px;font-size:12px;">
        <button
          type="button"
          class="ib-msg-translate__btn"
          data-testid="message-translate"
          style="background:none;border:0;padding:2px 0;color:var(--accent, #d4af37);cursor:pointer;font:inherit;opacity:.85;"
          ?disabled=${this.status === "loading"}
          @click=${() => void this.run()}
        >
          <span aria-hidden="true">🌐</span> <span>${label}</span>${this.status === "idle" ? html` <span translate="no" style="opacity:.7">→ ${target}</span>` : nothing}
        </button>
        ${this.status === "done" && this.shown
          ? html`<div
              class="chat-text ib-msg-translate__text ib-user-content"
              data-testid="message-translation"
              lang=${locale}
              style="margin-top:6px;padding:8px 10px;border-inline-start:2px solid var(--accent, #d4af37);background:rgba(255,255,255,.03);border-radius:6px;font-size:14px;"
            >
              ${unsafeHTML(toSanitizedMarkdownHtml(this.translated))}
            </div>`
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-message-translate": IbMessageTranslate;
  }
}
