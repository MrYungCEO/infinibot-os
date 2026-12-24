/**
 * <ib-local-speed> — tokens/sec, time to first token and token counts for the
 * latest local run. Figures say where they came from: "engine" numbers are
 * reported by the engine, "measured" ones are timed from the stream here.
 * With no sample yet it renders nothing rather than a placeholder number.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  formatMs,
  formatTps,
  getLocalRuntimesState,
  onLocalRuntimes,
  type LocalSpeedSample,
} from "./store";

@customElement("ib-local-speed")
export class LocalSpeed extends LitElement {
  /** Session to follow; null = the most recent run anywhere. */
  @property({ attribute: false }) sessionKey: string | null = null;
  @state() private all = getLocalRuntimesState().speed;
  private off: (() => void) | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.off = onLocalRuntimes((s) => (this.all = s.speed));
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
  }

  private sample(): LocalSpeedSample | undefined {
    if (this.sessionKey) return this.all[this.sessionKey];
    return Object.values(this.all).sort((a, b) => b.at - a.at)[0];
  }

  render() {
    const s = this.sample();
    if (!s) return nothing;
    const live = s.phase === "live";
    const engine = s.source === "engine";
    return html`<div class="speed ${live ? "speed--live" : ""}" role="status" aria-label="Local model speed">
      <span class="pulse" aria-hidden="true"></span>
      <strong>${formatTps(s.tokensPerSec)}</strong>
      <span class="sep"></span>
      <span title="Time to first token">First token ${formatMs(s.ttftMs)}</span>
      <span class="sep"></span>
      <span>${(s.outputTokens ?? 0).toLocaleString()} out${s.promptTokens !== undefined ? ` · ${s.promptTokens.toLocaleString()} in` : ""}</span>
      ${s.promptTokensPerSec !== undefined
        ? html`<span class="sep"></span><span>Prompt ${formatTps(s.promptTokensPerSec)}</span>`
        : nothing}
      ${s.loadMs !== undefined && s.loadMs >= 500
        ? html`<span class="sep"></span><span>Load ${formatMs(s.loadMs)}</span>`
        : nothing}
      <span class="src src--${s.source}" title=${engine ? "Reported by the engine" : "Timed from the stream by InfiniBot"}
        >${engine ? "engine" : "measured"}</span
      >
    </div>`;
  }

  static styles = css`
    :host { display: block; }
    .speed {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px;
      padding: 5px 12px; margin: 0 auto 6px; width: fit-content; max-width: 100%; box-sizing: border-box;
      font-size: 11.5px; color: var(--muted, #8b8b8b); font-variant-numeric: tabular-nums;
      border: 1px solid var(--border, rgba(127, 127, 127, 0.22)); border-radius: 999px;
    }
    strong { color: var(--text, inherit); font-weight: 650; }
    .sep { width: 3px; height: 3px; border-radius: 50%; background: currentColor; opacity: 0.45; }
    .pulse { width: 6px; height: 6px; border-radius: 50%; background: var(--glass-gold, #b98f2f); opacity: 0.5; }
    .speed--live .pulse { opacity: 1; animation: pulse 1s ease-in-out infinite; }
    .src { font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; padding: 1px 6px; border-radius: 999px; border: 1px solid currentColor; }
    .src--engine { color: #2f9e6b; }
    @keyframes pulse { 50% { opacity: 0.3; } }
    @media (prefers-reduced-motion: reduce) { .speed--live .pulse { animation: none; } }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-local-speed": LocalSpeed;
  }
}
