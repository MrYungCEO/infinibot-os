/**
 * <ib-command-modal> — the one command / mention / data picker for every chat
 * composer. A singleton mounted on <body>; composers drive it through
 * attach.ts. Two levels: categories → drill-in browsing with fuzzy search,
 * preview pane, recents + pins, phone bottom sheet.
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { gatewayHttpBase } from "../gateway-http-auth";
import { icons } from "../icons";
import { fuzzyScore } from "./fuzzy";
import { ROOT, initialNav, navKey, type NavState } from "./nav";
import type { CommandRegistry } from "./registry";
import { itemInsertText } from "./tokens";
import type { CommandItem, PreviewData, ProviderContext, TriggerChar } from "./types";
import { buildView, sourceLabel, type ViewModel } from "./view-model";

export type ModalMode = "trigger" | "palette";

export interface ModalOpenOptions {
  anchor: HTMLElement;
  mode: ModalMode;
  trigger: TriggerChar;
  query?: string;
  /** Open drilled into this category. */
  level?: string;
  registry: CommandRegistry;
  ctx: ProviderContext | null;
  onPick: (item: CommandItem) => void;
  onClose: (reason: "escape" | "outside" | "pick" | "api") => void;
  /** Trigger mode: the composer token must drop its query (drill/back). */
  onResetQuery?: () => void;
}

/** One line on what picking this kind does (glyph card when there's no image). */
const GLYPH_HINT: Partial<Record<string, string>> = {
  command: "Runs when you send the message",
  skill: "The agent loads and follows this skill",
  project: "Status, progress and open tasks attach",
  task: "The task card and its notes attach",
  file: "File contents attach (secrets refused)",
  report: "The report body attaches",
  doc: "The document attaches",
  note: "The note attaches",
  kg: "The node and its links attach",
  memory: "Top memory matches attach when sent",
  mcp: "Server and its tools are named for the agent",
  agent: "The agent's role and model attach",
  session: "Recent turns from that chat attach",
  workflow: "Workflow steps attach",
  prompt: "Prompt template attaches",
  plugin: "Plugin capabilities attach",
  research: "Research artifact attaches",
};

const PHONE_MAX = 640;
const MIN_EFFECTIVE_ZOOM = 0.86;

function mediaUrl(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("data:") || /^https?:/i.test(url) || url.startsWith("blob:")) return url;
  if (url.startsWith("/plugins/") || url.startsWith("/api/")) {
    if (url.startsWith("/api/studio/")) return `${gatewayHttpBase()}/plugins/content-studio/editor/api?p=${encodeURIComponent(url)}`;
    return `${gatewayHttpBase()}${url}`;
  }
  return url;
}

function highlight(text: string, q: string): TemplateResult | string {
  if (!q.trim()) return text;
  const m = fuzzyScore(q, text);
  if (!m || !m.ranges.length) return text;
  const parts: Array<TemplateResult | string> = [];
  let at = 0;
  for (const [a, b] of m.ranges) {
    if (a > at) parts.push(text.slice(at, a));
    parts.push(html`<mark>${text.slice(a, b)}</mark>`);
    at = b;
  }
  if (at < text.length) parts.push(text.slice(at));
  return html`${parts}`;
}

@customElement("ib-command-modal")
export class IbCommandModal extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: Boolean, reflect: true }) phone = false;
  @state() private mode: ModalMode = "trigger";
  @state() private trigger: TriggerChar = "/";
  @state() private query = "";
  @state() private nav: NavState = initialNav();
  @state() private preview: PreviewData | null = null;
  @state() private previewState: "idle" | "loading" | "error" = "idle";
  @state() private pos: Record<string, string> = {};
  @state() private tick = 0;
  @state() private searching = false;
  @state() private flash = "";
  @query(".cm-search") private searchInput?: HTMLInputElement;
  @query(".cm-list") private listEl?: HTMLElement;

  private opts: ModalOpenOptions | null = null;
  private unsub: (() => void) | null = null;
  private previewSeq = 0;
  private previewCache = new Map<string, PreviewData | null>();
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private view: ViewModel = { sections: [], rows: [], filters: [], loading: false };

  static styles = css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      pointer-events: none;
      font-family: var(--glass-font, Inter, system-ui, sans-serif);
      color: var(--glass-fg, #fff);
      --cm-gold: var(--glass-gold, var(--g-primary, #fbbf24));
      --cm-gold-a10: var(--glass-gold-a10, rgba(251, 191, 36, 0.1));
      --cm-gold-a16: var(--glass-gold-a16, rgba(251, 191, 36, 0.16));
      --cm-gold-a24: var(--glass-gold-a24, rgba(251, 191, 36, 0.24));
      --cm-gold-a40: var(--glass-gold-a40, rgba(251, 191, 36, 0.4));
      --cm-fg2: rgba(255, 255, 255, 0.8);
      --cm-fg3: rgba(255, 255, 255, 0.7);
      --cm-accent-text: color-mix(in srgb, var(--cm-gold) 55%, #fff);
      --cm-fg4: rgba(255, 255, 255, 0.62);
      --cm-ring: var(--glass-focus-ring, 0 0 0 2px var(--cm-gold));
      --cm-ease: var(--glass-ease, cubic-bezier(0.22, 1, 0.36, 1));
      --cm-spring: var(--glass-spring, cubic-bezier(0.34, 1.36, 0.64, 1));
    }
    :host(:not([open])) { display: none; }
    .backdrop { position: absolute; inset: 0; pointer-events: auto; background: transparent; }
    :host([floating]) .backdrop, :host([data-mode="palette"]) .backdrop {
      background: radial-gradient(120% 80% at 50% 100%, rgba(0, 0, 0, 0.42), rgba(0, 0, 0, 0.18));
      animation: fade var(--glass-dur, 240ms) var(--cm-ease) both;
    }
    .panel {
      position: absolute;
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: 22px;
      background:
        radial-gradient(140% 70% at 0% 0%, var(--cm-gold-a10), transparent 46%),
        radial-gradient(90% 60% at 100% 100%, rgba(255, 255, 255, 0.035), transparent 60%),
        var(--glass-sheen, linear-gradient(180deg, rgba(255, 255, 255, 0.06), transparent 58%)),
        var(--glass-thick-fill, rgba(18, 17, 15, 0.9));
      backdrop-filter: var(--glass-thick-blur, blur(40px) saturate(160%));
      -webkit-backdrop-filter: var(--glass-thick-blur, blur(40px) saturate(160%));
      box-shadow: var(--glass-elev-4, 0 30px 80px -24px rgba(0, 0, 0, 0.7)), 0 0 0 1px rgba(255, 255, 255, 0.09), 0 0 60px -30px var(--cm-gold-a40);
      transform-origin: 50% 100%;
      animation: rise var(--glass-dur, 240ms) var(--cm-spring) both;
      isolation: isolate;
    }
    .panel.below { transform-origin: 50% 0%; }
    /* Specular hairline edge (gradient border via mask). */
    .panel::before {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      padding: 1px;
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.55), var(--cm-gold-a40) 22%, rgba(255, 255, 255, 0.06) 52%, var(--cm-gold-a24) 100%);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask-composite: exclude;
      pointer-events: none;
      z-index: 3;
    }
    .panel::after {
      content: "";
      position: absolute;
      inset: 0;
      background-image: var(--glass-noise, none);
      opacity: var(--glass-noise-opacity, 0.035);
      pointer-events: none;
      mix-blend-mode: overlay;
      z-index: 0;
    }
    .panel > * { position: relative; z-index: 1; }
    @keyframes rise { from { opacity: 0; transform: translateY(8px) scale(0.985); } to { opacity: 1; transform: none; } }
    @keyframes sheet { from { opacity: 0.4; transform: translateY(24px); } to { opacity: 1; transform: none; } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes slideIn { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: none; } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes shimmer { 0% { background-position: -240px 0; } 100% { background-position: 240px 0; } }

    /* ── header ─────────────────────────────────────── */
    .head { display: flex; flex-direction: column; gap: 10px; padding: 14px 14px 10px; border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      background: radial-gradient(60% 140% at 12% 0%, var(--cm-gold-a16), transparent 70%); }
    .crumbs { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .eyebrow {
      font-size: 11.5px; font-weight: 700; letter-spacing: 0.13em; text-transform: uppercase;
      color: var(--cm-accent-text); display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
    }
    .eyebrow .orb {
      width: 7px; height: 7px; border-radius: 50%;
      background: radial-gradient(circle at 35% 35%, #fff6dc, var(--cm-gold) 60%);
      box-shadow: 0 0 10px var(--cm-gold-a40);
    }
    .hstack { display: grid; gap: 3px; }
    .htitle { font-size: 20px; line-height: 1.1; font-weight: 800; letter-spacing: -0.02em; color: #fff; white-space: nowrap; }
    .htitle .grad, .hero-title .grad { padding-right: 2px; background: linear-gradient(100deg, var(--glass-gold-hi, #fde68a), var(--cm-gold) 90%); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .crumb-sep { color: var(--cm-fg4); display: inline-flex; }
    .crumb-sep svg { width: 12px; height: 12px; }
    .crumb {
      display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px 3px 7px; border-radius: 999px;
      background: var(--cm-gold-a10); color: var(--glass-gold-hi, #fde68a); font-size: 12px; font-weight: 600;
      box-shadow: inset 0 0 0 1px var(--cm-gold-a24); cursor: pointer; border: 0; font-family: inherit;
    }
    .crumb svg { width: 13px; height: 13px; }
    .crumb.root { background: transparent; box-shadow: none; padding: 3px 4px; color: var(--cm-fg3); }
    .crumb.root:hover { color: var(--glass-fg, #fff); }
    .head-spacer { flex: 1; }
    .icon-btn {
      width: 30px; height: 30px; display: grid; place-items: center; border-radius: 10px; border: 0;
      background: transparent; color: var(--cm-fg3); cursor: pointer;
      transition: background var(--glass-dur-fast, 140ms) var(--cm-ease), color var(--glass-dur-fast, 140ms);
    }
    .icon-btn:hover { background: var(--glass-hover, rgba(255, 255, 255, 0.07)); color: var(--glass-fg, #fff); }
    .icon-btn:focus-visible { outline: none; box-shadow: var(--cm-ring); }
    .searchbox {
      display: flex; align-items: center; gap: 10px; height: 42px; padding: 0 12px; border-radius: 13px;
      background: rgba(0, 0, 0, 0.28);
      box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.35), inset 0 0 0 1px rgba(255, 255, 255, 0.07);
    }
    :host([data-mode="trigger"]) .searchbox { box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.35), inset 0 0 0 1px var(--cm-gold-a40), 0 0 22px -8px var(--cm-gold-a40); }
    .searchbox:focus-within { box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.35), var(--glass-focus-ring, 0 0 0 1px var(--cm-gold-a40)); }
    .searchbox > svg { width: 17px; height: 17px; color: var(--cm-gold); flex-shrink: 0; }
    .trig {
      font-family: var(--glass-font-mono, "JetBrains Mono", monospace); font-weight: 700; font-size: 15px;
      color: var(--cm-gold); text-shadow: 0 0 12px var(--cm-gold-a40);
    }
    .cm-search, .mirror {
      flex: 1; min-width: 0; background: transparent; border: 0; outline: none; color: var(--glass-fg, #fff);
      font: 500 15px/1.2 var(--glass-font, Inter, system-ui, sans-serif); letter-spacing: -0.005em;
    }
    .cm-search::placeholder, .mirror .ph { color: var(--cm-fg4); font-weight: 400; }
    .mirror { display: flex; align-items: center; white-space: pre; overflow: hidden; }
    .caret { width: 2px; height: 18px; margin: 0 1px; flex-shrink: 0; background: var(--cm-gold); border-radius: 1px; animation: blink 1.1s steps(1) infinite; }
    @keyframes blink { 50% { opacity: 0; } }
    .spinner { width: 15px; height: 15px; color: var(--cm-gold); animation: spin 0.9s linear infinite; display: inline-flex; }
    .spinner svg { width: 15px; height: 15px; }
    .count { font: 600 12px/1 var(--glass-font-mono, monospace); color: var(--cm-fg3); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .filters { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; padding: 1px; margin: 0 -2px; }
    .filters::-webkit-scrollbar { display: none; }
    .chip {
      display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border-radius: 999px; border: 0;
      background: var(--glass-thin-fill, rgba(255, 255, 255, 0.06)); color: var(--cm-fg2); cursor: pointer; white-space: nowrap;
      font: 600 12.5px/1 var(--glass-font, Inter, sans-serif); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
      transition: background var(--glass-dur-fast, 140ms) var(--cm-ease), color var(--glass-dur-fast, 140ms), box-shadow var(--glass-dur-fast, 140ms);
    }
    .chip:hover { background: var(--glass-hover, rgba(255, 255, 255, 0.09)); color: var(--glass-fg, #fff); }
    .chip[aria-pressed="true"] { background: var(--glass-gold-tint, var(--cm-gold-a16)); color: var(--glass-gold-hi, #fde68a); box-shadow: inset 0 0 0 1px var(--cm-gold-a40), 0 0 16px -6px var(--cm-gold-a40); }
    .chip .n { font: 600 11.5px/1 var(--glass-font-mono, monospace); color: var(--cm-fg3); font-variant-numeric: tabular-nums; }
    .chip[aria-pressed="true"] .n { color: var(--cm-gold); }

    /* ── body ──────────────────────────────────────── */
    .body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 300px; }
    .body.nopreview { grid-template-columns: minmax(0, 1fr); }
    .cm-list { position: relative; overflow-y: auto; padding: 6px 8px 10px; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.14) transparent; overscroll-behavior: contain; }
    .cm-list {
      -webkit-mask-image: linear-gradient(180deg, transparent 0, #000 8px, #000 calc(100% - 28px), transparent);
      mask-image: linear-gradient(180deg, transparent 0, #000 8px, #000 calc(100% - 28px), transparent);
      padding-bottom: 26px;
    }
    .cm-list.drill { animation: slideIn var(--glass-dur, 240ms) var(--cm-ease) both; }
    .cm-list.rootv { animation: fade var(--glass-dur, 240ms) var(--cm-ease) both; }
    .row { animation: rowIn 320ms var(--cm-ease) backwards; animation-delay: calc(var(--i, 0) * 28ms); }
    @keyframes rowIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
    .row:hover { transform: translateY(-1px); }
    .sec { margin-top: 6px; }
    .sec-h {
      display: flex; align-items: center; gap: 8px; padding: 8px 8px 6px;
      font-size: 12px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--cm-fg2);
    }
    .sec-h .line { flex: 1; height: 1px; background: linear-gradient(90deg, rgba(255, 255, 255, 0.08), transparent); }
    .row {
      position: relative; display: grid; grid-template-columns: 36px minmax(0, 1fr) auto; align-items: center; gap: 12px;
      min-height: 54px; padding: 8px 10px; border-radius: 14px; cursor: pointer; user-select: none;
      transition: background var(--glass-dur-fast, 140ms) var(--cm-ease), transform var(--glass-dur-fast, 140ms) var(--cm-ease);
    }
    .row:hover { background: rgba(255, 255, 255, 0.045); }
    .row[aria-selected="true"] {
      background: linear-gradient(90deg, var(--cm-gold-a16), rgba(255, 255, 255, 0.05) 70%);
      box-shadow: inset 0 0 0 1px var(--cm-gold-a40), inset 0 1px 0 rgba(255, 255, 255, 0.12);
    }
    .row[aria-selected="true"]::before {
      content: ""; position: absolute; left: 3px; top: 14px; bottom: 14px; width: 3px; border-radius: 3px;
      background: var(--glass-gold-fill, var(--cm-gold)); box-shadow: 0 0 12px var(--cm-gold-a40);
    }
    .row:active { transform: scale(0.985); }
    .tile {
      width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; overflow: hidden; flex-shrink: 0;
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.1), rgba(255, 255, 255, 0.02));
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 1px rgba(255, 255, 255, 0.06), 0 4px 10px -6px rgba(0, 0, 0, 0.6);
      color: var(--cm-fg2);
    }
    .tile svg { width: 17px; height: 17px; }
    .row.cat .sub { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.35; }
    .row:has(.tile.media) { grid-template-columns: 44px minmax(0, 1fr) auto; min-height: 66px; }
    .tile.media { width: 44px; height: 54px; border-radius: 11px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.18), 0 6px 14px -8px rgba(0, 0, 0, 0.8); }
    .tile.media img { z-index: 1; }
    .tile { position: relative; }
    .tile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .row[aria-selected="true"] .tile { color: var(--cm-gold); background: linear-gradient(160deg, var(--cm-gold-a24), rgba(255, 255, 255, 0.02)); }
    .row.cat .tile { width: 36px; height: 36px; color: var(--cm-gold); background: linear-gradient(160deg, var(--cm-gold-a16), rgba(255, 255, 255, 0.02)); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 1px var(--cm-gold-a24); }
    .txt { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .title { font-size: 15px; font-weight: 600; letter-spacing: -0.006em; color: var(--glass-fg, #fff); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .title.mono { font-family: var(--glass-font-mono, monospace); font-size: 13px; color: var(--glass-gold-hi, #fde68a); }
    .title mark { background: none; color: var(--cm-gold); text-decoration: underline; text-decoration-color: var(--cm-gold-a40); text-underline-offset: 3px; }
    .sub { font-size: 13px; color: var(--cm-fg2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .aside { display: flex; align-items: center; gap: 8px; }
    .badge {
      font: 600 11.5px/1 var(--glass-font, Inter, sans-serif); letter-spacing: 0.02em; padding: 5px 8px; border-radius: 999px;
      color: var(--cm-fg3); background: rgba(255, 255, 255, 0.06); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06); white-space: nowrap;
      max-width: 120px; overflow: hidden; text-overflow: ellipsis;
    }
    .badge.num { font-family: var(--glass-font-mono, monospace); font-variant-numeric: tabular-nums; color: var(--cm-accent-text); background: var(--cm-gold-a10); box-shadow: inset 0 0 0 1px var(--cm-gold-a16); }
    .badge.kind { display: inline-flex; align-items: center; gap: 6px; color: var(--cm-fg2); }
    .badge.kind::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--cm-gold); box-shadow: 0 0 8px var(--cm-gold-a40); }
    .pin-dot { color: var(--cm-gold); display: inline-flex; }
    .pin-dot svg { width: 13px; height: 13px; }
    .chev { color: var(--cm-fg4); display: inline-flex; transition: transform var(--glass-dur-fast, 140ms) var(--cm-ease), color var(--glass-dur-fast, 140ms); }
    .chev svg { width: 15px; height: 15px; }
    .row[aria-selected="true"] .chev { color: var(--cm-gold); transform: translateX(2px); }
    .enter { display: none; font: 600 10.5px/1 var(--glass-font-mono, monospace); color: var(--glass-ink, #0b0906); background: var(--glass-gold-fill, var(--cm-gold)); padding: 5px 7px; border-radius: 7px; box-shadow: 0 2px 8px -2px var(--cm-gold-a40); }
    .row[aria-selected="true"] .enter { display: inline-block; }

    .skeleton { display: grid; grid-template-columns: 36px 1fr; gap: 12px; align-items: center; padding: 8px 10px; }
    .sk { border-radius: 10px; background: linear-gradient(90deg, rgba(255, 255, 255, 0.04), rgba(255, 255, 255, 0.1), rgba(255, 255, 255, 0.04)); background-size: 480px 100%; animation: shimmer 1.4s linear infinite; }
    .sk.t { width: 36px; height: 36px; }
    .sk.l { display: block; height: 10px; margin: 4px 0; }
    .sk-lines { display: grid; gap: 2px; min-width: 0; }
    .state {
      margin: 8px 6px; padding: 14px; border-radius: 14px; display: grid; grid-template-columns: 34px 1fr auto; gap: 12px; align-items: center;
      background: rgba(255, 255, 255, 0.035); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    .state .tile { width: 34px; height: 34px; }
    .state.err .tile { color: #fca5a5; background: linear-gradient(160deg, rgba(248, 113, 113, 0.2), rgba(255, 255, 255, 0.02)); }
    .state b { font-size: 13px; font-weight: 600; display: block; }
    .state span { font-size: 12px; color: var(--cm-fg3); }
    .retry { height: 30px; padding: 0 12px; border-radius: 10px; border: 0; cursor: pointer; font: 600 12px var(--glass-font, Inter, sans-serif); color: var(--glass-fg, #fff); background: rgba(255, 255, 255, 0.08); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1); }
    .retry:hover { background: rgba(255, 255, 255, 0.13); }
    .empty { display: grid; justify-items: center; text-align: center; gap: 8px; padding: 34px 20px; color: var(--cm-fg3); }
    .empty .halo { width: 60px; height: 60px; border-radius: 16px; display: grid; place-items: center; color: var(--cm-gold); background: radial-gradient(circle at 50% 30%, var(--cm-gold-a24), transparent 70%), rgba(255, 255, 255, 0.04); box-shadow: inset 0 0 0 1px var(--cm-gold-a24), 0 10px 30px -12px var(--cm-gold-a40); }
    .empty .halo svg { width: 22px; height: 22px; }
    .empty .sugg { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; margin-top: 8px; }
    .empty .sugg .chip svg { width: 13px; height: 13px; color: var(--cm-gold); }
    .btn.sm { flex: 0 0 auto; height: 28px; border-radius: 999px; font-size: 12.5px; box-shadow: inset 0 0 0 1px var(--cm-gold-a40); }
    .empty b { color: var(--glass-fg, #fff); font-size: 14px; }
    .empty span { font-size: 12.5px; max-width: 300px; }
    .hint-row { padding: 10px 12px; font-size: 12.5px; color: var(--cm-fg3); display: flex; align-items: center; gap: 8px; }
    .hint-row svg { width: 15px; height: 15px; color: var(--cm-gold); }

    /* ── preview ───────────────────────────────────── */
    .pv > * { flex-shrink: 0; }
    .pv > .pv-body { flex: 0 1 auto; min-height: 42px; }
    .pv > .pv-actions { margin-top: auto; }
    .pv > .pv-body { min-height: 0; }
    .compact .pv { gap: 10px; padding: 12px; }
    .compact .pv-media, .compact .pv-media.contain { max-height: 132px; }
    .compact .peek { display: none; }
    .compact .hero { padding: 14px 14px 12px; gap: 6px; }
    .compact .hero-chip { width: 40px; height: 40px; border-radius: 13px; }
    .compact .hero-title { font-size: 19px; }
    .pv {
      border-left: 1px solid rgba(255, 255, 255, 0.06); padding: 14px; overflow: hidden; display: flex; flex-direction: column; gap: 12px;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.025), transparent 40%);
      scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.12) transparent;
    }
    .pv-media {
      border-radius: 14px; overflow: hidden; aspect-ratio: 16 / 9; max-height: 168px; width: 100%; display: grid; place-items: center; position: relative;
      background: radial-gradient(120% 90% at 30% 20%, var(--cm-gold-a16), transparent 60%), rgba(0, 0, 0, 0.35);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08), 0 14px 30px -18px rgba(0, 0, 0, 0.8);
    }
    .pv-media img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .pv-media.contain img { object-fit: contain; }
    .pv-media.contain img.fill { object-fit: cover; filter: blur(18px) saturate(140%) brightness(0.55); transform: scale(1.2); }
    .pv-media.contain { max-height: 200px; aspect-ratio: 4 / 3; }
    .pv-media .glyph { color: var(--cm-gold); filter: drop-shadow(0 0 14px var(--cm-gold-a40)); }
    .pv-media .glyph svg { width: 34px; height: 34px; }
    .pv-eyebrow { font-size: 12px; font-weight: 700; letter-spacing: 0.13em; text-transform: uppercase; color: var(--cm-accent-text); }
    .pv-title { font-size: 18px; font-weight: 800; letter-spacing: -0.015em; line-height: 1.25; word-break: break-word; }
    .pv-body { font-size: 13px; line-height: 1.55; color: var(--cm-fg2); white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: hidden; mask-image: linear-gradient(180deg, #000 78%, transparent); }
    .pv-body.mono { font-family: var(--glass-font-mono, monospace); font-size: 11.5px; line-height: 1.5; padding: 10px; border-radius: 10px; background: rgba(0, 0, 0, 0.32); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06); }
    .pv-meta { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; font-size: 12.5px; }
    .pv-meta dt { color: var(--cm-fg2); font-weight: 600; }
    .pv-meta dd { margin: 0; color: var(--cm-fg2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pv-token { display: flex; align-items: center; gap: 8px; padding: 5px 5px 5px 12px; border-radius: 999px; background: var(--cm-gold-a10); box-shadow: inset 0 0 0 1px var(--cm-gold-a24); }
    .pv-token span { font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--cm-fg2); }
    .pv-token code { flex: 1; min-width: 0; white-space: normal; word-break: break-all; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.35; }
    .pv-token { border-radius: 14px; }
    .copy { width: 28px; height: 28px; flex-shrink: 0; border: 0; border-radius: 50%; display: grid; place-items: center; cursor: pointer; color: var(--cm-accent-text); background: rgba(255, 255, 255, 0.06); }
    .copy:hover { background: rgba(255, 255, 255, 0.12); }
    .copy:focus-visible { outline: none; box-shadow: var(--cm-ring); }
    .copy svg { width: 14px; height: 14px; }
    .pv-token code { font: 600 12px var(--glass-font-mono, monospace); color: var(--glass-gold-hi, #fde68a); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pv-actions { display: flex; gap: 8px; margin-top: auto; padding-top: 4px; }
    .btn {
      height: 34px; padding: 0 12px; border-radius: 11px; border: 0; cursor: pointer; display: inline-flex; align-items: center; gap: 7px;
      font: 600 12.5px var(--glass-font, Inter, sans-serif); color: var(--glass-fg, #fff); background: rgba(255, 255, 255, 0.07);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1); transition: transform var(--glass-dur-fast, 140ms) var(--cm-ease), background var(--glass-dur-fast, 140ms);
    }
    .btn svg { width: 14px; height: 14px; }
    .btn:hover { transform: var(--glass-lift, translateY(-1px)); background: rgba(255, 255, 255, 0.11); }
    .btn:active { transform: scale(0.97); }
    .btn.primary { flex: 1; justify-content: center; color: var(--glass-ink, #0b0906); background: var(--glass-gold-fill, var(--cm-gold)); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 8px 20px -10px var(--cm-gold-a40); }
    .btn.on { color: var(--cm-gold); box-shadow: inset 0 0 0 1px var(--cm-gold-a40); }
    .btn:focus-visible, .chip:focus-visible, .crumb:focus-visible, .retry:focus-visible { outline: none; box-shadow: var(--cm-ring); }
    .pv-loading { display: grid; gap: 10px; }
    .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    .stat { display: grid; gap: 4px; padding: 9px 11px; border-radius: 12px; min-width: 0;
      background: rgba(255, 255, 255, 0.035); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.05); }
    .stat span { font-size: 10.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--cm-fg3); }
    .stat b { font-size: 13px; font-weight: 600; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .glyphcard { position: relative; overflow: hidden; display: flex; align-items: center; gap: 14px; padding: 16px; border-radius: 16px;
      background: radial-gradient(130% 120% at 0% 0%, var(--cm-gold-a16), transparent 60%), rgba(0, 0, 0, 0.28);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.08); }
    .glyphcard > :not(.hero-glow) { position: relative; }
    .glyphcard .hero-chip { margin: 0; flex-shrink: 0; }
    .gc-meta { display: grid; gap: 5px; min-width: 0; }
    .gc-meta b { font-size: 12px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--cm-accent-text); }
    .gc-meta span { font-size: 12.5px; line-height: 1.4; color: var(--cm-fg2); }
    .gc-meta .gc-title { font-size: 18px; font-weight: 800; letter-spacing: -0.015em; line-height: 1.2; color: #fff; word-break: break-word; }
    .glyphcard { align-items: flex-start; }
    .hero { position: relative; display: grid; gap: 8px; padding: 18px 16px 16px; border-radius: 16px; overflow: hidden;
      background: radial-gradient(130% 100% at 0% 0%, var(--cm-gold-a16), transparent 58%), rgba(0, 0, 0, 0.28);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 16px 34px -22px rgba(0, 0, 0, 0.9); }
    .hero > * { position: relative; }
    .hero-glow { position: absolute; width: 180px; height: 180px; right: -60px; top: -70px; border-radius: 50%;
      background: radial-gradient(circle, var(--cm-gold-a40), transparent 68%); filter: blur(18px); opacity: 0.7; pointer-events: none; animation: fade 600ms var(--cm-ease) both; }
    .hero-chip { width: 56px; height: 56px; border-radius: 17px; display: grid; place-items: center; color: var(--cm-gold); margin-bottom: 4px;
      background: linear-gradient(160deg, var(--cm-gold-a24), rgba(255, 255, 255, 0.03));
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), inset 0 0 0 1px var(--cm-gold-a40), 0 12px 28px -12px var(--cm-gold-a40); }
    .hero-chip svg { width: 27px; height: 27px; }
    .hero-title { font-size: 22px; font-weight: 800; letter-spacing: -0.022em; line-height: 1.15; }
    .hero-title .grad { background: linear-gradient(100deg, #fff 10%, var(--glass-gold-hi, #fde68a) 45%, var(--cm-gold) 95%); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .hero-sub { font-size: 13px; line-height: 1.5; color: var(--cm-fg2); }
    .srcs { display: flex; flex-wrap: wrap; gap: 6px; }
    .src { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 999px; font-size: 11.5px; font-weight: 600; color: var(--cm-fg2);
      background: rgba(255, 255, 255, 0.05); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }
    .src svg { width: 13px; height: 13px; color: var(--cm-gold); }
    .peek { display: grid; gap: 4px; padding: 6px; border-radius: 14px; background: rgba(255, 255, 255, 0.025); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.05); }
    .peek-row { display: grid; grid-template-columns: 28px 1fr; gap: 10px; align-items: center; padding: 5px 6px; border-radius: 10px; }
    .peek-t { font-size: 12.5px; font-weight: 500; color: var(--cm-fg2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .tile.sm, .sk.t.sm { width: 28px; height: 28px; border-radius: 9px; }
    .tile.sm svg { width: 14px; height: 14px; }
    .pv-loading .sk.m { height: 130px; border-radius: 14px; }

    /* ── footer ────────────────────────────────────── */
    .foot { display: flex; align-items: center; gap: 16px; padding: 10px 16px; border-top: 1px solid rgba(255, 255, 255, 0.06); font-size: 13px; font-weight: 500; color: var(--cm-fg2); background: rgba(0, 0, 0, 0.18); }
    .foot .grp { display: inline-flex; align-items: center; gap: 18px; }
    .foot .grp.end { margin-left: auto; }
    .foot .k { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
    .foot .k kbd + kbd { margin-left: -3px; }
    kbd {
      display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 6px;
      font: 600 12px/1 var(--glass-font-mono, monospace); color: var(--glass-fg, #fff);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.1), rgba(255, 255, 255, 0.04));
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 0 rgba(0, 0, 0, 0.5);
    }
    .foot .flash { display: inline-flex; align-items: center; gap: 6px; color: var(--cm-gold); font-weight: 600; animation: fade 160ms var(--cm-ease) both; }
    .foot .flash svg { width: 13px; height: 13px; }

    /* ── phone bottom sheet ────────────────────────── */
    :host([phone]) .backdrop { background: rgba(4, 4, 6, 0.62); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); animation: fade var(--glass-dur, 240ms) var(--cm-ease) both; }
    :host([phone]) .panel { border-radius: 24px 24px 0 0; animation-name: sheet;
      box-shadow: 0 -24px 60px -20px rgba(0, 0, 0, 0.8), 0 0 0 1px rgba(255, 255, 255, 0.05); }
    :host([phone]) .icon-btn, :host([phone]) .crumb.root { width: 44px; height: 44px; }
    :host([phone]) .grab { display: block; width: 38px; height: 4px; border-radius: 4px; background: rgba(255, 255, 255, 0.24); margin: 8px auto -4px; }
    .grab { display: none; }
    :host([phone]) .head { padding: 10px 12px 8px; gap: 8px; }
    :host([phone]) .row { min-height: 58px; padding: 8px 10px; }
    :host([phone]) .cm-list { padding-left: 12px; padding-right: 12px; }
    :host([phone]) .badge { font-size: 12px; padding: 6px 9px; }
    :host([phone]) .sub { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.35; }
    :host([phone]) .row[aria-selected="true"] .enter { display: none; }
    :host([phone]) .filters { -webkit-mask-image: linear-gradient(90deg, #000 85%, transparent); mask-image: linear-gradient(90deg, #000 85%, transparent); padding-right: 24px; }
    :host([phone]) .chip { height: 40px; padding: 0 14px; font-size: 13px; }
    :host([phone]) .btn.sm { height: 40px; }
    :host([phone]) .cm-list { padding-bottom: 30px; }
    :host([phone]) .foot { display: none; }
    .sheet-bar { display: flex; gap: 8px; padding: 10px 12px calc(10px + env(safe-area-inset-bottom, 0px)); border-top: 1px solid rgba(255, 255, 255, 0.07); background: rgba(0, 0, 0, 0.22); }
    .sheet-bar .btn { height: 46px; border-radius: 14px; font-size: 14px; }
    .sheet-bar .btn:not(.primary) { width: 46px; justify-content: center; padding: 0; }
    :host([phone]) .mini { display: grid; }
    .mini {
      display: none; grid-template-columns: 48px 1fr; gap: 10px; align-items: center; margin: 0 12px 4px; padding: 8px; border-radius: 13px;
      background: rgba(0, 0, 0, 0.26); box-shadow: inset 0 0 0 1px var(--cm-gold-a16);
    }
    .mini .pv-media { aspect-ratio: 1; border-radius: 10px; }
    .mini .pv-media .glyph svg { width: 22px; height: 22px; }
    .mini p { margin: 0; font-size: 12px; line-height: 1.4; color: var(--cm-fg2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .mini code { font: 600 11px var(--glass-font-mono, monospace); color: var(--glass-gold-hi, #fde68a); }

    @media (prefers-reduced-motion: reduce) {
      .panel, .cm-list, .backdrop, .caret, .sk, .row, .hero-glow, .flash { animation: none !important; }
      .row, .chip, .btn { transition: none; }
      .row:hover, .btn:hover { transform: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .panel { backdrop-filter: none; -webkit-backdrop-filter: none; background: var(--glass-solid, #161618); }
    }
  `;

  // ── public API (attach.ts) ─────────────────────────────────────
  get isOpen(): boolean {
    return this.open;
  }

  get currentTrigger(): TriggerChar {
    return this.trigger;
  }

  get level(): string {
    return this.nav.level;
  }

  show(opts: ModalOpenOptions): void {
    const wasOpen = this.open && this.opts?.anchor === opts.anchor;
    this.opts = opts;
    this.mode = opts.mode;
    this.trigger = opts.trigger;
    this.query = opts.query ?? "";
    if (!wasOpen || opts.level) {
      this.nav = initialNav(opts.level ?? ROOT);
      this.preview = null;
      this.previewKey = "";
    }
    this.dataset.mode = opts.mode;
    opts.registry.setSurface(opts.anchor.getAttribute("data-ib-composer") ?? "");
    this.unsub?.();
    this.unsub = opts.registry.onChange(() => this.tick++);
    this.open = true;
    this.place();
    this.ensureLoaded();
    this.scheduleSearch();
    if (opts.mode === "palette") void this.updateComplete.then(() => this.searchInput?.focus());
  }

  setQuery(q: string): void {
    if (q === this.query) return;
    this.query = q;
    this.nav = { ...this.nav, index: 0 };
    this.scrollSelectedIntoView();
    if (this.nav.level === ROOT && q) this.ensureLoaded(true);
    this.scheduleSearch();
  }

  close(reason: "escape" | "outside" | "pick" | "api" = "api"): void {
    if (!this.open) return;
    this.open = false;
    this.unsub?.();
    this.unsub = null;
    const o = this.opts;
    this.opts = null;
    o?.onClose(reason);
  }

  /** Returns true when the key was consumed (caller prevents default). */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.open || !this.opts) return false;
    if (e.isComposing) return false;
    const view = this.computeView();
    const res = navKey(
      this.nav,
      { key: e.key, shift: e.shiftKey, mod: e.ctrlKey || e.metaKey },
      { rows: view.rows, query: this.query, filters: view.filters.map((f) => f.id) },
    );
    if (!res.handled) return false;
    const levelChanged = res.state.level !== this.nav.level;
    this.nav = res.state;
    switch (res.effect) {
      case "pick": {
        const item = view.rows[Math.min(this.nav.index, view.rows.length - 1)];
        if (item) this.pick(item);
        break;
      }
      case "drill": {
        const item = view.rows[Math.min(this.nav.index, view.rows.length - 1)];
        if (item?.categoryId) this.drill(item.categoryId);
        break;
      }
      case "back":
        this.back();
        break;
      case "close":
        this.close("escape");
        break;
      case "pin": {
        const item = view.rows[Math.min(this.nav.index, view.rows.length - 1)];
        if (item) this.togglePin(item);
        break;
      }
      default:
        if (levelChanged) this.ensureLoaded();
    }
    if (this.open) this.scrollSelectedIntoView();
    return true;
  }

  reposition(): void {
    if (this.open) this.place();
  }

  // ── internals ──────────────────────────────────────────────────
  private get ctx(): ProviderContext | null {
    return this.opts?.ctx ?? null;
  }

  private computeView(): ViewModel {
    if (!this.opts) return this.view;
    this.view = buildView(this.opts.registry, {
      level: this.nav.level,
      query: this.query,
      filter: this.nav.filter,
      trigger: this.trigger,
    });
    return this.view;
  }

  private ensureLoaded(all = false): void {
    const o = this.opts;
    const ctx = this.ctx;
    if (!o || !ctx) return;
    if (this.nav.level !== ROOT) {
      void o.registry.loadCategory(this.nav.level, ctx);
      return;
    }
    // Root: warm the cheap sources so counts + cross-search have data;
    // everything once the user types a global query.
    const cats = o.registry.listCategories(this.trigger);
    const warm = all ? cats : cats.filter((c) => ["commands", "skills", "projects"].includes(c.id));
    for (const c of warm) void o.registry.loadCategory(c.id, ctx);
    if (!all) {
      // Then, if the menu is still open, the rest (cached 60 s) so every
      // category row carries a live count.
      setTimeout(() => {
        if (this.open && this.opts === o) for (const c of cats) void o.registry.loadCategory(c.id, ctx);
      }, 700);
    }
  }

  private scheduleSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    const o = this.opts;
    const ctx = this.ctx;
    const q = this.query.trim();
    if (!o || !ctx || q.length < 2) {
      this.searching = false;
      return;
    }
    this.searching = true;
    this.searchTimer = setTimeout(() => {
      const cats = this.nav.level === ROOT ? o.registry.listCategories(this.trigger).map((c) => c.id) : [this.nav.level];
      const jobs: Promise<unknown>[] = [];
      for (const cid of cats) {
        for (const p of o.registry.providersFor(cid)) {
          if (!p.search) continue;
          if (this.nav.filter !== "all" && this.nav.level !== ROOT && p.id !== this.nav.filter) continue;
          jobs.push(o.registry.searchProvider(p.id, ctx, q).catch(() => []));
        }
      }
      void Promise.all(jobs).then(() => {
        this.searching = false;
        this.tick++;
      });
    }, 180);
  }

  private drill(categoryId: string): void {
    this.nav = { level: categoryId, index: 0, filter: "all" };
    if (this.mode === "trigger") this.opts?.onResetQuery?.();
    this.query = "";
    this.ensureLoaded();
    if (this.mode === "palette" && this.searchInput) this.searchInput.value = "";
    if (this.mode === "palette") this.searchInput?.focus();
  }

  private clearQuery(): void {
    if (this.mode === "trigger") this.opts?.onResetQuery?.();
    this.query = "";
    this.nav = { ...this.nav, index: 0 };
    if (this.mode === "palette" && this.searchInput) {
      this.searchInput.value = "";
      this.searchInput.focus();
    }
    this.scheduleSearch();
  }

  private back(): void {
    this.nav = initialNav();
    if (this.query && this.mode === "trigger") this.opts?.onResetQuery?.();
    this.query = "";
    if (this.mode === "palette" && this.searchInput) this.searchInput.value = "";
    this.ensureLoaded();
  }

  private pick(item: CommandItem): void {
    if (item.kind === "category") {
      if (item.categoryId) this.drill(item.categoryId);
      return;
    }
    const o = this.opts;
    if (!o) return;
    o.registry.recordUse(item);
    o.onPick(item);
    this.close("pick");
  }

  private togglePin(item: CommandItem): void {
    const o = this.opts;
    if (!o) return;
    const pinned = o.registry.togglePin(item);
    this.flash = pinned ? "Pinned" : "Unpinned";
    setTimeout(() => (this.flash = ""), 1200);
  }

  private retry(providerId?: string): void {
    const o = this.opts;
    const ctx = this.ctx;
    if (!o || !ctx || !providerId) return;
    void o.registry.load(providerId, ctx, true);
  }

  private scrollSelectedIntoView(): void {
    void this.updateComplete.then(() => {
      const list = this.listEl;
      const el = list?.querySelector<HTMLElement>('.row[aria-selected="true"]');
      if (!list || !el) return;
      // Manual (not scrollIntoView) so only the list scrolls, never the page.
      if (this.nav.index === 0) {
        list.scrollTop = 0;
        return;
      }
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (top - 28 < list.scrollTop) list.scrollTop = Math.max(0, top - 28);
      else if (bottom + 8 > list.scrollTop + list.clientHeight) list.scrollTop = bottom + 8 - list.clientHeight;
    });
  }

  private place(): void {
    const next = this.computePlacement();
    if (next && JSON.stringify(next) !== JSON.stringify(this.pos)) this.pos = next;
  }

  private computePlacement(): Record<string, string> | null {
    const a = this.opts?.anchor;
    if (!a || !a.isConnected) return null;
    // The shell zooms <body> (viewport-scale.css: 0.7 on 1101–1680 px). Rects
    // and the viewport are in visual px; this element's left/top/width are
    // CSS px that get zoomed too — convert so the panel lands on the composer
    // at the same scale as the rest of the app.
    // currentCSSZoom reads 1 while :host is display:none, so use body's zoom.
    const bz = Number.parseFloat(getComputedStyle(this.parentElement ?? document.body).zoom) || 1;
    // A command palette is a focus surface: on the zoomed-out desktop shell
    // render it at an effective 0.86 so its text stays legible.
    const k = bz < MIN_EFFECTIVE_ZOOM ? MIN_EFFECTIVE_ZOOM / bz : 1;
    const kStr = k === 1 ? "" : String(Math.round(k * 1000) / 1000);
    if (this.style.zoom !== kStr) this.style.zoom = kStr;
    const z = bz * k;
    const raw = a.getBoundingClientRect();
    const r = { left: raw.left / z, top: raw.top / z, bottom: raw.bottom / z, width: raw.width / z };
    this.phone = window.innerWidth < PHONE_MAX;
    const vw = window.innerWidth / z;
    const vh = (window.visualViewport?.height ?? window.innerHeight) / z;
    const gap = 10;
    if (this.phone) {
      // True bottom sheet: pinned to the bottom of the *visual* viewport (so it
      // rides above an open keyboard), fixed height, page dimmed behind it.
      // The query mirrors in the sheet's search row, so covering the composer
      // is fine — what you type is still visible.
      const vv = window.visualViewport;
      const kb = vv ? Math.max(0, window.innerHeight - (vv.offsetTop + vv.height)) / z : 0;
      const h = Math.round(Math.max(320, Math.min(vh * 0.8, vh - 56)));
      return { left: "0px", right: "0px", bottom: `${Math.round(kb)}px`, height: `${h}px` };
    }
    const width = Math.min(Math.max(r.width, 760), 960, vw - 24);
    const left = Math.max(12, Math.min(r.left + (r.width - width) / 2, vw - width - 12));
    // Keep clear of the shell's top bar (≈64 css px) so the panel never
    // tucks under the header chrome.
    const spaceAbove = r.top - gap - 46 / z;
    const spaceBelow = vh - r.bottom - gap - 12;
    const ideal = 640;
    const roomy = 540;
    if (spaceAbove < roomy && spaceBelow < roomy) {
      // Composer mid-screen (empty chat): neither side fits the full panel.
      // Float it centred at full height over a light scrim — the search row
      // mirrors what is typed, so covering the composer loses nothing.
      const h = Math.min(ideal, vh - 2 * Math.max(24, 46 / z));
      const top = Math.max(46 / z, (vh - h) / 2);
      return { left: `${Math.round(left)}px`, width: `${Math.round(width)}px`, top: `${Math.round(top)}px`, height: `${Math.round(h)}px`, below: "float" };
    }
    if (spaceAbove >= 360 || spaceAbove >= spaceBelow) {
      return { left: `${Math.round(left)}px`, width: `${Math.round(width)}px`, bottom: `${Math.round(vh - r.top + gap)}px`, height: `${Math.round(Math.max(300, Math.min(ideal, spaceAbove)))}px` };
    }
    return { left: `${Math.round(left)}px`, width: `${Math.round(width)}px`, top: `${Math.round(r.bottom + gap)}px`, height: `${Math.round(Math.max(300, Math.min(ideal, spaceBelow)))}px`, below: "1" };
  }

  private selected(view: ViewModel): CommandItem | undefined {
    return view.rows[Math.min(this.nav.index, Math.max(0, view.rows.length - 1))];
  }

  protected override updated(changed: PropertyValues): void {
    if (!this.open || !this.opts) return;
    this.place();
    const view = this.view;
    const item = this.selected(view);
    const key = item?.key ?? "";
    if (changed.has("nav") || changed.has("tick") || changed.has("query") || changed.has("open")) this.loadPreview(item, key);
  }

  private previewKey = "";
  private loadPreview(item: CommandItem | undefined, key: string): void {
    if (key === this.previewKey) return;
    this.previewKey = key;
    const seq = ++this.previewSeq;
    if (!item || item.kind === "category" || item.kind === "command") {
      this.preview = null;
      this.previewState = "idle";
      return;
    }
    if (this.previewCache.has(key)) {
      this.preview = this.previewCache.get(key) ?? null;
      this.previewState = "idle";
      return;
    }
    const p = this.opts?.registry.getProvider(item.providerId);
    const ctx = this.ctx;
    if (!p?.preview || !ctx) {
      this.preview = { title: item.title, body: item.description, image: item.thumbnail };
      this.previewState = "idle";
      return;
    }
    this.preview = { title: item.title, body: item.description, image: item.thumbnail };
    this.previewState = "loading";
    const t = setTimeout(() => {
      p.preview!(ctx, item)
        .then((data) => {
          this.previewCache.set(key, data);
          if (seq !== this.previewSeq) return;
          this.preview = data;
          this.previewState = "idle";
        })
        .catch(() => {
          if (seq !== this.previewSeq) return;
          this.previewState = "error";
        });
    }, 90);
    void t;
  }

  // ── render ─────────────────────────────────────────────────────
  override render() {
    if (!this.open || !this.opts) return nothing;
    void this.tick;
    const view = this.computeView();
    const sel = this.selected(view);
    const reg = this.opts.registry;
    const cat = this.nav.level !== ROOT ? reg.getCategory(this.nav.level) : undefined;
    const below = this.pos.below === "1";
    const floating = this.pos.below === "float";
    if (floating !== this.hasAttribute("floating")) this.toggleAttribute("floating", floating);
    const { below: _b, ...style } = this.pos;
    const styleStr = Object.entries(style).map(([k, v]) => `${k}:${v}`).join(";");
    const showPreview = !this.phone && Number.parseFloat(style.width ?? "0") >= 700;
    const compact = Number.parseFloat(style.height ?? "999") < 600;
    const total = cat && !this.query ? Math.max(view.rows.length, view.filters.find((f) => f.id === this.nav.filter)?.count ?? 0) : view.rows.length;
    const countLabel = !total && (view.loading || this.searching)
      ? "Loading…"
      : !cat && !this.query ? `${total} categories` : `${total} ${total === 1 ? "result" : "results"}`;
    return html`
      <div class="backdrop" @mousedown=${(e: Event) => { e.preventDefault(); this.close("outside"); }}></div>
      <div
        class="panel ${below ? "below" : ""}"
        style=${styleStr}
        role="dialog"
        aria-label="InfiniBot command menu"
        data-testid="command-modal"
        @mousedown=${(e: MouseEvent) => {
          const t = e.composedPath()[0] as HTMLElement;
          if (this.mode === "trigger" || !(t instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        <div class="grab" aria-hidden="true"></div>
        <div class="head">
          <div class="crumbs">
            ${cat
              ? html`<button class="crumb root" @click=${() => this.back()} aria-label="Back to all categories">${icons.arrowLeft}</button>
                  <span class="eyebrow"><span class="orb"></span>InfiniBot</span>
                  <span class="crumb-sep">${icons.chevronRight}</span>
                  <button class="crumb" @click=${() => this.back()} title="Back (Esc)">${icons[cat.icon]}${cat.label}</button>`
              : html`<span class="hstack">
                  <span class="eyebrow"><span class="orb"></span>InfiniBot</span>
                  <span class="htitle">${this.trigger === "@" ? html`Mention <span class="grad">data</span>` : html`Commands &amp; <span class="grad">context</span>`}</span>
                </span>`}
            <span class="head-spacer"></span>
            ${view.loading || this.searching ? html`<span class="spinner" aria-label="Loading">${icons.loader}</span>` : nothing}
            <span class="count" aria-live="polite">${countLabel}</span>
            <button class="icon-btn" aria-label="Close" title="Close (Esc)" @click=${() => this.close("escape")}>${icons.x}</button>
          </div>
          <div class="searchbox">
            ${icons.search}
            ${this.mode === "palette"
              ? html`<input
                  class="cm-search"
                  type="text"
                  autocomplete="off"
                  spellcheck="false"
                  aria-label="Search InfiniBot"
                  placeholder=${cat ? `Search ${cat.label.toLowerCase()}…` : "Search commands, skills, projects, files, videos…"}
                  .value=${this.query}
                  @input=${(e: Event) => this.setQuery((e.target as HTMLInputElement).value)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (this.handleKey(e)) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                />`
              : html`<div class="mirror" aria-live="polite">
                  <span class="trig">${this.trigger}</span>${this.query
                    ? html`<span>${this.query}</span><span class="caret"></span>`
                    : html`<span class="caret"></span><span class="ph">${cat ? `Search ${cat.label.toLowerCase()}…` : "Type to search everything"}</span>`}
                </div>`}
          </div>
          ${cat && view.filters.length > 2
            ? html`<div class="filters" role="tablist" aria-label="Sources">
                ${view.filters.map(
                  (f) => html`<button
                    class="chip"
                    role="tab"
                    aria-pressed=${String(this.nav.filter === f.id)}
                    @click=${() => { this.nav = { ...this.nav, filter: f.id, index: 0 }; this.scheduleSearch(); }}
                  >${f.label}<span class="n">${f.count || ""}</span></button>`,
                )}
              </div>`
            : nothing}
        </div>
        ${this.phone && sel && sel.kind !== "category" && mediaUrl(this.preview?.image ?? sel.thumbnail) ? this.renderMini(sel) : nothing}
        <div class="body ${showPreview ? "" : "nopreview"} ${compact ? "compact" : ""}">
          <div class="cm-list ${cat ? "drill" : "rootv"}" role="listbox" aria-label="Results" aria-activedescendant=${sel ? `cm-${this.nav.index}` : ""}>${this.renderSections(view, sel)}</div>
          ${showPreview ? html`<aside class="pv" aria-label="Preview">${!sel && (view.loading || this.searching) ? this.renderPreviewSkeleton() : this.renderPreview(sel)}</aside>` : nothing}
        </div>
        ${this.phone && sel
          ? html`<div class="sheet-bar">
              <button class="btn primary" @click=${() => this.pick(sel)}>${sel.kind === "category" ? html`${icons.arrowRight}Open ${sel.title}` : sel.kind === "command" ? html`${icons.plus}Use command` : html`${icons.plus}Attach to message`}</button>
              ${sel.kind !== "category" ? html`<button class="btn" aria-label="Pin" @click=${() => this.togglePin(sel)}>${icons.pin}</button>` : nothing}
            </div>`
          : nothing}
        <div class="foot">
          <span class="grp">
            <span class="k"><kbd aria-label="Up">↑</kbd><kbd aria-label="Down">↓</kbd>Move</span>
            <span class="k"><kbd>↵</kbd>${sel?.kind === "category" ? "Open" : sel?.kind === "command" ? "Use" : "Attach"}</span>
            ${cat && view.filters.length > 2 ? html`<span class="k"><kbd aria-label="Left">←</kbd><kbd aria-label="Right">→</kbd>Source</span>` : nothing}
          </span>
          ${this.flash ? html`<span class="flash" role="status">${icons.pin}${this.flash}</span>` : nothing}
          <span class="grp end">
            <span class="k"><kbd>${navigator.platform?.includes("Mac") ? "⌘" : "Ctrl"}</kbd><kbd>P</kbd>Pin</span>
            <span class="k"><kbd>Esc</kbd>${cat ? "Back" : "Close"}</span>
          </span>
        </div>
      </div>
    `;
  }

  private renderSections(view: ViewModel, sel?: CommandItem): TemplateResult {
    const reg = this.opts!.registry;
    let idx = 0;
    const anyRows = view.rows.length > 0;
    const parts = view.sections.map((s) => {
      const loadingEmpty = s.status === "loading" && !s.rows.length;
      const errorRow = s.status === "error"
        ? html`<div class="state err" role="alert">
            <span class="tile">${icons.alertCircle}</span>
            <div><b>${s.label} could not load</b><span>${s.error?.slice(0, 140) ?? "Unknown error"}</span></div>
            <button class="retry" @click=${() => this.retry(s.providerId)}>Retry</button>
          </div>`
        : nothing;
      if (s.id === "type-to-search") return html`<div class="hint-row">${icons.search}${s.label}</div>`;
      if (!s.rows.length && !loadingEmpty && s.status !== "error") {
        if (s.providerId && this.nav.filter !== "all") return this.renderEmpty(`No ${s.label.toLowerCase()} yet`, "Nothing here yet — it shows up as soon as it exists.");
        return nothing;
      }
      return html`<div class="sec">
        <div class="sec-h">${s.label}<span class="line"></span></div>
        ${loadingEmpty ? this.renderSkeleton() : nothing}
        ${errorRow}
        ${s.rows.map((r) => this.renderRow(r, idx++, sel, reg))}
      </div>`;
    });
    if (!anyRows && !view.loading && !this.searching && view.sections.every((s) => s.status !== "error" && s.status !== "loading")) {
      return this.query
        ? this.renderEmpty(`No matches for “${this.query}”`, this.nav.level === ROOT ? "Try a category, or fewer letters." : "Try another source or fewer letters.")
        : html`${parts}${this.nav.level !== ROOT ? this.renderEmpty("Nothing here yet", "This category is empty on this InfiniBot.") : nothing}`;
    }
    if (this.query && anyRows && view.rows.length < 3 && !view.loading && !this.searching) {
      return html`${parts}${this.renderEmpty(
        `Nothing else matches “${this.query}”`,
        this.nav.level === ROOT ? "Attach a memory search above, or clear the query to browse every category." : "Try another source or fewer letters.",
      )}`;
    }
    if (!anyRows && (view.loading || this.searching)) return html`${parts}${view.sections.some((s) => s.status === "loading") ? nothing : this.renderSkeleton()}`;
    return html`${parts}`;
  }

  private renderEmpty(title: string, sub: string): TemplateResult {
    const reg = this.opts?.registry;
    const suggest = this.query && reg ? reg.listCategories(this.trigger).slice(0, 4) : [];
    return html`<div class="empty"><span class="halo">${icons.search}</span><b>${title}</b><span>${sub}</span>
      ${this.query
        ? html`<div class="sugg">
            <button class="btn sm" @click=${() => this.clearQuery()}>${icons.x}Clear search</button>
            ${suggest.map((c) => html`<button class="chip" @click=${() => this.drill(c.id)}>${icons[c.icon]}${c.label}</button>`)}
          </div>`
        : nothing}
    </div>`;
  }

  private renderSkeleton(): TemplateResult {
    return html`${[0, 1, 2].map(
      (i) => html`<div class="skeleton" aria-hidden="true"><span class="sk t"></span><span class="sk-lines"><span class="sk l" style="width:${60 - i * 12}%"></span><span class="sk l" style="width:${38 + i * 9}%;opacity:.6"></span></span></div>`,
    )}`;
  }

  private renderRow(r: CommandItem, i: number, sel: CommandItem | undefined, reg: CommandRegistry): TemplateResult {
    const selected = sel?.key === r.key && this.nav.index === i;
    const isCat = r.kind === "category";
    const thumb = mediaUrl(r.thumbnail);
    const src = this.nav.level === ROOT && !isCat ? sourceLabel(reg, r) : "";
    const pinned = !isCat && reg.isPinned(r.key);
    return html`<div
      class="row ${isCat ? "cat" : ""}"
      role="option"
      style=${`--i:${Math.min(i, 10)}`}
      id=${`cm-${i}`}
      aria-selected=${String(selected)}
      data-key=${r.key}
      @mousemove=${() => { if (this.nav.index !== i) this.nav = { ...this.nav, index: i }; }}
      @click=${() => { this.nav = { ...this.nav, index: i }; this.pick(r); }}
    >
      <span class="tile ${thumb ? "media" : ""}">${icons[r.icon ?? "circle"]}${thumb ? html`<img src=${thumb} alt="" decoding="async" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}</span>
      <span class="txt">
        <span class="title ${r.kind === "command" ? "mono" : ""}">${highlight(r.title, this.query)}</span>
        ${r.subtitle ? html`<span class="sub">${r.subtitle}</span>` : nothing}
      </span>
      <span class="aside">
        ${pinned ? html`<span class="pin-dot" title="Pinned">${icons.pin}</span>` : nothing}
        ${src ? html`<span class="badge kind">${src}</span>` : r.badge ? html`<span class="badge ${isCat ? "num" : ""}">${r.badge}</span>` : nothing}
        ${isCat ? html`<span class="chev">${icons.chevronRight}</span>` : html`<span class="enter">↵</span>`}
      </span>
    </div>`;
  }

  private renderPreview(sel?: CommandItem): TemplateResult {
    const reg = this.opts!.registry;
    if (!sel) {
      return html`<div class="empty"><span class="halo">${icons.sparkles}</span><b>Everything InfiniBot knows</b><span>Pick a category or start typing to search across all of it.</span></div>`;
    }
    if (sel.kind === "category") {
      const cid = sel.categoryId ?? "";
      const providers = reg.providersFor(cid);
      const sample = reg.itemsIn(cid).slice(0, 3);
      const count = providers.reduce((n, p) => n + reg.providerState(p.id).items.length, 0);
      const loading = providers.some((p) => reg.providerState(p.id).status === "loading");
      const words = sel.title.split(" ");
      const last = words.pop() ?? "";
      return html`
        <div class="hero">
          <span class="hero-glow" aria-hidden="true"></span>
          <span class="hero-chip">${icons[sel.icon ?? "circle"]}</span>
          <div class="pv-eyebrow">${count ? `${count} ${count === 1 ? "item" : "items"}` : loading ? "Loading" : "Browse"} · ${providers.length} ${providers.length === 1 ? "source" : "sources"}</div>
          <div class="hero-title">${words.length ? `${words.join(" ")} ` : ""}<span class="grad">${last}</span></div>
          <div class="hero-sub">${sel.description}</div>
        </div>
        <div class="srcs">${providers.map((p) => html`<span class="src">${icons[p.icon]}${p.label}</span>`)}</div>
        ${sample.length
          ? html`<div class="peek" aria-label="A few items">
              ${sample.map((it) => {
                const t = mediaUrl(it.thumbnail);
                return html`<div class="peek-row"><span class="tile sm">${icons[it.icon ?? "circle"]}${t ? html`<img src=${t} alt="" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}</span><span class="peek-t">${it.title}</span></div>`;
              })}
            </div>`
          : loading
            ? html`<div class="peek" aria-hidden="true">${[0, 1, 2].map(() => html`<div class="peek-row"><span class="sk t sm"></span><span class="sk l" style="width:62%"></span></div>`)}</div>`
            : nothing}
        <div class="pv-actions"><button class="btn primary" @click=${() => this.pick(sel)}>${icons.arrowRight}Open ${sel.title}</button></div>
      `;
    }
    const pv = this.preview ?? {
      title: sel.title,
      body: sel.description,
      image: sel.thumbnail,
      meta: sel.kind === "command"
        ? ([
            ["Source", sel.providerId === "chat-routes" ? "This chat (route)" : "Gateway registry"],
            ...(sel.badge && sel.badge !== "route" ? [["Group", sel.badge] as [string, string]] : []),
            ["Runs", "When you send the message"],
            ["Arguments", /\/cli\b/.test(sel.title) ? "Folder, e.g. ~/project" : "Optional — type after it"],
          ] as Array<[string, string]>)
        : undefined,
    };
    const img = mediaUrl(pv.image ?? sel.thumbnail);
    const token = itemInsertText(sel).trim();
    const pinned = reg.isPinned(sel.key);
    return html`
      ${img
        ? html`<div class="pv-media ${sel.kind === "video" ? "contain" : ""}">
            <span class="glyph">${icons[sel.icon ?? "circle"]}</span>
            ${sel.kind === "video" ? html`<img class="fill" src=${img} alt="" aria-hidden="true" />` : nothing}
            <img src=${img} alt="" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />
          </div>`
        : html`<div class="glyphcard" aria-hidden="true">
            <span class="hero-glow"></span>
            <span class="hero-chip">${icons[sel.icon ?? "circle"]}</span>
            <span class="gc-meta"><b>${pv.eyebrow ?? sourceLabel(reg, sel)}</b><span class="gc-title">${pv.title ?? sel.title}</span><span>${GLYPH_HINT[sel.kind] ?? "Attached to your message as context"}</span></span>
          </div>`}
      ${img
        ? html`<div>
            <div class="pv-eyebrow">${pv.eyebrow ?? sourceLabel(reg, sel)}</div>
            <div class="pv-title">${pv.title ?? sel.title}</div>
          </div>`
        : nothing}
      ${this.previewState === "loading" && !pv.body
        ? html`<div class="pv-loading"><span class="sk l" style="width:90%"></span><span class="sk l" style="width:76%"></span><span class="sk l" style="width:58%"></span></div>`
        : pv.body
          ? html`<div class="pv-body ${pv.mono ? "mono" : ""}">${pv.body}</div>`
          : this.previewState === "error"
            ? html`<div class="pv-body">Preview unavailable — the item still attaches.</div>`
            : nothing}
      ${pv.meta?.length ? html`<div class="tiles">${pv.meta.slice(0, 4).map(([k, v]) => html`<div class="stat"><span>${k}</span><b title=${v}>${v}</b></div>`)}</div>` : nothing}
      <div class="pv-token"><span>${sel.kind === "command" ? "Runs" : "Attaches"}</span><code>${token}</code>
        <button class="copy" aria-label="Copy token" title="Copy" @click=${() => { void navigator.clipboard?.writeText(token).catch(() => undefined); this.flash = "Copied"; setTimeout(() => (this.flash = ""), 1200); }}>${icons.copy}</button></div>
      <div class="pv-actions">
        <button class="btn primary" @click=${() => this.pick(sel)}>${icons.plus}${sel.kind === "command" ? "Use command" : "Attach to message"}</button>
        <button class="btn ${pinned ? "on" : ""}" aria-pressed=${String(pinned)} title="Pin (Ctrl/⌘ P)" @click=${() => this.togglePin(sel)}>${icons.pin}${pinned ? "Pinned" : "Pin"}</button>
      </div>
    `;
  }

  private renderPreviewSkeleton(): TemplateResult {
    return html`<div class="pv-loading" aria-hidden="true">
      <span class="sk m"></span><span class="sk l" style="width:40%"></span><span class="sk l" style="width:78%;height:16px"></span>
      <span class="sk l" style="width:92%"></span><span class="sk l" style="width:70%"></span>
    </div>`;
  }

  private renderMini(sel: CommandItem): TemplateResult {
    const img = mediaUrl(this.preview?.image ?? sel.thumbnail);
    const body = this.preview?.body ?? sel.description ?? sel.subtitle ?? "";
    return html`<div class="mini" aria-label="Preview">
      <div class="pv-media"><span class="glyph">${icons[sel.icon ?? "circle"]}</span>${img ? html`<img src=${img} alt="" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}</div>
      <div><code>${itemInsertText(sel).trim()}</code><p>${body}</p></div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-command-modal": IbCommandModal;
  }
}
