/**
 * The one status line every mic shows (chat composers, Voice page, mic test,
 * dictation): live level meter + timer + partial transcript while recording;
 * "Transcribing…" with the one-time model download bar; the engine in use.
 * Dark + gold, SVG only, fits a 390 px phone.
 */
import { css, html, nothing, type TemplateResult } from "lit";

import { ENGINE_LABEL, ENGINE_NOTE, WHISPER_MODELS } from "./stt-engines.js";
import type { SttSessionState } from "./stt-service.js";

const BARS = 12;

export function fmtSeconds(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** Bars lit for a 0..1 level (speech fills ~2/3). */
export function litBars(level: number, bars = BARS): number {
  return Math.max(0, Math.min(bars, Math.round(Math.sqrt(Math.max(0, level)) * bars)));
}

/** Download line text: "Downloading Whisper tiny · 12 / 41 MB (29%)". */
export function modelLine(st: Pick<SttSessionState, "model">): string | null {
  const m = st.model;
  if (m.phase !== "downloading" && m.phase !== "loading") return null;
  const name = m.size ? WHISPER_MODELS[m.size].label : "speech model";
  if (m.phase === "loading") return `Preparing ${name} on this device…`;
  if (m.fraction === null) return `Downloading ${name} (one time)…`;
  const pct = Math.round(m.fraction * 100);
  return `Downloading ${name} · ${m.loadedMb} / ${m.totalMb || "?"} MB (${pct}%) — one time only`;
}

export function renderSttMeter(st: SttSessionState, onCancel?: () => void): TemplateResult {
  const lit = litBars(st.level);
  const dl = modelLine(st);
  const rec = st.phase === "recording" || st.phase === "requesting";
  return html`<div class="stt-line" data-stt-phase=${st.phase}>
    <div class="stt-row">
      ${rec
        ? html`<span class="stt-dot" aria-hidden="true"></span>
            <span class="stt-meter" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="1" aria-valuenow=${st.level.toFixed(2)}>
              ${Array.from({ length: BARS }, (_, i) => html`<i class=${i < lit ? "on" : ""} style="--h:${30 + ((i * 37) % 70)}%"></i>`)}
            </span>
            <span class="stt-time">${st.phase === "requesting" ? "Allow the mic…" : fmtSeconds(st.seconds)}</span>`
        : html`<span class="stt-spin" aria-hidden="true"></span><span class="stt-time">Transcribing…</span>`}
      <span class="stt-grow"></span>
      ${onCancel ? html`<button type="button" class="stt-cancel" @click=${onCancel} aria-label="Cancel recording">Cancel</button>` : nothing}
    </div>
    ${st.partial ? html`<div class="stt-partial" aria-live="polite">${st.partial}</div>` : nothing}
    ${dl
      ? html`<div class="stt-dl" data-stt-download=${st.model.phase}>
          <span class="stt-dl-bar"><i style="width:${Math.round((st.model.fraction ?? 0.04) * 100)}%"></i></span>
          <span class="stt-dl-text">${dl}</span>
        </div>`
      : nothing}
  </div>`;
}

/** Small engine badge: "On-device Whisper · Free" with its privacy note as the title. */
export function renderEngineBadge(engine: keyof typeof ENGINE_LABEL | null): TemplateResult | typeof nothing {
  if (!engine) return nothing;
  return html`<span class="stt-badge" title=${ENGINE_NOTE[engine]}>${ENGINE_LABEL[engine]}</span>`;
}

export const sttStatusStyles = css`
  .stt-line {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    width: 100%;
  }
  .stt-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .stt-grow {
    flex: 1;
  }
  .stt-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #f87171;
    box-shadow: 0 0 0 0 rgba(248, 113, 113, 0.6);
    animation: stt-pulse 1.4s ease-out infinite;
    flex: none;
  }
  @keyframes stt-pulse {
    to {
      box-shadow: 0 0 0 8px rgba(248, 113, 113, 0);
    }
  }
  .stt-meter {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 16px;
    flex: none;
  }
  .stt-meter i {
    display: block;
    width: 3px;
    height: var(--h, 50%);
    border-radius: 2px;
    background: color-mix(in srgb, var(--g-primary, #fbbf24) 22%, transparent);
    transition: background 80ms linear;
  }
  .stt-meter i.on {
    background: var(--g-primary, #fbbf24);
  }
  .stt-time {
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 80%, transparent);
    white-space: nowrap;
  }
  .stt-cancel {
    background: none;
    border: 0;
    padding: 2px 4px;
    color: var(--g-primary, #fbbf24);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .stt-partial {
    font-size: 12.5px;
    line-height: 1.35;
    color: var(--g-fg, #f5f5f4);
    opacity: 0.85;
    overflow-wrap: anywhere;
    max-height: 4.2em;
    overflow: hidden;
  }
  .stt-dl {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .stt-dl-bar {
    display: block;
    height: 4px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--g-primary, #fbbf24) 14%, transparent);
    overflow: hidden;
  }
  .stt-dl-bar i {
    display: block;
    height: 100%;
    background: linear-gradient(90deg, #b8860b, var(--g-primary, #fbbf24));
    transition: width 200ms ease;
  }
  .stt-dl-text {
    font-size: 11px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 62%, transparent);
  }
  .stt-spin {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid color-mix(in srgb, var(--g-primary, #fbbf24) 25%, transparent);
    border-top-color: var(--g-primary, #fbbf24);
    animation: stt-rot 0.8s linear infinite;
    flex: none;
  }
  @keyframes stt-rot {
    to {
      transform: rotate(360deg);
    }
  }
  .stt-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 600;
    color: var(--g-primary, #fbbf24);
    border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 35%, transparent);
  }
  .talk-help {
    display: block;
    opacity: 0.8;
    font-size: 11.5px;
  }
  @media (prefers-reduced-motion: reduce) {
    .stt-dot,
    .stt-spin {
      animation: none;
    }
  }
`;
