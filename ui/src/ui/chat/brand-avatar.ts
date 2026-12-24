import { html, nothing } from "lit";
import { BRAND_DEFAULT_LOGO, resolveBrandLogoUrl } from "../controllers/app-branding";
import type { FaceState } from "../components/infini-face-math";
import "../components/infini-face";

export type BrandAvatarOptions = {
  /** Face expression: "thinking" while a reply streams, "speaking" during TTS. */
  state?: FaceState;
  /** The current Infini (streaming reply / hero / launcher): follows TTS read-aloud as "speaking". */
  live?: boolean;
};

/** True when the app runs the stock InfiniBot logo (not a white-label one). */
export function usesStockBrandLogo(src = resolveBrandLogoUrl()): boolean {
  return src.endsWith(BRAND_DEFAULT_LOGO.slice(1));
}

/**
 * Assistant/agent avatar for chat surfaces.
 *
 * Stock branding → the animated Infini face (`<infini-face>`, the same
 * character as the mobile Infini voice page). A white-labelled logo carries
 * through unchanged as an <img>. `className` keeps each surface's own
 * sizing/shape classes either way; `chat-logo-avatar` marks it as the brand
 * avatar (`chat-face-avatar` for the face).
 */
/**
 * The Infini face on its own (no white-label fallback) — for InfiniBot's own
 * onboarding / setup chrome, which always shows the stock mark. `size` in px
 * (omit to let the host's CSS size it).
 */
export function renderInfiniFace(
  className: string,
  opts: BrandAvatarOptions & { size?: number; label?: string } = {},
) {
  return html`<infini-face
    class="${className} chat-face-avatar"
    size=${opts.size ?? nothing}
    state="${opts.state ?? "idle"}"
    label="${opts.label ?? ""}"
    ?live=${Boolean(opts.live)}
  ></infini-face>`;
}

export function renderBrandAvatar(className: string, alt: string, opts: BrandAvatarOptions = {}) {
  const src = resolveBrandLogoUrl();
  if (usesStockBrandLogo(src)) {
    return html`<infini-face
      class="${className} chat-logo-avatar chat-face-avatar"
      state="${opts.state ?? "idle"}"
      label="${alt}"
      ?live=${Boolean(opts.live)}
    ></infini-face>`;
  }
  return html`<img
    class="${className} chat-logo-avatar"
    src="${src}"
    alt="${alt}"
    draggable="false"
    decoding="async"
  />`;
}
