/**
 * <infinibot-orb-cards> — the data overlay (desktop orb phase 3).
 *
 * Glass cards with a black/gold/ivory gradient outline that appear while agents
 * act: projects, tasks, clients, connected apps, notes, or any items an agent
 * sends with overlay_cards. Click-through surface; each card auto-dismisses.
 */

import { LitElement, css, html, nothing, svg, unsafeCSS } from "lit";
import { customElement, state } from "lit/decorators.js";
import { GatewayBrowserClient } from "../gateway.js";
import { CARD_SOURCES, cardErrorText, normalizeCardRequest, pushCard, toCardItems, type CardItem, type CardKind, type CardRequest } from "./cards-model.js";
import { APPEARANCE_CHANGED_EVENT, APPEARANCE_CACHE_KEY, materialVars, orbMaterial, parseAppearance, readCachedAppearance } from "./orb-appearance.js";
import { createOrbHost, type HostMessage, type OrbHost } from "./orb-host.js";
import { orbCredentials, parseOrbHash, readSavedControlSettings } from "./orb-model.js";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

const icon = (kind: CardKind) => {
  const p: Record<CardKind, ReturnType<typeof svg>> = {
    projects: svg`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`,
    tasks: svg`<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/>`,
    clients: svg`<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 3-5 5.5-5s4.7 1.8 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 14.2c2.4.2 4.2 1.9 5 4.8"/>`,
    apps: svg`<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><path d="M16.5 13.5v6M13.5 16.5h6"/>`,
    notes: svg`<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>`,
    activity: svg`<path d="M3 12h4l3-7 4 14 3-7h4"/>`,
    custom: svg`<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/>`,
  };
  return svg`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p[kind]}</svg>`;
};

interface LiveCard extends CardRequest {
  loading?: boolean;
  error?: string;
  leaving?: boolean;
}

@customElement("infinibot-orb-cards")
export class InfinibotOrbCards extends LitElement {
  @state() private cards: LiveCard[] = [];
  private host!: OrbHost;
  private client: GatewayBrowserClient | null = null;
  private timers = new Map<string, number>();
  /** Resolves on the gateway hello: cards can arrive before the socket is up. */
  private ready: Promise<void> = Promise.resolve();

  connectedCallback(): void {
    super.connectedCallback();
    this.host = createOrbHost();
    this.host.onMessage((m) => this.onHost(m));
    this.applyAppearance(readCachedAppearance());
    window.addEventListener("storage", this.onStorage);
    const { token, password } = orbCredentials(parseOrbHash(location.hash), readSavedControlSettings());
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    let ready!: () => void;
    this.ready = new Promise<void>((r) => (ready = r));
    this.client = new GatewayBrowserClient({
      url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`,
      token,
      password,
      clientName: "infinibot-control-ui",
      mode: "webchat",
      instanceId: `orb-cards-${Math.random().toString(36).slice(2, 8)}`,
      onHello: () => {
        ready();
        void this.fetchAppearance();
      },
      // Desktop app (Windows/macOS): cards arrive as a gateway event. On
      // Hyprland the shell delivers them, so only the Electron host listens.
      onEvent: (evt) => {
        if (evt.event === APPEARANCE_CHANGED_EVENT) void this.fetchAppearance();
        if (evt.event === "desktopOrb.cards" && this.host.kind === "electron") this.onHost({ type: "event", event: "cards", payload: evt.payload });
      },
    });
    this.client.start();
    this.host.post("hello");
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("storage", this.onStorage);
    this.client?.stop();
    for (const t of this.timers.values()) clearTimeout(t);
  }

  /** Same glass material as the orb, from the shared appearance pref. */
  private applyAppearance(raw: unknown): void {
    for (const [k, v] of Object.entries(materialVars(orbMaterial(parseAppearance(raw), "desktop")))) this.style.setProperty(k, v);
  }

  private onStorage = (e: StorageEvent) => {
    if (e.key === APPEARANCE_CACHE_KEY) this.applyAppearance(readCachedAppearance());
  };

  private async fetchAppearance(): Promise<void> {
    try {
      this.applyAppearance(await this.client!.request("ui.appearance.get", {}));
    } catch {
      /* older gateway: keep the cached look */
    }
  }

  private onHost(m: HostMessage): void {
    if (m.type !== "event" || m.event !== "cards") return;
    const payload = m.payload as { cards?: unknown[] } | unknown;
    const list = Array.isArray((payload as { cards?: unknown[] })?.cards) ? (payload as { cards: unknown[] }).cards : [payload];
    for (const raw of list) {
      const card = normalizeCardRequest(raw);
      if (card) void this.add(card);
    }
  }

  /** Also callable directly (tests, Electron preload). */
  async add(card: CardRequest): Promise<void> {
    const src = CARD_SOURCES[card.kind];
    const live: LiveCard = { ...card, loading: !card.items && Boolean(src) };
    this.cards = pushCard(this.cards, live) as LiveCard[];
    this.schedule(live);
    if (!live.loading || !src) return;
    try {
      await Promise.race([this.ready, new Promise((r) => setTimeout(r, 8000))]);
      const res = await this.client!.request(src.method, { ...(src.params ?? {}), ...(card.projectId ? { projectId: card.projectId } : {}) });
      const items = toCardItems(card.kind, res, { query: card.query, projectId: card.projectId });
      this.patch(card.id, { items, loading: false });
    } catch (e) {
      this.patch(card.id, { loading: false, error: String((e as Error).message ?? e) });
    }
  }

  private patch(id: string, p: Partial<LiveCard>): void {
    this.cards = this.cards.map((c) => (c.id === id ? { ...c, ...p } : c));
  }

  private schedule(card: CardRequest): void {
    clearTimeout(this.timers.get(card.id));
    this.timers.set(
      card.id,
      window.setTimeout(() => {
        this.patch(card.id, { leaving: true });
        window.setTimeout(() => {
          this.cards = this.cards.filter((c) => c.id !== card.id);
          this.timers.delete(card.id);
          if (!this.cards.length) this.host.post("cards-empty");
        }, 220);
      }, card.ttlMs ?? 9000),
    );
  }

  private row(it: CardItem) {
    return html`<li class="row ${it.status ?? "muted"}">
      <span class="dot" aria-hidden="true"></span>
      <span class="txt"><b>${it.title}</b>${it.subtitle ? html`<small>${it.subtitle}</small>` : nothing}</span>
      ${it.meta ? html`<span class="meta">${it.meta}</span>` : nothing}
      ${it.progress !== undefined ? html`<span class="bar" style="--p:${it.progress}"></span>` : nothing}
    </li>`;
  }

  render() {
    return html`<div class="stack" aria-live="polite">
      ${this.cards.map(
        (c, i) => html`<article class="card ${c.leaving ? "leaving" : ""}" style="--i:${i}">
          <header>
            <span class="ic">${icon(c.kind)}</span>
            <span class="head"><b>${c.title}</b>${c.agent || c.action ? html`<small>${[c.agent, c.action].filter(Boolean).join(" · ")}</small>` : nothing}</span>
            <span class="live" aria-hidden="true"></span>
          </header>
          ${c.loading
            ? html`<div class="shimmer" aria-label="Loading"><i></i><i></i><i></i></div>`
            : c.error
              ? html`<p class="empty" title=${c.error}>${cardErrorText(c.error)}</p>`
              : c.items?.length
                ? html`<ul>${c.items.map((it) => this.row(it))}</ul>`
                : c.kind === "activity"
                  ? nothing
                  : html`<p class="empty">Nothing here yet</p>`}
        </article>`,
      )}
    </div>`;
  }

  static styles = css`
    :host {
      --gold: var(--g-primary, #fbbf24);
      --ivory: #fff;
      --ink: #0a0908;
      --ease: ${unsafeCSS(EASE)};
      /* Clear glass (orb-appearance.ts): graphite tint with a WCAG floor vs a white wallpaper. */
      --og-fill: rgb(22 22 26 / var(--og-fill-a, 0.62));
      --og-raise: rgba(255, 255, 255, 0.1);
      --og-spec: linear-gradient(155deg, rgba(255, 255, 255, 0.62), rgba(255, 255, 255, 0.16) 26%, rgba(255, 255, 255, 0.04) 56%, rgba(255, 255, 255, 0.2) 100%);
      position: fixed;
      inset: 0;
      padding: 18px;
      box-sizing: border-box;
      pointer-events: none;
      font-family: "SF Pro Text", Inter, -apple-system, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
      color: var(--ivory);
      -webkit-font-smoothing: antialiased;
    }
    @media (prefers-reduced-transparency: reduce) {
      :host { --og-fill: rgb(18 18 21 / 0.97); }
    }
    .stack { display: flex; flex-direction: column; gap: 12px; align-items: stretch; }
    .card {
      position: relative;
      border-radius: 26px;
      padding: 14px 14px 12px;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0) 42%), var(--og-fill);
      -webkit-backdrop-filter: blur(var(--og-blur, 12px)) saturate(170%);
      backdrop-filter: blur(var(--og-blur, 12px)) saturate(170%);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24), 0 6px 14px rgba(0, 0, 0, 0.26);
      animation: in 240ms var(--ease) both;
      animation-delay: calc(var(--i) * 30ms);
    }
    /* specular edge: bright top-left hairline */
    .card::before {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      padding: 1px;
      background: var(--og-spec);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask-composite: exclude;
      pointer-events: none;
    }
    .card.leaving { animation: out 200ms var(--ease) both; }
    @keyframes in { from { opacity: 0; transform: translateX(28px) scale(0.98); } }
    @keyframes out { to { opacity: 0; transform: translateX(28px); } }
    header { display: flex; align-items: center; gap: 10px; margin: 0 2px 10px; }
    .ic { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; color: var(--ink); background: linear-gradient(140deg, color-mix(in srgb, var(--gold) 50%, #fff), var(--gold) 55%, color-mix(in srgb, var(--gold) 70%, #6b4a10)); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5); flex: none; }
    .head { display: grid; gap: 2px; flex: 1; min-width: 0; }
    .head b { font-size: 14.5px; font-weight: 650; letter-spacing: -0.005em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .head small { font-size: 11.5px; color: rgba(255, 255, 255, 0.78); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .live { width: 7px; height: 7px; border-radius: 50%; background: var(--gold); box-shadow: 0 0 8px color-mix(in srgb, var(--gold) 70%, transparent); animation: pulse 1.6s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: 0.35; } }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
    .row { position: relative; display: grid; grid-template-columns: 8px 1fr auto; gap: 10px; align-items: center; padding: 8px 12px; border-radius: 16px; background: var(--og-raise); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1); overflow: hidden; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: rgba(255, 255, 255, 0.4); }
    .row.ok .dot { background: var(--gold); }
    .row.warn .dot { background: #f3d9a4; box-shadow: 0 0 0 2px rgba(243, 217, 164, 0.25); }
    .txt { display: grid; min-width: 0; }
    .txt b { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .txt small { font-size: 11.5px; color: rgba(255, 255, 255, 0.72); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: 11.5px; font-weight: 600; color: rgba(255, 255, 255, 0.86); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .bar { position: absolute; left: 0; bottom: 0; height: 2px; width: calc(var(--p) * 100%); background: linear-gradient(90deg, var(--gold), #fff); }
    .empty { margin: 2px 2px 0; font-size: 12.5px; color: rgba(255, 255, 255, 0.78); }
    .shimmer { display: grid; gap: 6px; }
    .shimmer i { display: block; height: 32px; border-radius: 16px; background: linear-gradient(90deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.05)); background-size: 200% 100%; animation: sh 1.2s linear infinite; }
    @keyframes sh { to { background-position: -200% 0; } }
    @media (prefers-reduced-motion: reduce) {
      *, *::before { animation: none !important; transition: none !important; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "infinibot-orb-cards": InfinibotOrbCards;
  }
}
