/** Holographic HUD icons — SVG stroke icons (currentColor). No emoji anywhere. */
import { svg, type TemplateResult } from "lit";

const wrap = (body: TemplateResult, size = 20) =>
  svg`<svg viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS: Record<string, TemplateResult> = {
  projects: svg`<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M3.5 10.5h17"/>`,
  tasks: svg`<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 2.6 2.6L16 9.2"/>`,
  clients: svg`<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8"/><circle cx="16.8" cy="8" r="2.4"/><path d="M15.6 13.4c2.4-.2 4.3 1.4 4.9 4.1"/>`,
  opportunities: svg`<path d="M4 17.5 9.5 12l3.5 3.5L20 8.5"/><path d="M15 8.5h5v5"/>`,
  agents: svg`<rect x="5" y="8" width="14" height="11" rx="3.5"/><path d="M12 4v4"/><circle cx="12" cy="3.6" r="1"/><circle cx="9.3" cy="13" r="1.2" fill="currentColor" stroke="none"/><circle cx="14.7" cy="13" r="1.2" fill="currentColor" stroke="none"/><path d="M9.5 16.2h5"/>`,
  notes: svg`<path d="M6 3.5h8.5L19 8v12.5H6z"/><path d="M14.5 3.5V8H19"/><path d="M9 12.5h7M9 16h5"/>`,
  schedule: svg`<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/><path d="M12 13v3l2 1.2"/>`,
  apps: svg`<rect x="4" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8"/><path d="M16.75 13.5v6.5M13.5 16.75H20"/>`,
  shield: svg`<path d="M12 3.5 19 6v5.5c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6z"/><path d="m9 12 2.2 2.2L15.2 10"/>`,
  graph: svg`<circle cx="6" cy="7" r="2.2"/><circle cx="17.5" cy="6" r="2.2"/><circle cx="12" cy="17.5" r="2.4"/><path d="M8 8.2 10.8 15.6M15.9 7.8 13 15.6M8.2 6.8l7.1-.6"/>`,
  holo: svg`<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>`,
  close: svg`<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`,
  pin: svg`<path d="M9 4h6l-1 5.5 3 3H7l3-3z"/><path d="M12 12.5V20"/>`,
  pinOff: svg`<path d="M9 4h6l-1 5.5 3 3H7l3-3z" opacity=".55"/><path d="M12 12.5V20"/><path d="M4 4l16 16"/>`,
  open: svg`<path d="M14 4.5h5.5V10"/><path d="M19.5 4.5 11 13"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>`,
  refresh: svg`<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4.2h-4.2"/>`,
  eye: svg`<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>`,
  eyeOff: svg`<path d="M3 3l18 18"/><path d="M10.6 5.7c.5-.1.9-.2 1.4-.2 6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.8M6.6 6.7C4 8.4 2.5 12 2.5 12S6 18.5 12 18.5c1.8 0 3.3-.5 4.6-1.3"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>`,
  mic: svg`<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>`,
  layout: svg`<rect x="3.5" y="4" width="7.5" height="16" rx="2"/><rect x="13" y="4" width="7.5" height="7" rx="2"/><rect x="13" y="13" width="7.5" height="7" rx="2"/>`,
  save: svg`<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>`,
  plus: svg`<path d="M12 5v14M5 12h14"/>`,
  radial: svg`<circle cx="12" cy="12" r="2.4"/><circle cx="12" cy="4.5" r="1.6"/><circle cx="19.5" cy="12" r="1.6"/><circle cx="12" cy="19.5" r="1.6"/><circle cx="4.5" cy="12" r="1.6"/>`,
  power: svg`<path d="M12 3.5v8"/><path d="M7 6.5a7.5 7.5 0 1 0 10 0"/>`,
  camera: svg`<rect x="3" y="6.5" width="13" height="11" rx="2.4"/><path d="m16 10.5 5-3v9l-5-3"/>`,
  gauge: svg`<path d="M4.5 16.5a8 8 0 1 1 15 0"/><path d="m12 13 4-4"/><circle cx="12" cy="13" r="1.3" fill="currentColor" stroke="none"/>`,
  lock: svg`<rect x="5" y="10.5" width="14" height="9.5" rx="2.2"/><path d="M8.2 10.5V7.8a3.8 3.8 0 0 1 7.6 0v2.7"/>`,
  resize: svg`<path d="M20 13v7h-7"/><path d="M20 20 13 13"/><path d="M14.5 20H20v-5.5" opacity=".5"/>`,
  grip: svg`<circle cx="9" cy="7" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="7" r="1.1" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="9" cy="17" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="17" r="1.1" fill="currentColor" stroke="none"/>`,
  back: svg`<path d="M15 5.5 8.5 12l6.5 6.5"/>`,
  empty: svg`<circle cx="12" cy="12" r="8"/><path d="M8.5 12h7" opacity=".7"/>`,
  minimise: svg`<path d="M5.5 17.5h13"/><path d="M8.5 11.5 12 15l3.5-3.5"/><path d="M12 5v10" opacity=".55"/>`,
  pages: svg`<rect x="3.5" y="4.5" width="11" height="13" rx="2"/><path d="M8.5 19.5h10a2 2 0 0 0 2-2v-10"/><path d="M6.5 9h5M6.5 12.5h3.5"/>`,
  check: svg`<path d="m5.5 12.5 4.2 4.2L18.5 8"/>`,
  pause: svg`<path d="M9 6v12M15 6v12"/>`,
  play: svg`<path d="M8 5.5v13l10-6.5z"/>`,
  alert: svg`<path d="M12 4 21 19.5H3z"/><path d="M12 10v4.5M12 17.2v.3"/>`,
};

export function holoIcon(name: string, size = 20): TemplateResult {
  return wrap(ICONS[name] ?? ICONS.holo, size);
}

export const HOLO_ICON_NAMES = Object.keys(ICONS);
