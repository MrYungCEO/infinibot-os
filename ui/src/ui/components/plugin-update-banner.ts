/**
 * <plugin-update-banner plugin-id="infinitrade"> — the sticky strip at the top
 * of a plugin's own page when a newer version is out:
 *
 *   InfiniTrade 2026.9.28 → 2026.11.7 is available   [What's new] [Update now]
 *
 * One click updates it in place (no gateway restart on gateways that can swap
 * a running plugin); progress, the result and a failure's reason + Retry show
 * right here. Hidden when there is nothing to say.
 */

import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import {
  bindPluginUpdates,
  onPluginUpdates,
  pluginUpdatesSnapshot,
  startPluginUpdate,
} from "../controllers/plugin-updates.js";

type Client = Parameters<typeof bindPluginUpdates>[0];

const STAGE_LABEL: Record<string, string> = {
  downloading: "Downloading",
  verifying: "Verifying the checksum",
  installing: "Installing",
  reloading: "Reloading the plugin",
  "rolling-back": "Putting the previous version back",
};

@customElement("plugin-update-banner")
export class PluginUpdateBanner extends LitElement {
  @property({ attribute: false }) client: Client = null;
  @property({ attribute: "plugin-id" }) pluginId = "";
  @property({ attribute: "plugin-name" }) pluginName = "";
  @property({ type: Boolean, reflect: true }) simple = false;

  @state() private tick = 0;
  @state() private busy = false;
  @state() private result: { kind: "ok" | "err"; text: string } | null = null;
  @state() private notesOpen = false;
  private off: (() => void) | null = null;

  static styles = css`
    :host { display: block; position: sticky; top: 0; z-index: 30; }
    /* Simple mode (desktop): clear the floating "Back to chat" pill at the top centre. */
    @media (min-width: 801px) { :host([simple]) { top: 46px; margin-top: 46px; } }
    .bar {
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      margin: 0 0 10px; padding: 10px 14px; border-radius: 12px;
      background: linear-gradient(90deg, rgba(40, 30, 6, 0.94), rgba(18, 14, 4, 0.94));
      border: 1px solid rgba(251, 191, 36, 0.55);
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 236, 179, 0.08);
      backdrop-filter: blur(10px);
      color: #fde68a; font: 13px/1.4 var(--font-body, system-ui, sans-serif);
    }
    .bar.err { border-color: rgba(248, 113, 113, 0.6); color: #fecaca; background: rgba(40, 10, 10, 0.94); }
    .bar.ok { border-color: rgba(134, 239, 172, 0.55); color: #bbf7d0; background: rgba(6, 30, 16, 0.94); }
    .ico { flex: none; width: 18px; height: 18px; color: #fbbf24; }
    .msg { flex: 1 1 220px; min-width: 0; }
    .msg b { color: #fff7d6; }
    .ver { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .new { color: #fbbf24; font-weight: 700; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    button {
      font: inherit; font-weight: 700; font-size: 12.5px; cursor: pointer; border-radius: 9px;
      padding: 7px 14px; min-height: 34px; border: 1px solid rgba(251, 191, 36, 0.6);
      background: linear-gradient(180deg, #fcd34d, #f59e0b); color: #1a1204;
    }
    button.quiet { background: transparent; color: #fde68a; font-weight: 600; }
    button:disabled { opacity: 0.6; cursor: default; }
    button:focus-visible { outline: 2px solid #fde68a; outline-offset: 2px; }
    progress { width: 100%; height: 6px; accent-color: #fbbf24; }
    .notes { flex-basis: 100%; margin: 4px 0 0; padding-left: 28px; color: #fef3c7; font-size: 12.5px; }
    .notes p { margin: 2px 0 6px; white-space: pre-wrap; }
    @media (max-width: 520px) {
      .bar { padding: 10px 12px; }
      .actions { flex-basis: 100%; }
      .actions button { flex: 1; }
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.off = onPluginUpdates(() => {
      this.tick += 1;
    });
  }

  disconnectedCallback(): void {
    this.off?.();
    this.off = null;
    super.disconnectedCallback();
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("client") && this.client) bindPluginUpdates(this.client);
    if (changed.has("pluginId")) {
      this.result = null;
      this.notesOpen = false;
    }
  }

  private async update_(version?: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.result = null;
    const name = this.pluginName || this.pluginId;
    try {
      const res = await startPluginUpdate(this.pluginId, version);
      if (res.status === "updated") {
        this.result = {
          kind: "ok",
          text: res.restartRequired
            ? `${name} ${res.version ?? ""} is installed — it starts at the next gateway restart.`
            : `${name} updated to ${res.version ?? "the new version"}${res.reloaded === "hot" ? " — running now, no restart needed" : ""}. Your settings and data are kept.`,
        };
        window.dispatchEvent(new CustomEvent("ib-plugin-updated", { detail: { id: this.pluginId, version: res.version } }));
      } else if (res.status === "needs-review") {
        this.result = { kind: "err", text: `${name}'s new version asks for new permissions. Review it on the Plugins page.` };
      } else {
        this.result = { kind: "ok", text: `${name} is already up to date.` };
      }
    } catch (err) {
      const e = err as { message?: string; details?: { code?: string; rolledBack?: boolean } };
      this.result = {
        kind: "err",
        text: e?.details?.rolledBack
          ? `The update didn't start, so InfiniBot put the previous version back (it's running as before). ${e.message ?? ""}`
          : `Update failed: ${e?.message ?? String(err)}`,
      };
    } finally {
      this.busy = false;
    }
  }

  render() {
    void this.tick;
    const snap = pluginUpdatesSnapshot();
    const info = snap.plugins[this.pluginId];
    const live = snap.progress[this.pluginId];
    const name = this.pluginName || this.pluginId;
    const icon = html`<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>`;
    if (live || this.busy) {
      const label = live ? (STAGE_LABEL[live.stage] ?? live.stage) : "Starting";
      const pct = live?.stage === "downloading" ? (live.pct ?? 0) : live ? 100 : 0;
      return html`<div class="bar" role="status" aria-live="polite" data-plugin-update-banner=${this.pluginId} data-stage=${live?.stage ?? "starting"}>
        ${icon}<span class="msg">Updating <b>${name}</b>${live?.version ? html` to <span class="new">${live.version}</span>` : nothing} · ${label}${live?.stage === "downloading" && live.pct != null ? ` ${live.pct}%` : "…"}</span>
        <progress max="100" .value=${pct} aria-label=${`Updating ${name}`}></progress>
      </div>`;
    }
    if (this.result) {
      return html`<div class="bar ${this.result.kind}" role="status" data-plugin-update-banner=${this.pluginId} data-result=${this.result.kind}>
        <span class="msg">${this.result.text}</span>
        <span class="actions">
          ${this.result.kind === "err" && info?.updateAvailable ? html`<button data-banner-retry @click=${() => void this.update_(info.latestVersion)}>Retry</button>` : nothing}
          <button class="quiet" @click=${() => (this.result = null)}>Dismiss</button>
        </span>
      </div>`;
    }
    if (!info?.updateAvailable || !info.latestVersion) return nothing;
    const notes = (info.changelog ?? []).filter((c) => c.notes);
    return html`<div class="bar" role="region" aria-label=${`${name} update`} data-plugin-update-banner=${this.pluginId}>
      ${icon}
      <span class="msg"><b>${name}</b> <span class="ver">${info.currentVersion ?? "?"} → <span class="new">${info.latestVersion}</span></span> is available.${info.lastFailure ? html` <span>The last try was rolled back: ${info.lastFailure}</span>` : nothing}</span>
      <span class="actions">
        ${notes.length ? html`<button class="quiet" aria-expanded=${String(this.notesOpen)} @click=${() => (this.notesOpen = !this.notesOpen)}>What's new</button>` : nothing}
        <button data-banner-update @click=${() => void this.update_(info.latestVersion)}>${info.lastFailure ? "Retry update" : "Update now"}</button>
      </span>
      ${this.notesOpen ? html`<div class="notes">${notes.map((c) => html`<b>${c.version}</b><p>${c.notes}</p>`)}</div>` : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "plugin-update-banner": PluginUpdateBanner;
  }
}
