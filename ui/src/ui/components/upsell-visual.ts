/**
 * <ib-upsell-visual key="plan:pro" size="card"> — the real visual of what an upsell unlocks.
 *
 * The app side of src/saas/plans/upsell-visuals.ts (one manifest, one renderer, one stylesheet
 * for the site and the app). Works in Lit templates and plain DOM (billing/sleep/plan-gate
 * banners create it with document.createElement). Assets: ui/public/upsell, served under the
 * control UI base path ("/app/upsell/" on Cloud, "/upsell/" on desktop / self-host).
 */
import { LitElement, html, unsafeCSS, type PropertyValues } from "lit";
import { property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { UPSELL_VISUAL_CSS, upsellVisualHtml, wireUpsellLoops, type UpsellFrame } from "../../../../src/open-core/hosted-compat/plans/upsell-visuals";

/** Where ui/public/upsell is served for this build (control UI base path aware). */
export function upsellAssetBase(): string {
  const w = typeof window === "undefined" ? undefined : (window as Window & { __INFINIBOT_CONTROL_UI_BASE_PATH__?: string });
  const base = (w?.__INFINIBOT_CONTROL_UI_BASE_PATH__ ?? "").replace(/\/+$/, "");
  return `${base}/upsell/`;
}

export class UpsellVisualElement extends LitElement {
  /** Manifest key: plan:<id>, lock:<feature>, feature:<id>, plugin:<id>. */
  @property({ reflect: true }) key = "plan:pro";
  @property() size: "card" | "hero" | "thumb" = "card";
  @property() frame?: UpsellFrame;
  /** Caption text; "off" hides it. */
  @property() caption?: string;
  @property({ type: Boolean }) eager = false;
  @property({ type: Boolean, attribute: "no-loop" }) noLoop = false;

  static styles = unsafeCSS(`:host{display:block;min-width:0}${UPSELL_VISUAL_CSS}`);

  render() {
    return html`${unsafeHTML(
      upsellVisualHtml(this.key, {
        base: upsellAssetBase(),
        size: this.size,
        frame: this.frame,
        eager: this.eager,
        loop: !this.noLoop,
        caption: this.caption === "off" ? false : this.caption,
      }),
    )}`;
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    wireUpsellLoops(this.renderRoot);
  }
}

// Guarded define: node unit tests import the lock pages / modals that use this element.
if (typeof customElements !== "undefined" && !customElements.get("ib-upsell-visual")) customElements.define("ib-upsell-visual", UpsellVisualElement);

/** Plain-DOM helper for banners that aren't Lit (billing / sleep / storage / plan gate). */
export function createUpsellVisual(key: string, opts: { size?: "card" | "hero" | "thumb"; caption?: string } = {}): HTMLElement {
  const el = document.createElement("ib-upsell-visual") as UpsellVisualElement;
  el.key = key;
  if (opts.size) el.size = opts.size;
  if (opts.caption) el.caption = opts.caption;
  return el;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-upsell-visual": UpsellVisualElement;
  }
}
