/**
 * Plugins page — plugin packages: zip import (file picker, drag & drop, URL),
 * the permission review, the Marketplace tab, and updates / rollback.
 *
 * A plain controller owned by <plugins-view>: it holds the state and renders
 * its own pieces; the view decides where they go. Mirrors
 * src/gateway/server-methods/plugins-packages.ts.
 *
 * Rules the UI keeps visible:
 *  - nothing installs before the review is accepted;
 *  - installing never turns a plugin on, and never grants a gated permission;
 *  - an update re-asks only about permissions that are new;
 *  - anything that restarts the gateway says so first.
 */

import "../../components/upgrade-gate/upgrade-gate";
import { UPSELL_MANIFEST } from "../../../../../src/open-core/hosted-compat/plans/upsell-visuals";
import { upsellAssetBase } from "../../components/upsell-visual";

/** The real-UI still for a Pro plugin card, when the upsell manifest has one. */
export function proPluginShot(id: string): string | null {
  const v = UPSELL_MANIFEST.visuals[`plugin:${id}`];
  return v ? `${upsellAssetBase()}${v.asset}.webp` : null;
}
import { html, nothing, type TemplateResult } from "lit";

import { droppedFolder, filesFromDirectoryInput, zipFiles, type FolderFile } from "./zip-folder.js";
import type { GatewayBrowserClient } from "../../gateway.js";

import { errorMessage, formatBytes, monogramOf, type PluginDetail, type PluginSummary } from "./api.js";
import { isGatewayUnavailable, loadRegistryMarket, loadRegistryPlugin } from "./market-registry.js";
import { renderCardSkeletons, renderPluginCard, type CardIcon } from "./card.js";
import { generatedCover } from "./covers.js";
import { categoryLabel } from "./model.js";
import { renderMarketListing, renderMarketPrice, renderMarketTierPill } from "./market-listing.js";
import type { VaultOffer } from "./cloud-pricing.js";
import { pluginAllowed } from "../../learn-content/plans.js";
import { startUpgrade } from "../../learn-content/gate.js";
import { knownEntitlements } from "../../learn-content/shared.js";
import { oneProductHref, planDisplayName, VAULT_UNLOCK_ACTION } from "../../marketplace/kinglyvault.js";

export type BrowseTab = "installed" | "marketplace" | "purchases";

export type ReviewPermission = {
  key: string;
  category: string;
  value?: string;
  label?: string;
  consent: string;
  isNew: boolean;
  gated: boolean;
  blocked: string | null;
};

export type InstallReview = {
  reviewId: string;
  plugin: {
    id: string;
    name: string;
    version: string;
    publisher: string;
    description?: string;
    license?: string;
    homepage?: string;
    minHostVersion: string;
  };
  action: "install" | "update" | "reinstall" | "downgrade" | "override-bundled" | "already-installed";
  currentVersion: string | null;
  sha256: string;
  sizeBytes: number;
  unpackedBytes: number;
  files: number;
  source: "zip" | "url" | "registry";
  firstParty: boolean;
  permissions: ReviewPermission[];
  newPermissions: string[];
  needsOverrideConfirmation: boolean;
  /** action "already-installed": the copy that's already here (newer gateways). */
  existing?: {
    origin: "bundled" | "package";
    name: string;
    version: string | null;
    enabled: boolean;
    loaded: boolean;
    access?: PluginSummary["access"];
  };
  warnings: string[];
  changelog: string | null;
  notes: { enable: string; gated: string; restart: string | null };
};

export type MarketEntry = {
  id: string;
  name: string;
  version: string;
  publisher: { id: string; name: string; verified: boolean };
  firstParty: boolean;
  description: string;
  category: string;
  tags: string[];
  pricing: {
    model: "free" | "paid";
    priceCents: number;
    currency: string;
    purchaseUrl: string | null;
    /** Hosted plans that include a paid plugin (older gateways send none). */
    includedPlans?: string[];
  };
  priceLabel: string;
  /** Paid first-party plugin this install is entitled to (plan / purchase / owner grant). */
  entitled?: boolean;
  entitledSource?: string | null;
  sizeBytes: number;
  minHostVersion: string;
  homepageUrl: string | null;
  listing: {
    cover: string | null;
    icon: string | null;
    screenshots: Array<{ src: string; caption?: string }>;
    tagline?: string;
  };
  affiliate?: { enabled: boolean };
  featured?: boolean;
  /** "external": the seller delivers the plugin (older gateways send none = hosted). */
  distribution?: "hosted" | "external";
  installed: { version: string | null; origin: string; package: boolean; updateAvailable: boolean } | null;
  compatible: boolean;
  blocked: string | null;
  /** Package checksum (hosted entries). */
  sha256?: string;
};

/** What a registry listing says the plugin asks for (registry detail; older gateways send none). */
export type MarketPermissions = {
  network?: string[];
  fs?: string[];
  secrets?: string[];
  channels?: string[];
  gated?: string[];
  exec?: boolean;
  phi?: boolean;
  credits?: boolean;
};

export type MarketVersion = { version: string; releasedAt?: string; sizeBytes?: number; minHostVersion?: string; changelog?: string };

/** `plugins.marketplace.get` / the registry's plugin page, on top of the list entry. */
export type MarketDetail = MarketEntry & { versions?: MarketVersion[]; permissions?: MarketPermissions };

export type MarketPayload = { registryUrl: string; generatedAt: string; hostVersion: string; plugins: MarketEntry[] };
type UpdatesSummary = {
  checkedAt: string | null;
  registryUrl: string | null;
  error: string | null;
  available: number;
  /** This gateway swaps a running plugin in place (no restart) and rolls back a failed update. */
  hotReload?: boolean;
  /** This gateway broadcasts plugins.update.progress. */
  progressEvents?: boolean;
  pendingRestart?: Record<string, string>;
  /** "Keep all plugins up to date" (undefined: an older gateway without the switch). */
  autoAll?: boolean;
  /** Turning a plugin on installs the newest registry version first. */
  enableInstallsLatest?: boolean;
};
/** One update in flight (plugins.update.progress, or the local fallback). */
type UpdateProgress = { stage: string; pct: number | null; version?: string | null; name: string };
type NoticeAction = { label: string; href?: string; run?: () => void; tag?: string };
/** `scope`: plugin id whose Versions section also shows the notice (update / rollback results). */
type Notice = {
  kind: "ok" | "warn" | "err";
  text: string;
  pluginId?: string;
  scope?: string;
  /** The one next step (upgrade to Pro, update InfiniBot, retry, …). */
  actions?: NoticeAction[];
};
type UpdateResult = "updated" | "review" | "failed" | "up-to-date" | "restart";

/** What each update stage reads as, and where its progress bar sits. */
export function updateStageView(stage: string, pct: number | null): { label: string; value: number } {
  switch (stage) {
    case "downloading":
      return { label: pct != null ? `Downloading ${pct}%` : "Downloading…", value: Math.round((pct ?? 5) * 0.6) };
    case "verifying":
      return { label: "Verifying the checksum…", value: 65 };
    case "installing":
      return { label: "Installing (atomic swap)…", value: 75 };
    case "reloading":
      return { label: "Reloading the plugin — no restart…", value: 90 };
    case "rolling-back":
      return { label: "It didn't start — restoring the previous version…", value: 90 };
    case "needs-review":
      return { label: "Needs your review", value: 100 };
    case "failed":
      return { label: "Failed", value: 100 };
    case "done":
      return { label: "Done", value: 100 };
    default:
      return { label: "Starting…", value: 2 };
  }
}

/**
 * A failed update → one plain sentence + the next step, from the gateway's
 * error details (plugins-packages.ts packageErrorDetails).
 */
export function updateErrorNotice(
  name: string,
  version: string,
  err: unknown,
  retry: () => void,
): Notice {
  const d = ((err as { details?: unknown })?.details ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const message = err instanceof Error ? err.message : String(err);
  switch (d.code) {
    case "payment_required": {
      const plan = planDisplayName(str(d.plan));
      const upgradeHref = oneProductHref(str(d.upgradeUrl), "plugin-update");
      const purchaseHref = oneProductHref(str(d.purchaseUrl), "plugin-update");
      const until = str(d.planUntil);
      const planText = plan
        ? `Your plan: ${plan}${until ? ` (until ${until.slice(0, 10)})` : ""}.`
        : null;
      // InfiniBot Cloud workspace: the plan is the workspace's (the store checks it live).
      if (d.cloud === true) {
        if (d.reason === "rejected") {
          return {
            kind: "warn",
            text: `${plan ? `Your plan: ${plan}. ` : ""}The plugin store didn't accept this Cloud workspace's access just now, so ${name} ${version} didn't download. That's on our side, not your plan. Retry in a moment; your current version keeps working.`,
            actions: [{ label: "Retry", run: retry, tag: "retry" }],
          };
        }
        const actions: NoticeAction[] = [];
        if (upgradeHref) actions.push({ label: "Unlock with Pro", href: upgradeHref, tag: "unlock" });
        actions.push({ label: "Retry", run: retry, tag: "retry" });
        return {
          kind: "warn",
          text: `${name} ${version} is for members. This Cloud workspace's plan${str(d.workspacePlan) ? ` (${d.workspacePlan})` : ""} doesn't include it; Pro unlocks every InfiniBot plugin. Your current version keeps working.`,
          actions,
        };
      }
      // You HAVE access on this device, but the store refused it: a token or
      // store problem — never tell a member their plan doesn't include it.
      if (d.reason === "rejected") {
        const actions: NoticeAction[] = [{ label: "Retry", run: retry, tag: "retry" }];
        if (upgradeHref) actions.push({ label: "See plans", href: upgradeHref, tag: "plans" });
        return {
          kind: "warn",
          text: `${planText ?? "Your plan covers this plugin."} It includes ${name}, but the plugin store didn't accept this device's access just now, so ${version} didn't download. That's on our side, not your plan. Retry in a moment; your current version keeps working.`,
          actions,
        };
      }
      const actions: NoticeAction[] = [];
      if (upgradeHref)
        actions.push({
          label: d.reason === "expired" ? "Renew your plan" : "Upgrade your plan",
          href: upgradeHref,
          tag: "unlock",
        });
      if (purchaseHref && purchaseHref !== upgradeHref) actions.push({ label: "Buy it", href: purchaseHref, tag: "buy" });
      actions.push({ label: "Retry", run: retry, tag: "retry" });
      return {
        kind: "warn",
        text:
          d.reason === "expired"
            ? `${name} ${version} is for members, and your plan access on this device has ended. Renew your plan, then retry. Your current version keeps working.`
            : d.reason === "none"
              ? `${name} ${version} is for members, and your plan here doesn't include it yet. Upgrade to Pro, then retry. Your current version keeps working.`
              : // An older gateway doesn't say why: don't guess at the member's plan.
                `The plugin store didn't let ${name} ${version} download. If your plan includes it, Retry in a moment; otherwise upgrade to Pro. Your current version keeps working.`,
        actions,
      };
    }
    case "host":
      return {
        kind: "warn",
        text: `${name} ${version} needs InfiniBot ${str(d.minHostVersion) ?? "a newer version"} or newer${str(d.hostVersion) ? ` (you have ${d.hostVersion})` : ""}. Update InfiniBot, then update the plugin.`,
        actions: [{ label: "Update InfiniBot", href: "https://infinibotos.com/download", tag: "update-host" }],
      };
    case "load_failed":
      return {
        kind: "warn",
        text: `${name} ${version} didn't start, so InfiniBot put the previous version back — it's running as before.${str(d.detail) ? ` (${d.detail})` : ""}`,
        actions: [{ label: "Retry", run: retry, tag: "retry" }],
      };
    case "network":
    case "checksum":
      return {
        kind: "err",
        text: d.offline
          ? `Couldn't reach the plugin store — you seem to be offline. Nothing was changed.`
          : `Couldn't download ${name} ${version}: ${message}. Nothing was changed.`,
        actions: [{ label: "Retry", run: retry, tag: "retry" }],
      };
    default:
      return {
        kind: "err",
        text: `Could not update ${name}: ${message}`,
        actions: [{ label: "Retry", run: retry, tag: "retry" }],
      };
  }
}
type Confirm =
  | { kind: "update"; plugin: PluginSummary; version: string }
  | { kind: "restart"; plugins: { plugin: PluginSummary; version: string }[]; reason: string }
  | { kind: "rollback"; plugin: PluginSummary; version: string };

export type PackagesHost = {
  rpc: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
  /** Re-render the view. */
  update: () => void;
  /** Reload plugins.list (and the open detail page). */
  refresh: () => Promise<void>;
  open: (pluginId: string) => void;
  plugins: () => PluginSummary[];
  runningSubagents: () => number | null;
  countSubagents: () => void;
  /** Hosted cloud: the "Included in Pro" offer for a paid first-party entry (absent = none). */
  vault?: (e: MarketEntry) => VaultOffer | null;
  /** Sanitized markdown → template (the listing's long description). */
  markdown?: (md: string) => unknown;
  /** The page's screenshot lightbox. */
  openLightbox?: (pluginId: string, images: Array<{ src: string; caption?: string }>, index: number, from: HTMLElement) => void;
  /** Scroll the page content back to the top (opening / leaving a detail page). */
  scrollTop?: () => void;
  /** Paid plugin that isn't owned: Upgrade to Pro (in-app checkout). */
  buy?: (pluginId: string) => void;
  /** Gateway client (embedded plan card). */
  client?: () => GatewayBrowserClient | null;
};

const ACTION_TITLE: Record<InstallReview["action"], string> = {
  install: "Install",
  update: "Update",
  reinstall: "Reinstall",
  downgrade: "Downgrade",
  "override-bundled": "Replace the built-in version of",
  "already-installed": "Already here:",
};

/** base64 of a byte range, built in slices so large chunks don't blow the stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function filterMarket(entries: MarketEntry[], query: string): MarketEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter(
    (e) =>
      e.id.includes(q) ||
      e.name.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.publisher.name.toLowerCase().includes(q) ||
      e.tags.some((t) => t.toLowerCase().includes(q)),
  );
}

/** Same rule as the package format (src/plugins/packages/format.ts PACKAGE_ID_RE). */
const INSTALL_LINK_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

/** Shape of a marketplace entitlement token (signed by the registry, opaque here). */
const INSTALL_TOKEN_RE = /^ib(?:in|dl)1\.[pt]\.[A-Za-z0-9_~-]{1,120}\.\d{1,12}\.[A-Za-z0-9_-]{20,100}$/;

export type InstallLink = { id: string; source: string | null; token: string | null };

/**
 * The marketplace site's "Install in InfiniBot" link:
 *   /app/plugins?install=<id>&source=marketplace[&entitlement=…]   (hosted workspace)
 *   infinibot://web/plugins?install=<id>[&entitlement=…]           (desktop app → /plugins?install=<id>)
 * `entitlement` comes from the purchase page of a paid plugin: the registry accepts it
 * (as `token`) for that plugin's download. It is kept in memory only, never saved.
 * Not `token`: on a gateway `?token=` is the control UI's own auth token.
 * Returns null when there is no `install` parameter or the id is not a plugin id.
 */
export function parseInstallLink(search: string): InstallLink | null {
  const params = new URLSearchParams(search);
  const id = (params.get("install") ?? "").trim().toLowerCase();
  if (!INSTALL_LINK_ID_RE.test(id)) return null;
  const source = (params.get("source") ?? "").trim().toLowerCase();
  const token = (params.get("entitlement") ?? "").trim();
  return {
    id,
    source: /^[a-z0-9-]{1,32}$/.test(source) ? source : null,
    token: INSTALL_TOKEN_RE.test(token) ? token : null,
  };
}

/** The seller delivers it: no download from the registry. */
export const isExternalEntry = (e: Pick<MarketEntry, "distribution">): boolean => e.distribution === "external";

/** Focused plugin first, then featured, then the registry's own order. */
export function orderMarket(entries: MarketEntry[], focusId: string | null): MarketEntry[] {
  const rank = (e: MarketEntry) => (e.id === focusId ? 0 : e.featured ? 1 : 2);
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
    .map((x) => x.e);
}

/**
 * Primary action for a marketplace card. Exported for tests.
 *   external  sold and delivered by the publisher: open their page, import the zip
 *   buy       a paid plugin hosted here: buy on the marketplace site, then install
 *             from the purchase page (or with a token from it: `tokenInHand`)
 */
export function marketAction(
  e: MarketEntry, opts: { tokenInHand?: boolean } = {},
): { kind: "install" | "update" | "open" | "buy" | "external" | "blocked"; label: string; reason?: string } {
  if (isExternalEntry(e)) {
    if (e.installed) return { kind: "open", label: "Installed" };
    return { kind: "external", label: e.pricing.model === "paid" ? `Buy · ${e.priceLabel}` : "Get it" };
  }
  if (e.blocked) return { kind: "blocked", label: "Not available", reason: e.blocked };
  if (!e.compatible) {
    return { kind: "blocked", label: "Needs a newer InfiniBot", reason: `Needs InfiniBot ${e.minHostVersion} or newer.` };
  }
  if (e.installed?.updateAvailable) return { kind: "update", label: `Update to ${e.version}` };
  if (e.installed) return { kind: "open", label: "Installed" };
  if (e.pricing.model === "paid" && !opts.tokenInHand && !e.entitled) return { kind: "buy", label: storePlanTier(e) === "pro" ? "Upgrade to Pro" : `Buy · ${e.priceLabel}` };
  return { kind: "install", label: "Install" };
}

export { TIER_LABEL, marketPermissionLines, marketTier, storePlanTier } from "./market-listing.js";
import { storePlanTier } from "./market-listing.js";

const ICON = {
  upload: html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg>`,
  refresh: html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>`,
  check: html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>`,
  up: html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>`,
  shield: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/></svg>`,
  ext: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`,
};

export class PluginPackages {
  tab: BrowseTab = "installed";
  // import
  dragging = false;
  uploading: { name: string; sent: number; total: number } | null = null;
  inspecting = false;
  review: InstallReview | null = null;
  reviewAccepted = false;
  overrideAccepted = false;
  committing = false;
  urlOpen = false;
  urlValue = "";
  urlSha = "";
  // marketplace
  market: MarketPayload | null = null;
  marketLoading = false;
  marketError: string | null = null;
  marketQuery = "";
  /** Plugin an install deep link pointed at: its card is listed first and outlined. */
  focusId: string | null = null;
  /** Entitlement tokens from install deep links (paid plugins). Memory only. */
  tokens = new Map<string, string>();
  payment = new Map<string, string>();
  /** Marketplace detail page (null = the grid). */
  detailId: string | null = null;
  detail: MarketDetail | null = null;
  detailLoading = false;
  detailError: string | null = null;
  /** Listing images that failed to load (cover → generated cover, icon → monogram). */
  broken = new Set<string>();
  // updates
  updates: UpdatesSummary | null = null;
  checking = false;
  working = new Set<string>();
  confirm: Confirm | null = null;
  notice: Notice | null = null;
  /** Updates in flight, by plugin id (live progress). */
  progress = new Map<string, UpdateProgress>();
  /** "Update all" batch in progress. */
  updatingAll: { total: number; done: number } | null = null;
  private unsubEvents: (() => void) | null = null;
  /** Updates shown here that another client started (cleared when they finish). */
  private observed = new Set<string>();
  private eventsClient: unknown = null;

  private dragDepth = 0;
  private refreshTimers: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly host: PackagesHost) {}

  // ── lifecycle ──────────────────────────────────────────────────────

  /** Called once the view can reach the gateway: a cheap (cached) update check. */
  connected(): void {
    this.listen();
    void this.checkUpdates(false);
  }

  /** Live update progress from the gateway (plugins.update.progress). */
  private listen(): void {
    const client = this.host.client?.();
    if (!client || client === this.eventsClient) return;
    this.unsubEvents?.();
    this.eventsClient = client;
    this.unsubEvents = client.subscribe((evt) => {
      if (evt.event !== "plugins.update.progress") return;
      const p = (evt.payload ?? {}) as { id?: string; stage?: string; pct?: number | null; version?: string | null };
      if (!p.id || !p.stage) return;
      const terminal = p.stage === "done" || p.stage === "failed" || p.stage === "needs-review";
      const cur = this.progress.get(p.id);
      if (!cur) {
        // Started elsewhere (another tab, the phone, an agent, auto-update): show it here too.
        if (terminal) {
          void this.host.refresh();
          return;
        }
        const name = this.host.plugins().find((x) => x.id === p.id)?.name ?? p.id;
        this.progress.set(p.id, { stage: p.stage, pct: p.pct ?? null, version: p.version ?? null, name });
        this.observed.add(p.id);
      } else {
        this.progress.set(p.id, { ...cur, stage: p.stage, pct: p.pct ?? (p.stage === "downloading" ? cur.pct : null), version: p.version ?? cur.version });
      }
      if (terminal && this.observed.has(p.id)) {
        this.observed.delete(p.id);
        setTimeout(() => {
          this.progress.delete(p.id);
          void this.host.refresh();
          this.host.update();
        }, 1500);
      }
      this.host.update();
    });
  }

  /** Can this gateway swap a running plugin in place (and roll back a failed update)? */
  private get hotReload(): boolean {
    return this.updates?.hotReload === true;
  }

  disconnected(): void {
    this.unsubEvents?.();
    this.unsubEvents = null;
    this.eventsClient = null;
    for (const t of this.refreshTimers) clearTimeout(t);
    this.refreshTimers = [];
  }

  setUpdatesSummary(summary: UpdatesSummary | undefined): void {
    if (summary) this.updates = summary;
  }

  private say(notice: Notice | null): void {
    this.notice = notice;
    this.host.update();
  }

  /** After a change that restarts the gateway: re-list once it is back. */
  private refreshAfterRestart(): void {
    for (const ms of [2500, 6000, 12000, 20000]) {
      this.refreshTimers.push(setTimeout(() => void this.host.refresh(), ms));
    }
  }

  // ── tabs ───────────────────────────────────────────────────────────

  setTab(tab: BrowseTab): void {
    this.tab = tab;
    this.notice = null;
    this.detailId = null;
    if (tab !== "marketplace") this.focusId = null;
    if (tab === "marketplace" && !this.market && !this.marketLoading) void this.loadMarket(false);
    this.host.update();
  }

  renderTabs(): TemplateResult {
    const available = this.updates?.available ?? 0;
    return html`<div class="pk-bar" data-packages-bar>
      <div class="pk-tabs" role="tablist" aria-label="Plugins">
        <button role="tab" id="pk-tab-installed" aria-selected=${String(this.tab === "installed")} data-tab="installed" @click=${() => this.setTab("installed")}>
          Installed${available ? html`<span class="pk-badge" data-updates-count title=${`${available} update${available === 1 ? "" : "s"} available`}>${available}</span>` : nothing}
        </button>
        <button role="tab" id="pk-tab-marketplace" aria-selected=${String(this.tab === "marketplace")} data-tab="marketplace" @click=${() => this.setTab("marketplace")}>Marketplace</button>
        <button role="tab" id="pk-tab-purchases" aria-selected=${String(this.tab === "purchases")} data-tab="purchases" @click=${() => this.setTab("purchases")}>Purchases</button>
      </div>
      <div class="pk-bar-actions">
        ${available && this.tab === "installed"
          ? html`<button class="pp-btn primary pk-update-all" data-update-all ?disabled=${Boolean(this.updatingAll) || this.working.size > 0} @click=${() => void this.updateAll()} title="Update every plugin that has a new version">
              ${ICON.up}<span>${this.updatingAll ? `Updating ${Math.min(this.updatingAll.done + 1, this.updatingAll.total)} of ${this.updatingAll.total}…` : `Update all (${available})`}</span>
            </button>`
          : nothing}
        <button class="pp-btn pk-quiet" data-check-updates ?disabled=${this.checking} @click=${() => void this.checkUpdates(true)} title=${this.updates?.checkedAt ? `Last checked ${new Date(this.updates.checkedAt).toLocaleString()}` : "Not checked yet"}>
          ${ICON.refresh}<span>${this.checking ? "Checking…" : "Check for updates"}</span>
        </button>
        <button class="pp-btn pk-quiet" data-install-url @click=${() => { this.urlOpen = !this.urlOpen; this.host.update(); }} aria-expanded=${String(this.urlOpen)}>From URL / GitHub</button>
        <label class="pp-btn pk-quiet pk-import" data-import-folder-button title="Pick a plugin folder (the one with infinibot.plugin.json)">
          <span>From folder</span>
          <input type="file" webkitdirectory multiple class="pp-sr" data-import-folder-input @change=${(e: Event) => {
            const input = e.target as HTMLInputElement;
            const list = input.files ? Array.from(input.files) : [];
            input.value = "";
            if (list.length) void filesFromDirectoryInput(list).then((folder) => this.importFolder(folder));
          }} />
        </label>
        <label class="pp-btn primary pk-import" data-import-button title="A .zip plugin package. You can also drop a .zip or a plugin folder anywhere on this page.">
          ${ICON.upload}<span>Import from file</span>
          <input type="file" accept=".zip,application/zip" class="pp-sr" data-import-input @change=${(e: Event) => {
            const input = e.target as HTMLInputElement;
            const file = input.files?.[0];
            input.value = "";
            if (file) void this.importFile(file);
          }} />
        </label>
      </div>
    </div>
    ${this.urlOpen ? this.renderUrlForm() : nothing}
    ${this.renderProgress()}
    ${this.notice ? html`<div class="pp-note ${this.notice.kind} pk-notice" role="status" data-packages-notice>
      <span>${this.notice.text}</span>
      <span class="pk-notice-actions">
        ${this.renderNoticeActions(this.notice)}
        ${this.notice.pluginId ? html`<button class="pm-link" data-notice-open @click=${() => { const id = this.notice?.pluginId; this.notice = null; if (id) this.host.open(id); }}>Open</button>` : nothing}
        <button class="pm-link" aria-label="Dismiss" @click=${() => this.say(null)}>Dismiss</button>
      </span>
    </div>` : nothing}
    ${this.updates?.error && this.tab === "installed" ? html`<div class="pp-note warn" data-updates-error>Could not check for updates: ${this.updates.error}</div>` : nothing}`;
  }

  private renderUrlForm(): TemplateResult {
    return html`<form class="pk-url" data-url-form @submit=${(e: Event) => { e.preventDefault(); void this.importUrl(); }}>
      <label class="pk-field"><span>Package URL or GitHub link (https)</span>
        <input class="pp-input" type="url" required data-url-input placeholder="https://github.com/owner/my-plugin  or  https://example.com/my-plugin-1.0.0.ibplugin.zip" .value=${this.urlValue} @input=${(e: Event) => (this.urlValue = (e.target as HTMLInputElement).value)} />
      </label>
      <label class="pk-field"><span>SHA-256 (optional, verified before install)</span>
        <input class="pp-input" type="text" spellcheck="false" placeholder="64 hex characters" .value=${this.urlSha} @input=${(e: Event) => (this.urlSha = (e.target as HTMLInputElement).value)} />
      </label>
      <button class="pp-btn primary" type="submit" ?disabled=${this.inspecting}>${this.inspecting ? "Fetching…" : "Review"}</button>
    </form>`;
  }

  private renderProgress(): TemplateResult | typeof nothing {
    if (this.uploading) {
      const pct = Math.round((this.uploading.sent / Math.max(1, this.uploading.total)) * 100);
      return html`<div class="pk-progress" role="status" data-upload-progress>
        <span>Uploading ${this.uploading.name} · ${formatBytes(this.uploading.sent)} of ${formatBytes(this.uploading.total)}</span>
        <progress max="100" .value=${pct} aria-label="Upload progress"></progress>
      </div>`;
    }
    if (this.inspecting) return html`<div class="pk-progress" role="status">Checking the package…</div>`;
    if (this.progress.size) {
      return html`${[...this.progress.entries()].map(([id, u]) => this.renderUpdateRow(id, u))}`;
    }
    return nothing;
  }

  private renderUpdateRow(id: string, u: UpdateProgress): TemplateResult {
    const v = updateStageView(u.stage, u.pct);
    return html`<div class="pk-progress pk-update-progress" role="status" aria-live="polite" data-update-progress=${id} data-stage=${u.stage}>
      <span><b>${u.name}</b>${u.version ? html` → ${u.version}` : nothing} · ${v.label}</span>
      <progress max="100" .value=${v.value} aria-label=${`Updating ${u.name}`}></progress>
    </div>`;
  }

  renderNoticeActions(n: Notice): TemplateResult | typeof nothing {
    if (!n.actions?.length) return nothing;
    return html`${n.actions.map((a) =>
      a.href
        ? html`<a class="pm-link pk-notice-action" data-notice-action=${a.tag ?? a.label} href=${a.href} target="_blank" rel="noopener noreferrer">${a.label}</a>`
        : html`<button class="pm-link pk-notice-action" data-notice-action=${a.tag ?? a.label} @click=${() => { this.notice = null; a.run?.(); this.host.update(); }}>${a.label}</button>`,
    )}`;
  }

  // ── import ─────────────────────────────────────────────────────────

  onDragEnter = (e: DragEvent): void => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    this.dragDepth += 1;
    if (!this.dragging) {
      this.dragging = true;
      this.host.update();
    }
  };

  onDragOver = (e: DragEvent): void => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  onDragLeave = (): void => {
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0 && this.dragging) {
      this.dragging = false;
      this.host.update();
    }
  };

  onDrop = (e: DragEvent): void => {
    const dt = e.dataTransfer;
    if (!dt?.files?.length && !dt?.items?.length) return;
    e.preventDefault();
    this.dragDepth = 0;
    this.dragging = false;
    // Read the drop now (it is only readable during the event), import after.
    const file = dt.files?.[0];
    void droppedFolder(dt)
      .then((folder) => (folder ? this.importFolder(folder) : file ? this.importFile(file) : this.host.update()))
      .catch((err) => this.say({ kind: "err", text: `Could not read what you dropped: ${errorMessage(err)}` }));
  };

  /** A plugin folder (dropped, or picked with "Import from folder"): zip it here, then the usual review. */
  async importFolder(folder: { name: string; files: FolderFile[] }): Promise<void> {
    if (!folder.files.length) {
      return this.say({ kind: "err", text: `The folder ${folder.name} is empty (or has only node_modules / .git).` });
    }
    const hasManifest = folder.files.some((f) => /(^|\/)infinibot\.plugin\.json$/.test(f.path));
    if (!hasManifest) {
      return this.say({ kind: "err", text: `${folder.name} isn't an InfiniBot plugin folder: it has no infinibot.plugin.json.` });
    }
    const bytes = zipFiles(folder.files);
    await this.importFile(new File([bytes as Uint8Array<ArrayBuffer>], `${folder.name}.zip`, { type: "application/zip" }));
  }

  async importFile(file: File): Promise<void> {
    if (this.uploading || this.inspecting) return;
    if (!file.name.toLowerCase().endsWith(".zip")) {
      return this.say({ kind: "err", text: `${file.name} is not a .zip plugin package.` });
    }
    this.notice = null;
    this.uploading = { name: file.name, sent: 0, total: file.size };
    this.host.update();
    let uploadId: string | undefined;
    try {
      const begin = await this.host.rpc<{ uploadId: string; chunkBytes: number }>("plugins.install.begin", {
        fileName: file.name,
        sizeBytes: file.size,
      });
      uploadId = begin.uploadId;
      const bytes = new Uint8Array(await file.arrayBuffer());
      let index = 0;
      for (let off = 0; off < bytes.length; off += begin.chunkBytes) {
        await this.host.rpc("plugins.install.chunk", {
          uploadId,
          index: index++,
          data: bytesToBase64(bytes.subarray(off, off + begin.chunkBytes)),
        });
        this.uploading = { name: file.name, sent: Math.min(bytes.length, off + begin.chunkBytes), total: file.size };
        this.host.update();
      }
      this.uploading = null;
      this.inspecting = true;
      this.host.update();
      this.openReview(await this.host.rpc<InstallReview>("plugins.install.inspect", { uploadId }));
    } catch (err) {
      if (uploadId) void this.host.rpc("plugins.install.cancel", { uploadId }).catch(() => undefined);
      this.say({ kind: "err", text: `Could not import ${file.name}: ${errorMessage(err)}` });
    } finally {
      this.uploading = null;
      this.inspecting = false;
      this.host.update();
    }
  }

  async importUrl(): Promise<void> {
    const url = this.urlValue.trim();
    if (!url || this.inspecting) return;
    this.notice = null;
    this.inspecting = true;
    this.host.update();
    try {
      const sha256 = this.urlSha.trim() || undefined;
      this.openReview(await this.host.rpc<InstallReview>("plugins.install.inspect", { url, sha256 }));
      this.urlOpen = false;
    } catch (err) {
      this.say({ kind: "err", text: `Could not import from that link: ${errorMessage(err)}` });
    } finally {
      this.inspecting = false;
      this.host.update();
    }
  }

  openReview(review: InstallReview): void {
    this.review = review;
    this.enableError = null;
    // Nothing new to accept → no checkbox to tick.
    this.reviewAccepted = review.newPermissions.length === 0;
    this.overrideAccepted = !review.needsOverrideConfirmation;
    if (review.notes.restart) this.host.countSubagents();
    this.host.update();
  }

  cancelReview(): void {
    const id = this.review?.reviewId;
    this.review = null;
    if (id) void this.host.rpc("plugins.install.cancel", { reviewId: id }).catch(() => undefined);
    this.host.update();
  }

  async commitReview(): Promise<void> {
    const review = this.review;
    if (!review || this.committing || !this.reviewAccepted || !this.overrideAccepted) return;
    this.committing = true;
    this.host.update();
    try {
      const res = await this.host.rpc<{ id: string; version: string; action: string; restartRequired: boolean }>(
        "plugins.install.commit",
        {
          reviewId: review.reviewId,
          acceptedPermissions: review.permissions.map((p) => p.key),
          overrideBundled: review.needsOverrideConfirmation ? true : undefined,
        },
      );
      this.review = null;
      // A bundled plugin that was running stays on after the upgrade (restart).
      const fresh = review.action === "install" || (review.action === "override-bundled" && !res.restartRequired);
      this.notice = {
        kind: "ok",
        pluginId: res.id,
        scope: res.id,
        text: fresh
          ? `${review.plugin.name} ${res.version} is installed. It is off — open it to turn it on.`
          : `${review.plugin.name} is now ${res.version}.${res.restartRequired ? " The gateway is restarting to load it." : ""}`,
      };
      this.market = null;
      await this.host.refresh();
      if (res.restartRequired) this.refreshAfterRestart();
      if (this.tab === "marketplace") void this.loadMarket(true);
    } catch (err) {
      this.notice = { kind: "err", text: `Install failed: ${errorMessage(err)}` };
    } finally {
      this.committing = false;
      this.host.update();
    }
  }

  // ── marketplace ────────────────────────────────────────────────────

  async loadMarket(refresh: boolean): Promise<void> {
    this.marketLoading = true;
    this.marketError = null;
    this.host.update();
    try {
      this.market = await this.host.rpc<MarketPayload>("plugins.marketplace.list", { refresh });
    } catch (err) {
      // An older/serverless gateway can't answer ("unknown method") or the socket
      // is down — read the same public registry directly so the tab still works.
      if (isGatewayUnavailable(err)) {
        try {
          this.market = await loadRegistryMarket({
            fetch: (...a) => fetch(...a),
            apiBase: "/api/marketplace",
            installed: () => this.host.plugins().map((p) => ({ id: p.id, version: p.version, origin: p.origin })),
          });
          this.marketError = null;
        } catch (fallbackErr) {
          this.marketError = errorMessage(fallbackErr);
        }
      } else {
        this.marketError = errorMessage(err);
      }
    } finally {
      this.marketLoading = false;
      this.host.update();
    }
  }

  async installFromMarket(entry: MarketEntry): Promise<void> {
    if (this.working.has(entry.id)) return;
    const token = this.tokens.get(entry.id);
    this.working.add(entry.id);
    this.payment.delete(entry.id);
    this.notice = null;
    this.host.update();
    try {
      const review = await this.host.rpc<InstallReview>("plugins.install.inspect", {
        registry: token ? { id: entry.id, token } : { id: entry.id },
      });
      this.openReview(review);
    } catch (err) {
      const msg = errorMessage(err);
      if (entry.pricing.model === "paid") {
        // A rejected or expired token is no use for a retry.
        this.tokens.delete(entry.id);
        this.payment.set(entry.id, token ? `${msg} The install link from your purchase page may have expired: open the page again for a fresh one.` : msg);
      }
      else this.notice = { kind: "err", text: `Could not install ${entry.name}: ${msg}` };
    } finally {
      this.working.delete(entry.id);
      this.host.update();
    }
  }

  /**
   * An "Install in InfiniBot" deep link: open the Marketplace tab on that
   * plugin and start the normal review-first install. Nothing is installed
   * until the owner confirms the review, and a fresh install always lands
   * switched off (the gateway never enables on install).
   */
  async openInstallLink(link: InstallLink): Promise<void> {
    this.tab = "marketplace";
    this.detailId = null;
    this.focusId = link.id;
    if (link.token) this.tokens.set(link.id, link.token);
    this.marketQuery = "";
    this.notice = null;
    this.host.update();
    // A stale cached index may not have a plugin that was only just published.
    if (!this.market || !this.market.plugins.some((e) => e.id === link.id)) await this.loadMarket(Boolean(this.market));
    if (this.marketError) return; // the tab shows why the marketplace is unreachable
    const entry = this.market?.plugins.find((e) => e.id === link.id);
    if (!entry) {
      this.focusId = null;
      return this.say({ kind: "err", text: `"${link.id}" is not in the marketplace this InfiniBot uses${this.market ? ` (${this.market.registryUrl})` : ""}.` });
    }
    const act = marketAction(entry, { tokenInHand: this.tokens.has(entry.id) });
    if (act.kind === "install" || act.kind === "update") return this.installFromMarket(entry);
    if (act.kind === "open") {
      return this.say({ kind: "ok", pluginId: entry.id, text: `${entry.name} is already installed${entry.installed?.version ? ` (v${entry.installed.version})` : ""}.` });
    }
    if (act.kind === "buy") {
      if (storePlanTier(entry) === "pro") { // never a one-time buy for plan-included Pro plugins
        startUpgrade("pro", `plugins:${entry.id}`);
        return this.say({ kind: "info", text: `${entry.name} is included in Pro. Finish upgrading in the tab that opened, then press Install.` });
      }
      return this.say({ kind: "warn", text: `${entry.name} is a paid plugin (${entry.priceLabel}). Buy it on the marketplace site, then choose Install in InfiniBot on your purchase page.` });
    }
    if (act.kind === "external") {
      return this.say({ kind: "warn", text: `${entry.name} is sold and delivered by ${entry.publisher.name}. Buy it on their page, then install the zip they send you with Import plugin.` });
    }
    this.say({ kind: "warn", text: `${entry.name} can't be installed here: ${act.reason ?? act.label}` });
  }

  /** Opens the purchase page in a new tab: our marketplace page (first-party) or the seller's (external). */
  private buy(entry: MarketEntry): void {
    if (storePlanTier(entry) === "pro") return startUpgrade("pro", `plugins:${entry.id}`);
    const url = entry.pricing.purchaseUrl ?? (isExternalEntry(entry) ? entry.homepageUrl : null);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  }

  // ── marketplace: shared bits ───────────────────────────────────────

  private img(src: string | null | undefined): string | undefined {
    return src && !this.broken.has(src) ? src : undefined;
  }

  private markBroken(src: string | null | undefined): void {
    if (!src || this.broken.has(src)) return;
    this.broken = new Set(this.broken).add(src);
    this.host.update();
  }

  private coverOf(e: MarketEntry): string {
    // A Pro plugin's card shows its real UI (upsell visual manifest,
    // then its first listing screenshot), never only a drawn cover.
    if (storePlanTier(e) !== "free") {
      const real = proPluginShot(e.id) ?? this.img(e.listing.screenshots?.[0]?.src);
      if (real && !this.broken.has(real)) return real;
    }
    return this.img(e.listing.cover) ?? generatedCover(e.id, e.category, monogramOf(e));
  }

  private iconOf(e: MarketEntry): CardIcon {
    const src = this.img(e.listing.icon);
    return { src, monogram: monogramOf(e), onError: () => this.markBroken(e.listing.icon) };
  }

  private renderTierPill(e: MarketEntry): TemplateResult {
    return renderMarketTierPill(e);
  }

  private renderPrice(e: MarketEntry): TemplateResult {
    return renderMarketPrice(e);
  }

  /** The Pro offer shown for an entry: only while it is something to buy. */
  private offerOf(e: MarketEntry): VaultOffer | null {
    const act = marketAction(e, { tokenInHand: this.tokens.has(e.id) });
    return act.kind === "buy" ? (this.host.vault?.(e) ?? null) : null;
  }

  /** Upgrade to Pro / Buy / Install / Update / Open: the same buttons on the card and the detail page. */
  private renderMarketActions(e: MarketEntry, size: "" | "lg" = ""): TemplateResult {
    const act = marketAction(e, { tokenInHand: this.tokens.has(e.id) });
    // Plan-included: Upgrade to Pro is the only buy action. Owned → Install / Open as usual.
    const offer = this.offerOf(e);
    const busy = this.working.has(e.id);
    if (act.kind === "buy" && storePlanTier(e) === "pro" && !pluginAllowed(knownEntitlements(), e.id, "pro")) {
      // Pro plugin, plan doesn't include it: ONE tap to the exact plan (Whop checkout / in-app sheet).
      return html`<button class="pm-action primary pk-upgrade-pro ${size}" data-upgrade-pro=${e.id} data-vault-unlock=${e.id}
        aria-label=${`Upgrade to Pro — ${e.name} is included in Pro`} @click=${() => startUpgrade("pro", `plugins:${e.id}`)}>Upgrade to Pro</button>`;
    }
    return html`${offer
      ? html`<a class="pm-action primary pm-vault-unlock pk-vault-unlock ${size}" data-vault-unlock=${e.id} data-upgrade-pro=${e.id} href=${offer.ceoUrl} target="_blank" rel="noopener noreferrer"
          aria-label=${`${VAULT_UNLOCK_ACTION} — ${e.name} is ${offer.badge.toLowerCase()}`}
          @click=${(ev: MouseEvent) => {
            if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button === 1) return;
            ev.preventDefault();
            startUpgrade("pro", `plugins:${e.id}`);
          }}>${VAULT_UNLOCK_ACTION}</a>`
      : nothing}${offer && (act.kind === "buy" || act.kind === "external")
      ? nothing
      : act.kind === "open"
      ? html`<button class="pm-action ${size}" data-market-open=${e.id} @click=${() => this.host.open(e.id)}>Open</button>`
      : act.kind === "blocked"
        ? html`<button class="pm-action ${size}" disabled title=${act.reason ?? ""}>${act.label}</button>`
        : act.kind === "buy" || act.kind === "external"
          ? html`<button class="pm-action ${offer ? "pm-buy-secondary" : "primary"} ${size}" data-market-buy=${e.id} ?disabled=${!(e.pricing.purchaseUrl || (act.kind === "external" && e.homepageUrl))}
              aria-label=${`${act.label} — ${e.name}${offer ? " only" : ""}`} @click=${() => this.buy(e)}>${act.label}</button>`
          : html`<button class="pm-action primary ${size}" data-market-install=${e.id} ?disabled=${busy} @click=${() => void this.installFromMarket(e)}>${busy ? "Fetching…" : act.label}</button>`}`;
  }

  private renderInstalledState(e: MarketEntry): TemplateResult {
    return html`<span class="pk-installed" data-market-installed>${ICON.check} Installed${e.installed?.version ? ` · v${e.installed.version}` : ""}</span>`;
  }

  // ── marketplace: grid ──────────────────────────────────────────────

  private renderMarketCard(e: MarketEntry): TemplateResult {
    const act = marketAction(e, { tokenInHand: this.tokens.has(e.id) });
    const vault = this.host.vault?.(e) ?? null;
    const offer = this.offerOf(e);
    const payMsg = this.payment.get(e.id);
    return renderPluginCard({
      id: e.id,
      kind: "market",
      className: "pk-card",
      focused: this.focusId === e.id,
      name: e.name,
      cover: this.coverOf(e),
      onCoverError: () => this.markBroken(e.listing.cover),
      icon: this.iconOf(e),
      onOpen: () => this.openDetail(e.id),
      publisher: e.publisher.name,
      verified: e.publisher.verified,
      version: e.version,
      tagline: e.listing.tagline || e.description,
      coverBadges: html`${this.renderTierPill(e)}${act.kind === "update" ? html`<span class="pk-update-chip" data-update-badge=${e.id}>${ICON.up}<span>Update ${e.version}</span></span>` : this.renderPrice(e)}`,
      tags: html`${vault ? html`<span class="pm-vault-badge" data-vault-badge>${vault.badge}</span>` : nothing}${e.featured ? html`<span class="pm-chip cat" data-featured>Featured</span>` : nothing}<span class="pm-chip cat">${categoryLabel(e.category)}</span>${e.tags.slice(0, 2).map((t) => html`<span class="pm-chip">${t}</span>`)}`,
      extra: html`${payMsg ? html`<p class="pk-inline-err" role="alert" data-payment-error>${payMsg}</p>` : nothing}${act.kind === "blocked" ? html`<p class="pp-help" data-market-blocked>${act.reason}</p>` : nothing}`,
      footStart: e.installed
        ? this.renderInstalledState(e)
        : e.homepageUrl
          ? html`<a class="pm-link pk-site" href=${e.homepageUrl} target="_blank" rel="noopener noreferrer">Website</a>`
          : html`<span></span>`,
      footActions: this.renderMarketActions(e),
    });
  }

  renderMarketplace(): TemplateResult {
    const m = this.market;
    const list = m ? orderMarket(filterMarket(m.plugins, this.marketQuery), this.focusId) : [];
    return html`<section class="pk-market" role="tabpanel" aria-labelledby="pk-tab-marketplace" data-marketplace>
      <div class="pk-market-head">
        <label class="pm-search">
          <input type="search" placeholder="Search the marketplace…" aria-label="Search the marketplace" .value=${this.marketQuery} @input=${(e: Event) => { this.marketQuery = (e.target as HTMLInputElement).value; this.host.update(); }} />
        </label>
        <span class="pk-market-meta">${m ? html`${m.plugins.length} plugin${m.plugins.length === 1 ? "" : "s"} · <span class="pp-code" title="Registry">${m.registryUrl}</span>` : nothing}</span>
        <button class="pp-btn pk-quiet" data-market-refresh ?disabled=${this.marketLoading} @click=${() => void this.loadMarket(true)}>${ICON.refresh}<span>Refresh</span></button>
      </div>
      ${this.marketError
        ? html`<div class="pp-note err" role="alert" data-market-error>
            <b>The marketplace could not be reached.</b> ${this.marketError}
            <div class="pp-actions"><button class="pp-btn" @click=${() => void this.loadMarket(true)}>Try again</button></div>
          </div>`
        : this.marketLoading && !m
          ? renderCardSkeletons(6, "Loading the marketplace")
          : !m
            ? nothing
            : !list.length
              ? html`<div class="pk-empty" data-market-empty>${m.plugins.length ? "No plugin matches your search." : "The marketplace has no plugins yet."}</div>`
              : html`<div class="pm-grid" aria-label="Marketplace plugins">${list.map((e) => this.renderMarketCard(e))}</div>`}
    </section>`;
  }

  // ── marketplace: detail page ───────────────────────────────────────

  /** The list entry merged with its registry detail (detail fields win, install state stays the list's). */
  marketEntry(id: string | null = this.detailId): MarketDetail | null {
    if (!id) return null;
    const base = this.market?.plugins.find((e) => e.id === id) ?? null;
    const d = this.detail && this.detail.id === id ? this.detail : null;
    if (!base) return d;
    if (!d) return base;
    return { ...base, ...d, priceLabel: d.priceLabel || base.priceLabel, installed: base.installed, compatible: base.compatible, blocked: base.blocked, featured: base.featured };
  }

  openDetail(id: string): void {
    this.detailId = id;
    this.detailError = null;
    this.host.update();
    this.host.scrollTop?.();
    if (this.detail?.id !== id) void this.loadDetail(id);
  }

  closeDetail(): void {
    if (!this.detailId) return;
    this.detailId = null;
    this.host.update();
    this.host.scrollTop?.();
  }

  async loadDetail(id: string): Promise<void> {
    this.detailLoading = true;
    this.host.update();
    try {
      let res: { plugin: MarketDetail };
      try {
        res = await this.host.rpc<{ plugin: MarketDetail }>("plugins.marketplace.get", { id });
      } catch (err) {
        if (!isGatewayUnavailable(err)) throw err;
        res = (await loadRegistryPlugin(
          { fetch: (...a) => fetch(...a), apiBase: "/api/marketplace", installed: () => this.host.plugins().map((p) => ({ id: p.id, version: p.version, origin: p.origin })) },
          id,
        )) as { plugin: MarketDetail };
      }
      if (this.detailId === id) {
        this.detail = res.plugin;
        this.detailError = null;
      }
    } catch (err) {
      if (this.detailId === id) this.detailError = errorMessage(err);
    } finally {
      this.detailLoading = false;
      this.host.update();
    }
  }

  /** What the action panel says next to the buttons. */
  private renderActionCopy(e: MarketEntry): TemplateResult {
    const act = marketAction(e, { tokenInHand: this.tokens.has(e.id) });
    const offer = this.offerOf(e);
    const included = e.pricing.includedPlans ?? [];
    const paid = e.pricing.model === "paid";
    switch (act.kind) {
      case "open":
        return html`<b>${e.name} is installed${e.installed?.version ? ` (v${e.installed.version})` : ""}.</b> <span class="pp-muted">Open it to turn it on, set it up or change what it may do.</span>`;
      case "update":
        return html`<b>Version ${e.version} is available.</b> <span class="pp-muted">You have ${e.installed?.version ?? "an older version"}. Your settings, data and permissions are kept, and you can roll back.</span>`;
      case "blocked":
        return html`<b>${act.label}.</b> <span class="pp-muted">${act.reason ?? ""}</span>`;
      case "external":
        return html`<b>${paid ? `${e.name} is a paid plugin (${e.priceLabel}).` : `${e.name} is delivered by ${e.publisher.name}.`}</b> <span class="pp-muted" data-market-external>Sold and delivered by ${e.publisher.name}. After buying, install the zip they send you with <b>Import plugin</b>.</span>`;
      case "buy":
        return html`<b>${storePlanTier(e) === "pro" ? `${e.name} is a Pro plugin.` : `${e.name} is a paid plugin (${e.priceLabel}).`}</b> <span class="pp-muted">${offer || storePlanTier(e) === "pro"
          ? html`<span data-vault-help>${offer?.badge ?? "Included in Pro"}, with every other Pro plugin. Upgrade and install it right here.</span>`
          : html`<span data-market-paid>Bought on the InfiniBot marketplace site. After paying, choose <b>Install in InfiniBot</b> on your purchase page, or import the zip you download there.</span>`}${included.length && !offer && storePlanTier(e) !== "pro"
          ? html` <span data-included-plans>Included in the ${included.join(", ")} plan${included.length === 1 ? "" : "s"} on InfiniBot Cloud: sign in on its marketplace page to get your install link.</span>`
          : nothing}</span>`;
      default:
        return html`<b>${paid ? `${e.name} (${e.priceLabel})` : `${e.name} is free.`}</b> <span class="pp-muted">You review what it asks for before anything installs, and it lands switched off.</span>`;
    }
  }

  renderMarketDetail(): TemplateResult {
    const e = this.marketEntry();
    const id = this.detailId ?? "";
    if (!e) {
      return html`<div class="pm-detail-missing" data-market-detail-page=${id}>
        <button class="pm-back" data-back @click=${() => this.closeDetail()}>Marketplace</button>
        <div class="pm-empty"><h3>${this.detailLoading || this.marketLoading ? "Loading…" : this.detailError ?? `“${id}” is not in the marketplace`}</h3></div>
      </div>`;
    }
    const vault = this.host.vault?.(e) ?? null;
    const offer = this.offerOf(e);
    const payMsg = this.payment.get(e.id);
    const loaded = Boolean(this.detail && this.detail.id === e.id);
    const shots = e.listing.screenshots.filter((s) => !this.broken.has(s.src));
    const md = e.description;
    // The shared store listing (market-listing.ts): the public product page renders the same one.
    return renderMarketListing({
      entry: e,
      cover: this.coverOf(e),
      onCoverError: () => this.markBroken(e.listing.cover),
      icon: this.iconOf(e),
      metaBadges: vault ? html`<span class="pm-vault-badge" data-vault-badge>${vault.badge}</span>` : nothing,
      metaTail: e.installed ? this.renderInstalledState(e) : nothing,
      heroActions: this.renderPrice(e),
      backLabel: "Marketplace",
      onBack: () => this.closeDetail(),
      actionCopy: this.renderActionCopy(e),
      actions: this.renderMarketActions(e, "lg"),
      notes: html`${payMsg ? html`<div class="pp-note err pm-dnote" role="alert" data-payment-error>${payMsg}</div>` : nothing}${this.detailError ? html`<div class="pp-note warn pm-dnote" role="status">Could not load the full listing: ${this.detailError}</div>` : nothing}`,
      img: (src) => this.img(src),
      onShotError: (s) => this.markBroken(s.src),
      onOpenShot: (i, from) => (this.host.openLightbox ? this.host.openLightbox(e.id, shots, i, from) : window.open(shots[i]?.src, "_blank", "noopener,noreferrer")),
      description: md ? (this.host.markdown ? (this.host.markdown(md) as TemplateResult) : html`<p>${md}</p>`) : html`<p class="pp-muted">No description.</p>`,
      permissionsLoading: !loaded && this.detailLoading,
      changelog: this.host.markdown ? (t) => this.host.markdown!(t) as TemplateResult : undefined,
    });
  }

  // ── updates ────────────────────────────────────────────────────────

  async checkUpdates(force: boolean): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    this.host.update();
    try {
      await this.host.rpc("plugins.updates.check", { force });
      await this.host.refresh();
      if (force) {
        const n = this.updates?.available ?? 0;
        this.notice = this.updates?.error
          ? null
          : { kind: "ok", text: n ? `${n} update${n === 1 ? "" : "s"} available.` : "Everything is up to date." };
      }
    } catch (err) {
      if (force) this.notice = { kind: "err", text: `Update check failed: ${errorMessage(err)}` };
    } finally {
      this.checking = false;
      this.host.update();
    }
  }

  renderUpdateBadge(p: PluginSummary): TemplateResult | typeof nothing {
    const live = this.progress.get(p.id);
    if (live) {
      const view = updateStageView(live.stage, live.pct);
      return html`<span class="pk-update-chip working" data-update-badge=${p.id} data-stage=${live.stage}>${ICON.refresh}<span>${view.label}</span></span>`;
    }
    const v = (p as PluginSummary & { updateAvailable?: string | null }).updateAvailable;
    if (!v) return nothing;
    // One click updates it (the card itself still opens the detail page).
    return html`<button type="button" class="pk-update-chip" data-update-badge=${p.id} title=${`Version ${v} is available — click to update`}
      @click=${(e: Event) => { e.stopPropagation(); e.preventDefault(); this.askUpdate(p, v); }}>${ICON.up}<span>Update ${v}</span></button>`;
  }

  askUpdate(p: PluginSummary, version: string): void {
    // Older gateways restart to load a running plugin's new files: confirm first.
    // This one swaps it in place (and rolls back if it fails), so no confirm.
    if (p.status === "loaded" && !this.hotReload) {
      this.confirm = { kind: "update", plugin: p, version };
      this.host.countSubagents();
      this.host.update();
      return;
    }
    void this.runUpdate(p, version);
  }

  askRollback(p: PluginSummary, version: string): void {
    this.confirm = { kind: "rollback", plugin: p, version };
    if (p.status === "loaded") this.host.countSubagents();
    this.host.update();
  }

  async runUpdate(
    p: PluginSummary,
    version: string,
    opts: { batch?: boolean } = {},
  ): Promise<UpdateResult> {
    if (this.working.has(p.id)) return "failed";
    this.working.add(p.id);
    this.progress.set(p.id, { stage: "downloading", pct: 0, version, name: p.name });
    if (!opts.batch) this.notice = null;
    this.host.update();
    try {
      const res = await this.host.rpc<{
        status: string;
        version?: string;
        restartRequired?: boolean;
        restartReason?: string;
        restart?: unknown;
        reloaded?: "hot" | "listed";
        review?: InstallReview;
      }>("plugins.update", { id: p.id, version });
      if (res.status === "needs-review" && res.review) {
        if (!opts.batch) this.openReview(res.review);
        return "review";
      }
      if (res.status === "updated") {
        await this.host.refresh();
        if (res.restartRequired && res.restart) {
          // Older gateway: it restarts itself to load the new files.
          if (!opts.batch) this.notice = { kind: "ok", scope: p.id, text: `${p.name} updated to ${res.version}. The gateway is restarting to load it. You can roll back from Versions.` };
          this.refreshAfterRestart();
          return "updated";
        }
        if (res.restartRequired) {
          if (!opts.batch) {
            this.confirm = { kind: "restart", plugins: [{ plugin: p, version: res.version ?? version }], reason: res.restartReason ?? "" };
            this.host.countSubagents();
          }
          return "restart";
        }
        if (!opts.batch) {
          this.notice = {
            kind: "ok",
            scope: p.id,
            text: `${p.name} updated to ${res.version}${res.reloaded === "hot" ? " — it's running the new version now, no restart needed" : ""}. Your settings and data are kept; you can roll back from Versions.`,
          };
        }
        return "updated";
      }
      if (!opts.batch) this.notice = { kind: "ok", scope: p.id, text: `${p.name} is already up to date.` };
      await this.host.refresh();
      return "up-to-date";
    } catch (err) {
      const notice = updateErrorNotice(p.name, version, err, () => void this.runUpdate(p, version));
      this.notice = { ...notice, scope: p.id };
      if ((err as { details?: { code?: string } })?.details?.code === "load_failed") await this.host.refresh();
      return "failed";
    } finally {
      this.working.delete(p.id);
      this.progress.delete(p.id);
      this.host.update();
    }
  }

  /** "Update all": one plugin after another, live progress, one summary (and ONE restart prompt if any need it). */
  async updateAll(): Promise<void> {
    if (this.updatingAll) return;
    const list = this.host
      .plugins()
      .map((p) => ({ p, v: (p as PluginSummary & { updateAvailable?: string | null }).updateAvailable }))
      .filter((x): x is { p: PluginSummary; v: string } => Boolean(x.v));
    if (!list.length) return;
    this.updatingAll = { total: list.length, done: 0 };
    this.notice = null;
    const by: Record<UpdateResult, string[]> = { updated: [], review: [], failed: [], "up-to-date": [], restart: [] };
    const restarts: { plugin: PluginSummary; version: string }[] = [];
    let lastError = null as Notice | null;
    for (const { p, v } of list) {
      const r = await this.runUpdate(p, v, { batch: true });
      by[r].push(p.name);
      if (r === "restart") restarts.push({ plugin: p, version: v });
      if (r === "failed") lastError = this.notice;
      this.updatingAll = { total: list.length, done: this.updatingAll!.done + 1 };
      this.host.update();
    }
    this.updatingAll = null;
    const parts: string[] = [];
    if (by.updated.length) parts.push(`Updated ${by.updated.join(", ")}${this.hotReload ? " — running now, no restart" : ""}.`);
    if (by.restart.length) parts.push(`${by.restart.join(", ")} installed; a restart loads ${by.restart.length === 1 ? "it" : "them"}.`);
    if (by.review.length) parts.push(`${by.review.join(", ")} ask${by.review.length === 1 ? "s" : ""} for new permissions — open ${by.review.length === 1 ? "it" : "each"} to review.`);
    if (by.failed.length) parts.push(`${by.failed.join(", ")} could not be updated${lastError ? `: ${lastError.text}` : "."}`);
    this.notice = {
      kind: by.failed.length ? "warn" : "ok",
      text: parts.join(" ") || "Everything is up to date.",
      ...(by.failed.length && lastError?.actions ? { actions: lastError.actions.filter((a) => a.href) } : {}),
    };
    if (restarts.length) {
      this.confirm = { kind: "restart", plugins: restarts, reason: "" };
      this.host.countSubagents();
    }
    await this.host.refresh();
    this.host.update();
  }

  /** The one restart prompt: only for plugins that can't be swapped in place. Keeps the session signed in. */
  private async restartNow(ids: string[]): Promise<void> {
    const id = ids[0];
    if (!id) return;
    try {
      await this.host.rpc("plugins.restart", { id, full: true });
      this.notice = { kind: "ok", text: "Restarting InfiniBot to load the update — this page reconnects by itself and you stay signed in." };
      this.refreshAfterRestart();
    } catch (err) {
      this.notice = { kind: "err", text: `Could not restart: ${errorMessage(err)}` };
    }
    this.host.update();
  }

  async runRollback(p: PluginSummary): Promise<void> {
    if (this.working.has(p.id)) return;
    this.working.add(p.id);
    this.notice = null;
    this.host.update();
    try {
      const res = await this.host.rpc<{ version: string; from: string; restored: string; restartRequired: boolean }>(
        "plugins.rollback",
        { id: p.id },
      );
      this.notice = {
        kind: "ok",
        scope: p.id,
        text:
          res.restored === "bundled"
            ? `${p.name} is back on the built-in version ${res.version}.`
            : `${p.name} rolled back from ${res.from} to ${res.version}.${res.restartRequired ? " The gateway is restarting to load it." : (res as { reloaded?: string }).reloaded === "hot" ? " It's running that version now — no restart needed." : ""}`,
      };
      await this.host.refresh();
      if (res.restartRequired) this.refreshAfterRestart();
    } catch (err) {
      this.notice = { kind: "err", scope: p.id, text: `Could not roll back ${p.name}: ${errorMessage(err)}` };
    } finally {
      this.working.delete(p.id);
      this.host.update();
    }
  }

  /** Plugins with a newer version this host can run, in page order. */
  pendingUpdates(): Array<{ p: PluginSummary; v: string }> {
    return this.host
      .plugins()
      .map((p) => ({ p, v: (p as PluginSummary & { updateAvailable?: string | null }).updateAvailable }))
      .filter((x): x is { p: PluginSummary; v: string } => Boolean(x.v));
  }

  /**
   * The banner at the very top of the Plugins page: "3 updates available —
   * Update all", each plugin as "Name 2026.9.28 → 2026.11.7" with its own
   * one-click Update, plus "Keep all plugins up to date".
   */
  renderTopBanner(): TemplateResult | typeof nothing {
    const list = this.pendingUpdates();
    const live = [...this.progress.entries()];
    if (!list.length && !live.length) return nothing;
    const n = list.length;
    const autoAll = this.updates?.autoAll;
    const askPaid = list.filter(({ p }) => p.access?.requires?.purchase && p.autoUpdateOwn == null && autoAll !== false);
    return html`<section class="pk-top-banner" role="region" aria-label="Plugin updates" data-updates-banner data-updates-count=${n}>
      <div class="pk-top-head">
        <span class="pk-top-ico" aria-hidden="true">${ICON.up}</span>
        <div class="pk-top-text">
          <b data-updates-title>${this.updatingAll
            ? `Updating ${Math.min(this.updatingAll.done + 1, this.updatingAll.total)} of ${this.updatingAll.total}…`
            : n
              ? `${n} update${n === 1 ? "" : "s"} available`
              : "Updating…"}</b>
          <span class="pk-top-sub">${this.hotReload ? "Applied while plugins run — no restart. Checksum-verified; a failed update is rolled back automatically." : "Checksum-verified; a failed update is rolled back automatically."}</span>
        </div>
        ${n > 0
          ? html`<button class="pp-btn primary pk-top-all" data-update-all-top ?disabled=${Boolean(this.updatingAll) || this.working.size > 0} @click=${() => void this.updateAll()}>
              ${ICON.up}<span>${this.updatingAll ? "Updating…" : n === 1 ? "Update" : `Update all (${n})`}</span>
            </button>`
          : nothing}
      </div>
      <ul class="pk-top-list">
        ${list.map(({ p, v }) => {
          const live = this.progress.get(p.id);
          const view = live ? updateStageView(live.stage, live.pct) : null;
          return html`<li class="pk-top-row" data-top-update=${p.id}>
            <button class="pm-link pk-top-name" @click=${() => this.host.open(p.id)}>${p.name}</button>
            <span class="pk-ver" data-version-arrow=${p.id}><span class="old">${p.version ?? "?"}</span> → <b class="new">${v}</b></span>
            ${p.updateFailure ? html`<span class="pk-top-fail" title=${p.updateFailure}>last try rolled back</span>` : nothing}
            ${view
              ? html`<span class="pk-top-live" role="status">${view.label}</span><progress max="100" .value=${view.value} aria-label=${`Updating ${p.name}`}></progress>`
              : html`<button class="pp-btn pk-top-one" data-top-update-btn=${p.id} ?disabled=${this.working.has(p.id) || Boolean(this.updatingAll)} @click=${() => this.askUpdate(p, v)}>${p.updateFailure ? "Retry" : "Update"}</button>`}
          </li>`;
        })}
      </ul>
      ${askPaid.length
        ? html`<div class="pk-top-ask" data-ask-paid-auto>
            ${askPaid.map(({ p }) => html`<span>Keep <b>${p.name}</b> (paid) up to date automatically?</span>
              <button class="pm-link" data-paid-auto-yes=${p.id} @click=${() => void this.setAuto(p, true)}>Yes</button>
              <button class="pm-link" data-paid-auto-no=${p.id} @click=${() => void this.setAuto(p, false)}>Ask me each time</button>`)}
          </div>`
        : nothing}
      ${autoAll !== undefined
        ? html`<label class="pk-top-auto"><input type="checkbox" data-auto-all .checked=${autoAll} @change=${(e: Event) => void this.setAutoAll((e.target as HTMLInputElement).checked)} />
            <span>Keep all plugins up to date <span class="pp-muted">(free plugins update themselves; paid ones ask first)</span></span></label>`
        : nothing}
    </section>`;
  }

  /** Header action on a plugin card: Update / live stage / Retry, next to the name and version. */
  renderHeadUpdate(p: PluginSummary): TemplateResult | typeof nothing {
    const live = this.progress.get(p.id);
    if (live) {
      const view = updateStageView(live.stage, live.pct);
      return html`<span class="pk-head-update working" data-update-badge=${p.id} data-stage=${live.stage}>${ICON.refresh}<span>${view.label}</span></span>`;
    }
    const v = (p as PluginSummary & { updateAvailable?: string | null }).updateAvailable;
    if (!v) return nothing;
    return html`<button type="button" class="pk-head-update" data-update-badge=${p.id} data-card-update=${p.id}
      title=${`Update ${p.name} ${p.version ?? ""} → ${v}`} ?disabled=${this.working.has(p.id) || Boolean(this.updatingAll)}
      @click=${(e: Event) => { e.stopPropagation(); e.preventDefault(); this.askUpdate(p, v); }}>${ICON.up}<span>${p.updateFailure ? "Retry" : "Update"}</span></button>`;
  }

  /** Sticky strip at the top of a plugin's detail page when a newer version is out (or while it updates). */
  renderDetailBanner(p: PluginSummary): TemplateResult | typeof nothing {
    const v = (p as PluginSummary & { updateAvailable?: string | null }).updateAvailable;
    const live = this.progress.get(p.id);
    const note = this.notice?.scope === p.id && !this.review ? this.notice : null;
    if (!v && !live && !note) return nothing;
    const view = live ? updateStageView(live.stage, live.pct) : null;
    return html`<div class="pk-detail-banner ${note && !live ? note.kind : ""}" role="status" aria-live="polite" data-detail-update-banner=${p.id} data-stage=${live?.stage ?? (note ? `notice-${note.kind}` : "available")}>
      <span class="pk-top-ico" aria-hidden="true">${ICON.up}</span>
      <span class="pk-db-text">${view
        ? html`Updating <b>${p.name}</b> to <b class="new">${live!.version ?? v}</b> · ${view.label}`
        : note
          ? html`${note.text}`
          : html`<b>${p.name}</b> <span class="pk-ver"><span class="old">${p.version ?? "?"}</span> → <b class="new">${v}</b></span> is available.${p.updateFailure ? html` <span class="pp-muted">The last try was rolled back: ${p.updateFailure}</span>` : nothing}`}</span>
      ${view ? html`<progress max="100" .value=${view.value} aria-label=${`Updating ${p.name}`}></progress>` : nothing}
      <span class="pk-db-actions">
        ${note && !live ? html`${this.renderNoticeActions(v ? { ...note, actions: note.actions?.filter((a) => a.href) } : note)}<button class="pm-link" @click=${() => this.say(null)}>Dismiss</button>` : nothing}
        ${v && !live ? html`<button class="pp-btn primary" data-detail-update=${p.id} ?disabled=${this.working.has(p.id)} @click=${() => this.askUpdate(p, v)}>${p.updateFailure || note?.kind === "err" ? `Retry update to ${v}` : `Update to ${v}`}</button>` : nothing}
      </span>
    </div>`;
  }

  async setAutoAll(enabled: boolean): Promise<void> {
    try {
      await this.host.rpc("plugins.updates.setAutoAll", { enabled });
      if (this.updates) this.updates = { ...this.updates, autoAll: enabled };
      await this.host.refresh();
    } catch (err) {
      this.say({ kind: "err", text: `Could not change "Keep all plugins up to date": ${errorMessage(err)}` });
    }
  }

  async setAuto(p: PluginSummary, auto: boolean): Promise<void> {
    try {
      await this.host.rpc("plugins.updates.setAuto", { id: p.id, auto });
      await this.host.refresh();
    } catch (err) {
      this.say({ kind: "err", scope: p.id, text: `Could not change auto-update: ${errorMessage(err)}` });
    }
  }

  /** The Versions section of a plugin's detail page. */
  renderVersions(d: PluginDetail): TemplateResult {
    const v = d.versions;
    const p = d.plugin;
    const busy = this.working.has(p.id);
    const short = v.sha256 ? `${v.sha256.slice(0, 12)}…` : null;
    return html`
      ${this.progress.get(p.id) ? this.renderUpdateRow(p.id, this.progress.get(p.id)!) : nothing}
      ${this.notice?.scope === p.id && !this.review ? html`<div class="pp-note ${this.notice.kind}" role="status" data-versions-notice>${this.notice.text} <span class="pk-notice-actions">${this.renderNoticeActions(this.notice)}</span></div>` : nothing}
      ${v.pendingRestart ? html`<div class="pp-note warn" data-pending-restart>Version ${v.pendingRestart} was installed automatically and takes effect at the next gateway restart.</div>` : nothing}
      <dl class="pp-kv">
        <dt>Installed</dt><dd data-version-current>${v.current ?? "—"}</dd>
        <dt>Source</dt><dd>${v.source}${v.overridesBundled ? " (replaces the built-in version)" : ""}${v.spec ? html` · <span class="pp-code">${v.spec}</span>` : nothing}</dd>
        ${v.installedAt ? html`<dt>Installed at</dt><dd>${new Date(v.installedAt).toLocaleString()}</dd>` : nothing}
        ${short ? html`<dt>Package SHA-256</dt><dd><span class="pp-code" title=${v.sha256 ?? ""}>${short}</span></dd>` : nothing}
        ${v.minHostVersion ? html`<dt>Needs InfiniBot</dt><dd>${v.minHostVersion} or newer</dd>` : nothing}
        <dt>Updates</dt><dd data-update-status>${v.updateCheck}${v.checkedAt ? html` <span class="pp-muted">· checked ${new Date(v.checkedAt).toLocaleString()}</span>` : nothing}</dd>
        ${v.blocked ? html`<dt>Held back</dt><dd>${v.blocked}</dd>` : nothing}
      </dl>
      ${v.updateAvailable && v.changelog?.length
        ? html`<div class="pk-changelog" data-changelog>
            <h4>What's new</h4>
            ${v.changelog.map(
              (c) => html`<div class="pk-change"><div class="pk-change-head"><b>${c.version}</b>${c.releasedAt ? html`<span class="pp-muted">${new Date(c.releasedAt).toLocaleDateString()}</span>` : nothing}</div><p>${c.notes || "No release notes."}</p></div>`,
            )}
          </div>`
        : nothing}
      ${v.managed
        ? html`<label class="pk-auto"><input type="checkbox" data-auto-update .checked=${Boolean(v.autoUpdate)} @change=${(e: Event) => void this.setAuto(p, (e.target as HTMLInputElement).checked)} />
            <span><b>Update automatically</b><br /><span class="pp-muted">${v.autoUpdateOwn == null && v.autoAll !== undefined
              ? v.paid
                ? "Paid plugin: it asks before updating itself. Tick to keep it up to date automatically."
                : v.autoAll
                  ? "On because \u201cKeep all plugins up to date\u201d is on."
                  : "Off because \u201cKeep all plugins up to date\u201d is off."
              : "Your choice for this plugin."} A version that asks for new permissions is never installed without you.</span></span></label>`
        : nothing}
      ${this.hotReload && v.updateAvailable ? html`<p class="pp-help" data-hot-note>Updates apply while ${p.name} runs — no gateway restart. The download is checksum-verified, and if the new version doesn't start, the current one is put back automatically.</p>` : nothing}
      <div class="pp-actions">
        <button class="pp-btn primary" data-update-now ?disabled=${!v.updateAvailable || busy} @click=${() => v.updateAvailable && this.askUpdate(p, v.updateAvailable)}>${busy ? (this.progress.get(p.id) ? updateStageView(this.progress.get(p.id)!.stage, this.progress.get(p.id)!.pct).label : "Working…") : v.updateAvailable ? `Update to ${v.updateAvailable}` : "Update"}</button>
        <button class="pp-btn" data-rollback ?disabled=${!v.rollbackAvailable || busy} title=${v.rollbackAvailable ? "" : "No previous version is kept for this plugin"} @click=${() => v.previousVersion && this.askRollback(p, v.previousVersion)}>${v.rollbackAvailable && v.previousVersion ? `Roll back to ${v.previousVersion}` : "Roll back"}</button>
        ${v.managed ? html`<button class="pp-btn" data-check-one ?disabled=${this.checking} @click=${() => void this.checkUpdates(true)}>${this.checking ? "Checking…" : "Check now"}</button>` : nothing}
      </div>
    `;
  }

  // ── overlays ───────────────────────────────────────────────────────

  private subagentNote(): TemplateResult {
    const n = this.host.runningSubagents();
    if (n === null) return html`<p class="pp-help">Checking for running sub-agents…</p>`;
    if (n === 0) return html`<p class="pp-help">No sub-agents are running.</p>`;
    return html`<div class="pp-note warn"><b>${n} sub-agent${n === 1 ? " is" : "s are"} running.</b> The restart stops ${n === 1 ? "it" : "them"}.</div>`;
  }

  private renderReview(): TemplateResult | typeof nothing {
    const r = this.review;
    if (!r) return nothing;
    if (r.action === "already-installed") return this.renderAlreadyHere(r);
    const title = `${ACTION_TITLE[r.action]} ${r.plugin.name}`;
    const isUpdate = r.action !== "install";
    const ready = this.reviewAccepted && this.overrideAccepted && !this.committing;
    const shown = isUpdate && r.newPermissions.length ? r.permissions.filter((p) => p.isNew) : r.permissions;
    const already = isUpdate ? r.permissions.length - r.newPermissions.length : 0;
    return html`<div class="pp-modal-bg" @click=${(e: Event) => e.target === e.currentTarget && this.cancelReview()}>
      <div class="pp-modal pk-review" role="dialog" aria-modal="true" aria-labelledby="pk-review-title" data-install-review tabindex="-1">
        <h3 id="pk-review-title">${title}</h3>
        <p class="pk-review-sub">
          ${r.currentVersion ? html`<span data-review-versions>${r.currentVersion} → <b>${r.plugin.version}</b></span>` : html`<span data-review-versions>Version <b>${r.plugin.version}</b></span>`}
          · by ${r.plugin.publisher}${r.firstParty ? " (first-party)" : ""}
          · ${formatBytes(r.sizeBytes)}, ${r.files} files
        </p>
        ${r.plugin.description ? html`<p class="pp-p">${r.plugin.description}</p>` : nothing}
        ${r.warnings.map((w) => html`<div class="pp-note warn" data-review-warning>${w}</div>`)}

        <h4 class="pk-h4">${isUpdate && r.newPermissions.length ? "New permissions it asks for" : "What it asks permission for"}</h4>
        ${shown.length === 0
          ? html`<p class="pp-p" data-review-none>${isUpdate && r.permissions.length ? "Nothing new — it keeps the permissions you already reviewed." : "Nothing. This plugin requests no permissions."}</p>`
          : html`<ul class="pk-perms" data-review-permissions>
              ${shown.map(
                (p) => html`<li class="pk-perm ${p.gated ? "gated" : ""}" data-review-permission=${p.key}>
                  <span class="pk-perm-text">${p.consent}</span>
                  <span class="pk-perm-meta">
                    <span class="pp-code">${p.key}</span>
                    ${p.isNew && isUpdate ? html`<span class="pk-flag new">New</span>` : nothing}
                    ${p.gated ? html`<span class="pk-flag gated">Stays off until you grant it</span>` : nothing}
                    ${p.blocked
                      ? html`<ib-upgrade-gate variant="chip" feature="cloud-machine" heading="Not available here" detail=${p.blocked} data-perm-blocked=${p.key}></ib-upgrade-gate>`
                      : nothing}
                  </span>
                </li>`,
              )}
            </ul>`}
        ${already > 0 && r.newPermissions.length ? html`<p class="pp-help">${already} permission${already === 1 ? "" : "s"} you already reviewed stay as you set them.</p>` : nothing}

        ${r.changelog ? html`<details class="pk-details"><summary>Changelog</summary><pre class="pk-pre">${r.changelog}</pre></details>` : nothing}
        <details class="pk-details"><summary>Package details</summary>
          <dl class="pp-kv">
            <dt>Plugin id</dt><dd class="pp-code">${r.plugin.id}</dd>
            <dt>SHA-256</dt><dd class="pp-code" data-review-sha>${r.sha256}</dd>
            <dt>Unpacked size</dt><dd>${formatBytes(r.unpackedBytes)}</dd>
            <dt>Source</dt><dd>${r.source === "registry" ? "Marketplace (checksum verified)" : r.source === "url" ? "URL" : "Uploaded file"}</dd>
            <dt>Needs InfiniBot</dt><dd>${r.plugin.minHostVersion} or newer</dd>
            ${r.plugin.license ? html`<dt>License</dt><dd>${r.plugin.license}</dd>` : nothing}
          </dl>
        </details>

        ${r.newPermissions.length
          ? html`<label class="pk-accept"><input type="checkbox" data-review-accept .checked=${this.reviewAccepted} @change=${(e: Event) => { this.reviewAccepted = (e.target as HTMLInputElement).checked; this.host.update(); }} />
              <span>I reviewed ${r.newPermissions.length === 1 ? "this permission" : `these ${r.newPermissions.length} permissions`} and want to ${isUpdate ? "update" : "install"} ${r.plugin.name}.</span></label>`
          : nothing}
        ${r.needsOverrideConfirmation
          ? html`<label class="pk-accept"><input type="checkbox" data-review-override .checked=${this.overrideAccepted} @change=${(e: Event) => { this.overrideAccepted = (e.target as HTMLInputElement).checked; this.host.update(); }} />
              <span>Replace the ${r.plugin.name} that ships with InfiniBot with this package. I trust where it came from.</span></label>`
          : nothing}

        <p class="pp-help" data-review-note>${isUpdate ? "Your settings, data, on/off switch and granted permissions are kept. The current version is kept so you can roll back." : r.notes.enable} ${r.permissions.some((p) => p.gated) ? r.notes.gated : ""}</p>
        ${r.notes.restart ? html`<div class="pp-note warn">${r.notes.restart}</div>${this.subagentNote()}` : nothing}

        <div class="pp-actions" style="justify-content:flex-end">
          <button class="pp-btn" data-review-cancel @click=${() => this.cancelReview()}>Cancel</button>
          <button class="pp-btn primary" data-review-confirm ?disabled=${!ready} @click=${() => void this.commitReview()}>
            ${this.committing ? "Installing…" : isUpdate ? `Update to ${r.plugin.version}` : "Install (stays off)"}
          </button>
        </div>
      </div>
    </div>`;
  }

  /**
   * The imported plugin is already here (ships with InfiniBot, or the same
   * package is installed): no error, offer to turn it on. A paid plugin
   * that isn't owned offers Buy / Connect your account instead.
   */
  private renderAlreadyHere(r: InstallReview): TemplateResult {
    const e = r.existing;
    const name = e?.name ?? r.plugin.name;
    const bundled = (e?.origin ?? "bundled") === "bundled";
    const access = e?.access;
    const locked = Boolean(access && !access.loadable);
    const on = Boolean(e?.enabled && e.loaded);
    const version = e?.version ?? r.currentVersion;
    const older = Boolean(version && version !== r.plugin.version);
    const title = `${name} is already ${bundled ? "included" : "installed"}`;
    return html`<div class="pp-modal-bg" @click=${(ev: Event) => ev.target === ev.currentTarget && this.cancelReview()}>
      <div class="pp-modal pk-review" role="dialog" aria-modal="true" aria-labelledby="pk-review-title" data-install-review data-review-action="already-installed" tabindex="-1">
        <h3 id="pk-review-title" data-review-title>${title}</h3>
        <p class="pp-p" data-review-already>
          ${bundled
            ? html`InfiniBot already comes with ${name}${version ? html` <b>${version}</b>` : nothing}, so there is nothing to install${older ? html` (the file you picked is ${r.plugin.version}, an older version)` : nothing}.`
            : html`${name} ${version ? html`<b>${version}</b> ` : nothing}is already installed from this same file, so there is nothing to install.`}
        </p>
        ${on
          ? html`<div class="pp-note ok" data-review-on>${name} is on.</div>`
          : locked
            ? html`<div class="pp-note warn" data-review-locked>
                  ${name} is a Pro plugin. It's included in Pro: upgrade once and it unlocks here by itself.
                </div>`
            : html`<p class="pp-help">Turning it on restarts InfiniBot for a few seconds.</p>`}
        ${this.enableError ? html`<div class="pp-note err" role="alert" data-review-error>${this.enableError}</div>` : nothing}
        <div class="pp-actions" style="justify-content:flex-end">
          <button class="pp-btn" data-review-cancel @click=${() => this.cancelReview()}>${on ? "Close" : "Cancel"}</button>
          ${on
            ? html`<button class="pp-btn primary" data-review-open @click=${() => { const id = r.plugin.id; this.cancelReview(); this.host.open(id); }}>Open ${name}</button>`
            : locked
              ? html`<button class="pp-btn primary" data-review-buy @click=${() => this.host.buy?.(r.plugin.id)}>Upgrade to Pro</button>`
              : html`<button class="pp-btn primary" data-review-enable ?disabled=${this.committing} @click=${() => void this.enableExisting(r)}>
                  ${this.committing ? "Turning on…" : `Enable ${name}`}
                </button>`}
        </div>
      </div>
    </div>`;
  }

  enableError: string | null = null;

  /** "Enable it" from the already-here dialog: the same switch as the card. */
  async enableExisting(r: InstallReview): Promise<void> {
    if (this.committing) return;
    this.committing = true;
    this.enableError = null;
    this.host.update();
    try {
      await this.host.rpc("plugins.setEnabled", { id: r.plugin.id, enabled: true });
      this.review = null;
      void this.host.rpc("plugins.install.cancel", { reviewId: r.reviewId }).catch(() => undefined);
      this.notice = {
        kind: "ok",
        pluginId: r.plugin.id,
        scope: r.plugin.id,
        text: `${r.existing?.name ?? r.plugin.name} is on. InfiniBot is restarting for a few seconds to load it.`,
      };
      await this.host.refresh();
      this.refreshAfterRestart();
    } catch (err) {
      this.enableError = `Couldn't turn it on: ${errorMessage(err)}`;
    } finally {
      this.committing = false;
      this.host.update();
    }
  }

  private renderConfirm(): TemplateResult | typeof nothing {
    const c = this.confirm;
    if (!c) return nothing;
    const close = () => {
      this.confirm = null;
      this.host.update();
    };
    if (c.kind === "restart") {
      const names = c.plugins.map((x) => `${x.plugin.name} ${x.version}`).join(", ");
      return html`<div class="pp-modal-bg" @click=${(e: Event) => e.target === e.currentTarget && close()}>
        <div class="pp-modal" role="dialog" aria-modal="true" aria-label="Restart to finish the update" data-packages-confirm="restart" tabindex="-1">
          <h3>Restart to finish the update</h3>
          <p class="pp-p">${names} ${c.plugins.length === 1 ? "is" : "are"} installed. ${c.reason ? html`${c.reason}.` : "It connects a chat channel or model provider when InfiniBot starts, so it needs one quick restart."}</p>
          <p class="pp-p">You stay signed in and this page reconnects by itself. Until then the current version keeps running.</p>
          ${this.subagentNote()}
          <div class="pp-actions" style="justify-content:flex-end">
            <button class="pp-btn" data-restart-later @click=${close}>Later</button>
            <button class="pp-btn primary" data-restart-now @click=${() => { close(); void this.restartNow(c.plugins.map((x) => x.plugin.id)); }}>Restart now</button>
          </div>
        </div>
      </div>`;
    }
    const running = c.plugin.status === "loaded";
    const go = () => {
      close();
      if (c.kind === "update") void this.runUpdate(c.plugin, c.version);
      else void this.runRollback(c.plugin);
    };
    const title = c.kind === "update" ? `Update ${c.plugin.name} to ${c.version}?` : `Roll ${c.plugin.name} back to ${c.version}?`;
    return html`<div class="pp-modal-bg" @click=${(e: Event) => e.target === e.currentTarget && close()}>
      <div class="pp-modal" role="dialog" aria-modal="true" aria-label=${title} data-packages-confirm=${c.kind} tabindex="-1">
        <h3>${title}</h3>
        <p class="pp-p">${c.kind === "update"
          ? "Your settings, data and permissions are kept, and the current version is kept so you can roll back."
          : `This puts version ${c.version} back. The version you are leaving is kept, so you can return to it.`}</p>
        ${running ? html`<p class="pp-p">${c.plugin.name} is running, so the gateway restarts to load the other version. Open connections reconnect automatically.</p>${this.subagentNote()}` : html`<p class="pp-help">${c.plugin.name} is off, so nothing restarts.</p>`}
        <div class="pp-actions" style="justify-content:flex-end">
          <button class="pp-btn" @click=${close}>Cancel</button>
          <button class="pp-btn primary" data-packages-confirm-go @click=${go}>${c.kind === "update" ? (running ? "Update & restart" : "Update") : running ? "Roll back & restart" : "Roll back"}</button>
        </div>
      </div>
    </div>`;
  }

  renderOverlays(): TemplateResult {
    return html`
      ${this.dragging ? html`<div class="pk-drop" data-drop-overlay aria-hidden="true"><div class="pk-drop-box">${ICON.upload}<b>Drop the plugin to import it</b><span>A .zip or a plugin folder · you review its permissions before anything installs</span></div></div>` : nothing}
      ${this.renderReview()}
      ${this.renderConfirm()}
    `;
  }

  /** Escape closes the top-most package overlay. Returns true when it handled the key. */
  handleEscape(): boolean {
    if (this.confirm) {
      this.confirm = null;
      this.host.update();
      return true;
    }
    if (this.review && !this.committing) {
      this.cancelReview();
      return true;
    }
    if (this.detailId && this.tab === "marketplace") {
      this.closeDetail();
      return true;
    }
    return false;
  }
}
