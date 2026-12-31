/**
 * Plugins page — paid plugins: catalog extras (Recommended, badges), the
 * Purchases tab ("Your plan" + what's included) and the locked-plugin call-out.
 *
 * One product, one plan: there is no account to link. Every paid first-party
 * plugin is included in Pro, so a locked one offers ONE action, "Upgrade to Pro"
 * (the in-app checkout on Cloud, the one pricing page elsewhere). After the
 * checkout opens the page re-checks the plan every 15 s for 10 minutes, so the
 * plugin unlocks on its own. Members who linked before the switch keep their
 * stored licence: the gateway uses it silently and it shows as "Included".
 */
import "../../components/upsell-visual";
import { html, nothing, type TemplateResult } from "lit";
import "../../components/plan-card.js";
import type { GatewayBrowserClient } from "../../gateway.js";
import { startUpgrade } from "../../learn-content/gate.js";
import { refreshPlan } from "../../lib/plan-store.js";
import type {
  CatalogPluginUi,
  EntitlementSummary,
  PluginCatalog,
  PluginSummary,
} from "./api.js";

type Host = {
  rpc: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
  update: () => void;
  refresh: () => Promise<void>;
  plugins: () => PluginSummary[];
  open: (id: string) => void;
  client: () => GatewayBrowserClient | null;
  openUpgradeModal?: (pluginId: string) => void;
};

/** What a card says about price: exactly one of Free / Included / Owned / Buy. */
export type PriceTag = { kind: "free" | "included" | "owned" | "buy"; label: string; title: string };

export function priceTag(p: PluginSummary): PriceTag | null {
  const a = p.access;
  // Hosted cloud: a plugin the plan doesn't allow shows the cloud badge instead.
  if (p.cloud && !p.cloud.loadable) return null;
  if (!a || !a.requires.purchase) return { kind: "free", label: "Free", title: "Free plugin" };
  if (a.loadable) {
    const bought = a.source === "purchase" || a.source === "sandbox";
    return bought
      ? { kind: "owned", label: "Owned", title: sourceLabel(a.source) }
      : { kind: "included", label: includedLabel(a.source), title: a.source ? sourceLabel(a.source) : "Included in your plan" };
  }
  return {
    kind: "buy",
    label: "Pro",
    title: a.reason ?? "Paid plugin",
  };
}

const WATCH_EVERY_MS = 15_000;
const WATCH_FOR_MS = 10 * 60_000;

const ICON = {
  lock: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>`,
  crown: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 7 4.5 4L12 4l4.5 7L21 7l-2 12H5L3 7Z" /></svg>`,
  link: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>`,
  check: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>`,
  spark: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></svg>`,
  refresh: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>`,
  external: html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" /></svg>`,
};
export const PURCHASE_ICONS = ICON;

const SOURCE_LABEL: Record<string, string> = {
  purchase: "Purchased",
  sandbox: "Test purchase",
  admin: "Included (admin)",
  "admin:owner": "Owner licence",
  "plan:pro": "Included in your Suite Pro plan",
  "plan:agency": "Included in your Agency plan",
  "plan:ceo": "Included in your Pro plan",
  "plan:vip": "Included with your plan",
  "plan:gold": "Included in your Pro plan",
  "plan:owner": "Included in your Pro plan",
};

const OWNED_SOURCES = new Set(["purchase", "sandbox"]);

/** Cover/price badge for a plan unlock ("Included in your Pro plan"). */
export function includedLabel(src: string | undefined): string {
  return src && /^plan:(ceo|gold|owner)$/.test(src) ? "Included in your Pro plan" : "Pro · Included";
}

export function sourceLabel(src: string | undefined): string {
  return (src && SOURCE_LABEL[src]) || "Unlocked";
}

/** Decode an old sign-in return fragment (`#kv=…`), or null. Exported for tests. */
export function parseReturnFragment(hash: string): {
  token: string;
  refreshToken?: string;
  apiUrl?: string;
  state?: string | null;
  plugin?: string | null;
} | null {
  const m = /(?:^#|&)kv=([A-Za-z0-9_-]+)/.exec(hash);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join(""),
    );
    const v = JSON.parse(json) as Record<string, unknown>;
    if (typeof v.token !== "string") return null;
    return {
      token: v.token,
      refreshToken: typeof v.refreshToken === "string" ? v.refreshToken : undefined,
      apiUrl: typeof v.apiUrl === "string" ? v.apiUrl : undefined,
      state: typeof v.state === "string" ? v.state : null,
      plugin: typeof v.plugin === "string" ? v.plugin : null,
    };
  } catch {
    return null;
  }
}

export class PluginPurchases {
  catalog: PluginCatalog | null = null;
  summary: EntitlementSummary | null = null;
  busy: string | null = null;
  note: { kind: "ok" | "error" | "info"; text: string } | null = null;
  /** Plugin bought in the browser that we're waiting to unlock. */
  watching: { id: string; until: number } | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: Host) {}

  byId(id: string): CatalogPluginUi | undefined {
    return this.catalog?.plugins.find((p) => p.id === id);
  }

  async load(): Promise<void> {
    try {
      const [catalog, summary] = await Promise.all([
        this.host.rpc<PluginCatalog>("plugins.catalog").catch(() => null),
        this.host.rpc<EntitlementSummary>("plugins.entitlements.status").catch(() => null),
      ]);
      if (catalog) this.catalog = catalog;
      if (summary) this.summary = summary;
      this.host.update();
    } catch {
      /* older gateway: no catalog — the page works without it */
    }
  }

  /**
   * An old sign-in link landed here (`#kv=…` from the retired account page):
   * drop it from the address bar. Nothing is imported, nothing is asked.
   */
  consumeReturnFragment(): void {
    if (!parseReturnFragment(window.location.hash)) return;
    const url = new URL(window.location.href);
    url.hash = "";
    window.history.replaceState(window.history.state, "", url.toString());
  }

  get linked(): boolean {
    return Boolean(this.summary?.linked);
  }

  /** Every gated plugin unlocks with Suite Pro ($49/mo · InfiniBot + RoboVoice + FlyPic). */
  buy(id: string): void {
    if (this.host.openUpgradeModal) {
      this.host.openUpgradeModal(id);
      return;
    }
    startUpgrade("pro", `plugins:${id}`);
    const name = this.host.plugins().find((p) => p.id === id)?.name ?? id;
    this.note = { kind: "info", text: `Finish upgrading to Suite Pro ($49/mo · InfiniBot + RoboVoice + FlyPic) in the checkout that opened. ${name} and every other Pro plugin unlock here once activated.` };
    this.watch(id);
    this.host.update();
  }

  /** After a purchase in the browser: re-sync until the plugin unlocks (or 10 min). */
  watch(id: string): void {
    this.stopWatching();
    this.watching = { id, until: Date.now() + WATCH_FOR_MS };
    const tick = async () => {
      const w = this.watching;
      if (!w) return;
      try {
        // Desktop: re-mint the signed-in account's plan token; then every source.
        await refreshPlan().catch(() => undefined);
        await Promise.allSettled([
          this.host.rpc("plugins.account.refresh"),
          this.linked ? this.host.rpc("plugins.entitlements.refresh") : Promise.resolve(null),
        ]);
        await this.host.refresh();
        await this.load();
      } catch {
        // gateway restarting after an unlock: next tick
      }
      const p = this.host.plugins().find((x) => x.id === w.id);
      if (p?.access?.loadable) {
        this.note = { kind: "ok", text: `${p.name} is unlocked. Turn it on whenever you like.` };
        this.stopWatching();
        this.host.update();
        return;
      }
      if (Date.now() > w.until) {
        this.note = { kind: "info", text: "Still waiting for the upgrade to go through. Press Refresh plan on the Purchases tab once it has." };
        this.stopWatching();
        this.host.update();
        return;
      }
      this.watchTimer = setTimeout(() => void tick(), WATCH_EVERY_MS);
    };
    this.watchTimer = setTimeout(() => void tick(), WATCH_EVERY_MS);
  }

  stopWatching(): void {
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = null;
    this.watching = null;
  }

  /** <ib-plan-card> re-checked the plan: reload what's unlocked. */
  async afterPlanChange(): Promise<void> {
    await this.host.refresh();
    await this.load();
    this.host.update();
  }

  // ── render ─────────────────────────────────────────────────────────

  renderNote(): TemplateResult | typeof nothing {
    if (!this.note) return nothing;
    return html`<div class="pu-note k-${this.note.kind}" role=${this.note.kind === "error" ? "alert" : "status"} data-purchase-note>
      <span>${this.note.text}</span>
      <button class="pm-link" @click=${() => { this.note = null; this.host.update(); }}>Dismiss</button>
    </div>`;
  }

  /** Recommended-for-you strip above the Installed results. */
  renderRecommended(renderCard: (p: PluginSummary) => TemplateResult): TemplateResult | typeof nothing {
    const c = this.catalog;
    if (!c?.recommended.length) return nothing;
    const plugins = c.recommended
      .map((id) => this.host.plugins().find((p) => p.id === id))
      .filter((p): p is PluginSummary => Boolean(p));
    if (!plugins.length) return nothing;
    const reasons = this.byId(plugins[0].id)?.recommended?.reasons ?? [];
    return html`<section class="pm-section pu-reco" aria-labelledby="reco-h" data-recommended>
      <div class="pm-section-head">
        <div>
          <h2 id="reco-h" class="pm-section-title"><span class="pu-ic">${ICON.spark}</span>Recommended for you</h2>
          <p class="pm-section-blurb">${c.profile.source === "onboarding"
            ? `Picked from what you told InfiniBot during setup${c.profile.useCases.length ? ` (${c.profile.useCases.slice(0, 3).join(", ")})` : ""}.`
            : reasons[0] ?? "A good place to start."}</p>
        </div>
      </div>
      <div class="pm-grid">${plugins.slice(0, 4).map((p) => renderCard(p))}</div>
    </section>`;
  }

  /** Cover badges: New, and exactly one of Free / Included / Owned / Buy. */
  renderBadges(p: PluginSummary): TemplateResult | typeof nothing {
    const isNew = this.byId(p.id)?.badges.includes("new");
    const parts: TemplateResult[] = [];
    if (isNew) parts.push(html`<span class="pu-badge b-new" data-badge="new">New</span>`);
    // status "free" on a paid plugin = the hosted cloud plan governs it (no separate gate here).
    const tag = p.access?.requires.purchase && p.access.status === "free" ? null : priceTag(p);
    if (tag) {
      const cls = tag.kind === "buy" ? "b-paid" : tag.kind === "free" ? "b-free" : "b-owned";
      const icon = tag.kind === "buy" ? ICON.lock : tag.kind === "included" ? ICON.crown : tag.kind === "owned" ? ICON.check : nothing;
      parts.push(html`<span class="pu-badge ${cls}" data-badge=${tag.kind} title=${tag.title}>${icon}${tag.label}</span>`);
    }
    return parts.length ? html`<span class="pu-cover-badges">${parts}</span>` : nothing;
  }

  /** Detail page: the lock / ownership call-out for a gated plugin. */
  renderAccessCallout(p: PluginSummary): TemplateResult | typeof nothing {
    const a = p.access;
    if (!a || !a.requires.purchase || a.status === "free") return nothing;
    if (a.loadable) {
      return html`<div class="pu-callout k-owned" data-access-callout="owned">
        <span class="pu-callout-ic">${a.source?.startsWith("plan:") || a.source === "admin:owner" ? ICON.crown : ICON.check}</span>
        <div class="pu-callout-main">
          <strong>${sourceLabel(a.source)}</strong>
          <p>${a.status === "grace"
            ? `InfiniBot can't reach your account right now, so it is using your saved purchase until ${a.graceEndsAt ? new Date(a.graceEndsAt).toLocaleDateString() : "the grace period ends"}.`
            : a.source === "admin:owner"
              ? "Unlocked by this machine's signed owner licence. Turn it on whenever you like."
              : "Verified with your account. Turn it on whenever you like."}</p>
        </div>
      </div>`;
    }
    return html`<div class="pu-callout k-paid" data-access-callout="paid">
      <ib-upsell-visual class="pu-callout-shot" key=${`plugin:${p.id}`} size="thumb" caption="off" style="flex:none;width:132px"></ib-upsell-visual>
      <div class="pu-callout-main">
        <strong>${a.status === "expired" ? "Your Suite License expired" : "Suite Pro ($49/mo) · Unlocks InfiniBot + RoboVoice + FlyPic"}</strong>
        <p>${a.status === "expired"
          ? "Your saved Suite License is out of date. Renew at cloud.infinibotos.com/pricing or paste a new Suite License Key."
          : "One Unified License = InfiniBot + RoboVoice + FlyPic. Upgrade to Suite Pro ($49/mo) or Agency ($199/mo), or paste your Suite License Key to unlock all 6 Pro plugins."}</p>
      </div>
      <div class="pu-callout-actions">
        <button class="pm-action primary" data-buy=${p.id} data-upgrade-pro=${p.id} @click=${() => this.buy(p.id)}>Upgrade / Activate Key</button>
      </div>
    </div>`;
  }

  /** In-context upsell when a locked plugin's own page is opened. */
  renderLockedPage(p: PluginSummary): TemplateResult {
    return html`<div class="pu-upsell" data-locked-page=${p.id}>
      <div class="pu-upsell-glow" aria-hidden="true"></div>
      <p class="pm-eyebrow">Paid plugin</p>
      <h1>${p.name} is locked</h1>
      <p class="pu-upsell-sub">${p.listing?.tagline ?? p.description ?? ""}</p>
      <ib-upsell-visual class="pu-upsell-shot" key=${`plugin:${p.id}`} size="hero" eager style="display:block;margin:6px 0 16px;max-width:760px"></ib-upsell-visual>
      ${this.renderAccessCallout(p)}
      <button class="pm-link" @click=${() => this.host.open(p.id)}>See what ${p.name} adds</button>
    </div>`;
  }

  /** Purchases tab: the plan (nothing to link) + every paid plugin and what it needs. */
  renderTab(): TemplateResult {
    const s = this.summary;
    const paid = this.host.plugins().filter((p) => p.access?.requires.purchase);
    return html`<div class="pu-wrap" data-purchases-tab>
      <ib-plan-card .client=${this.host.client()} from="plugins-purchases" data-plan-panel @plan-changed=${() => void this.afterPlanChange()}></ib-plan-card>
      ${s?.ownerGrant?.active
        ? html`<p class="pu-fine" data-owner-grant>${ICON.crown} Owner licence active on this machine: every paid plugin is unlocked${s.ownerGrant.expiresAt ? ` until ${new Date(s.ownerGrant.expiresAt).toLocaleDateString()}` : ""}.</p>`
        : nothing}
      ${this.renderPaidList(paid)}
    </div>`;
  }

  private renderPaidList(paid: PluginSummary[]): TemplateResult {
    return html`<section class="pm-section" aria-labelledby="pu-paid-h">
        <div class="pm-section-head"><h2 id="pu-paid-h" class="pm-section-title">Paid plugins <span class="pm-count">${paid.length}</span></h2></div>
        <div class="pu-list" role="list">
          ${paid.map((p) => {
            const a = p.access!;
            return html`<div class="pu-row" role="listitem" data-paid-row=${p.id}>
              <button class="pu-row-name" @click=${() => this.host.open(p.id)}>${p.name}</button>
              <span class="pu-row-sub">${p.listing?.tagline ?? ""}</span>
              <span class="pu-row-state">${a.loadable
                ? html`<span class="pu-badge b-owned" data-row-tag=${OWNED_SOURCES.has(a.source ?? "") ? "owned" : "included"}>${ICON.check}${sourceLabel(a.source)}</span>`
                : html`<span class="pu-badge b-paid" data-row-tag="buy">${ICON.lock}Pro</span><ib-upsell-visual class="pu-row-shot" key=${`plugin:${p.id}`} size="thumb" caption="off" style="display:inline-block;width:72px;vertical-align:middle;margin-left:8px"></ib-upsell-visual>`}</span>
              <span class="pu-row-act">${a.loadable
                ? nothing
                : html`<button class="pm-action primary" data-buy=${p.id} data-upgrade-pro=${p.id} @click=${() => this.buy(p.id)}>Upgrade to Pro</button>`}</span>
            </div>`;
          })}
        </div>
        <p class="pu-fine">One Unified License = InfiniBot + RoboVoice + FlyPic. Suite Pro ($49/mo) and Agency ($199/mo) unlock every Pro plugin.</p>
      </section>`;
  }
}
