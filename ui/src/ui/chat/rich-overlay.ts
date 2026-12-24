/**
 * <ib-rich-overlay> — full-screen layer for rich chat content, appended to
 * <body> (so chat containers with transforms/overflow can't clip it):
 *   image  — lightbox: prev/next (← →), click to zoom, Esc to close
 *   html   — an agent-made page expanded to a panel (still sandboxed)
 *   pdf / video — the file large
 *   file   — text viewer with line numbers that jumps to `path:line`
 *
 * `handleRichLinkClick` lets a chat view route clicks on local-file links in
 * rendered markdown (see prepareChatMarkdown) here instead of a raw new tab.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icons } from "../icons";
import { chatFileUrl, kindForName, pathFromChatFileUrl } from "./rich-refs";

export type OverlayItem = { url: string; name: string; path: string | null };
export type OverlayOpts = { kind: "image" | "html" | "pdf" | "video" | "file"; items: OverlayItem[]; index: number; line?: number | null };

const MAX_TEXT = 2 * 1024 * 1024;

@customElement("ib-rich-overlay")
export class RichOverlay extends LitElement {
  @property({ attribute: false }) opts: OverlayOpts | null = null;
  @state() private index = 0;
  @state() private zoom = false;
  @state() private text: string | null = null;
  @state() private textError: string | null = null;

  static styles = css`
    :host { position: fixed; inset: 0; z-index: 2200; display: block; color: var(--wg-fg, #ece8df); --g: var(--wg-gold, #d9b45a); --line: var(--glass-stroke, rgba(255,255,255,0.1)); }
    svg { width: 16px; height: 16px; flex: none; }
    .scrim { position: absolute; inset: 0; background: radial-gradient(1200px 700px at 30% 20%, rgba(217,180,90,0.07), transparent 60%), rgba(5,6,9,0.92); animation: f .16s ease; }
    @keyframes f { from { opacity: 0; } }
    .shell { position: absolute; inset: 16px; display: grid; grid-template-rows: auto minmax(0,1fr); border-radius: 18px; overflow: hidden; border: 1px solid color-mix(in srgb, var(--g) 22%, var(--line)); background: color-mix(in srgb, var(--glass-base, #0f1115) 94%, transparent); box-shadow: 0 30px 90px rgba(0,0,0,.6); animation: r .2s cubic-bezier(.2,.8,.2,1); }
    .shell--bare { background: transparent; border-color: transparent; box-shadow: none; }
    @keyframes r { from { transform: translateY(8px) scale(.99); opacity: 0; } }
    header { display: flex; align-items: center; gap: 8px; padding: 10px 12px 10px 16px; border-bottom: 1px solid var(--line); min-width: 0; background: rgba(10,11,15,.6); }
    header b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; font-weight: 600; }
    header small { color: var(--wg-fg-3, #9a968c); font: 600 12px var(--font-mono, ui-monospace, monospace); }
    .ib { all: unset; cursor: pointer; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 10px; color: var(--wg-fg-2, #c9c5bb); }
    .ib:hover { color: var(--g); background: rgba(255,255,255,.05); }
    .ib:focus-visible { outline: 2px solid var(--g); }
    .stage { position: relative; min-height: 0; display: grid; place-items: center; overflow: auto; }
    .stage img { max-width: 100%; max-height: 100%; object-fit: contain; cursor: zoom-in; user-select: none; }
    .stage img.z { max-width: none; max-height: none; cursor: zoom-out; }
    .stage iframe { width: 100%; height: 100%; border: 0; background: #fff; }
    .stage video { max-width: 100%; max-height: 100%; background: #000; }
    .nav { position: absolute; top: 50%; transform: translateY(-50%); width: 44px; height: 44px; border-radius: 50%; background: rgba(10,11,15,.7); border: 1px solid var(--line); }
    .nav--l { left: 14px; } .nav--r { right: 14px; }
    pre { margin: 0; width: 100%; height: 100%; overflow: auto; box-sizing: border-box; padding: 12px 0; font: 12.5px/1.6 var(--font-mono, ui-monospace, monospace); color: var(--wg-fg-2, #d6d2c8); align-self: stretch; }
    .ln { display: flex; padding-right: 16px; }
    .ln i { flex: none; width: 56px; padding-right: 14px; text-align: right; color: var(--wg-fg-3, #6e6a62); font-style: normal; user-select: none; }
    .ln span { white-space: pre-wrap; word-break: break-word; }
    .ln.hit { background: color-mix(in srgb, var(--g) 16%, transparent); box-shadow: inset 3px 0 0 var(--g); }
    .msg { color: var(--wg-fg-3, #9a968c); font-size: 13px; display: grid; gap: 10px; place-items: center; }
    .msg a { color: var(--g); }
  `;

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.close();
    else if (e.key === "ArrowRight") this.step(1);
    else if (e.key === "ArrowLeft") this.step(-1);
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
    this.index = this.opts?.index ?? 0;
    if (this.opts?.kind === "file") void this.loadText();
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  close() {
    this.remove();
  }

  private step(d: number) {
    const n = this.opts?.items.length ?? 0;
    if (this.opts?.kind !== "image" || n < 2) return;
    this.index = (this.index + d + n) % n;
    this.zoom = false;
  }

  private async loadText() {
    const item = this.opts?.items[0];
    if (!item) return;
    try {
      const res = await fetch(item.url, { credentials: "include" });
      if (!res.ok) throw new Error(res.status === 403 ? "This file is outside the folders chat can show." : `Could not open (HTTP ${res.status}).`);
      const len = Number(res.headers.get("content-length") ?? 0);
      const type = res.headers.get("content-type") ?? "";
      if (len > MAX_TEXT || !/^(text\/|application\/json)/.test(type)) throw new Error("Not a text file — download it instead.");
      this.text = await res.text();
      await this.updateComplete;
      this.renderRoot.querySelector(".ln.hit")?.scrollIntoView({ block: "center" });
    } catch (e) {
      this.textError = e instanceof Error ? e.message : String(e);
    }
  }

  render() {
    const o = this.opts;
    if (!o) return nothing;
    const item = o.items[this.index] ?? o.items[0];
    if (!item) return nothing;
    const dl = item.path ? chatFileUrl(item.path, { download: true }) : item.url;
    return html`<div class="scrim" @click=${() => this.close()}></div>
      <div class="shell" role="dialog" aria-modal="true" aria-label=${item.name}>
        <header>
          <b title=${item.path ?? item.url}>${item.name}${o.line ? html` <small>line ${o.line}</small>` : nothing}</b>
          ${o.items.length > 1 ? html`<small>${this.index + 1} / ${o.items.length}</small>` : nothing}
          ${o.kind === "html" ? html`<small title="Sandboxed: no access to InfiniBot">sandboxed</small>` : nothing}
          <a class="ib" href=${item.url} target="_blank" rel="noopener noreferrer" title="Open in a new tab" aria-label="Open in a new tab">${icons.externalLink}</a>
          <a class="ib" href=${dl} download=${item.name} title="Download" aria-label="Download">${icons.download}</a>
          <button class="ib" title="Close (Esc)" aria-label="Close" @click=${() => this.close()}>${icons.x}</button>
        </header>
        <div class="stage">${this.renderStage(o, item)}</div>
      </div>`;
  }

  private renderStage(o: OverlayOpts, item: OverlayItem) {
    switch (o.kind) {
      case "image":
        return html`<img class=${this.zoom ? "z" : ""} src=${item.url} alt=${item.name} @click=${() => (this.zoom = !this.zoom)} />
          ${o.items.length > 1
            ? html`<button class="ib nav nav--l" aria-label="Previous" @click=${() => this.step(-1)}>${icons.arrowLeft}</button>
                <button class="ib nav nav--r" aria-label="Next" @click=${() => this.step(1)}>${icons.arrowRight}</button>`
            : nothing}`;
      case "html":
        return html`<iframe src=${item.url} title=${item.name} sandbox="allow-scripts allow-forms allow-popups allow-modals" referrerpolicy="no-referrer"></iframe>`;
      case "pdf":
        return html`<iframe src=${item.url} title=${item.name}></iframe>`;
      case "video":
        return html`<video src=${item.url} controls autoplay playsinline></video>`;
      default:
        if (this.textError) return html`<div class="msg">${this.textError}<a href=${item.url} target="_blank" rel="noopener">Open raw</a></div>`;
        if (this.text == null) return html`<div class="msg">Loading…</div>`;
        return html`<pre>${this.text.split("\n").map((l, i) => html`<div class="ln ${o.line === i + 1 ? "hit" : ""}"><i>${i + 1}</i><span>${l || " "}</span></div>`)}</pre>`;
    }
  }
}

export function openRichOverlay(opts: OverlayOpts): RichOverlay {
  document.querySelectorAll("ib-rich-overlay").forEach((el) => el.remove());
  const el = document.createElement("ib-rich-overlay") as RichOverlay;
  el.opts = opts;
  document.body.appendChild(el);
  return el;
}

/**
 * Click handler for chat threads: a link to /api/chat/file (bare paths and
 * path:line refs rewritten by prepareChatMarkdown) opens the overlay. Returns
 * true when it handled the click. Modifier-clicks keep the browser default.
 */
export function handleRichLinkClick(e: MouseEvent): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const a = (e.composedPath().find((n) => n instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined) ?? null;
  if (!a) return false;
  const ref = pathFromChatFileUrl(a.href);
  if (!ref) return false;
  e.preventDefault();
  const name = ref.path.split(/[\\/]/).pop() ?? ref.path;
  const kind = kindForName(ref.path);
  const item = { url: chatFileUrl(ref.path), name, path: ref.path };
  const k: OverlayOpts["kind"] = kind === "image" || kind === "html" || kind === "pdf" || kind === "video" ? kind : "file";
  openRichOverlay({ kind: k, items: [item], index: 0, line: ref.line });
  return true;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-rich-overlay": RichOverlay;
  }
}
