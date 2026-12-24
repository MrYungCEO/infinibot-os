/**
 * <ib-chat-agent-mesh> — compact live agent mesh under the chat reply that
 * spawned sub-agents.
 *
 * Parent node (the replying agent) on the left, one node per spawned run on
 * the right, joined by connectors. Every node shows its provider logo, label,
 * live status (running pulse / verified / unverified / failed), progress or
 * current checkpoint, and elapsed time. Connectors animate only while a node
 * works; finished cards are fully static. Clicking a node opens the run's
 * detail / focus view. Collapsible; ~160-220 px tall.
 *
 * State comes from the shared AgentMeshStore (one subscription for all cards).
 */
import { LitElement, css, html, nothing, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import "../components/provider-logo.js";
import { renderBrandAvatar } from "./brand-avatar";
import {
  backendLogo,
  elapsedOf,
  isLiveTone,
  meshSummary,
  meshTone,
  progressLabel,
  TONE_LABELS,
  type SpawnRef,
} from "./agent-mesh-logic";
import { agentMeshStore } from "./agent-mesh-store";
import { openMeshPanel, openPanelLink } from "../chat-panels/panel-nav";

const ROW_H = 50;
const ROW_GAP = 10;
const MAX_ROWS = 4;
const collapsedCards = new Set<string>();

@customElement("ib-chat-agent-mesh")
export class ChatAgentMesh extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ attribute: false }) spawns: SpawnRef[] = [];
  /** Replying agent's name + logo key (null = InfiniBot mark). */
  @property() parentName = "Agent";
  @property() parentLogo: string | null = null;
  /** Stable id (the reply's turn id) so collapse survives re-renders. */
  @property() cardId = "";

  @state() private tick = 0;
  @state() private showAll = false;
  private off: (() => void) | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    const store = agentMeshStore();
    this.off = store.subscribe(() => this.tick++);
    store.attach(this.client);
    store.track(this.spawns.map((s) => s.runId));
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.off = null;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    const store = agentMeshStore();
    if (changed.has("client")) store.attach(this.client);
    if (changed.has("spawns")) store.track(this.spawns.map((s) => s.runId));
  }

  private get collapsed(): boolean {
    return collapsedCards.has(this.cardId);
  }

  private toggle() {
    if (this.collapsed) collapsedCards.delete(this.cardId);
    else collapsedCards.add(this.cardId);
    this.requestUpdate();
  }

  private open(s: SpawnRef) {
    const run = agentMeshStore().get(s.runId);
    window.dispatchEvent(
      new CustomEvent("infinibot:subagent-open-detail", {
        detail: { runId: s.runId, sessionKey: run?.sessionKey ?? s.childSessionKey },
      }),
    );
  }

  private logo(key: string | null, size: number) {
    return key
      ? html`<ib-provider-logo provider=${key} size=${size}></ib-provider-logo>`
      : renderBrandAvatar("am-brand", "");
  }

  render() {
    const store = agentMeshStore();
    const spawns = this.spawns;
    if (!spawns.length) return nothing;
    const summary = meshSummary(spawns, store.runs);
    const anyLive = spawns.some((s) => isLiveTone(meshTone(store.get(s.runId))));
    const visible = this.showAll ? spawns : spawns.slice(0, MAX_ROWS);
    const hidden = spawns.length - visible.length;
    const rows = visible.length;
    const h = rows * ROW_H + (rows - 1) * ROW_GAP;
    const midY = h / 2;
    return html`
      <section class="am ${anyLive ? "am--live" : "am--done"}" data-agent-mesh data-live=${anyLive ? "1" : "0"} aria-label="Agent mesh">
        <div class="am-headrow">
          <button class="am-head" aria-expanded=${this.collapsed ? "false" : "true"} @click=${() => this.toggle()}>
            <span class="am-head-ico">${icons.network}</span>
            <span class="am-title">Agent mesh</span>
            <span class="am-sum">${spawns.length} sub-agent${spawns.length === 1 ? "" : "s"}${summary ? ` · ${summary}` : ""}</span>
            <span class="am-chev ${this.collapsed ? "" : "am-chev--open"}">${icons.chevronDown}</span>
          </button>
          <span class="am-acts">
            <button class="am-act" type="button" data-mesh-action="panel" title="Open the live agent mesh in a panel" @click=${() => openMeshPanel()}>
              ${icons.layout}<span>Open panel</span>
            </button>
            <button class="am-act am-act--gold" type="button" data-mesh-action="map" title="Open the full agent mesh map" @click=${() => openPanelLink({ tab: "mesh", path: "/mesh", label: "Open full map" })}>
              ${icons.globe}<span>Open full map</span>
            </button>
          </span>
        </div>
        ${this.collapsed
          ? nothing
          : html`<div class="am-body" style="--am-h:${h}px">
              <div class="am-parent" title=${this.parentName}>
                <span class="am-logo am-logo--parent">${this.logo(this.parentLogo, 18)}</span>
                <span class="am-pname">${this.parentName}</span>
              </div>
              <svg class="am-wires" viewBox="0 0 48 ${h}" preserveAspectRatio="none" aria-hidden="true">
                ${visible.map((s, i) => {
                  const y = i * (ROW_H + ROW_GAP) + ROW_H / 2;
                  const tone = meshTone(store.get(s.runId));
                  return svg`<path class="am-wire am-wire--${tone} ${isLiveTone(tone) ? "am-wire--flow" : ""}" d="M0 ${midY} C 24 ${midY}, 24 ${y}, 48 ${y}"></path>`;
                })}
              </svg>
              <div class="am-kids">
                ${visible.map((s) => {
                  const run = store.get(s.runId);
                  const tone = meshTone(run);
                  const detail = progressLabel(run);
                  const elapsed = elapsedOf(run, store.now);
                  const label = run?.label && s.label === "Sub-agent" ? run.label : s.label;
                  return html`<button
                    class="am-node am-node--${tone}"
                    data-run=${s.runId}
                    data-tone=${tone}
                    title=${`${label} · ${TONE_LABELS[tone]}${detail ? ` · ${detail}` : ""}${elapsed ? ` · ${elapsed}` : ""} — open details`}
                    @click=${() => this.open(s)}
                  >
                    <span class="am-logo">${this.logo(backendLogo(run?.backend ?? s.backend), 16)}</span>
                    <span class="am-ntxt">
                      <span class="am-nlabel">${label}</span>
                      <span class="am-nsub">${[detail || (isLiveTone(tone) ? "Working" : "Finished"), elapsed].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span class="am-pill am-pill--${tone}" aria-label=${TONE_LABELS[tone]}><i></i>${TONE_LABELS[tone]}</span>
                  </button>`;
                })}
              </div>
            </div>
            ${hidden > 0 || this.showAll
              ? html`<button class="am-more" @click=${() => (this.showAll = !this.showAll)}>${this.showAll ? "Show fewer" : `+${hidden} more`}</button>`
              : nothing}`}
      </section>
    `;
  }

  static styles = css`
    :host { display: block; margin: 8px 0 2px; max-width: 640px; }
    .am { border: 1px solid var(--g-border, var(--border, rgba(255, 255, 255, 0.12))); border-radius: 14px; background: color-mix(in srgb, var(--text, #e8e8e8) 3%, var(--bg-elevated, var(--card, transparent))); overflow: hidden; color: var(--text); }
    .am-headrow { display: flex; align-items: center; gap: 6px; padding-right: 8px; }
    .am-headrow .am-head { flex: 1; min-width: 0; }
    .am-acts { display: inline-flex; align-items: center; gap: 6px; flex: none; }
    .am-act { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px 0 8px; border-radius: 999px; font: inherit; font-size: 11.5px; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; cursor: pointer; color: color-mix(in srgb, var(--text, #e8e8e8) 82%, transparent); background: color-mix(in srgb, var(--text, #e8e8e8) 5%, transparent); border: 1px solid color-mix(in srgb, var(--text, #e8e8e8) 13%, transparent); transition: border-color 0.16s, color 0.16s, background 0.16s; }
    .am-act svg { width: 13px; height: 13px; }
    .am-act:hover, .am-act:focus-visible { outline: none; color: var(--text-strong, var(--text)); border-color: color-mix(in srgb, var(--g-primary, var(--accent, #e8c15a)) 55%, transparent); }
    .am-act--gold { color: var(--g-primary, var(--accent, #e8c15a)); border-color: color-mix(in srgb, var(--g-primary, var(--accent, #e8c15a)) 38%, transparent); background: color-mix(in srgb, var(--g-primary, var(--accent, #e8c15a)) 9%, transparent); }
    .am-act--gold:hover { background: color-mix(in srgb, var(--g-primary, var(--accent, #e8c15a)) 16%, transparent); }
    .am-head { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; text-align: left; }
    .am-head-ico { display: inline-grid; width: 16px; height: 16px; color: var(--g-primary, var(--accent)); }
    .am-head-ico svg { width: 16px; height: 16px; }
    .am-title { font-size: 12.5px; font-weight: 700; letter-spacing: 0.01em; }
    .am-sum { flex: 1; min-width: 0; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .am-chev { display: inline-grid; width: 16px; height: 16px; color: var(--muted); transform: rotate(-90deg); transition: transform 0.15s; }
    .am-chev--open { transform: none; }
    .am-chev svg { width: 16px; height: 16px; }
    .am-body { display: grid; grid-template-columns: minmax(84px, 120px) 48px minmax(0, 1fr); align-items: center; padding: 8px 14px 16px; min-height: var(--am-h); }
    .am-parent { display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 0; }
    .am-pname { font-size: 12px; font-weight: 600; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .am-logo { width: 32px; height: 32px; flex: none; display: inline-grid; place-items: center; border-radius: 50%; overflow: hidden; box-sizing: border-box; background: color-mix(in srgb, var(--text, #e8e8e8) 9%, var(--bg-elevated, var(--card, #16181d))); border: 1px solid color-mix(in srgb, var(--text, #e8e8e8) 16%, transparent); color: var(--text-strong, var(--text)); }
    .am-logo--parent { width: 48px; height: 48px; border-color: color-mix(in srgb, var(--g-primary, var(--accent, #e8c15a)) 55%, transparent); }
    .am-logo ib-provider-logo { --sob-fg: var(--text-strong, var(--text, #fff)); width: 60%; height: 60%; }
    .am-brand { width: 100%; height: 100%; object-fit: contain; display: block; }
    .am-brand.chat-logo-avatar--mark { object-view-box: inset(18% 21% 23% 20.5%); }
    .am-wires { width: 48px; height: var(--am-h); overflow: visible; }
    .am-wire { fill: none; stroke-width: 1.6; vector-effect: non-scaling-stroke; stroke: color-mix(in srgb, var(--text, #e8e8e8) 28%, transparent); }
    .am-wire--verified { stroke: var(--ok, #5fd17a); }
    .am-wire--failed { stroke: var(--danger, #ef5b5b); }
    .am-wire--unverified { stroke: var(--warn, #f5b542); }
    .am-wire--flow { stroke: var(--g-primary, var(--accent, #e8c15a)); stroke-dasharray: 4 5; animation: am-flow 0.9s linear infinite; }
    @keyframes am-flow { to { stroke-dashoffset: -18; } }
    .am-kids { display: flex; flex-direction: column; gap: ${ROW_GAP}px; min-width: 0; }
    .am-node { height: ${ROW_H}px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 6px; min-width: 0; border-radius: 12px; border: 1px solid var(--g-border, var(--border, rgba(255, 255, 255, 0.12))); background: var(--g-surface, var(--card, transparent)); color: inherit; font: inherit; text-align: left; cursor: pointer; box-sizing: border-box; }
    .am-node:hover, .am-node:focus-visible { border-color: color-mix(in srgb, var(--g-primary, var(--accent)) 60%, transparent); outline: none; }
    .am-node--running, .am-node--reviewing { border-color: color-mix(in srgb, var(--g-primary, var(--accent, #e8c15a)) 45%, transparent); }
    .am-ntxt { display: flex; flex-direction: column; min-width: 0; flex: 1; line-height: 1.2; }
    .am-nlabel { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .am-nsub { font-size: 11.5px; margin-top: 2px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
    .am-pill { flex: none; display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 700; letter-spacing: 0.02em; background: color-mix(in srgb, var(--_c) 14%, transparent); color: color-mix(in srgb, var(--_c) 80%, var(--text)); --_c: var(--muted, #a3a3ad); }
    .am-pill i { width: 6px; height: 6px; border-radius: 50%; background: var(--_c); }
    .am-pill--running, .am-pill--reviewing { --_c: var(--g-primary, var(--accent, #e8c15a)); }
    .am-pill--running i, .am-pill--reviewing i { animation: am-pulse 1.4s ease-in-out infinite; }
    .am-pill--verified { --_c: var(--ok, #5fd17a); }
    .am-pill--unverified { --_c: var(--warn, #f5b542); }
    .am-pill--failed { --_c: var(--danger, #ef5b5b); }
    .am-pill--waiting { --_c: #7da3ff; }
    @keyframes am-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.7); } }
    .am-more { display: block; width: 100%; padding: 6px; border: 0; border-top: 1px solid var(--g-border, var(--border, rgba(255, 255, 255, 0.1))); background: none; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
    @media (max-width: 560px) {
      .am-headrow { flex-wrap: wrap; padding: 0 0 8px; }
      .am-headrow .am-head { flex-basis: 100%; }
      .am-acts { padding: 0 12px; }
      .am-body { grid-template-columns: 64px 28px minmax(0, 1fr); padding: 2px 8px 10px; }
      .am-wires { width: 28px; }
      .am-pname { font-size: 11px; }
      .am-logo--parent { width: 34px; height: 34px; }
      /* Narrow: the pill collapses to its coloured dot (status stays in the node title + aria-label). */
      .am-pill { font-size: 0; gap: 0; padding: 4px; }
      .am-pill i { width: 8px; height: 8px; }
      .am-sum { white-space: normal; }
      .am-node { padding: 0 6px 0 4px; gap: 6px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .am-wire--flow, .am-pill i { animation: none !important; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-chat-agent-mesh": ChatAgentMesh;
  }
}
