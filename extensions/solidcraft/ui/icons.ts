import { html, svg, type TemplateResult } from "lit";

const P: Record<string, TemplateResult> = {
  orbit: svg`<ellipse cx="12" cy="12" rx="9" ry="4"/><path d="M12 3v18"/><circle cx="12" cy="12" r="2"/>`,
  move: svg`<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>`,
  zoomIn: svg`<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>`,
  zoomOut: svg`<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8 11h6"/>`,
  fit: svg`<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><rect x="9" y="9" width="6" height="6" rx="1"/>`,
  explode: svg`<rect x="9" y="9" width="6" height="6" rx="1"/><path d="M4 4l3 3M20 4l-3 3M4 20l3-3M20 20l-3-3"/>`,
  spin: svg`<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>`,
  wire: svg`<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>`,
  target: svg`<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>`,
  cube: svg`<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>`,
  holo: svg`<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z" stroke-dasharray="2 2"/><ellipse cx="12" cy="20" rx="8" ry="2"/>`,
  close: svg`<path d="M6 6l12 12M18 6 6 18"/>`,
  download: svg`<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>`,
  plus: svg`<path d="M12 5v14M5 12h14"/>`,
  refresh: svg`<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>`,
  link: svg`<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`,
  layers: svg`<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>`,
  check: svg`<path d="m5 12 5 5 9-10"/>`,
  alert: svg`<path d="M12 4 2 20h20z"/><path d="M12 10v4M12 17v.5"/>`,
  external: svg`<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>`,
  follow: svg`<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>`,
  pin: svg`<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>`,
};

export function icon(name: string): TemplateResult {
  return html`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] ?? P.cube}</svg>`;
}
