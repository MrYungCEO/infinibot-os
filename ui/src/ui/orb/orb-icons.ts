/** Orb SVG icons (stroke, currentColor). No emoji anywhere in the orb. */
import { svg, type TemplateResult } from "lit";

const wrap = (body: TemplateResult, size = 20) =>
  svg`<svg viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const orbIcons = {
  note: (s?: number) => wrap(svg`<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>`, s),
  task: (s?: number) => wrap(svg`<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/>`, s),
  idea: (s?: number) => wrap(svg`<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1.1 1.3 1.1 2.2h5c0-.9.5-1.7 1.1-2.2A6 6 0 0 0 12 3z"/>`, s),
  project: (s?: number) => wrap(svg`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>`, s),
  log: (s?: number) => wrap(svg`<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`, s),
  lasso: (s?: number) => wrap(svg`<path d="M12.5 4.2c4.6.3 8 2.9 7.6 6.1-.4 3.3-4.6 5.6-9.4 5.2-4.7-.4-8.1-3.2-7.6-6.3.3-2 2.2-3.6 4.9-4.4" stroke-dasharray="2.6 2.4"/><path d="m13 12 6.5 2.6-2.8 1.1 2.4 3.6-1.6 1-2.3-3.6-1.9 2.2z" fill="currentColor" stroke-width="1.2"/>`, s),
  close: (s?: number) => wrap(svg`<path d="M6 6l12 12M18 6 6 18"/>`, s),
  mic: (s?: number) => wrap(svg`<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>`, s),
  micOff: (s?: number) => wrap(svg`<path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M5.5 11a6.5 6.5 0 0 0 10.9 4.8M18.5 11a6.4 6.4 0 0 1-.4 2.2M12 17.5V21M3 3l18 18"/>`, s),
  phoneEnd: (s?: number) => wrap(svg`<path d="M3.5 14.5c4.7-4.1 12.3-4.1 17 0l-1.8 2.4a1.2 1.2 0 0 1-1.5.3l-2.6-1.3a1.2 1.2 0 0 1-.6-1v-1.6a12.6 12.6 0 0 0-4 0v1.6a1.2 1.2 0 0 1-.6 1l-2.6 1.3a1.2 1.2 0 0 1-1.5-.3z"/>`, s),
  screen: (s?: number) => wrap(svg`<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>`, s),
  send: (s?: number) => wrap(svg`<path d="M4 12 20 4l-6 16-2.5-6.5z"/><path d="m11.5 13.5 3.5-3.5"/>`, s),
  back: (s?: number) => wrap(svg`<path d="M15 5l-7 7 7 7"/>`, s),
  check: (s?: number) => wrap(svg`<path d="m5 12.5 4.5 4.5L19 7.5"/>`, s),
  keyboard: (s?: number) => wrap(svg`<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>`, s),
  grip: (s?: number) => wrap(svg`<circle cx="9" cy="7" r=".9"/><circle cx="15" cy="7" r=".9"/><circle cx="9" cy="12" r=".9"/><circle cx="15" cy="12" r=".9"/><circle cx="9" cy="17" r=".9"/><circle cx="15" cy="17" r=".9"/>`, s),
  chat: (s?: number) => wrap(svg`<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/><path d="M8.5 11h7M8.5 14h4.5"/>`, s),
  card: (s?: number) => wrap(svg`<circle cx="12" cy="9" r="3.5"/><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0"/>`, s),
  wave: (s?: number) => wrap(svg`<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>`, s),
  hand: (s?: number) =>
    wrap(svg`<path d="M8 12.5V5.8a1.4 1.4 0 0 1 2.8 0V11"/><path d="M10.8 10.5V4.4a1.4 1.4 0 0 1 2.8 0v6.1"/><path d="M13.6 10.6V5.6a1.4 1.4 0 0 1 2.8 0v6.6"/><path d="M16.4 11.2V8.4a1.4 1.4 0 0 1 2.8 0v5.3c0 4.1-2.7 7-6.6 7-2.7 0-4.3-1.1-5.8-3.3l-2.3-3.5a1.4 1.4 0 0 1 2.2-1.7L8 13.6"/>`, s),
  tune: (s?: number) => wrap(svg`<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>`, s),
  photo: (s?: number) => wrap(svg`<rect x="3" y="4.5" width="18" height="15" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-4.6-4.6a1.6 1.6 0 0 0-2.3 0L6 19.5"/>`, s),
  external: (s?: number) => wrap(svg`<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>`, s),
  mark: (s?: number) =>
    svg`<svg viewBox="0 0 32 32" width=${s ?? 20} height=${s ?? 20} aria-hidden="true"><defs><linearGradient id="orbmk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--hud-ivory,#f6f0e2)"/><stop offset=".5" style="stop-color:var(--hud-a,#d9b657)"/><stop offset="1" style="stop-color:var(--hud-b-soft,#9c7526)"/></linearGradient></defs><path d="M9.2 11.2c-2.8 0-4.7 2.1-4.7 4.8s1.9 4.8 4.7 4.8c4.4 0 9.2-9.6 13.6-9.6 2.8 0 4.7 2.1 4.7 4.8s-1.9 4.8-4.7 4.8c-4.4 0-9.2-9.6-13.6-9.6z" fill="none" stroke="url(#orbmk)" stroke-width="2.6" stroke-linecap="round"/></svg>`,
};
