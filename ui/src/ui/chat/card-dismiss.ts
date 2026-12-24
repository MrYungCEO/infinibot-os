/**
 * Chat-embedded card chrome: dismiss (X) + collapse-to-chip, shared by every
 * inline card in a chat thread — schedule cards / proposals
 * (<ib-schedule-cards>), setup offers (<ib-setup-offer-cards>), ask_user
 * questions and secret requests (<ib-user-input-chip>).
 *
 * View state only. Dismissing or collapsing never touches the underlying
 * record: a schedule stays scheduled, a pending question stays pending (the
 * modal / Schedule page / Approvals inbox still reach it).
 *
 * State is keyed by the card's OWN session (the record's requester session,
 * canonicalised so "main" ≡ "agent:main:main") + family + card id, persisted
 * in localStorage, so it survives reloads and session switches, and it is the
 * same in the sidebar chat (<agent-chat-modal>) and /webchat: both read this
 * store and re-render on `infinibot:chat-card-view` (same document) and on the
 * `storage` event (another tab / window).
 *
 * Default view: pending cards are open; resolved cards (saved, declined,
 * answered, done, plain schedule listings) auto-collapse to a one-line chip
 * unless the person expanded them.
 */

import { html, nothing, type TemplateResult } from "lit";

import { icons } from "../icons";

export type CardFamily = "schedule" | "setup" | "question" | "secret";
export type CardView = "open" | "chip" | "dismissed";

type Entry = { v: CardView; at: number };

const STORAGE_KEY = "ib.chat-cards.v1";
const MAX_ENTRIES = 800;
export const CARD_VIEW_EVENT = "infinibot:chat-card-view";

/** Canonical session: lower-case "agent:<id>:<rest>" ("main" → agent:main:main). Pure. */
export function canonicalSession(key: string | null | undefined): string {
  const k = (key ?? "").trim().toLowerCase();
  if (!k) return "-";
  const m = /^agent:([^:]+):(.+)$/.exec(k);
  if (m) return `agent:${m[1]}:${m[2]}`;
  if (/^agent:[^:]+$/.test(k)) return `${k}:main`;
  return `agent:main:${k}`;
}

export function cardKey(sessionKey: string | null | undefined, family: CardFamily, id: string): string {
  return `${canonicalSession(sessionKey)}|${family}:${id}`;
}

/** Effective view for a card given the stored choice. Pure. */
export function resolveView(stored: CardView | undefined, resolved: boolean): CardView {
  if (stored) return stored;
  return resolved ? "chip" : "open";
}

/** Drop the oldest entries beyond `max`. Pure. */
export function pruneEntries(map: Record<string, Entry>, max = MAX_ENTRIES): Record<string, Entry> {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  const keep = keys.sort((a, b) => map[b]!.at - map[a]!.at).slice(0, max);
  const out: Record<string, Entry> = {};
  for (const k of keep) out[k] = map[k]!;
  return out;
}

function parse(raw: string | null): Record<string, Entry> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== "object") return {};
    const out: Record<string, Entry> = {};
    for (const [k, e] of Object.entries(obj as Record<string, unknown>)) {
      const v = (e as Entry | null)?.v;
      if (v === "open" || v === "chip" || v === "dismissed") out[k] = { v, at: Number((e as Entry).at) || 0 };
    }
    return out;
  } catch {
    return {};
  }
}

let cache: Record<string, Entry> | null = null;
let listening = false;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function load(): Record<string, Entry> {
  if (cache) return cache;
  cache = parse(storage()?.getItem(STORAGE_KEY) ?? null);
  if (!listening && typeof window !== "undefined") {
    listening = true;
    // Another tab / window (e.g. /webchat open next to the app) changed it.
    window.addEventListener("storage", (e) => {
      if (e.key !== STORAGE_KEY) return;
      cache = parse(e.newValue);
      emit();
    });
  }
  return cache;
}

function emit(): void {
  try {
    window.dispatchEvent(new CustomEvent(CARD_VIEW_EVENT));
  } catch {
    /* non-browser test env */
  }
}

export function getCardView(sessionKey: string | null | undefined, family: CardFamily, id: string, resolved: boolean): CardView {
  return resolveView(load()[cardKey(sessionKey, family, id)]?.v, resolved);
}

export function setCardView(sessionKey: string | null | undefined, family: CardFamily, id: string, v: CardView): void {
  const next = pruneEntries({ ...load(), [cardKey(sessionKey, family, id)]: { v, at: Date.now() } });
  cache = next;
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* quota / private mode: keep the in-memory choice */
  }
  emit();
}

/** Test hook. */
export function _resetCardViews(): void {
  cache = null;
}

/** Re-render a Lit host whenever any card's view changes (any surface / tab). */
export function bindCardViews(host: { requestUpdate(): void }): { connect(): void; disconnect(): void } {
  const on = () => host.requestUpdate();
  return {
    connect: () => {
      load();
      window.addEventListener(CARD_VIEW_EVENT, on);
    },
    disconnect: () => window.removeEventListener(CARD_VIEW_EVENT, on),
  };
}

export type CardChromeOpts = {
  family: CardFamily;
  id: string;
  /** The record's own session (requester.sessionKey), falling back to the view's key. */
  sessionKey: string | null | undefined;
  /** Resolved cards (saved / answered / done / listings) start as a chip. */
  resolved: boolean;
  /** One-line chip content. */
  title: string;
  status?: string;
  statusTone?: "ok" | "gold" | "danger" | "dim";
  icon?: TemplateResult;
  /** What the card is, for screen readers ("schedule card", "setup suggestion"). */
  noun: string;
};

const dismissLabel = (o: CardChromeOpts) => `Dismiss ${o.noun}: ${o.title}`;

/**
 * Wrap an inline card with the X + collapse controls (open) or render it as a
 * one-line chip (collapsed); nothing once dismissed.
 */
export function renderCardChrome(o: CardChromeOpts, body: () => TemplateResult): TemplateResult | typeof nothing {
  const view = getCardView(o.sessionKey, o.family, o.id, o.resolved);
  if (view === "dismissed") return nothing;
  const dismiss = (ev: Event) => {
    ev.stopPropagation();
    setCardView(o.sessionKey, o.family, o.id, "dismissed");
  };
  if (view === "chip") {
    return html`<div class="ccd-chip" role="listitem" data-card-family=${o.family} data-card-id=${o.id} data-testid="chat-card-chip">
      <button type="button" class="ccd-chip__main" aria-expanded="false" aria-label=${`Expand ${o.noun}: ${o.title}`}
        @click=${() => setCardView(o.sessionKey, o.family, o.id, "open")}>
        ${o.icon ? html`<span class="ccd-chip__icon" aria-hidden="true">${o.icon}</span>` : nothing}
        <span class="ccd-chip__title">${o.title}</span>
        ${o.status ? html`<span class="ccd-chip__status" data-tone=${o.statusTone ?? "dim"}>${o.status}</span>` : nothing}
        <span class="ccd-chip__chev" aria-hidden="true">${icons.chevronDown}</span>
      </button>
      <button type="button" class="ccd-btn" data-testid="chat-card-dismiss" aria-label=${dismissLabel(o)} title="Dismiss" @click=${dismiss}>${icons.x}</button>
    </div>`;
  }
  return html`<div class="ccd-wrap" data-card-family=${o.family} data-card-id=${o.id}>
    ${body()}
    <div class="ccd-tools">
      <button type="button" class="ccd-btn" data-testid="chat-card-collapse" aria-expanded="true" aria-label=${`Collapse ${o.noun}: ${o.title}`} title="Collapse"
        @click=${(ev: Event) => {
          ev.stopPropagation();
          setCardView(o.sessionKey, o.family, o.id, "chip");
        }}>${icons.chevronUp}</button>
      <button type="button" class="ccd-btn" data-testid="chat-card-dismiss" aria-label=${dismissLabel(o)} title="Dismiss" @click=${dismiss}>${icons.x}</button>
    </div>
  </div>`;
}

/** Styles for the chrome (inline <style> next to each card list; works in light and shadow DOM). */
export const CARD_CHROME_CSS = /* css */ `
.ccd-wrap { position: relative; min-width: 0; }
.ccd-wrap > :first-child { margin: 0; }
.ccd-wrap .sch-ccard__head, .ccd-wrap .so-row, .ccd-wrap .uic-head { padding-right: 76px; }
.ccd-tools { position: absolute; top: 0; right: 0; display: flex; }
.ccd-wrap[data-card-family="secret"] { display: flex; align-items: center; gap: 4px; max-width: 100%; }
.ccd-wrap[data-card-family="secret"] .ccd-tools { position: static; }
.ccd-wrap[data-card-family="secret"] .uin-chip { min-width: 0; min-height: 44px; }
.ccd-btn { flex: none; width: 44px; height: 44px; min-width: 44px; min-height: 44px; padding: 0; margin: 0; display: grid; place-items: center;
  border: 0; background: transparent; cursor: pointer; border-radius: 12px; color: var(--gt-dim, var(--muted, #a1a1aa));
  -webkit-tap-highlight-color: transparent; transition: color 140ms, background 140ms; }
.ccd-btn svg { width: 16px; height: 16px; }
.ccd-btn:hover { color: var(--gt-fg, var(--text, #fafafa)); background: color-mix(in srgb, var(--gt-fg, #fafafa) 7%, transparent); }
.ccd-btn:focus-visible, .ccd-chip__main:focus-visible { outline: 2px solid var(--gt-gold, var(--accent, #fbbf24)); outline-offset: -2px; }
.ccd-chip { display: flex; align-items: center; min-width: 0; max-width: 100%; min-height: 44px; box-sizing: border-box; border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 18%, var(--gt-line, rgba(255,255,255,.08)));
  background: color-mix(in srgb, var(--bg, #050505) 45%, transparent); }
.ccd-chip__main { flex: 1; min-width: 0; min-height: 44px; display: flex; align-items: center; gap: 8px; padding: 0 4px 0 12px; border: 0; background: transparent;
  cursor: pointer; color: var(--gt-fg, var(--text, #fafafa)); font-family: inherit; font-size: 12.5px; font-weight: 560; line-height: 1.2; text-align: left; border-radius: 14px 0 0 14px; }
.ccd-chip__icon { flex: none; display: grid; place-items: center; color: var(--gt-gold-ink, #fde68a); }
.ccd-chip__icon svg { width: 14px; height: 14px; }
.ccd-chip__title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ccd-chip__status { flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 10.5px/1.4 var(--mono, monospace);
  letter-spacing: 0.03em; color: var(--gt-dim, #a1a1aa); }
.ccd-chip__status[data-tone="ok"] { color: var(--ok, #22c55e); }
.ccd-chip__status[data-tone="gold"] { color: var(--gt-gold-ink, #fde68a); }
.ccd-chip__status[data-tone="danger"] { color: var(--danger, #ef4444); }
.ccd-chip__chev { flex: none; display: grid; place-items: center; color: var(--gt-faint, #71717a); }
.ccd-chip__chev svg { width: 14px; height: 14px; }
/* Laptops/tablets 1101-1680px get body { zoom: 0.7 } (viewport-scale.css): keep touch targets >= 44 real px there. */
@media (pointer: coarse) and (min-width: 1101px) and (max-width: 1680px) {
  .ccd-btn { width: calc(44px / var(--ui-viewport-zoom, 0.7)); height: calc(44px / var(--ui-viewport-zoom, 0.7));
    min-width: calc(44px / var(--ui-viewport-zoom, 0.7)); min-height: calc(44px / var(--ui-viewport-zoom, 0.7)); }
  .ccd-chip, .ccd-chip__main { min-height: calc(44px / var(--ui-viewport-zoom, 0.7)); }
}
@media (prefers-reduced-motion: no-preference) { .ccd-chip { animation: ccd-in 180ms ease-out both; } }
@keyframes ccd-in { from { opacity: 0; transform: translateY(2px); } }
`;
