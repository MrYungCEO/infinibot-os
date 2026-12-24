/**
 * The marketplace store listing (hero, action panel, overview + gallery,
 * permissions, versions, About facts): ONE template used by
 *  - the in-app Marketplace tab detail page (packages.ts renderMarketDetail), and
 *  - the public affiliate product page /store/<slug>/p/<pluginId>
 *    (src/saas/cloud/storefront-product-pages.ts renders it to HTML with
 *    src/saas/cloud/lit-to-string.ts and inlines the same MARKET_STYLES).
 *
 * Each caller fills the slots it owns: the app passes Install / Buy / Update
 * buttons and its lightbox; the public page passes a ref-carrying Buy CTA and
 * plain links. Everything else (sections, facts, permission wording, version
 * list) lives here, so the two pages can't drift apart.
 *
 * No DOM access: plain Lit templates, safe to import in node (tests + the
 * Netlify function bundle).
 */

import { html, nothing, type TemplateResult } from "lit";

import { formatBytes } from "./api.js";
import { renderDetailHero, renderGallery, renderVerified, type CardIcon, type Screenshot } from "./card.js";
import { categoryLabel } from "./model.js";
import { pluginTier } from "../../learn-content/targets.js";
import type { MarketDetail, MarketEntry, MarketPermissions } from "./packages.js";

type Slot = TemplateResult | typeof nothing | string;

export const TIER_LABEL = { "first-party": "First-party", verified: "Verified", community: "Community" } as const;

/** Trust tier of a listing, worded like the Installed tab's tier pill. */
export function marketTier(e: Pick<MarketEntry, "firstParty" | "publisher">): keyof typeof TIER_LABEL {
  return e.firstParty ? "first-party" : e.publisher.verified ? "verified" : "community";
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && Boolean(x.trim())) : []);
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** A listing's declared permissions in plain English, riskiest first. Exported for tests. */
export function marketPermissionLines(p: MarketPermissions | null | undefined): Array<{ key: string; text: string; risk: "high" | "medium" | "low" }> {
  if (!p || typeof p !== "object") return [];
  const out: Array<{ key: string; text: string; risk: "high" | "medium" | "low" }> = [];
  if (p.exec === true) out.push({ key: "exec", text: "Runs programs on the gateway machine", risk: "high" });
  if (p.phi === true) out.push({ key: "phi", text: "Stores protected health information", risk: "high" });
  const gated = strs(p.gated);
  if (gated.length) out.push({ key: "gated", text: `Asks for extra access that stays off until you grant it: ${andList(gated)}`, risk: "high" });
  const secrets = strs(p.secrets);
  if (secrets.length) out.push({ key: "secrets", text: `Uses ${secrets.length === 1 ? "the secret" : "the secrets"} ${andList(secrets)}`, risk: "medium" });
  const network = strs(p.network);
  if (network.length) out.push({ key: "network", text: `Connects to ${andList(network)}`, risk: "medium" });
  const channels = strs(p.channels);
  if (channels.length) out.push({ key: "channels", text: `Sends and receives messages on ${andList(channels)}`, risk: "medium" });
  if (p.credits === true) out.push({ key: "credits", text: "Spends InfiniBot credits", risk: "medium" });
  const fs = strs(p.fs);
  if (fs.length) out.push({ key: "fs", text: `Reads and writes files in ${andList(fs)}`, risk: "low" });
  return out;
}

const SHIELD = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/></svg>`;
const EXT = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`;

export function renderMarketTierPill(e: Pick<MarketEntry, "firstParty" | "publisher">): TemplateResult {
  const t = marketTier(e);
  return html`<span class="pm-tier t-${t}" title=${t === "first-party" ? "Made by InfiniBot" : t === "verified" ? "Verified publisher" : "Third-party publisher"}>${t === "first-party" ? html`<span class="pm-tier-glyph">${SHIELD}</span>` : nothing}${TIER_LABEL[t]}</span>`;
}

/** Store plan tier: "pro" (plan-included in Pro), "free", or "paid" (a third-party seller's own price). */
export function storePlanTier(e: Pick<MarketEntry, "id" | "firstParty" | "pricing">): "free" | "pro" | "paid" {
  if (e.firstParty && (e.pricing.model === "paid" || pluginTier(e.id) === "pro")) return "pro";
  if (!e.firstParty && e.pricing.model === "paid") return "paid";
  return pluginTier(e.id) === "pro" ? "pro" : "free";
}

/** One plan ladder: first-party paid plugins are plan-included in Pro (no per-plugin price). */
export function renderMarketPrice(e: Pick<MarketEntry, "id" | "firstParty" | "pricing" | "priceLabel">): TemplateResult {
  const tier = storePlanTier(e);
  if (tier === "pro") return html`<span class="pk-price paid pk-tier-pro" data-price data-plan-tier="pro">Pro</span>`;
  if (tier === "free") return html`<span class="pk-price free" data-price data-plan-tier="free">Free</span>`;
  return html`<span class="pk-price paid" data-price data-plan-tier="paid">${e.priceLabel}</span>`;
}

/** The About facts list (version, publisher, trust, price, category, size, checksum, host version, links). */
export function renderMarketFacts(e: MarketDetail, extra: Slot = nothing): TemplateResult {
  const released = e.versions?.find((v) => v.version === e.version)?.releasedAt ?? e.versions?.[0]?.releasedAt;
  const date = released && !Number.isNaN(Date.parse(released)) ? new Date(released).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : null;
  const sha = e.sha256 ? `${e.sha256.slice(0, 12)}…` : null;
  return html`<dl class="pm-facts" data-market-facts>
      <div><dt>Version</dt><dd data-market-version>v${e.version}</dd></div>
      <div><dt>Publisher</dt><dd>${e.publisher.name}${e.publisher.verified ? renderVerified() : nothing}</dd></div>
      <div><dt>Trust</dt><dd>${TIER_LABEL[marketTier(e)]}</dd></div>
      <div><dt>Plan</dt><dd data-plan-tier=${storePlanTier(e)}>${storePlanTier(e) === "pro" ? "Included in Pro" : storePlanTier(e) === "free" ? "Free" : e.priceLabel}</dd></div>
      <div><dt>Category</dt><dd>${categoryLabel(e.category)}</dd></div>
      ${e.sizeBytes ? html`<div><dt>Size</dt><dd>${formatBytes(e.sizeBytes)}</dd></div>` : nothing}
      ${sha ? html`<div><dt>SHA-256</dt><dd><span class="pp-code" title=${e.sha256 ?? ""} data-market-sha>${sha}</span></dd></div>` : nothing}
      <div><dt>Needs InfiniBot</dt><dd>${e.minHostVersion} or newer</dd></div>
      ${date ? html`<div><dt>Released</dt><dd>${date}</dd></div>` : nothing}
      ${extra}
      ${e.homepageUrl ? html`<div class="pm-facts-links"><dt>Links</dt><dd><a class="pm-ext" href=${e.homepageUrl} target="_blank" rel="noopener noreferrer">Website<span class="pm-ext-ic">${EXT}</span></a></dd></div>` : nothing}
    </dl>`;
}

function section(id: string, title: string, body: unknown): TemplateResult {
  return html`<section class="pm-dsec" id=${`msec-${id}`} data-market-section=${id} aria-labelledby=${`msech-${id}`}>
      <div class="pm-dsec-head"><h2 class="pm-dsec-title" id=${`msech-${id}`}>${title}</h2></div>
      ${body}
    </section>`;
}

export type MarketListingSpec = {
  entry: MarketDetail;
  cover: string;
  onCoverError?: () => void;
  icon: CardIcon;
  /** Hero meta extras after the tier pill (vault badge…) and after the version (install state…). */
  metaBadges?: Slot;
  metaTail?: Slot;
  /** Hero right-hand side (defaults to the price chip). */
  heroActions?: Slot;
  backLabel: string;
  onBack?: () => void;
  /** Public pages: the back control is a real link. */
  backHref?: string;
  /** Action panel: copy on the left, buttons on the right. */
  actionCopy: Slot;
  actions: Slot;
  /** Notes between the action panel and the sections (payment errors, load errors). */
  notes?: Slot;
  /** Screenshot handling: the app opens its lightbox; public pages link to the image. */
  img?: (src: string) => string | undefined;
  onShotError?: (s: Screenshot) => void;
  onOpenShot?: (index: number, from: HTMLElement) => void;
  shotHref?: (s: Screenshot) => string;
  /** Release notes renderer (Markdown → safe HTML); plain text when omitted. */
  changelog?: (text: string) => Slot;
  /** Rendered description (the app's Markdown renderer, or server-rendered safe HTML). */
  description: Slot;
  /** Permissions still loading (app: the list entry has none until the registry detail arrives). */
  permissionsLoading?: boolean;
  permissionsHelp?: string;
  factsExtra?: Slot;
  /** Extra sections after Versions (public pages: "Recommended by"…). */
  after?: Slot;
};

/** The store listing body, `<article class="pm-detail pk-mdetail">`. */
export function renderMarketListing(s: MarketListingSpec): TemplateResult {
  const e = s.entry;
  const img = s.img ?? ((src: string) => src);
  const shots = e.listing.screenshots.filter((x) => Boolean(img(x.src)));
  const perms = marketPermissionLines(e.permissions);
  return html`<article class="pm-detail pk-mdetail" data-market-detail-page=${e.id} aria-label=${`${e.name} in the marketplace`}>
      ${renderDetailHero({
        name: e.name,
        cover: s.cover,
        onCoverError: s.onCoverError,
        icon: s.icon,
        kicker: categoryLabel(e.category),
        tagline: e.listing.tagline || "",
        meta: html`${renderMarketTierPill(e)}${s.metaBadges ?? nothing}<span>${e.publisher.name}${e.publisher.verified ? renderVerified() : nothing}</span><span>v${e.version}</span>${s.metaTail ?? nothing}`,
        actions: s.heroActions ?? renderMarketPrice(e),
        backLabel: s.backLabel,
        onBack: s.onBack ?? (() => undefined),
        backHref: s.backHref,
      })}
      <div class="pm-enable-cta pk-actions-panel" data-market-actions>
        <div>${s.actionCopy}</div>
        <span class="pm-enable-actions">${s.actions}</span>
      </div>
      ${s.notes ?? nothing}
      <div class="pm-dgrid">
        <div class="pm-dmain">
          ${section("overview", "Overview", html`
            ${renderGallery({
              name: e.name,
              shots,
              src: (x) => img(x.src),
              onError: (x) => s.onShotError?.(x),
              onOpen: (i, from) => s.onOpenShot?.(i, from),
              href: s.shotHref,
            })}
            <div class="pm-overview">
              <div class="pm-prose" data-description>${s.description}</div>
              ${e.tags.length ? html`<div class="pm-tags lg">${e.tags.map((t) => html`<span class="pm-chip">${t}</span>`)}</div>` : nothing}
            </div>`)}
          ${section("permissions", "Permissions", s.permissionsLoading
            ? html`<div class="pm-dloading" aria-busy="true"><div class="sk w60"></div><div class="sk w90"></div></div>`
            : perms.length
              ? html`<ul class="pk-perms" data-market-permissions>${perms.map((p) => html`<li class="pk-perm ${p.risk === "high" ? "gated" : ""}" data-market-permission=${p.key}><span class="pk-perm-text">${p.text}</span><span class="pk-perm-meta"><span class="pk-flag ${p.risk === "high" ? "gated" : "new"}">${p.risk === "high" ? "High impact" : p.risk === "medium" ? "Medium" : "Low"}</span></span></li>`)}</ul>
                  <p class="pp-help">${s.permissionsHelp ?? "You review each one again before it installs. Gated access stays off until you grant it."}</p>`
              : html`<p class="pp-p pp-muted" data-market-permissions-none>${e.permissions ? "It asks for no special permissions." : "The listing doesn't summarise its permissions. You see the full list in the review before anything installs."}</p>`)}
          ${e.versions?.length
            ? section("versions", "Versions", html`<div class="pk-changelog" data-market-versions>${e.versions.slice(0, 6).map(
                (v) => html`<div class="pk-change"><div class="pk-change-head"><b>${v.version}</b>${v.releasedAt && !Number.isNaN(Date.parse(v.releasedAt)) ? html`<span class="pp-muted">${new Date(v.releasedAt).toLocaleDateString()}</span>` : nothing}${v.sizeBytes ? html`<span class="pp-muted">${formatBytes(v.sizeBytes)}</span>` : nothing}</div>${v.changelog ? (s.changelog ? html`<div class="pm-prose pk-change-md">${s.changelog(v.changelog)}</div>` : html`<p>${v.changelog}</p>`) : html`<p>No release notes.</p>`}</div>`,
              )}</div>`)
            : nothing}
          ${s.after ?? nothing}
        </div>
        <aside class="pm-dside" aria-label=${`About ${e.name}`}>
          <h2 class="pm-side-h">About</h2>
          ${renderMarketFacts(e, s.factsExtra)}
        </aside>
      </div>
    </article>`;
}
