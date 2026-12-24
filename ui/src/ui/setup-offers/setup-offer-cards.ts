/**
 * <ib-setup-offer-cards session-key="…"> — inline "Let <name> use X" cards in
 * the chat thread (offer_setup / browser_connect from any brain, plus the
 * first-chat welcome's local cards). One click sets it up; the outcome goes
 * back to the agent that asked.
 *
 * <ib-setup-offer-modal> — the full setup behind a card when one click isn't
 * enough: the Chrome extension install with automatic pairing (embeds
 * <ib-browser-connect-setup auto-pair>), or a connector's own setup page.
 * Keys never come through here: a key card opens the existing request_secret
 * modal (<ib-user-input-modal>).
 *
 * Mounted once in app-render.ts (modal) and in webchat's thread (cards).
 * `?offerDemo=1` renders every card state with no RPCs (visual checks).
 */

import { LitElement, html, nothing, svg as svgPart, type SVGTemplateResult, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import "../components/browser-connect-setup";
import { GLASS_TOOLS_CSS } from "../views/glass-tools-shared";
import { CARD_CHROME_CSS, bindCardViews, renderCardChrome } from "../chat/card-dismiss";
import {
  SETUP_OFFER_EVENT,
  completeOffer,
  declineOffer,
  doneLabel,
  channelOfOffer,
  focusOffer,
  getSetupOfferClient,
  manageOffer,
  offerCardView,
  type OfferCardView,
  getSetupOfferState,
  navigateApp,
  offersForSession,
  primaryLabel,
  runOffer,
  smallPrint,
  type SetupOfferRecord,
  type SetupOfferState,
} from "./store";

const svg = (body: SVGTemplateResult) =>
  html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS: Record<string, { art: TemplateResult; tint: string }> = {
  gmail: { art: svg(svgPart`<rect x="3" y="5.5" width="18" height="13" rx="2.2"/><path d="m3.6 6.6 8.4 6.4 8.4-6.4"/>`), tint: "#ea4335" },
  github: { art: svg(svgPart`<circle cx="6.5" cy="6" r="2"/><circle cx="6.5" cy="18" r="2"/><circle cx="17.5" cy="9" r="2"/><path d="M6.5 8v8M17.5 11c0 3-3 4-6 4.5"/>`), tint: "#e6edf3" },
  notion: { art: svg(svgPart`<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M9 8v8M9 8l6 8M15 8v8"/>`), tint: "#f5f5f5" },
  telegram: { art: svg(svgPart`<path d="M21 4 3 11l6 2.2L19 7l-8 7.5.4 5.5 3-4 4.6 3.5z"/>`), tint: "#2aabee" },
  discord: { art: svg(svgPart`<path d="M7 7.5c3-1.3 7-1.3 10 0l1.6 8.5c-1.6 1.3-3.3 2-4.6 2.3l-.8-1.6M7 7.5 5.4 16c1.6 1.3 3.3 2 4.6 2.3l.8-1.6"/><circle cx="9.5" cy="12.5" r="1"/><circle cx="14.5" cy="12.5" r="1"/>`), tint: "#5865f2" },
  slack: { art: svg(svgPart`<path d="M9 3.5v7M15 13.5v7M3.5 15h7M13.5 9h7"/>`), tint: "#e01e5a" },
  youtube: { art: svg(svgPart`<rect x="2.5" y="6" width="19" height="12" rx="3.5"/><path d="m10 9.2 5 2.8-5 2.8z" fill="currentColor"/>`), tint: "#ff3b30" },
  x: { art: svg(svgPart`<path d="M4.5 4.5 19.5 19.5M19.5 4.5 4.5 19.5"/>`), tint: "#f5f5f5" },
  linkedin: { art: svg(svgPart`<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 10.5V17M8 7.5v.01M11.5 17v-6.5M11.5 13c0-1.6 1-2.6 2.4-2.6S16 11.4 16 13v4"/>`), tint: "#0a66c2" },
  instagram: { art: svg(svgPart`<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="3.8"/><path d="M17 7v.01"/>`), tint: "#e1306c" },
  chrome: { art: svg(svgPart`<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5h8.2M8.9 13.8 4.8 6.7M15.1 13.8 11 20.9"/>`), tint: "#fbbf24" },
  plugin: { art: svg(svgPart`<path d="M9 3.5v3a2 2 0 1 0 4 0v-3h4.5V8h-3a2 2 0 1 0 0 4h3v5.5H13v-3a2 2 0 1 0-4 0v3H4.5V12h3a2 2 0 1 0 0-4h-3V3.5z"/>`), tint: "#fbbf24" },
  skill: { art: svg(svgPart`<path d="M12 3.5 14 9l5.5 2-5.5 2-2 5.5-2-5.5L4.5 11 10 9z"/>`), tint: "#fbbf24" },
  globe: { art: svg(svgPart`<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 3 2.6 15 0 18M12 3c-2.6 3-2.6 15 0 18"/>`), tint: "#fbbf24" },
};

const checkIcon = svg(svgPart`<path d="m5 12.5 4.5 4.5L19 7.5"/>`);
const lockIcon = svg(svgPart`<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>`);

export function iconFor(rec: Pick<SetupOfferRecord, "kind" | "target">): { art: TemplateResult; tint: string } {
  return ICONS[rec.target.icon ?? ""] ?? ICONS[rec.kind === "browser" ? "chrome" : rec.kind === "skill" ? "skill" : rec.kind === "plugin" ? "plugin" : "globe"]!;
}

export const SETUP_OFFER_CSS = /* css */ `
.so-cards { display: grid; gap: 10px; margin: 6px 0 14px; }
.so-card { position: relative; border-radius: 18px; padding: 14px 16px 12px; overflow: hidden;
  background: linear-gradient(180deg, color-mix(in srgb, var(--gt-gold, #fbbf24) 6%, rgba(20, 17, 10, 0.78)), rgba(9, 8, 6, 0.84));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 0 1px color-mix(in srgb, var(--gt-gold, #fbbf24) 22%, transparent), 0 18px 44px -26px rgba(0, 0, 0, 0.9);
  -webkit-backdrop-filter: blur(16px) saturate(130%); backdrop-filter: blur(16px) saturate(130%);
  animation: so-in 320ms cubic-bezier(.2,.8,.2,1) both; max-width: 640px; }
:root.perf-mode .so-card { -webkit-backdrop-filter: none; backdrop-filter: none; }
@keyframes so-in { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) { .so-card { animation: none; } }
.so-card[data-status="done"] { box-shadow: inset 0 1px 0 rgba(255,255,255,.05), 0 0 0 1px rgba(110, 231, 168, 0.32); }
.so-card[data-status="declined"], .so-card[data-status="expired"] { box-shadow: inset 0 1px 0 rgba(255,255,255,.04), 0 0 0 1px rgba(255,255,255,.1); }
.so-card[data-status="declined"] .so-logo, .so-card[data-status="expired"] .so-logo { opacity: .7; }
.so-row { display: flex; align-items: center; gap: 12px; }
.so-logo { flex: none; width: 42px; height: 42px; border-radius: 12px; display: grid; place-items: center;
  color: var(--so-tint); background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--so-tint) 26%, transparent), color-mix(in srgb, var(--so-tint) 6%, rgba(0,0,0,.4)) 72%);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--so-tint) 34%, transparent); }
.so-logo svg { width: 22px; height: 22px; }
.so-titles { flex: 1; min-width: 0; }
.so-title { font-size: 15px; font-weight: 650; letter-spacing: -0.01em; color: var(--gt-fg, #f5f1e8); line-height: 1.3; }
.so-sub { margin-top: 2px; font-size: 13px; line-height: 1.45; color: var(--gt-dim, #a8a294);
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.so-m-head .so-sub { -webkit-line-clamp: 3; line-clamp: 3; }
.so-badge { display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 999px; font: 600 10px/1.6 var(--mono, ui-monospace, monospace);
  letter-spacing: .08em; text-transform: uppercase; vertical-align: 2px; color: var(--gt-gold, #fbbf24); border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 40%, transparent); }
.so-reason { margin: 10px 0 0; font-size: 13.5px; line-height: 1.5; color: var(--gt-fg, #f5f1e8); }
.so-btn { flex: none; min-height: 36px; padding: 0 16px; border-radius: 999px; cursor: pointer; font: 600 13px/1 inherit; white-space: nowrap;
  color: #17120a; background: linear-gradient(180deg, #ffd56a, var(--gt-gold, #fbbf24)); border: 0;
  box-shadow: 0 6px 18px -8px color-mix(in srgb, var(--gt-gold, #fbbf24) 70%, transparent), inset 0 1px 0 rgba(255,255,255,.45); }
.so-btn:hover { filter: brightness(1.06); }
.so-btn:disabled { opacity: .6; cursor: progress; }
.so-btn:focus-visible, .so-ghost:focus-visible, .so-link:focus-visible { outline: 2px solid var(--gt-gold, #fbbf24); outline-offset: 2px; }
.so-ghost { flex: none; min-height: 34px; padding: 0 14px; border-radius: 999px; cursor: pointer; font: 500 13px/1 inherit; white-space: nowrap;
  color: var(--gt-fg, #f5f1e8); background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.14); }
.so-ghost:hover { border-color: color-mix(in srgb, var(--gt-gold, #fbbf24) 50%, transparent); }
.so-link { background: none; border: 0; padding: 4px 2px; cursor: pointer; font: 500 12px/1 inherit; color: var(--gt-dim, #a8a294); text-decoration: underline; text-underline-offset: 3px; }
.so-link:hover { color: var(--gt-gold, #fbbf24); }
.so-foot { display: flex; align-items: center; gap: 8px; margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(255,255,255,.07); }
.so-print { flex: 1; display: flex; gap: 6px; align-items: center; font-size: 12px; line-height: 1.4; color: var(--gt-dim, #a8a294); }
.so-print svg { flex: none; width: 13px; height: 13px; opacity: .8; }
.so-done { flex: none; display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; font: 600 12.5px/1 inherit;
  color: #6ee7a8; background: rgba(110, 231, 168, .1); border: 1px solid rgba(110, 231, 168, .35); }
.so-done svg { width: 14px; height: 14px; }
.so-tag { flex: none; display: inline-flex; align-items: center; gap: 5px; font: 600 11px/1.3 var(--mono, ui-monospace, monospace); letter-spacing: .04em;
  color: var(--gt-dim, #a8a294); padding: 0; background: none; border: 0; }
.so-tag svg { width: 13px; height: 13px; }
.so-tag[data-tone="ok"] { color: #6ee7a8; }
.so-tag[data-tone="warn"] { color: #f6c56b; }
.so-done[data-tone="muted"] { color: var(--gt-dim, #a8a294); background: rgba(255,255,255,.04); border-color: rgba(255,255,255,.12); }
.so-msg { margin: 8px 0 0; font-size: 12.5px; color: #f6c56b; }
.so-steps { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 8px; }
.so-steps li { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; line-height: 1.45; color: var(--gt-fg, #f5f1e8); }
.so-steps .n { flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font: 600 11px/1 var(--mono, monospace);
  color: var(--gt-gold, #fbbf24); border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 45%, transparent); }
.so-steps .n.ok { color: #6ee7a8; border-color: rgba(110,231,168,.5); }
.so-steps .n svg { width: 12px; height: 12px; }
.so-steps .sub { display: block; color: var(--gt-dim, #a8a294); font-size: 12px; }
.so-live { display: inline-flex; align-items: center; gap: 6px; font: 600 11px/1 var(--mono, monospace); letter-spacing: .14em; text-transform: uppercase; color: var(--gt-gold, #fbbf24); }
.so-live::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; box-shadow: 0 0 10px currentColor; animation: so-pulse 1.4s ease-in-out infinite; }
@keyframes so-pulse { 50% { opacity: .35; } }
.so-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }

/* full setup modal */
.so-m-overlay { position: fixed; inset: 0; z-index: 100456; display: flex; align-items: center; justify-content: center; padding: 20px;
  background: radial-gradient(ellipse 60% 50% at 50% 42%, color-mix(in srgb, var(--gt-gold, #fbbf24) 10%, transparent), transparent 70%), rgba(5, 5, 5, 0.72);
  -webkit-backdrop-filter: blur(10px) saturate(140%); backdrop-filter: blur(10px) saturate(140%); }
.so-m-card { width: min(720px, 100%); max-height: calc(100dvh - 40px); overflow: auto; border-radius: 22px; padding: 0;
  background: linear-gradient(180deg, rgba(22, 19, 12, 0.94), rgba(9, 8, 6, 0.97)); box-shadow: 0 0 0 1px color-mix(in srgb, var(--gt-gold, #fbbf24) 26%, transparent), 0 40px 90px -30px #000;
  animation: so-in 360ms cubic-bezier(.2,.8,.2,1) both; }
.so-m-card--wide { width: min(820px, 100%); }
.so-chan-sheet { min-width: 0; }
/* Discord / channel flow */
.so-flow { display: grid; gap: 14px; min-width: 0; }
.so-stepper { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px; }
.so-stepper__b { width: 100%; min-height: 44px; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 6px 4px; border-radius: 12px; cursor: pointer;
  background: rgba(255,255,255,.03); border: 1px solid rgba(255,255,255,.08); color: var(--gt-dim, #a8a294); font: 500 11px/1.25 inherit; text-align: center; }
.so-stepper__b .n { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font: 600 11px/1 var(--mono, monospace);
  border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 40%, transparent); color: var(--gt-gold, #fbbf24); }
.so-stepper__b.is-ok .n { color: #6ee7a8; border-color: rgba(110,231,168,.5); }
.so-stepper__b.is-cur { color: var(--gt-fg, #f5f1e8); border-color: color-mix(in srgb, var(--gt-gold, #fbbf24) 55%, transparent);
  background: color-mix(in srgb, var(--gt-gold, #fbbf24) 8%, transparent); }
.so-stepper__b:focus-visible { outline: 2px solid var(--gt-gold, #fbbf24); outline-offset: 2px; }
.so-flow__body { display: grid; gap: 10px; min-width: 0; }
.so-flow__h { margin: 0; font-size: 16px; font-weight: 650; color: var(--gt-fg, #f5f1e8); }
.so-flow__p, .so-flow__fine { margin: 0; font-size: 13px; line-height: 1.5; color: var(--gt-dim, #a8a294); }
.so-flow__p b { color: var(--gt-fg, #f5f1e8); }
.so-flow__fine { font-size: 12px; }
.so-flow__label { font-size: 12.5px; font-weight: 600; color: var(--gt-fg, #f5f1e8); }
.so-input { width: 100%; min-width: 0; box-sizing: border-box; min-height: 42px; padding: 0 12px; border-radius: 12px; font: 500 13.5px/1.2 var(--mono, ui-monospace, monospace);
  color: var(--gt-fg, #f5f1e8); background: rgba(0,0,0,.35); border: 1px solid rgba(255,255,255,.16); }
.so-input:focus { outline: none; border-color: color-mix(in srgb, var(--gt-gold, #fbbf24) 70%, transparent); }
.so-secret { display: flex; gap: 8px; min-width: 0; }
.so-eye { min-height: 42px; }
.so-flow__result { display: grid; gap: 6px; padding: 10px 12px; border-radius: 12px; background: rgba(255,255,255,.03); border: 1px solid rgba(255,255,255,.09); }
.so-flow__result[data-ok="true"] { border-color: rgba(110,231,168,.35); }
.so-flow__result[data-ok="false"] { border-color: rgba(248,113,113,.45); background: rgba(248,113,113,.06); }
.so-flow__ok, .so-flow__err, .so-flow__warn, .so-flow__intents { margin: 0; font-size: 13px; line-height: 1.5; }
.so-flow__ok { color: #6ee7a8; } .so-flow__err { color: #fca5a5; } .so-flow__warn { color: #f6c56b; } .so-flow__intents { color: var(--gt-dim, #a8a294); }
.so-flow__intents b[data-v="disabled"] { color: #fca5a5; } .so-flow__intents b[data-v="enabled"], .so-flow__intents b[data-v="limited"] { color: #6ee7a8; }
.so-flow__ok .sub, .so-flow__err .sub, .so-flow__warn .sub { display: block; color: var(--gt-dim, #a8a294); font-size: 12px; }
.sub-inline { margin-left: 6px; color: var(--gt-dim, #a8a294); font-size: 11.5px; }
.so-flow__note { margin: 0; font-size: 12.5px; }
.so-flow__note[data-tone="ok"] { color: #6ee7a8; } .so-flow__note[data-tone="warn"] { color: #f6c56b; } .so-flow__note[data-tone="error"] { color: #fca5a5; }
.so-flow__code { display: block; padding: 8px 10px; border-radius: 10px; font: 11.5px/1.45 var(--mono, monospace); color: var(--gt-dim, #a8a294);
  background: rgba(0,0,0,.35); border: 1px solid rgba(255,255,255,.1); overflow-wrap: anywhere; }
.so-flow__guilds { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 13px; }
.so-pill { padding: 3px 10px; border-radius: 999px; font-size: 12px; color: var(--gt-fg, #f5f1e8); background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.12); }
.so-live--ok { color: #6ee7a8; } .so-live--ok::before { animation: none; }
.so-radio { display: grid; gap: 8px; }
.so-radio label { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; color: var(--gt-fg, #f5f1e8); cursor: pointer; }
.so-radio .sub { display: block; color: var(--gt-dim, #a8a294); font-size: 12px; }
.so-chans { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 6px; max-height: 240px; overflow: auto; }
.so-chan { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 10px; border-radius: 10px; font-size: 13px; cursor: pointer;
  color: var(--gt-fg, #f5f1e8); background: rgba(255,255,255,.03); border: 1px solid rgba(255,255,255,.1); min-width: 0; }
.so-chan.is-on { border-color: color-mix(in srgb, var(--gt-gold, #fbbf24) 55%, transparent); background: color-mix(in srgb, var(--gt-gold, #fbbf24) 8%, transparent); }
.so-flow__final { display: grid; gap: 8px; }
.so-flow__big { margin: 0; font-size: 22px; font-weight: 700; color: #6ee7a8; }
.so-m-head { display: flex; gap: 14px; align-items: center; padding: 22px 24px 8px; }
.so-m-head .so-title { font-size: 19px; }
.so-m-body { padding: 4px 24px 8px; display: grid; gap: 14px; color: var(--gt-fg, #f5f1e8); }
.so-m-honest { margin: 0; padding: 10px 12px; border-radius: 12px; font-size: 13px; line-height: 1.5; color: var(--gt-fg, #f5f1e8);
  background: color-mix(in srgb, var(--gt-gold, #fbbf24) 7%, transparent); border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 22%, transparent); }
.so-m-actions { display: flex; gap: 8px; align-items: center; padding: 14px 24px 20px; border-top: 1px solid rgba(255,255,255,.07); }
.so-m-spacer { flex: 1; }
@media (max-width: 640px) {
  .so-card { padding: 12px 12px 10px; border-radius: 16px; }
  .so-row { flex-wrap: wrap; }
  .so-row > .so-btn, .so-row > .so-done { width: 100%; justify-content: center; }
  .so-foot { flex-wrap: wrap; }
  .so-print { flex-basis: 100%; }
  .so-m-overlay { align-items: flex-end; padding: 8px; }
  .so-m-head { padding: 18px 16px 6px; } .so-m-body { padding: 4px 16px 6px; }
  .so-m-actions { padding: 12px 16px 16px; flex-wrap: wrap; } .so-m-actions .so-btn, .so-m-actions .so-ghost { flex: 1; }
  .so-m-spacer { display: none; }
  .so-stepper { grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 4px; }
  .so-stepper__b { padding: 6px 2px; }
  .so-stepper__b .t { display: none; }
  .so-stepper__b.is-cur .t { display: none; }
  .so-flow .so-actions .so-btn, .so-flow .so-actions .so-ghost { flex: 1 1 auto; }
  .so-chans { grid-template-columns: 1fr; }
}
`;

function logo(rec: SetupOfferRecord): TemplateResult {
  const ic = iconFor(rec);
  return html`<span class="so-logo" style=${`--so-tint:${ic.tint}`}>${ic.art}</span>`;
}

function doneChip(rec: SetupOfferRecord): TemplateResult {
  const ok = rec.status === "done";
  return html`<span class="so-done" data-tone=${ok ? "ok" : "muted"} data-testid="so-done">${ok ? checkIcon : nothing}${doneLabel(rec)}</span>`;
}

/** Muted status tag — a label, never a button, never in the primary spot. */
function statusTag(tag: NonNullable<OfferCardView["tag"]>): TemplateResult {
  return html`<span class="so-tag" data-tone=${tag.tone} data-testid="so-tag">${tag.tone === "ok" ? checkIcon : nothing}${tag.text}</span>`;
}

/** One card (shared by the thread, the first-chat welcome and the demo). */
export function renderOfferCard(rec: SetupOfferRecord, st: SetupOfferState): TemplateResult {
  const pending = rec.status === "pending";
  const busy = st.busy[rec.id];
  const err = st.errors[rec.id];
  const sub = rec.target.description;
  if (rec.kind === "signin" && pending) return renderSigninCard(rec, st);
  const v = offerCardView(rec, err);
  return html`<article class="so-card" role="listitem" data-kind=${rec.kind} data-status=${rec.status} data-target=${rec.target.id} data-testid=${`so-card-${rec.kind}`}>
    <div class="so-row">
      ${logo(rec)}
      <div class="so-titles">
        <div class="so-title">${rec.title}${rec.target.badge ? html`<span class="so-badge">${rec.target.badge}</span>` : nothing}</div>
        ${sub ? html`<div class="so-sub">${sub}</div>` : nothing}
      </div>
      ${v.primary
        ? html`<button class="so-btn" data-testid="so-primary" data-action=${v.primaryAction ?? "run"} ?disabled=${Boolean(busy)}
            @click=${() => void runOffer(rec.id)}>${busy ?? v.primary}</button>`
        : nothing}
    </div>
    ${rec.reason && pending ? html`<p class="so-reason">${rec.reason}</p>` : nothing}
    ${err ? html`<p class="so-msg" role="status" data-testid="so-error">${err}</p>` : nothing}
    <div class="so-foot">
      ${v.tag ? statusTag(v.tag) : nothing}
      <span class="so-print">${lockIcon}${smallPrint(rec)}</span>
      ${pending && (rec.target.action === "install" || rec.target.action === "buy" || rec.target.action === "connect")
        ? html`<button class="so-link" data-testid="so-check" @click=${() => void completeOffer(rec.id)}>Check again</button>`
        : nothing}
      ${v.link
        ? html`<button class="so-link" data-testid=${v.link.action === "manage" ? "so-manage" : "so-decline"}
            @click=${() => (v.link!.action === "manage" ? manageOffer(rec.id) : void declineOffer(rec.id))}>${v.link.text}</button>`
        : nothing}
    </div>
  </article>`;
}

/** "Sign in yourself": status card — sign in in your Chrome, then hand it back. */
function renderSigninCard(rec: SetupOfferRecord, st: SetupOfferState): TemplateResult {
  const busy = st.busy[rec.id];
  const o = rec.opened;
  const openedOk = o?.ok === true;
  const notConnected = o && !o.ok && o.error === "chrome-not-connected";
  return html`<article class="so-card" role="listitem" data-kind="signin" data-status="pending" data-testid="so-card-signin">
    <div class="so-row">
      ${logo(rec)}
      <div class="so-titles">
        <div class="so-title">${rec.title}</div>
        <div class="so-sub"><span class="so-live">Sign in, then hand it back</span></div>
      </div>
    </div>
    ${rec.reason ? html`<p class="so-reason">${rec.reason}</p>` : nothing}
    <ol class="so-steps">
      <li><span class="n ${openedOk ? "ok" : ""}">${openedOk ? checkIcon : "1"}</span>
        <span>${openedOk ? html`The ${rec.target.name} sign-in page is open in your Chrome.` : html`Open the ${rec.target.name} sign-in page.`}
          <span class="sub">${openedOk
            ? "Switch to that tab."
            : notConnected
              ? `Your Chrome isn't connected yet, so it opens here. Connect Chrome so ${rec.assistantName} can keep working in that tab.`
              : "It opens in a new tab."}</span></span></li>
      <li><span class="n">2</span><span>Sign in yourself — password, 2FA or passkey.
        <span class="sub">It never goes through the chat. You stay signed in.</span></span></li>
      <li><span class="n">3</span><span>Come back and press <b>I'm signed in</b>.
        <span class="sub">${rec.assistantName} picks it up from there and checks with you before sending anything.</span></span></li>
    </ol>
    ${st.errors[rec.id] ? html`<p class="so-msg" role="status">${st.errors[rec.id]}</p>` : nothing}
    <div class="so-actions">
      <button class="so-btn" data-testid="so-signed-in" ?disabled=${Boolean(busy)} @click=${() => void completeOffer(rec.id, "signed_in")}>I'm signed in</button>
      <button class="so-ghost" data-testid="so-primary" ?disabled=${Boolean(busy)} @click=${() => void runOffer(rec.id)}>${busy ?? primaryLabel(rec)}</button>
      <span class="so-m-spacer"></span>
      <button class="so-link" data-testid="so-decline" @click=${() => void declineOffer(rec.id)}>Cancel</button>
    </div>
  </article>`;
}

@customElement("ib-setup-offer-cards")
export class SetupOfferCards extends LitElement {
  @property({ attribute: "session-key" }) sessionKey = "";
  @state() private s: SetupOfferState = getSetupOfferState();
  private readonly views = bindCardViews(this);

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = (e: Event) => {
    this.s = (e as CustomEvent<SetupOfferState>).detail;
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(SETUP_OFFER_EVENT, this.onState);
    this.views.connect();
    this.s = getSetupOfferState();
  }

  disconnectedCallback(): void {
    window.removeEventListener(SETUP_OFFER_EVENT, this.onState);
    this.views.disconnect();
    super.disconnectedCallback();
  }

  render() {
    const mine = offersForSession(this.s, this.sessionKey);
    if (!mine.length) return nothing;
    return html`<style>${GLASS_TOOLS_CSS}${SETUP_OFFER_CSS}${CARD_CHROME_CSS}</style>
      <div class="so-cards gt-scope" role="list" aria-label="Setup suggestions" data-testid="so-cards">
        ${mine.map((r) => {
          const pending = r.status === "pending";
          return renderCardChrome(
            {
              family: "setup",
              id: r.id,
              sessionKey: r.requester.sessionKey || this.sessionKey,
              // Only finished-and-done cards fold into a chip by default: a skipped or
              // expired card stays open so its Connect button is one tap away.
              resolved: r.status === "done",
              title: r.title,
              status: pending ? "Waiting for you" : doneLabel(r),
              statusTone: pending ? "gold" : r.status === "done" ? "ok" : "dim",
              icon: iconFor(r).art,
              noun: "setup suggestion",
            },
            () => renderOfferCard(r, this.s),
          );
        })}
      </div>`;
  }
}

@customElement("ib-setup-offer-modal")
export class SetupOfferModal extends LitElement {
  @state() private s: SetupOfferState = getSetupOfferState();

  protected createRenderRoot() {
    return this;
  }

  private readonly onState = (e: Event) => {
    this.s = (e as CustomEvent<SetupOfferState>).detail;
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.s.focusId) focusOffer(null);
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(SETUP_OFFER_EVENT, this.onState);
    window.addEventListener("keydown", this.onKey);
    this.s = getSetupOfferState();
  }

  disconnectedCallback(): void {
    window.removeEventListener(SETUP_OFFER_EVENT, this.onState);
    window.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  private renderBrowser(rec: SetupOfferRecord): TemplateResult {
    const demo = (() => {
      try {
        return new URLSearchParams(window.location.search).has("browserDemo");
      } catch {
        return false;
      }
    })();
    return html`
      <p class="so-m-honest" data-testid="so-browser-honest">
        <b>One thing Chrome asks you to do yourself:</b> Chrome doesn't let any app install an extension silently, so you
        add the InfiniBot extension once (about a minute). After that it pairs by itself and ${rec.assistantName} can open,
        read, click, fill and screenshot your tabs — signed in as you. It checks with you before submitting, buying or
        sending, and you can pause it from the extension's button at any time.
      </p>
      <ib-browser-connect-setup
        context="settings"
        auto-pair
        .skippable=${false}
        .client=${demo ? null : getSetupOfferClient()}
        @browser-connected=${() => void completeOffer(rec.id, "connected")}
      ></ib-browser-connect-setup>
    `;
  }

  private renderConnect(rec: SetupOfferRecord): TemplateResult {
    const t = rec.target;
    const isGmail = t.id === "gmail";
    return html`
      <ol class="so-steps">
        <li><span class="n">1</span><span>Open ${t.name} setup
          <span class="sub">${isGmail
            ? "Emails › Add account › Gmail. Google shows its own sign-in and asks you to allow access — InfiniBot never sees your password."
            : `It opens ${t.name}'s setup in InfiniBot, where the service's own sign-in or token step lives.`}</span></span></li>
        <li><span class="n">2</span><span>Approve it on ${isGmail ? "Google's" : `${t.name}'s`} page
          <span class="sub">${rec.assistantName} always asks before making changes. Disconnect any time.</span></span></li>
        <li><span class="n">3</span><span>Come back to this chat
          <span class="sub">This card turns green and ${rec.assistantName} carries on.</span></span></li>
      </ol>
    `;
  }

  /** Lazy: the channel flows only load when a channel card's modal opens. */
  private static flowsLoaded = false;
  private ensureFlows(): void {
    if (SetupOfferModal.flowsLoaded) return;
    SetupOfferModal.flowsLoaded = true;
    void import("./discord-connect-flow");
    void import("../components/channel-setup-sheet");
  }

  /** Telegram, Slack, WhatsApp…: the real channel setup sheet, inline, plus a live check. */
  private renderChannel(rec: SetupOfferRecord, channel: string): TemplateResult {
    this.ensureFlows();
    if (channel === "discord") return html`<ib-discord-connect-flow offer-id=${rec.id}></ib-discord-connect-flow>`;
    return html`<div class="so-chan-sheet" data-testid="so-channel-sheet">
      <channel-setup-sheet inline channel=${channel} .client=${getSetupOfferClient()}
        @channel-setup-saved=${() => {
          // Saved: give the channel a moment to reconnect, then verify it live.
          if (rec.status === "pending") setTimeout(() => void completeOffer(rec.id), 3500);
        }}></channel-setup-sheet>
    </div>`;
  }

  render() {
    const id = this.s.focusId;
    const rec = id ? this.s.records.find((r) => r.id === id) : null;
    if (!rec) return nothing;
    const pending = rec.status === "pending";
    const err = this.s.errors[rec.id];
    const channel = channelOfOffer(rec);
    return html`<style>${GLASS_TOOLS_CSS}${SETUP_OFFER_CSS}</style>
      <div class="so-m-overlay gt-scope" role="dialog" aria-modal="true" aria-labelledby="so-m-title" data-testid="so-modal"
        data-channel=${channel ?? ""} @click=${(e: Event) => e.target === e.currentTarget && focusOffer(null)}>
        <div class="so-m-card ${channel ? "so-m-card--wide" : ""}">
          <div class="so-m-head">
            ${logo(rec)}
            <div class="so-titles">
              <div class="so-title" id="so-m-title">${rec.title}</div>
              <div class="so-sub">${rec.target.description ?? ""}</div>
            </div>
            ${pending ? nothing : doneChip(rec)}
          </div>
          <div class="so-m-body">
            ${rec.reason && !channel ? html`<p class="so-reason" style="margin:0">${rec.reason}</p>` : nothing}
            ${rec.kind === "browser" ? this.renderBrowser(rec) : channel ? this.renderChannel(rec, channel) : this.renderConnect(rec)}
            ${err ? html`<p class="so-msg" role="status" data-testid="so-modal-error">${err}</p>` : nothing}
          </div>
          <div class="so-m-actions">
            ${pending ? html`<button class="so-link" data-testid="so-modal-decline" @click=${() => void declineOffer(rec.id)}>Not now</button>` : nothing}
            <span class="so-m-spacer"></span>
            <button class="so-ghost" data-testid="so-modal-close" @click=${() => focusOffer(null)}>${pending ? "Later" : "Close"}</button>
            ${pending && channel
              ? html`<button class="so-ghost" data-testid="so-modal-check" ?disabled=${Boolean(this.s.busy[rec.id])}
                  @click=${() => void completeOffer(rec.id)}>${this.s.busy[rec.id] ?? "Check connection"}</button>`
              : nothing}
            ${pending && rec.kind !== "browser" && !channel
              ? html`<button class="so-ghost" @click=${() => void completeOffer(rec.id)}>I've connected it</button>
                  ${rec.target.route
                    ? html`<button class="so-btn" data-testid="so-open-setup" @click=${() => {
                        focusOffer(null);
                        navigateApp(rec.target.route!);
                      }}>Open ${rec.target.name} setup</button>`
                    : nothing}`
              : nothing}
          </div>
        </div>
      </div>`;
  }
}
