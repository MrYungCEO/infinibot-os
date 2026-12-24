/**
 * <ib-language-picker>: the language select for surfaces that have no app
 * state handle (onboarding first step). It asks the app to switch through
 * the `infinibot:set-locale` window event (app.ts → applySettings), so the
 * choice persists exactly like the topbar / Settings picker.
 */
import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import { icon } from "../icons.js";
import { getCurrentLocaleSetting, LOCALE_LABELS, APP_LOCALES, detectLocale, onLocaleChange, type AppLocaleSetting } from "../i18n.js";

export const SET_LOCALE_EVENT = "infinibot:set-locale";

@customElement("ib-language-picker")
export class IbLanguagePicker extends LitElement {
  private off: (() => void) | null = null;
  protected createRenderRoot() {
    return this;
  }
  connectedCallback(): void {
    super.connectedCallback();
    this.off = onLocaleChange(() => this.requestUpdate());
  }
  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
  }
  protected render() {
    const current = getCurrentLocaleSetting();
    const auto = detectLocale();
    return html`
      <label class="lang-select lang-select--inline" style="display:inline-flex;align-items:center;gap:8px;font-size:13px;">
        <span class="lang-select__icon" aria-hidden="true" style="display:inline-grid;width:16px;height:16px">${icon("globe")}</span><span>Language</span>
        <select
          class="lang-select__control"
          aria-label="Language"
          data-testid="onboarding-language-select"
          style="min-height:36px"
          .value=${current}
          @change=${(e: Event) => {
            const locale = (e.target as HTMLSelectElement).value as AppLocaleSetting;
            window.dispatchEvent(new CustomEvent(SET_LOCALE_EVENT, { detail: { locale } }));
          }}
        >
          <option value="auto" ?selected=${current === "auto"}>Auto (device language)</option>
          ${APP_LOCALES.map(
            (loc) => html`<option value=${loc} translate="no" ?selected=${current === loc}>
              ${LOCALE_LABELS[loc].short} · ${LOCALE_LABELS[loc].native}${loc === auto && current === "auto" ? " ✓" : ""}
            </option>`,
          )}
        </select>
      </label>
    `;
  }
}
