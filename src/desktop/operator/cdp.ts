/**
 * Browser perception: Chrome DevTools Protocol (DOM + accessibility roles)
 * when the target window is a Chromium browser with a debugging endpoint.
 *
 * One injected script lists the visible interactive elements with stable ids
 * (data-ibop), roles, accessible names and viewport rects. A MutationObserver
 * bumps a revision counter, so "did the click change anything" is a promise
 * on the page and needs no screenshot. Clicks / typing are element-level
 * (el.click(), Input.insertText), so they work without moving the pointer.
 *
 * Global bounds = compositor window origin + browser chrome offset (outer −
 * inner size) + the element's viewport rect (CSS px; 1 CSS px = 1 logical px
 * at 100 % zoom).
 */

import type { Rect, WindowRef } from "../control/adapter.js";
import type { ElementAction, OpElement, OpSnapshot, PerceptionBackend } from "./types.js";

type WsLike = {
  send(data: string): void;
  close(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onopen: (() => void) | null;
  readyState: number;
};

async function openWs(u: string): Promise<WsLike> {
  const G = globalThis as unknown as { WebSocket?: new (u: string) => WsLike };
  let Ctor = G.WebSocket;
  if (!Ctor) {
    const mod = (await import("ws")) as unknown as { default: new (u: string) => WsLike };
    Ctor = mod.default;
  }
  const ws = new Ctor(u);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) =>
      reject(
        new Error(`CDP websocket error ${String((e as { message?: string })?.message ?? "")}`),
      );
  });
  return ws;
}

export class CdpSession {
  private seq = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  closed = false;

  constructor(private readonly ws: WsLike) {
    ws.onmessage = (ev) => {
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (typeof msg.id !== "number") return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`CDP: ${msg.error.message ?? "error"}`));
      else p.resolve(msg.result);
    };
    ws.onclose = () => {
      this.closed = true;
      for (const [, p] of this.pending) p.reject(new Error("CDP connection closed"));
      this.pending.clear();
    };
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    return new CdpSession(await openWs(wsUrl));
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 5_000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("CDP connection closed"));
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T>(expression: string, awaitPromise = false, timeoutMs = 5_000): Promise<T> {
    const r = await this.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, timeoutMs);
    if (r.exceptionDetails)
      throw new Error(
        `page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "error"}`,
      );
    return r.result?.value as T;
  }

  close(): void {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* gone */
    }
  }
}

/** Injected once per document; idempotent. Returns the compact list. */
export const SNAPSHOT_JS = snapshotJs(1);

/** Ids continue across navigations (start = next free id), so a plan never confuses pages. */
export function snapshotJs(start: number): string {
  return `(() => {
  const W = window;
  if (!W.__ibop) {
    W.__ibop = { n: ${start}, rev: 1 };
    try {
      new MutationObserver(() => { W.__ibop.rev++; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      addEventListener('scroll', () => { W.__ibop.rev++; }, { passive: true, capture: true });
      // Lets the executor tell "Enter / click started a navigation" from "nothing happened".
      addEventListener('beforeunload', () => { W.__ibopLeaving = 1; });
      addEventListener('pagehide', () => { W.__ibopLeaving = 1; });
    } catch (e) {}
  }
  const S = W.__ibop;
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=textbox],[role=searchbox],[role=combobox],[role=switch],[role=row],[contenteditable=""],[contenteditable=true],[onclick],h1,h2,h3,[role=heading],[role=dialog],[role=alert]';
  const roleOf = (el) => {
    const r = el.getAttribute('role'); if (r) return r;
    const t = el.tagName.toLowerCase();
    if (t === 'a') return 'link';
    if (t === 'button' || t === 'summary') return 'button';
    if (t === 'select') return 'combobox';
    if (t === 'textarea') return 'textbox';
    if (/^h[1-6]$/.test(t)) return 'heading';
    if (t === 'input') { const ty = (el.type||'text').toLowerCase();
      if (ty === 'password') return 'password';
      if (ty === 'checkbox' || ty === 'radio') return ty;
      if (ty === 'submit' || ty === 'button' || ty === 'reset' || ty === 'image') return 'button';
      if (ty === 'search') return 'searchbox';
      return 'textbox'; }
    if (el.isContentEditable) return 'textbox';
    return 'button';
  };
  const nameOf = (el) => {
    const a = el.getAttribute('aria-label'); if (a) return a;
    const lb = el.getAttribute('aria-labelledby');
    if (lb) { const t = lb.split(/\\s+/).map(i => (document.getElementById(i)||{}).textContent||'').join(' ').trim(); if (t) return t; }
    if (el.labels && el.labels.length) return el.labels[0].textContent.trim();
    const t = (el.innerText || el.value || '').trim();
    if (t) return t;
    return el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '';
  };
  const vw = innerWidth, vh = innerHeight;
  const out = [];
  for (const el of document.querySelectorAll(SEL)) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
    if (!el.dataset.ibop) el.dataset.ibop = 'd' + (S.n++);
    const role = roleOf(el);
    let st = '';
    if (document.activeElement === el) st += 'f';
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') st += 'd';
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'password') st += 'e';
    if (el.checked || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true') st += 'c';
    if (el.getAttribute('aria-selected') === 'true') st += 's';
    if (el.getAttribute('aria-expanded') === 'true' || el.open) st += 'x';
    const o = { id: el.dataset.ibop, role, name: nameOf(el).replace(/\\s+/g, ' ').slice(0, 80), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), st };
    if (role === 'password') o.secret = true;
    else if ((role === 'textbox' || role === 'searchbox' || role === 'combobox') && el.value) o.value = String(el.value).slice(0, 120);
    if (role === 'link' && el.href) o.href = el.href.slice(0, 160);
    out.push(o);
    if (out.length >= (W.__ibopMax || 200)) break;
  }
  return { url: location.href, title: document.title, rev: S.rev, els: out,
    chromeTop: Math.max(0, outerHeight - innerHeight), chromeLeft: Math.max(0, Math.round((outerWidth - innerWidth) / 2)),
    outerW: outerWidth, outerH: outerHeight,
    truncated: out.length >= (W.__ibopMax || 200), next: S.n };
})()`;
}

export interface RawCdpSnap {
  url: string;
  title: string;
  rev: number;
  els: Array<{
    id: string;
    role: string;
    name: string;
    x: number;
    y: number;
    w: number;
    h: number;
    st: string;
    value?: string;
    secret?: boolean;
    href?: string;
  }>;
  chromeTop: number;
  /** window.outerWidth/Height — on Wayland CSD these include the drop-shadow insets. */
  outerW?: number;
  outerH?: number;
  chromeLeft: number;
  truncated: boolean;
  next?: number;
}

/**
 * Browser chrome offset inside the compositor window. On Wayland, Chrome's
 * outerWidth/Height include its client-side shadow (e.g. 820x920 for an
 * 800x900 window): subtract that inset or every rect lands ~10/20 px off.
 */
export function chromeOffset(
  raw: RawCdpSnap,
  rect: WindowRef["rect"],
): { left: number; top: number } {
  if (!rect || !raw.outerW || raw.outerW <= rect.width)
    return { left: raw.chromeLeft, top: raw.chromeTop };
  const inset = Math.round((raw.outerW - rect.width) / 2);
  const insetY =
    raw.outerH && raw.outerH > rect.height ? Math.round((raw.outerH - rect.height) / 2) : 0;
  return {
    left: Math.max(0, raw.chromeLeft - inset),
    top: Math.max(0, raw.chromeTop - 2 * insetY),
  };
}

export function cdpToSnapshot(raw: RawCdpSnap, w: WindowRef, ms: number): OpSnapshot {
  const c = chromeOffset(raw, w.rect);
  const ox = (w.rect?.x ?? 0) + c.left;
  const oy = (w.rect?.y ?? 0) + c.top;
  const elements: OpElement[] = raw.els.map((e) => ({
    id: e.id,
    role: e.role,
    name: e.name,
    rect: { x: e.x + ox, y: e.y + oy, width: e.w, height: e.h },
    ...(e.st ? { st: e.st } : {}),
    ...(e.value ? { value: e.value } : {}),
    ...(e.secret ? { secret: true } : {}),
    ...(e.href ? { href: e.href } : {}),
  }));
  return {
    source: "cdp",
    window: {
      id: w.id,
      title: raw.title,
      app: w.app,
      ...(w.pid ? { pid: w.pid } : {}),
      ...(w.rect ? { rect: w.rect } : {}),
    },
    url: raw.url,
    elements,
    rev: raw.rev,
    truncated: raw.truncated,
    ms,
  };
}

const BROWSER_APP = /chrom|brave|edge|vivaldi|opera/i;

export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

const KEY_CODES: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
};

export class CdpBackend implements PerceptionBackend {
  readonly source = "cdp" as const;
  private session: CdpSession | null = null;
  private sessionTarget = "";
  private nextId = 1;

  constructor(
    readonly endpoint: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async targets(): Promise<CdpTarget[]> {
    const res = await this.fetchFn(`${this.endpoint.replace(/\/$/, "")}/json/list`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!res.ok) throw new Error(`CDP endpoint ${this.endpoint}: HTTP ${res.status}`);
    return ((await res.json()) as CdpTarget[]).filter(
      (t) => t.type === "page" && t.webSocketDebuggerUrl,
    );
  }

  /** The page shown in this browser window: title match, else the most recent page. */
  async pageFor(w: WindowRef): Promise<CdpTarget | undefined> {
    const ts = await this.targets();
    const title = (w.title || "")
      .replace(/\s[-–—]\s(Google Chrome|Chromium|Brave|Microsoft Edge).*$/i, "")
      .trim();
    return (
      (title && ts.find((t) => t.title && (t.title === title || title.startsWith(t.title)))) ||
      ts[0]
    );
  }

  async sessionFor(w: WindowRef): Promise<CdpSession> {
    const t = await this.pageFor(w);
    if (!t?.webSocketDebuggerUrl) throw new Error("no browser page reachable over CDP");
    if (this.session && !this.session.closed && this.sessionTarget === t.id) return this.session;
    this.session?.close();
    this.session = await CdpSession.connect(t.webSocketDebuggerUrl);
    this.sessionTarget = t.id;
    return this.session;
  }

  async covers(w: WindowRef): Promise<boolean> {
    if (!BROWSER_APP.test(w.app)) return false;
    try {
      return (await this.targets()).length > 0;
    } catch {
      return false;
    }
  }

  async snapshot(w: WindowRef): Promise<OpSnapshot> {
    const t0 = Date.now();
    const s = await this.sessionFor(w);
    const raw = await s.eval<RawCdpSnap>(snapshotJs(this.nextId));
    if (typeof raw.next === "number" && raw.next > this.nextId) this.nextId = raw.next;
    return cdpToSnapshot(raw, w, Date.now() - t0);
  }

  async act(w: WindowRef, el: OpElement, action: ElementAction, text?: string) {
    const s = await this.sessionFor(w);
    const q = `document.querySelector('[data-ibop="${el.id.replace(/[^\w-]/g, "")}"]')`;
    if (action === "set_text" || action === "insert_text") {
      if (el.secret) throw new Error("refusing to type into a password field");
      const ok = await s.eval<boolean>(
        `(() => { const e = ${q}; if (!e) return false; e.scrollIntoView({block:'nearest'}); e.focus();
          ${action === "set_text" ? "if ('value' in e && e.select) e.select(); else document.execCommand('selectAll');" : ""}
          return true; })()`,
      );
      if (!ok) throw new Error(`element ${el.id} is gone`);
      await s.send("Input.insertText", { text: text ?? "" });
      return { done: true, via: "cdp:insertText" };
    }
    if (action === "focus") {
      const ok = await s.eval<boolean>(
        `(() => { const e = ${q}; if (!e) return false; e.focus(); return true; })()`,
      );
      return { done: ok, via: "cdp:focus" };
    }
    const ok = await s.eval<boolean>(
      `(() => { const e = ${q}; if (!e) return false; e.scrollIntoView({block:'nearest'}); e.focus && e.focus(); e.click(); return true; })()`,
    );
    if (!ok) throw new Error(`element ${el.id} is gone`);
    return { done: true, via: "cdp:click" };
  }

  async key(w: WindowRef, combo: string): Promise<boolean> {
    const k = KEY_CODES[combo.toLowerCase().trim()];
    if (!k) return false;
    const s = await this.sessionFor(w);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode };
    await s.send("Input.dispatchKeyEvent", {
      type: k.text ? "keyDown" : "rawKeyDown",
      ...base,
      ...(k.text ? { text: k.text } : {}),
    });
    await s.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    return true;
  }

  async navigate(w: WindowRef, u: string): Promise<void> {
    const s = await this.sessionFor(w);
    await s.send("Page.navigate", { url: u });
    await this.waitReady(s);
  }

  /**
   * After Enter / a click: if the page starts navigating (or the URL changes,
   * e.g. a form submit / SPA route), wait for the new document; if nothing
   * starts within `quietMs`, return false right away. Without this the next
   * perceive reads the OLD page and the model clicks stale elements.
   */
  async afterSubmit(
    w: WindowRef,
    prevUrl: string,
    quietMs = 250,
    timeoutMs = 5_000,
  ): Promise<boolean> {
    const s = await this.sessionFor(w);
    const t0 = Date.now();
    let leaving = false;
    while (Date.now() - t0 < timeoutMs) {
      const r = await s
        .eval<{ u: string; l: boolean; r: string }>(
          `({ u: location.href, l: !!window.__ibopLeaving, r: document.readyState })`,
          true,
          800,
        )
        .catch(() => null);
      if (r) {
        if (r.u !== prevUrl && r.r !== "loading" && !r.l) return true;
        if (r.l) leaving = true;
        if (!leaving && r.u === prevUrl && Date.now() - t0 >= quietMs) return false;
      } else leaving = true; // context torn down mid-navigation
      await new Promise((res) => setTimeout(res, 25));
    }
    return leaving;
  }

  async waitReady(s: CdpSession, timeoutMs = 6_000): Promise<void> {
    await s.eval(
      `new Promise((res) => { const t0 = Date.now(); const ok = () => document.readyState !== 'loading' && document.body;
        const tick = () => (ok() || Date.now() - t0 > ${timeoutMs}) ? res(true) : setTimeout(tick, 15); tick(); })`,
      true,
      timeoutMs + 1_000,
    );
  }

  async waitChange(w: WindowRef, sinceRev: number, timeoutMs: number) {
    const s = await this.sessionFor(w);
    // A navigation replaces the document (rev restarts): treat as changed.
    const r = await s
      .eval<{ rev: number; changed: boolean }>(
        `new Promise((res) => { const t0 = Date.now(); const tick = () => { const S = window.__ibop;
        if (!S || S.rev > ${sinceRev} || S.rev < ${sinceRev}) return res({ rev: S ? S.rev : 0, changed: true });
        if (Date.now() - t0 > ${timeoutMs}) return res({ rev: S.rev, changed: false }); setTimeout(tick, 10); }; tick(); })`,
        true,
        timeoutMs + 1_500,
      )
      .catch(() => ({ rev: 0, changed: true }));
    return r;
  }

  close(): void {
    this.session?.close();
    this.session = null;
  }
}

export function isBrowserWindow(w: Pick<WindowRef, "app">): boolean {
  return BROWSER_APP.test(w.app);
}

export function rectCenter(r: Rect): { x: number; y: number } {
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
}
