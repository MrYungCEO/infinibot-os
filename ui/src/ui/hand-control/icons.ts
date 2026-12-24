/** Hand control SVG icons (stroke, currentColor). No emoji anywhere. */
import { svg, type TemplateResult } from "lit";
import type { GestureTrigger } from "./types.js";

const wrap = (body: TemplateResult, size = 20) =>
  svg`<svg viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const handIcons = {
  hand: (s?: number) =>
    wrap(svg`<path d="M8 12.5V5.8a1.4 1.4 0 0 1 2.8 0V11"/><path d="M10.8 10.5V4.4a1.4 1.4 0 0 1 2.8 0v6.1"/><path d="M13.6 10.6V5.6a1.4 1.4 0 0 1 2.8 0v6.6"/><path d="M16.4 11.2V8.4a1.4 1.4 0 0 1 2.8 0v5.3c0 4.1-2.7 7-6.6 7-2.7 0-4.3-1.1-5.8-3.3l-2.3-3.5a1.4 1.4 0 0 1 2.2-1.7L8 13.6"/>`, s),
  pinch: (s?: number) =>
    wrap(svg`<path d="M7 18.5c-1.6-1.4-2.5-3.3-2.5-5.5 0-3.3 2.4-6.5 6-7.4"/><path d="M10.5 5.6c1.4-.4 3.2.1 3.8 1.6.6 1.4-.2 2.9-1.7 3.3"/><path d="M12.6 10.5c-1.1.3-2.2-.3-2.4-1.3"/><circle cx="13.6" cy="9.4" r="1.4" fill="currentColor" stroke="none"/><path d="M16.5 13.5c1.3.6 2.5 1.8 2.9 3.4M14.4 15.6c.9.7 1.6 1.7 1.8 2.9"/>`, s),
  fist: (s?: number) =>
    wrap(svg`<rect x="5" y="8" width="13" height="9" rx="3.5"/><path d="M9 8v3.2M12.2 8v3.2M15.2 8v3"/><path d="M5.5 13.5h4.2a1.6 1.6 0 0 0 0-3.2H7.6"/><path d="M8 17v3h8.5v-3"/>`, s),
  palm: (s?: number) =>
    wrap(svg`<path d="M7.5 13V7a1.3 1.3 0 0 1 2.6 0v4.5M10.1 11V4.6a1.3 1.3 0 0 1 2.6 0V11M12.7 11V5.6a1.3 1.3 0 0 1 2.6 0V11.5M15.3 11.5V8a1.3 1.3 0 0 1 2.6 0v5.5c0 4-2.6 6.8-6.3 6.8-2.6 0-4.1-1-5.5-3.1L4 13.8a1.3 1.3 0 0 1 2-1.6l1.5 1.6"/>`, s),
  twoFinger: (s?: number) =>
    wrap(svg`<path d="M9 12.5V4.8a1.4 1.4 0 0 1 2.8 0V11M11.8 11V5.6a1.4 1.4 0 0 1 2.8 0v6.2"/><path d="M14.6 11.5c.8-.6 2.6-.3 2.6 1.3v1.6c0 3.6-2.5 6-5.8 6-2.4 0-3.8-.9-5-2.7L5 14.6c-.8-1.2.9-2.5 1.9-1.4L9 15.3"/><path d="M19.5 4.5v4M18 6l1.5-1.5L21 6M19.5 8.5 18 7"/>`, s),
  thumbsUp: (s?: number) =>
    wrap(svg`<path d="M7 11v8.5H4.5V11z"/><path d="M7 11l3.6-6.3a1.6 1.6 0 0 1 2.9 1.2L12.6 9.5h5.1a2 2 0 0 1 2 2.4l-1.2 5.6a2.5 2.5 0 0 1-2.4 2H7"/>`, s),
  thumbsDown: (s?: number) =>
    wrap(svg`<g transform="rotate(180 12 12)"><path d="M7 11v8.5H4.5V11z"/><path d="M7 11l3.6-6.3a1.6 1.6 0 0 1 2.9 1.2L12.6 9.5h5.1a2 2 0 0 1 2 2.4l-1.2 5.6a2.5 2.5 0 0 1-2.4 2H7"/></g>`, s),
  swipeLeft: (s?: number) => wrap(svg`<path d="M20 12H5"/><path d="M10 7 5 12l5 5"/><path d="M20 8v8" opacity=".5"/>`, s),
  swipeRight: (s?: number) => wrap(svg`<path d="M4 12h15"/><path d="m14 7 5 5-5 5"/><path d="M4 8v8" opacity=".5"/>`, s),
  lock: (s?: number) => wrap(svg`<rect x="5" y="10.5" width="14" height="9.5" rx="2.2"/><path d="M8.2 10.5V7.8a3.8 3.8 0 0 1 7.6 0v2.7"/><path d="M12 14.3v2.4"/>`, s),
  camera: (s?: number) => wrap(svg`<rect x="3" y="6.5" width="13" height="11" rx="2.4"/><path d="m16 10.5 5-3v9l-5-3"/>`, s),
  gear: (s?: number) =>
    wrap(svg`<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>`, s),
  pause: (s?: number) => wrap(svg`<path d="M9 6v12M15 6v12"/>`, s),
  play: (s?: number) => wrap(svg`<path d="M8 5.5v13l10-6.5z"/>`, s),
  power: (s?: number) => wrap(svg`<path d="M12 3.5v8"/><path d="M6.6 7.2a7 7 0 1 0 10.8 0"/>`, s),
  target: (s?: number) => wrap(svg`<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>`, s),
  close: (s?: number) => wrap(svg`<path d="M6 6l12 12M18 6 6 18"/>`, s),
  minimize: (s?: number) => wrap(svg`<path d="M6 12h12"/>`, s),
  record: (s?: number) => wrap(svg`<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>`, s),
  recenter: (s?: number) => wrap(svg`<rect x="4" y="5" width="16" height="14" rx="2.5" stroke-dasharray="3 2.4"/><circle cx="12" cy="12" r="2.2"/><path d="M12 2.5v3M12 18.5v3"/>`, s),
  pad: (s?: number) => wrap(svg`<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="2"/><circle cx="16" cy="14.5" r="1.2"/><path d="M6.5 16.5h4"/>`, s),
  download: (s?: number) => wrap(svg`<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/>`, s),
  save: (s?: number) => wrap(svg`<path d="M5 4.5h11l3 3v12H5z"/><path d="M8 4.5v5h7v-5"/><rect x="8" y="13" width="8" height="6.5" rx="1"/>`, s),
  expand: (s?: number) => wrap(svg`<path d="M5 9V5h4M19 9V5h-4M5 15v4h4M19 15v4h-4"/>`, s),
};

export function triggerIcon(t: GestureTrigger, size = 16): TemplateResult {
  switch (t) {
    case "indexPinch":
    case "middlePinch":
    case "ringPinch":
    case "pinkyPinch":
      return handIcons.pinch(size);
    case "twoFinger":
      return handIcons.twoFinger(size);
    case "thumbsUp":
      return handIcons.thumbsUp(size);
    case "thumbsDown":
      return handIcons.thumbsDown(size);
    case "palmHold":
      return handIcons.palm(size);
    case "fistHold":
      return handIcons.fist(size);
    case "swipeLeft":
      return handIcons.swipeLeft(size);
    case "swipeRight":
      return handIcons.swipeRight(size);
  }
}

export const TRIGGER_SHORT: Record<GestureTrigger, string> = {
  indexPinch: "Pinch · index",
  middlePinch: "Pinch · middle",
  ringPinch: "Pinch · ring",
  pinkyPinch: "Pinch · pinky",
  twoFinger: "Two fingers",
  thumbsUp: "Thumbs up",
  thumbsDown: "Thumbs down",
  palmHold: "Palm hold",
  fistHold: "Fist hold",
  swipeLeft: "Swipe left",
  swipeRight: "Swipe right",
};
