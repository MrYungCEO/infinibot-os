/**
 * DOM-free logic of <live-browser-panel> (unit-tested under node):
 * pointer → frame mapping, which inputs take control, and the shared
 * "one subscription per page" bookkeeping.
 */

type InputEvent_ = Record<string, unknown>;

/**
 * Every <live-browser-panel> on the page shares ONE viewer subscription (the
 * gateway subscribes per connection): only the last visible panel to go away
 * may close it.
 */
export const visiblePanels = new Set<object>();

/** A panel came on screen: it streams (sharing the page's subscription). */
export function enterView(panel: object): void {
  visiblePanels.add(panel);
}

/**
 * A panel went off screen / was removed. Returns true when it was the last
 * visible one, i.e. the caller must close the stream (browser.viewer.close).
 */
export function leaveView(panel: object): boolean {
  const had = visiblePanels.delete(panel);
  return had && visiblePanels.size === 0;
}

/** Recent input→frame latencies (ms), newest last; read by the e2e harness. */
export const latencySamples: number[] = [];

/** Input kinds that count as "the user is driving" (hover alone doesn't). */
export function takesControl(ev: InputEvent_): boolean {
  if (ev.kind === "mouse") return ev.type === "down";
  return ev.kind === "key" || ev.kind === "text" || ev.kind === "wheel";
}

/**
 * Client pointer → 0..1 frame coordinates. `rect` is the element box from
 * getBoundingClientRect; the frame is letterboxed (object-fit: contain) in it.
 * `zoom` corrects for a CSS zoom on an ancestor (the desktop app zooms <body>
 * to 0.7) on engines whose rects are unzoomed while pointer coordinates are
 * zoomed; 1 when both share one space (Chromium ≥ 128, Electron ≥ 32).
 */
export function framePoint(
  e: { clientX: number; clientY: number },
  rect: { left: number; top: number; width: number; height: number },
  vp: { width: number; height: number },
  zoom = 1,
): { x: number; y: number } {
  const z = zoom > 0 ? zoom : 1;
  const r = { left: rect.left * z, top: rect.top * z, width: rect.width * z, height: rect.height * z };
  const scale = Math.min(r.width / vp.width, r.height / vp.height) || 1;
  const w = vp.width * scale;
  const h = vp.height * scale;
  const left = r.left + (r.width - w) / 2;
  const top = r.top + (r.height - h) / 2;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { x: clamp((e.clientX - left) / w), y: clamp((e.clientY - top) / h) };
}

/**
 * The zoomed <body> visually fills the viewport. Same-space engines report its
 * width ≈ the viewport width (→ 1); legacy engines report it unzoomed ≈
 * viewport / zoom (→ zoom, to scale rects into pointer space).
 */
export function pointerZoomFactorFrom(zoom: number, bodyWidth: number, viewportWidth: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0 || Math.abs(zoom - 1) < 0.001) return 1;
  const sameSpace = Math.abs(bodyWidth - viewportWidth) < 4;
  const unzoomed = Math.abs(bodyWidth * zoom - viewportWidth) < 4;
  return !sameSpace && unzoomed ? zoom : 1;
}
