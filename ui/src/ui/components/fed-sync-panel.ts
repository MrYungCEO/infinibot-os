/**
 * <ib-fed-sync-panel> — per-device sync status for the federation (Fleet page).
 *
 * Reads `federation.sync.status` every 10 s: connection + heartbeat lag, the
 * master→device round-trip check, offline-copy (replica) sync and when the
 * device's window last opened the master's live data. "Run check" calls
 * `federation.sync.check`. Problems are listed in plain words; the master
 * alerts the owner on Telegram when a device fails for 5+ minutes.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { gatewayCall } from "../gateway-client.js";
import { getThisDevice } from "../federation-this-device.js";

interface DeviceSync {
  satelliteId?: string;
  nodeId?: string;
  name: string;
  hostname?: string;
  platform?: string;
  state: "online" | "offline";
  lastSeenAt?: number | null;
  heartbeatLagMs?: number | null;
  synthetic?: { at: number; ok: boolean; rttMs?: number; error?: string } | null;
  replica?: { lastSyncAt: number; ok: boolean; error?: string } | null;
  liveView?: { lastOpenedAt: number; count: number } | null;
  health: "ok" | "degraded" | "failing" | "offline";
  problems: string[];
}

interface SyncStatus {
  role: string;
  devices: DeviceSync[];
  model: string;
  checkedAt: number;
}

export function ago(ts?: number | null, now = Date.now()): string {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

const HEALTH_LABEL: Record<DeviceSync["health"], string> = {
  ok: "In sync",
  degraded: "Degraded",
  failing: "Failing",
  offline: "Offline",
};

@customElement("ib-fed-sync-panel")
export class FedSyncPanel extends LitElement {
  @state() private data: SyncStatus | null = null;
  @state() private error: string | null = null;
  @state() private checking = false;
  private timer: number | null = null;

  static styles = css`
    :host {
      display: block;
      font-family: var(--glass-font, Inter, system-ui, sans-serif);
      color: var(--glass-fg, #f4f1ea);
    }
    .panel {
      position: relative;
      border-radius: 20px;
      padding: 18px 20px;
      background: var(--glass-2, rgba(24, 22, 19, 0.56));
      box-shadow: var(--glass-elev-2, 0 8px 30px rgba(0, 0, 0, 0.35));
      border: 1px solid color-mix(in srgb, var(--glass-gold, #fbbf24) 16%, transparent);
    }
    .head {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .eyebrow {
      font-size: 11px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--glass-gold, #fbbf24);
      font-weight: 700;
    }
    h3 {
      margin: 4px 0 2px;
      font-size: 18px;
      font-weight: 800;
    }
    .lede {
      margin: 0;
      font-size: 13px;
      color: var(--glass-fg-2, rgba(244, 241, 234, 0.72));
      max-width: 70ch;
    }
    .spacer {
      flex: 1;
    }
    button {
      font: inherit;
      font-size: 13px;
      font-weight: 700;
      border-radius: 12px;
      padding: 9px 14px;
      min-height: 40px;
      border: 0;
      cursor: pointer;
      color: #0b0906;
      background: var(--glass-gold, #fbbf24);
      transition: transform 140ms ease;
    }
    button:hover {
      transform: translateY(-1px);
    }
    button:active {
      transform: scale(0.97);
    }
    button:focus-visible {
      outline: 2px solid var(--glass-gold, #fbbf24);
      outline-offset: 2px;
    }
    button[disabled] {
      opacity: 0.6;
      cursor: progress;
    }
    .rows {
      display: grid;
      gap: 10px;
      margin-top: 14px;
    }
    .row {
      display: grid;
      grid-template-columns: minmax(160px, 1.2fr) repeat(4, minmax(110px, 1fr));
      gap: 12px;
      align-items: center;
      padding: 12px 14px;
      border-radius: 14px;
      background: var(--glass-3, rgba(30, 27, 23, 0.66));
    }
    .row.bad {
      box-shadow: inset 0 0 0 1px rgba(255, 138, 122, 0.35);
    }
    .name {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      min-width: 0;
    }
    .name span.n {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      flex: none;
      background: #6fe3a4;
      box-shadow: 0 0 10px #6fe3a4;
    }
    .dot.degraded {
      background: #ffc46b;
      box-shadow: 0 0 10px #ffc46b;
    }
    .dot.failing {
      background: #ff8a7a;
      box-shadow: 0 0 10px #ff8a7a;
    }
    .dot.offline {
      background: rgba(244, 241, 234, 0.32);
      box-shadow: none;
    }
    .cell .k {
      font-size: 10.5px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--glass-fg-3, rgba(244, 241, 234, 0.6));
    }
    .cell .v {
      font-size: 13px;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    .chip {
      font-size: 11px;
      font-weight: 700;
      border-radius: 999px;
      padding: 2px 8px;
      background: rgba(111, 227, 164, 0.12);
      color: #6fe3a4;
    }
    .chip.degraded {
      background: rgba(255, 196, 107, 0.12);
      color: #ffc46b;
    }
    .chip.failing {
      background: rgba(255, 138, 122, 0.14);
      color: #ff8a7a;
    }
    .chip.offline {
      background: rgba(244, 241, 234, 0.08);
      color: rgba(244, 241, 234, 0.7);
    }
    .chip.me {
      background: color-mix(in srgb, var(--glass-gold, #fbbf24) 16%, transparent);
      color: var(--glass-gold, #fbbf24);
    }
    .problems {
      grid-column: 1 / -1;
      margin: 0;
      padding-left: 18px;
      font-size: 12.5px;
      color: #ffb4a8;
    }
    .empty,
    .err {
      margin-top: 14px;
      font-size: 13px;
      color: var(--glass-fg-2, rgba(244, 241, 234, 0.72));
    }
    .err {
      color: #ffb4a8;
    }
    @media (max-width: 760px) {
      .row {
        grid-template-columns: 1fr 1fr;
      }
      .name {
        grid-column: 1 / -1;
      }
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.timer = window.setInterval(() => void this.load(), 10_000);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
  }

  private async load(): Promise<void> {
    try {
      this.data = await gatewayCall<SyncStatus>("federation.sync.status", {});
      this.error = null;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private async check(): Promise<void> {
    this.checking = true;
    try {
      this.data = await gatewayCall<SyncStatus>("federation.sync.check", {});
      this.error = null;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.checking = false;
    }
  }

  private renderRow(d: DeviceSync) {
    const me = getThisDevice();
    const isMe = Boolean(me?.nodeId && me.nodeId === d.nodeId);
    const rtt = d.synthetic
      ? d.synthetic.ok
        ? `${d.synthetic.rttMs ?? "?"} ms · ${ago(d.synthetic.at)}`
        : `failed · ${ago(d.synthetic.at)}`
      : "not run yet";
    return html`
      <div class="row ${d.health === "failing" || d.health === "offline" ? "bad" : ""}" data-device=${d.nodeId ?? d.name}>
        <div class="name">
          <span class="dot ${d.health}" aria-hidden="true"></span>
          <span class="n" title=${d.hostname ?? ""}>${d.name}</span>
          <span class="chip ${d.health}">${HEALTH_LABEL[d.health]}</span>
          ${isMe ? html`<span class="chip me">This device</span>` : nothing}
        </div>
        <div class="cell">
          <div class="k">Link</div>
          <div class="v">
            ${d.state === "online"
              ? `Heartbeat ${ago(d.lastSeenAt)}`
              : `Last seen ${ago(d.lastSeenAt)}`}
          </div>
        </div>
        <div class="cell">
          <div class="k">Round trip</div>
          <div class="v">${rtt}</div>
        </div>
        <div class="cell">
          <div class="k">Live view</div>
          <div class="v">
            ${d.liveView ? `Opened ${ago(d.liveView.lastOpenedAt)}` : "Not opened yet"}
          </div>
        </div>
        <div class="cell">
          <div class="k">Offline copy</div>
          <div class="v">
            ${d.replica
              ? d.replica.ok
                ? `Synced ${ago(d.replica.lastSyncAt)}`
                : `Failed ${ago(d.replica.lastSyncAt)}`
              : "No sync yet"}
          </div>
        </div>
        ${d.problems.length
          ? html`<ul class="problems">
              ${d.problems.map((p) => html`<li>${p}</li>`)}
            </ul>`
          : nothing}
      </div>
    `;
  }

  render() {
    const devices = this.data?.devices ?? [];
    return html`
      <section class="panel" aria-label="Federation sync status">
        <div class="head">
          <div>
            <div class="eyebrow">Sync & parity</div>
            <h3>Every device, same data</h3>
            <p class="lede">
              ${this.data?.model ??
              "The master is the source of truth. Satellites show its data live, like its Tailscale link."}
            </p>
          </div>
          <span class="spacer"></span>
          <button @click=${() => void this.check()} ?disabled=${this.checking}>
            ${this.checking ? "Checking…" : "Run check now"}
          </button>
        </div>
        ${this.error ? html`<div class="err">Couldn't load sync status: ${this.error}</div>` : nothing}
        ${!this.error && this.data && devices.length === 0
          ? html`<div class="empty">
              ${this.data.role === "master"
                ? "No satellites paired yet. Pair one from Federation › Add device."
                : "This gateway is not a federation master."}
            </div>`
          : nothing}
        <div class="rows">${devices.map((d) => this.renderRow(d))}</div>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-fed-sync-panel": FedSyncPanel;
  }
}
