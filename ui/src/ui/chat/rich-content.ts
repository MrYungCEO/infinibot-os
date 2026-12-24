/**
 * <ib-chat-rich> — the rich half of an assistant message.
 *
 * Given the raw reply (or tool result) text, it renders what the text points
 * at, below the markdown:
 *   - images (grid, click → lightbox), video + audio (native players), PDFs
 *     (inline preview, components/pdf-preview.ts), HTML artifacts (sandboxed
 *     iframe + expand-to-panel), other files (chip: open / download)
 *   - standalone URLs → link preview cards (server unfurl: title, description,
 *     favicon, og:image) with a Preview toggle: sandboxed iframe, or the reader
 *     view when the site refuses framing
 *   - footnote sources → numbered reference chips with hover previews
 *   - ```choices blocks / trailing numbered options → quick-reply buttons that
 *     send the choice as the user's next message (event `ib-quick-reply`)
 *
 * Detection is pure (./rich-refs.ts); local files load through the gateway's
 * allowlisted /api/chat/file route, link metadata through /api/chat/unfurl.
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { gatewayHttpBase, gatewayHttpUrl } from "../gateway-endpoint";
import { icons } from "../icons";
import { renderPdfPreview } from "../components/pdf-preview";
import {
  chatFileUrl,
  extractRichRefs,
  setRichHttpBase,
  type ChoiceSpec,
  type MediaRef,
  type RichRefs,
  type SourceRef,
} from "./rich-refs";
import { openRichOverlay } from "./rich-overlay";

setRichHttpBase(() => {
  try {
    return gatewayHttpBase();
  } catch {
    return "";
  }
});

export type UnfurlData = {
  ok: boolean;
  url: string;
  finalUrl?: string;
  title?: string | null;
  description?: string | null;
  siteName?: string | null;
  image?: string | null;
  favicon?: string | null;
  frameable?: boolean;
  contentType?: string;
  error?: string;
};

type ReaderData = { ok: boolean; title?: string | null; siteName?: string | null; blocks?: { tag: string; text: string }[]; error?: string };

// ── Shared caches (module level so re-renders / re-mounts don't refetch) ────

const unfurlCache = new Map<string, Promise<UnfurlData>>();
const readerCache = new Map<string, Promise<ReaderData>>();
const existsCache = new Map<string, Promise<boolean>>();
/** Quick replies already used, keyed by the reply text, so old cards stay "answered". */
const usedChoices = new Map<string, string>();

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(gatewayHttpUrl(path), { credentials: "include", headers: { accept: "application/json" } });
  const body = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as T;
  return body;
}

export function unfurl(url: string): Promise<UnfurlData> {
  let p = unfurlCache.get(url);
  if (!p) {
    p = isPrivateUrl(url)
      ? Promise.resolve({ ok: false, url, error: "local" } as UnfurlData)
      : getJson<UnfurlData>(`/api/chat/unfurl?url=${encodeURIComponent(url)}`).catch((e) => ({ ok: false, url, error: String(e) }));
    unfurlCache.set(url, p);
  }
  return p;
}

function reader(url: string): Promise<ReaderData> {
  let p = readerCache.get(url);
  if (!p) {
    p = getJson<ReaderData>(`/api/chat/reader?url=${encodeURIComponent(url)}`).catch((e) => ({ ok: false, error: String(e) }));
    readerCache.set(url, p);
  }
  return p;
}

function fileExists(url: string): Promise<boolean> {
  let p = existsCache.get(url);
  if (!p) {
    p = fetch(url, { method: "HEAD", credentials: "include" })
      .then((r) => r.ok)
      .catch(() => false);
    existsCache.set(url, p);
  }
  return p;
}

/** Loopback / LAN / tailnet: the browser previews these itself; the gateway never fetches them. */
export function isPrivateUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".ts.net") || h === "::1") return true;
    const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
    if (!m) return /^(fc|fd|fe80)/.test(h);
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  } catch {
    return false;
  }
}

/** iframe sandbox for a web page: never top-navigation; never same-origin with us. */
export function pageSandbox(url: string): string {
  const base = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation";
  try {
    const o = new URL(url).origin;
    const ours = new Set([window.location.origin]);
    try {
      ours.add(new URL(gatewayHttpUrl("/")).origin);
    } catch {
      /* ignore */
    }
    // A cross-origin page keeps its own origin (so it works); our own origin must stay opaque.
    return ours.has(o) ? base : `${base} allow-same-origin`;
  } catch {
    return base;
  }
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const ICON_SANDBOX = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
const ICON_AUDIO = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
const ICON_READER = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`;

let nearObserver: IntersectionObserver | null = null;
function richNearObserver(): IntersectionObserver {
  nearObserver ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        nearObserver?.unobserve(e.target);
        (e.target as ChatRich).markNear();
      }
    },
    { rootMargin: "800px 0px" },
  );
  return nearObserver;
}

@customElement("ib-chat-rich")
export class ChatRich extends LitElement {
  /** Raw message text (markdown, with MEDIA:/choices directives). */
  @property() text = "";
  /** "full" = media + links + sources + choices; "media" = media only (tool results). */
  @property() mode: "full" | "media" = "full";
  /** Still streaming: hold links/choices until the reply settles. */
  @property({ type: Boolean }) streaming = false;
  /** Quick replies are clickable (the host sets this on the latest reply only). */
  @property({ type: Boolean }) interactive = true;
  /** Text whose media is shown elsewhere (the reply), so a tool card doesn't repeat it. */
  @property() exclude = "";
  /** Render quick replies at all (off for surfaces that can't send a reply). */
  @property({ type: Boolean }) choices = true;

  @state() private refs: RichRefs = { media: [], links: [], choices: null, sources: [] };
  /**
   * Network work (file HEAD probes, link unfurls) waits until the card is
   * near the viewport: a long chat used to fire one request per path/link in
   * its whole history the moment it opened.
   */
  @state() private near = typeof IntersectionObserver === "undefined";
  @state() private gone = new Set<string>();
  @state() private confirmed = new Set<string>();
  /** Media this browser can't decode: shown as an open/download chip instead. */
  @state() private broken = new Set<string>();
  @state() private cards = new Map<string, UnfurlData>();
  @state() private previews = new Set<string>();
  @state() private readers = new Map<string, ReaderData | "loading">();
  @state() private pdfOpen = new Set<string>();
  @state() private picked: string[] = [];
  @state() private typed = "";
  @state() private hoverSource: number | null = null;

  static styles = css`
    :host { display: block; --rc-gold: var(--wg-gold, #d9b45a); --rc-gold-hi: var(--wg-gold-hi, #ecd28a); --rc-fg: var(--wg-fg, #ece8df); --rc-fg2: var(--wg-fg-2, #c9c5bb); --rc-fg3: var(--wg-fg-3, #9a968c); --rc-line: var(--glass-stroke, rgba(255,255,255,0.1)); --rc-bg: color-mix(in srgb, var(--glass-base, #0f1115) 86%, transparent); }
    :host([hidden]) { display: none; }
    svg { width: 15px; height: 15px; flex: none; }
    .rc { display: grid; gap: 10px; margin: 8px 0 2px; }
    .rc:empty { display: none; }
    a { color: inherit; }
    .btn { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border-radius: 9px; font-size: 12px; font-weight: 560; color: var(--rc-fg2); border: 1px solid var(--rc-line); background: rgba(255,255,255,0.03); transition: border-color 140ms, color 140ms, background 140ms; white-space: nowrap; }
    .btn:hover { color: var(--rc-gold-hi); border-color: color-mix(in srgb, var(--rc-gold) 50%, transparent); }
    .btn:focus-visible, .thumb:focus-visible, .qr:focus-visible { outline: 2px solid var(--rc-gold); outline-offset: 2px; }
    .btn[aria-pressed="true"] { color: var(--rc-gold-hi); border-color: var(--rc-gold); background: color-mix(in srgb, var(--rc-gold) 12%, transparent); }
    .btn svg { width: 13px; height: 13px; }
    .btn--icon { width: 28px; padding: 0; justify-content: center; }

    /* images */
    .imgs { display: grid; gap: 6px; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); max-width: 640px; }
    .imgs[data-n="1"] { grid-template-columns: minmax(0, 520px); }
    .thumb { all: unset; box-sizing: border-box; cursor: zoom-in; position: relative; display: block; border-radius: 14px; overflow: hidden; border: 1px solid var(--rc-line); background: rgba(255,255,255,0.03); }
    .thumb img { display: block; width: 100%; height: auto; max-height: 420px; object-fit: contain; background: #07080a; }
    .imgs:not([data-n="1"]) .thumb img { aspect-ratio: 1; object-fit: cover; max-height: none; }
    .thumb .cap { position: absolute; left: 8px; bottom: 8px; max-width: calc(100% - 16px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 3px 8px; border-radius: 999px; font-size: 11px; color: var(--rc-fg); background: rgba(5,6,9,0.7); opacity: 0; transition: opacity 140ms; }
    .thumb:hover .cap { opacity: 1; }

    /* video / audio */
    .media { max-width: 640px; border-radius: 14px; overflow: hidden; border: 1px solid var(--rc-line); background: #07080a; }
    .media video { display: block; width: 100%; max-height: 420px; background: #000; }
    .bar { display: flex; align-items: center; gap: 8px; padding: 8px 10px; min-width: 0; background: var(--rc-bg); }
    .bar .ic { color: var(--rc-gold); display: grid; place-items: center; }
    .bar .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; color: var(--rc-fg2); }
    .badge { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600; letter-spacing: 0.02em; color: var(--rc-gold); border: 1px solid color-mix(in srgb, var(--rc-gold) 40%, transparent); background: color-mix(in srgb, var(--rc-gold) 8%, transparent); }
    .badge svg { width: 11px; height: 11px; }
    .audio { max-width: 520px; border-radius: 14px; border: 1px solid var(--rc-line); background: var(--rc-bg); }
    .audio audio { display: block; width: calc(100% - 20px); margin: 0 10px 10px; height: 36px; }

    /* pdf (reuses components/pdf-preview.ts markup) */
    .pdf { max-width: 720px; height: 460px; border-radius: 14px; overflow: hidden; border: 1px solid var(--rc-line); background: var(--rc-bg); }
    .rep-preview { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100%; }
    .rep-preview-bar { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--rc-line); }
    .rep-preview-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; color: var(--rc-fg2); }
    .rep-preview-bar-actions { display: flex; gap: 6px; }
    .rep-preview .btn--sm { all: unset; cursor: pointer; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 9px; color: var(--rc-fg2); border: 1px solid var(--rc-line); }
    .rep-preview .btn--sm:hover { color: var(--rc-gold-hi); border-color: color-mix(in srgb, var(--rc-gold) 50%, transparent); }
    .rep-preview-body { position: relative; min-height: 0; }
    .rep-preview-frame { width: 100%; height: 100%; border: 0; background: #fff; }
    .rep-preview-state { display: grid; place-items: center; gap: 6px; height: 100%; color: var(--rc-fg3); font-size: 12px; }

    /* html artifact */
    .html { max-width: 760px; border-radius: 14px; overflow: hidden; border: 1px solid color-mix(in srgb, var(--rc-gold) 22%, var(--rc-line)); background: var(--rc-bg); }
    .html iframe, .page iframe { display: block; width: 100%; height: 380px; border: 0; background: #fff; }

    /* file chips */
    .files { display: flex; flex-wrap: wrap; gap: 8px; }
    .chip { display: inline-flex; align-items: center; gap: 10px; max-width: 100%; min-width: 0; padding: 7px 8px 7px 10px; border-radius: 12px; border: 1px solid var(--rc-line); background: var(--rc-bg); }
    .chip .ic { width: 30px; height: 30px; display: grid; place-items: center; border-radius: 9px; color: var(--rc-gold); background: color-mix(in srgb, var(--rc-gold) 10%, transparent); flex: none; }
    .chip .tx { display: grid; min-width: 0; }
    .chip b { font-size: 12.5px; font-weight: 600; color: var(--rc-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chip small { font-size: 11px; color: var(--rc-fg3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px; }

    /* link cards */
    .links { display: grid; gap: 8px; max-width: 640px; }
    .card { border-radius: 14px; overflow: hidden; border: 1px solid var(--rc-line); background: var(--rc-bg); transition: border-color 160ms; }
    .card:hover { border-color: color-mix(in srgb, var(--rc-gold) 35%, var(--rc-line)); }
    .card-main { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; padding: 11px 12px; text-decoration: none; }
    .card-site { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--rc-fg3); min-width: 0; }
    .card-site img, .card-site .fav { width: 14px; height: 14px; border-radius: 3px; flex: none; }
    .card-site span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .card-title { margin-top: 4px; font-size: 13.5px; font-weight: 620; color: var(--rc-fg); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .card-desc { margin-top: 3px; font-size: 12.5px; color: var(--rc-fg2); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .card-img { width: 92px; height: 70px; border-radius: 10px; object-fit: cover; border: 1px solid var(--rc-line); background: #07080a; }
    .card-acts { display: flex; gap: 6px; padding: 0 12px 10px; }
    .skel { height: 10px; border-radius: 6px; background: linear-gradient(90deg, rgba(255,255,255,0.05), rgba(255,255,255,0.1), rgba(255,255,255,0.05)); background-size: 200% 100%; animation: sh 1.2s linear infinite; margin-top: 6px; }
    @keyframes sh { to { background-position: -200% 0; } }
    .page { border-top: 1px solid var(--rc-line); }
    .page-note { display: flex; align-items: center; gap: 8px; padding: 8px 12px; font-size: 12px; color: var(--rc-fg2); background: color-mix(in srgb, var(--rc-gold) 6%, transparent); border-bottom: 1px solid var(--rc-line); }
    .page-note svg { color: var(--rc-gold); }
    .reader { max-height: 380px; overflow: auto; padding: 12px 16px; font-size: 13px; line-height: 1.6; color: var(--rc-fg2); background: rgba(0,0,0,0.18); }
    .reader h4 { margin: 10px 0 4px; font-size: 14px; color: var(--rc-fg); }
    .reader p { margin: 0 0 8px; }
    .reader li { margin: 0 0 4px 16px; }

    /* sources */
    .srcs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; position: relative; }
    .srcs-lbl { font: 600 10px/1 var(--font-mono, ui-monospace, monospace); letter-spacing: 0.16em; text-transform: uppercase; color: var(--rc-fg3); margin-right: 2px; }
    .src { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 9px 0 4px; border-radius: 999px; font-size: 11.5px; color: var(--rc-fg2); border: 1px solid var(--rc-line); background: var(--rc-bg); text-decoration: none; }
    .src:hover, .src:focus-visible { color: var(--rc-gold-hi); border-color: color-mix(in srgb, var(--rc-gold) 50%, transparent); outline: none; }
    .src-n { display: grid; place-items: center; min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; border-radius: 999px; font: 700 10.5px/1 var(--font-mono, ui-monospace, monospace); color: #17130a; background: var(--rc-gold); }
    .pop { position: absolute; z-index: 5; left: 0; top: calc(100% + 6px); width: 300px; padding: 10px 12px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--rc-gold) 30%, var(--rc-line)); background: color-mix(in srgb, var(--glass-base, #0f1115) 97%, transparent); box-shadow: 0 16px 40px rgba(0,0,0,0.5); font-size: 12px; color: var(--rc-fg2); line-height: 1.45; white-space: normal; }
    .pop b { display: block; color: var(--rc-fg); font-size: 12.5px; margin-bottom: 3px; }

    /* quick replies */
    .qrs { display: grid; gap: 8px; padding: 12px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--rc-gold) 28%, var(--rc-line)); background: radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--rc-gold) 7%, transparent), transparent 60%), var(--rc-bg); max-width: 640px; }
    .qrs-p { font-size: 13px; color: var(--rc-fg); font-weight: 560; }
    .qrs-row { display: flex; flex-wrap: wrap; gap: 8px; }
    .qr { all: unset; box-sizing: border-box; cursor: pointer; min-height: 34px; padding: 7px 14px; border-radius: 11px; font-size: 13px; font-weight: 560; color: var(--rc-fg); border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.035); transition: border-color 140ms, background 140ms, transform 140ms; }
    .qr:hover:not([disabled]) { border-color: color-mix(in srgb, var(--rc-gold) 55%, transparent); background: color-mix(in srgb, var(--rc-gold) 8%, transparent); }
    .qr:active:not([disabled]) { transform: scale(0.98); }
    .qr[data-on] { border-color: var(--rc-gold); color: var(--rc-gold-hi); background: color-mix(in srgb, var(--rc-gold) 15%, transparent); }
    .qr[disabled] { cursor: default; opacity: 0.55; }
    .qr[disabled][data-on] { opacity: 1; }
    .qr--send { background: linear-gradient(180deg, var(--rc-gold-hi), var(--rc-gold)); color: #17130a; border-color: transparent; display: inline-flex; gap: 6px; align-items: center; }
    .qr--send svg { width: 13px; height: 13px; }
    .qr-in { flex: 1; min-width: 160px; height: 34px; box-sizing: border-box; padding: 0 12px; border-radius: 11px; border: 1px solid rgba(255,255,255,0.12); background: rgba(0,0,0,0.25); color: var(--rc-fg); font: inherit; font-size: 13px; outline: none; }
    .qr-in:focus { border-color: color-mix(in srgb, var(--rc-gold) 60%, transparent); }
    .qrs-hint { font-size: 11.5px; color: var(--rc-fg3); }
    @media (prefers-reduced-motion: reduce) { .skel { animation: none; } }
  `;

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("text") || changed.has("mode") || changed.has("choices") || changed.has("exclude")) {
      const refs = extractRichRefs(this.text ?? "", { links: this.mode === "full", choices: this.mode === "full" && this.choices });
      if (this.mode === "media") refs.sources = [];
      if (this.exclude) {
        const skip = new Set(extractRichRefs(this.exclude, { links: false, choices: false }).media.map((m) => m.path ?? m.url));
        refs.media = refs.media.filter((m) => !skip.has(m.path ?? m.url));
      }
      this.refs = refs;
    }
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.near) richNearObserver().observe(this);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (typeof IntersectionObserver !== "undefined") richNearObserver().unobserve(this);
  }

  /** Called by the shared observer once the card comes within ~1 screen. */
  markNear(): void {
    this.near = true;
  }

  protected updated(changed: PropertyValues<this>): void {
    if (!this.near) return;
    if (!changed.has("text") && !changed.has("streaming") && !changed.has("near")) return;
    for (const m of this.refs.media) {
      if (!m.path || this.confirmed.has(m.url) || this.gone.has(m.url)) continue;
      void fileExists(m.url).then((ok) => {
        if (ok) this.confirmed = new Set(this.confirmed).add(m.url);
        else this.gone = new Set(this.gone).add(m.url);
      });
    }
    if (this.streaming) return;
    for (const u of this.refs.links) {
      if (this.cards.has(u)) continue;
      void unfurl(u).then((d) => (this.cards = new Map(this.cards).set(u, d)));
    }
  }

  private markBroken(m: MediaRef) {
    this.broken = new Set(this.broken).add(m.url);
  }

  private hide(m: MediaRef) {
    this.gone = new Set(this.gone).add(m.url);
  }

  private visible(m: MediaRef): boolean {
    if (this.gone.has(m.url)) return false;
    return !m.tentative || this.confirmed.has(m.url);
  }

  render() {
    const media = this.refs.media.filter((m) => this.visible(m));
    const images = media.filter((m) => m.kind === "image");
    const blocks: TemplateResult[] = [];
    if (images.length) blocks.push(this.renderImages(images));
    for (const m of media) {
      if (m.kind === "video") blocks.push(this.renderVideo(m));
      else if (m.kind === "audio") blocks.push(this.renderAudio(m));
      else if (m.kind === "pdf") blocks.push(this.renderPdf(m));
      else if (m.kind === "html") blocks.push(this.renderHtml(m));
    }
    const files = media.filter((m) => m.kind === "file");
    if (files.length) blocks.push(html`<div class="files">${files.map((f) => this.renderChip(f))}</div>`);
    if (!this.streaming && this.refs.links.length) blocks.push(this.renderLinks());
    if (!this.streaming && this.refs.sources.length) blocks.push(this.renderSources(this.refs.sources));
    if (!this.streaming && this.refs.choices) blocks.push(this.renderChoices(this.refs.choices));
    this.toggleAttribute("hidden", blocks.length === 0);
    if (!blocks.length) return nothing;
    return html`<div class="rc">${blocks}</div>`;
  }

  // ── media ──────────────────────────────────────────────────────────────

  private renderImages(images: MediaRef[]) {
    return html`<div class="imgs" data-n=${String(Math.min(images.length, 2))}>
      ${images.map(
        (m, i) => html`<button class="thumb" data-rich-kind="image" title=${m.path ?? m.url} aria-label=${`Open image ${m.name}`}
          @click=${() => openRichOverlay({ kind: "image", items: images.map((x) => ({ url: x.url, name: x.name, path: x.path })), index: i })}>
          <img src=${m.url} alt=${m.name} loading="lazy" decoding="async" @error=${() => this.hide(m)} />
          <span class="cap">${m.name}</span>
        </button>`,
      )}
    </div>`;
  }

  private renderVideo(m: MediaRef) {
    if (this.broken.has(m.url)) return this.renderUnplayable(m);
    return html`<div class="media" data-rich-kind="video">
      <video src=${m.url} controls preload="metadata" playsinline @error=${() => this.markBroken(m)}></video>
      <div class="bar"><span class="ic">${icons.video}</span><span class="nm" title=${m.path ?? m.url}>${m.name}</span>${this.fileActions(m)}</div>
    </div>`;
  }

  private renderAudio(m: MediaRef) {
    if (this.broken.has(m.url)) return this.renderUnplayable(m);
    return html`<div class="audio" data-rich-kind="audio">
      <div class="bar"><span class="ic">${ICON_AUDIO}</span><span class="nm" title=${m.path ?? m.url}>${m.name}</span>${this.fileActions(m)}</div>
      <audio src=${m.url} controls preload="metadata" @error=${() => this.markBroken(m)}></audio>
    </div>`;
  }

  private renderPdf(m: MediaRef) {
    if (!this.pdfOpen.has(m.url) && this.pdfOpen.has(`closed:${m.url}`)) {
      return html`<div class="files">${this.renderChip(m, true)}</div>`;
    }
    return html`<div class="pdf" data-rich-kind="pdf">
      ${renderPdfPreview({
        title: m.name,
        url: m.url,
        mimeType: "application/pdf",
        loading: false,
        error: null,
        onClose: () => (this.pdfOpen = new Set(this.pdfOpen).add(`closed:${m.url}`)),
        onDownload: () => this.download(m),
        onRetry: () => this.requestUpdate(),
      })}
    </div>`;
  }

  private renderHtml(m: MediaRef) {
    return html`<div class="html" data-rich-kind="html">
      <div class="bar">
        <span class="ic">${icons.globe}</span>
        <span class="nm" title=${m.path ?? m.url}>${m.name}</span>
        <span class="badge" title="Runs in a sandbox: no access to InfiniBot, no top navigation">${ICON_SANDBOX} Sandboxed</span>
        <button class="btn btn--icon" title="Expand" aria-label="Expand to a panel" @click=${() => openRichOverlay({ kind: "html", items: [{ url: m.url, name: m.name, path: m.path }], index: 0 })}>${icons.maximize}</button>
        <a class="btn btn--icon" href=${m.url} target="_blank" rel="noopener noreferrer" title="Open in a new tab" aria-label="Open in a new tab">${icons.externalLink}</a>
      </div>
      <iframe src=${m.url} title=${m.name} sandbox="allow-scripts allow-forms allow-popups allow-modals" referrerpolicy="no-referrer" loading="lazy"></iframe>
    </div>`;
  }

  private renderUnplayable(m: MediaRef) {
    return html`<div class="files" data-rich-kind="unplayable">
      <div class="chip" title=${m.path ?? m.url}>
        <span class="ic">${m.kind === "audio" ? ICON_AUDIO : icons.video}</span>
        <span class="tx"><b>${m.name}</b><small>This browser can't play this format — open or download it</small></span>
        ${this.fileActions(m)}
      </div>
    </div>`;
  }

  private fileActions(m: MediaRef, withPreview = false) {
    return html`${withPreview
        ? html`<button class="btn" @click=${() => {
            const s = new Set(this.pdfOpen);
            s.delete(`closed:${m.url}`);
            this.pdfOpen = s;
          }}>${icons.eye} Preview</button>`
        : nothing}
      <button class="btn btn--icon" title="Open" aria-label=${`Open ${m.name}`} @click=${() => this.open(m)}>${icons.externalLink}</button>
      <button class="btn btn--icon" title="Download" aria-label=${`Download ${m.name}`} @click=${() => this.download(m)}>${icons.download}</button>`;
  }

  private renderChip(m: MediaRef, pdf = false) {
    return html`<div class="chip" data-rich-kind="file" title=${m.path ?? m.url}>
      <span class="ic">${pdf ? icons.fileText : icons.fileCode}</span>
      <span class="tx"><b>${m.name}</b><small>${m.path ?? host(m.url)}</small></span>
      ${this.fileActions(m, pdf)}
    </div>`;
  }

  private open(m: MediaRef) {
    if (m.path && m.kind === "file") {
      openRichOverlay({ kind: "file", items: [{ url: m.url, name: m.name, path: m.path }], index: 0 });
      return;
    }
    window.open(m.url, "_blank", "noopener,noreferrer");
  }

  private download(m: MediaRef) {
    const a = document.createElement("a");
    a.href = m.path ? chatFileUrl(m.path, { download: true }) : m.url;
    a.download = m.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ── links ──────────────────────────────────────────────────────────────

  private renderLinks() {
    return html`<div class="links">${this.refs.links.map((u) => this.renderCard(u))}</div>`;
  }

  private renderCard(url: string) {
    const d = this.cards.get(url);
    const loading = !d;
    const ok = Boolean(d?.ok);
    const local = isPrivateUrl(url);
    const site = (ok && d?.siteName) || host(url);
    const title = (ok && d?.title) || (local ? `Local service · ${host(url)}` : url.replace(/^https?:\/\//, ""));
    const open = this.previews.has(url);
    return html`<div class="card" data-rich-kind="link" data-url=${url}>
      <a class="card-main" href=${url} target="_blank" rel="noopener noreferrer">
        <div style="min-width:0">
          <div class="card-site">
            ${ok && d?.favicon ? html`<img src=${d.favicon} alt="" loading="lazy" referrerpolicy="no-referrer" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : html`<span class="fav">${icons.globe}</span>`}
            <span>${site}</span>
          </div>
          ${loading ? html`<div class="skel" style="width:70%"></div><div class="skel" style="width:90%"></div>` : html`<div class="card-title">${title}</div>`}
          ${ok && d?.description ? html`<div class="card-desc">${d.description}</div>` : nothing}
        </div>
        ${ok && d?.image ? html`<img class="card-img" src=${d.image} alt="" loading="lazy" referrerpolicy="no-referrer" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}
      </a>
      <div class="card-acts">
        <button class="btn" aria-pressed=${open ? "true" : "false"} data-rich-action="preview" @click=${() => this.togglePreview(url)}>${icons.eye} ${open ? "Hide preview" : "Preview"}</button>
        <a class="btn" href=${url} target="_blank" rel="noopener noreferrer">${icons.externalLink} Open</a>
      </div>
      ${open ? this.renderPage(url, d) : nothing}
    </div>`;
  }

  private togglePreview(url: string) {
    const s = new Set(this.previews);
    if (s.has(url)) s.delete(url);
    else {
      s.add(url);
      const d = this.cards.get(url);
      if (d?.ok && d.frameable === false && !this.readers.has(url)) {
        this.readers = new Map(this.readers).set(url, "loading");
        void reader(url).then((r) => (this.readers = new Map(this.readers).set(url, r)));
      }
    }
    this.previews = s;
  }

  private renderPage(url: string, d: UnfurlData | undefined) {
    if (d?.ok && d.frameable === false) {
      const r = this.readers.get(url);
      return html`<div class="page" data-rich-page="reader">
        <div class="page-note">${ICON_READER} <span><b>${d.siteName || host(url)}</b> doesn't allow embedding, so this is a reader view.</span></div>
        <div class="reader">
          ${!r || r === "loading"
            ? html`<div class="skel" style="width:60%"></div><div class="skel"></div><div class="skel" style="width:85%"></div>`
            : !r.ok || !r.blocks?.length
              ? html`<p>No readable text. Use Open to view the page.</p>`
              : html`${r.title ? html`<h4>${r.title}</h4>` : nothing}${r.blocks.slice(0, 80).map((b) =>
                  b.tag === "h" ? html`<h4>${b.text}</h4>` : b.tag === "li" ? html`<li>${b.text}</li>` : html`<p>${b.text}</p>`,
                )}`}
        </div>
      </div>`;
    }
    return html`<div class="page" data-rich-page="frame">
      <iframe src=${url} title=${`Preview of ${host(url)}`} sandbox=${pageSandbox(url)} referrerpolicy="no-referrer" loading="lazy"></iframe>
    </div>`;
  }

  // ── sources ────────────────────────────────────────────────────────────

  private renderSources(sources: SourceRef[]) {
    return html`<div class="srcs" data-rich-kind="sources">
      <span class="srcs-lbl">Sources</span>
      ${sources.map((s) => {
        const d = this.cards.get(s.url);
        return html`<a class="src" href=${s.url} target="_blank" rel="noopener noreferrer"
          @mouseenter=${() => this.peekSource(s)} @focus=${() => this.peekSource(s)}
          @mouseleave=${() => (this.hoverSource = null)} @blur=${() => (this.hoverSource = null)}>
          <span class="src-n">${s.n}</span>${host(s.url)}
          ${this.hoverSource === s.n
            ? html`<span class="pop" role="tooltip"><b>${(d?.ok && d.title) || s.label}</b>${(d?.ok && d.description) || s.url}</span>`
            : nothing}
        </a>`;
      })}
    </div>`;
  }

  private peekSource(s: SourceRef) {
    this.hoverSource = s.n;
    if (!this.cards.has(s.url)) void unfurl(s.url).then((d) => (this.cards = new Map(this.cards).set(s.url, d)));
  }

  // ── quick replies ──────────────────────────────────────────────────────

  private reply(text: string) {
    if (!text.trim()) return;
    usedChoices.set(this.text, text);
    this.requestUpdate();
    this.dispatchEvent(new CustomEvent("ib-quick-reply", { detail: { text }, bubbles: true, composed: true }));
  }

  private renderChoices(c: ChoiceSpec) {
    const used = usedChoices.get(this.text);
    const off = Boolean(used) || !this.interactive;
    const on = (o: string) => (used ? used === o || used.split(", ").includes(o) : this.picked.includes(o));
    const opts = c.type === "confirm" ? (c.options.length ? c.options : ["Yes", "No"]) : c.options;
    return html`<div class="qrs" data-rich-kind="choices" role="group" aria-label=${c.prompt ?? "Quick replies"}>
      ${c.prompt ? html`<div class="qrs-p">${c.prompt}</div>` : nothing}
      ${c.type === "text"
        ? html`<div class="qrs-row">
            <input class="qr-in" placeholder=${c.placeholder ?? "Type a reply…"} .value=${used ?? this.typed} ?disabled=${off}
              @input=${(e: Event) => (this.typed = (e.target as HTMLInputElement).value)}
              @keydown=${(e: KeyboardEvent) => e.key === "Enter" && (e.preventDefault(), this.reply(this.typed))} />
            <button class="qr qr--send" ?disabled=${off || !this.typed.trim()} @click=${() => this.reply(this.typed)}>${icons.send} Send</button>
          </div>`
        : html`<div class="qrs-row">
            ${opts.map(
              (o) => html`<button class="qr" ?data-on=${on(o)} ?disabled=${off} data-choice=${o}
                aria-pressed=${c.type === "multi" ? String(on(o)) : nothing}
                @click=${() => (c.type === "multi" ? (this.picked = this.picked.includes(o) ? this.picked.filter((x) => x !== o) : [...this.picked, o]) : this.reply(o))}>${o}</button>`,
            )}
            ${c.type === "multi"
              ? html`<button class="qr qr--send" ?disabled=${off || !this.picked.length} @click=${() => this.reply(this.picked.join(", "))}>${icons.send} Send</button>`
              : nothing}
          </div>`}
      ${used ? html`<div class="qrs-hint">Sent: ${used}</div>` : !this.interactive ? html`<div class="qrs-hint">Earlier question</div>` : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-chat-rich": ChatRich;
  }
}
