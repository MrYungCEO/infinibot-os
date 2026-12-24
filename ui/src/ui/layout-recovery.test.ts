import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _resetLayoutRecoveryForTests,
  hasOpenModal,
  installShellScrollGuard,
  LAYOUT_RECOVER_EVENT,
  recoverShellLayout,
  scheduleShellLayoutRecovery,
  scrollIntoNearestScroller,
  SHELL_RESUMED_CLASS,
  shellClipsDocument,
} from "./layout-recovery";

// Minimal DOM fake (the UI unit suite runs in node, no jsdom): enough of
// Element/Document for the recovery logic — tree, classes, inline style,
// computed overflow, scroll offsets and rects.

type Fake = {
  tagName: string;
  className: string;
  classList: { add(c: string): void; remove(c: string): void; contains(c: string): boolean };
  children: Fake[];
  parentElement: Fake | null;
  shadowRoot: null;
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  clientHeight: number;
  rect: { top: number; bottom: number; height: number };
  overflow: string;
  /** Used longhands. Empty falls back to `overflow` so older cases stay one-axis. */
  overflowX: string;
  overflowY: string;
  attrs: Record<string, string>;
  style: { getPropertyValue(p: string): string; removeProperty(p: string): void; props: Record<string, string> };
  ownerDocument: FakeDoc;
  matches(sel: string): boolean;
  hasAttribute(a: string): boolean;
  getRootNode(): unknown;
  getBoundingClientRect(): { top: number; bottom: number; height: number };
  scrollTo(o: { top: number }): void;
  append(...c: Fake[]): Fake;
};
type FakeDoc = ReturnType<typeof makeDoc>;

function makeEl(doc: FakeDoc, tag: string, cls = "", overflow = "visible"): Fake {
  const classes = new Set(cls.split(/\s+/).filter(Boolean));
  const props: Record<string, string> = {};
  const el: Fake = {
    tagName: tag.toUpperCase(),
    get className() {
      return [...classes].join(" ");
    },
    classList: { add: (c) => void classes.add(c), remove: (c) => void classes.delete(c), contains: (c) => classes.has(c) },
    children: [],
    parentElement: null,
    shadowRoot: null,
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 0,
    clientHeight: 0,
    rect: { top: 0, bottom: 0, height: 0 },
    overflow,
    overflowX: "",
    overflowY: "",
    attrs: {},
    style: { props, getPropertyValue: (p) => props[p] ?? "", removeProperty: (p) => void delete props[p] },
    ownerDocument: doc,
    matches(sel) {
      return sel.split(",").some((part) => {
        const s = part.trim();
        if (s === "infinibot-app") return this.tagName === "INFINIBOT-APP";
        if (s === ".shell") return classes.has("shell");
        if (s === ".shell > *") return Boolean(this.parentElement?.classList.contains("shell"));
        if (s === "infinibot-app > .shell") return classes.has("shell") && this.parentElement?.tagName === "INFINIBOT-APP";
        if (s.startsWith("dialog[open]")) return this.tagName === "DIALOG" && "open" in this.attrs;
        if (s.startsWith('[aria-modal="true"]')) return this.attrs["aria-modal"] === "true";
        return false;
      });
    },
    hasAttribute(a) {
      return a in this.attrs;
    },
    getRootNode() {
      return doc;
    },
    getBoundingClientRect() {
      return this.rect;
    },
    scrollTo(o) {
      this.scrollTop = o.top;
    },
    append(...c) {
      for (const k of c) {
        k.parentElement = this;
        this.children.push(k);
      }
      return this;
    },
  };
  return el;
}

function makeDoc() {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const docListeners: Record<string, Array<(e: unknown) => void>> = {};
  const win = {
    scrollX: 0,
    scrollY: 0,
    scrollTo(x: number, y: number) {
      win.scrollX = x;
      win.scrollY = y;
    },
    getComputedStyle: (el: Fake) => ({
      overflow: el.overflow,
      overflowX: el.overflowX || el.overflow,
      overflowY: el.overflowY || el.overflow,
    }),
    dispatchEvent: (e: { type: string }) => {
      for (const fn of listeners[e.type] ?? []) fn(e);
      return true;
    },
    addEventListener: (t: string, fn: (e: unknown) => void) => void (listeners[t] ??= []).push(fn),
    requestAnimationFrame: (fn: () => void) => fn(),
  };
  const doc = {
    defaultView: win,
    documentElement: null as unknown as Fake,
    body: null as unknown as Fake,
    get scrollingElement() {
      return doc.documentElement;
    },
    querySelectorAll(sel: string) {
      const out: Fake[] = [];
      const visit = (el: Fake) => {
        if (el.matches(sel)) out.push(el);
        el.children.forEach(visit);
      };
      visit(doc.documentElement);
      return out;
    },
    querySelector(sel: string) {
      return doc.querySelectorAll(sel)[0] ?? null;
    },
    addEventListener(t: string, fn: (e: unknown) => void) {
      (docListeners[t] ??= []).push(fn);
    },
    dispatchEvent(e: { type: string; target?: unknown }) {
      for (const fn of docListeners[e.type] ?? []) fn(e);
      return true;
    },
  };
  doc.documentElement = makeEl(doc as never, "html");
  doc.body = makeEl(doc as never, "body");
  doc.documentElement.append(doc.body);
  return doc;
}

/** html > body > infinibot-app > .shell(hidden) > [.topbar, main.content(hidden) > .wc-root(hidden) > .wc-scroll(auto)] */
function appDoc() {
  const doc = makeDoc();
  const app = makeEl(doc, "infinibot-app");
  const shell = makeEl(doc, "div", "shell", "hidden");
  const topbar = makeEl(doc, "header", "topbar");
  const content = makeEl(doc, "main", "content", "hidden");
  const root = makeEl(doc, "div", "wc-root", "hidden");
  const scroller = makeEl(doc, "div", "wc-scroll", "auto");
  const step = makeEl(doc, "div", "ocs-msg--step");
  scroller.append(step);
  root.append(scroller);
  content.append(root);
  shell.append(topbar, content);
  app.append(shell);
  doc.body.append(app);
  return { doc, app, shell, topbar, content, root, scroller, step };
}

afterEach(() => {
  _resetLayoutRecoveryForTests();
  vi.useRealTimers();
});

describe("recoverShellLayout", () => {
  it("resets clipped shell containers that scrollIntoView left scrolled, keeps real scrollers", () => {
    const { doc, shell, content, root, scroller } = appDoc();
    shell.scrollTop = 38;
    content.scrollTop = 120;
    root.scrollLeft = 4;
    scroller.scrollTop = 900; // the chat's own scroll position is legitimate
    const r = recoverShellLayout(doc as unknown as Document);
    expect(shell.scrollTop).toBe(0);
    expect(content.scrollTop).toBe(0);
    expect(root.scrollLeft).toBe(0);
    expect(scroller.scrollTop).toBe(900);
    expect(r.unscrolled).toHaveLength(3);
  });

  it("scrolls the window back while the 100vh shell clips the document", () => {
    const { doc } = appDoc();
    doc.defaultView.scrollY = 46;
    doc.documentElement.scrollTop = 46;
    const r = recoverShellLayout(doc as unknown as Document);
    expect(r.windowReset).toBe(true);
    expect(doc.defaultView.scrollY).toBe(0);
    expect(doc.documentElement.scrollTop).toBe(0);
  });

  it("leaves document scroll alone when no clipping shell is mounted (login screen, print)", () => {
    const doc = makeDoc();
    doc.defaultView.scrollY = 300;
    expect(shellClipsDocument(doc as unknown as Document)).toBe(false);
    expect(recoverShellLayout(doc as unknown as Document).windowReset).toBe(false);
    expect(doc.defaultView.scrollY).toBe(300);
  });

  it("clears scroll-lock styles left by overlays the shell swap tore down", () => {
    const { doc } = appDoc();
    Object.assign(doc.body.style.props, { position: "fixed", top: "-240px", "padding-right": "15px", overflow: "hidden", background: "transparent" });
    Object.assign(doc.documentElement.style.props, { overflow: "hidden", "--desktop-titlebar-safe-top": "38px" });
    const r = recoverShellLayout(doc as unknown as Document);
    expect(doc.body.style.props).toEqual({ background: "transparent" });
    // Custom properties (desktop title-bar inset, theme tokens) are never touched.
    expect(doc.documentElement.style.props).toEqual({ "--desktop-titlebar-safe-top": "38px" });
    expect(r.clearedStyles).toContain("body:position");
  });

  it("keeps vertical scroll on a shell child that clips only horizontally", () => {
    const { doc, shell, content } = appDoc();
    // main.content: overflow-y auto, overflow-x hidden. The shorthand must
    // not be copied onto both axes.
    content.overflow = "auto";
    content.overflowY = "auto";
    content.overflowX = "hidden";
    content.scrollTop = 480;
    content.scrollLeft = 36;
    shell.scrollTop = 22;
    shell.scrollLeft = 9;

    installShellScrollGuard(doc as unknown as Document);
    (doc as unknown as { dispatchEvent(e: unknown): void }).dispatchEvent({ type: "scroll", target: content });
    expect(content.scrollTop).toBe(480);
    expect(content.scrollLeft).toBe(0);

    shell.scrollTop = 22;
    shell.scrollLeft = 9;
    (doc as unknown as { dispatchEvent(e: unknown): void }).dispatchEvent({ type: "scroll", target: shell });
    expect(shell.scrollTop).toBe(0);
    expect(shell.scrollLeft).toBe(0);
    // The content scroller was not part of this event and stays put.
    expect(content.scrollTop).toBe(480);

    content.scrollLeft = 36;
    shell.scrollTop = 22;
    shell.scrollLeft = 9;
    recoverShellLayout(doc as unknown as Document);
    expect(content.scrollTop).toBe(480);
    expect(content.scrollLeft).toBe(0);
    expect(shell.scrollTop).toBe(0);
    expect(shell.scrollLeft).toBe(0);
  });

  it("keeps the overflow lock while a modal is really open", () => {
    const { doc, app } = appDoc();
    const dlg = makeEl(doc, "div");
    dlg.attrs["aria-modal"] = "true";
    app.append(dlg);
    Object.assign(doc.body.style.props, { overflow: "hidden", "padding-right": "15px" });
    expect(hasOpenModal(doc as unknown as Document)).toBe(true);
    recoverShellLayout(doc as unknown as Document);
    expect(doc.body.style.props).toEqual({ overflow: "hidden" });
  });
});

describe("scrollIntoNearestScroller", () => {
  it("moves only the nearest auto/scroll container, never the clipped shell", () => {
    const { shell, content, scroller, step } = appDoc();
    scroller.scrollHeight = 2000;
    scroller.clientHeight = 600;
    scroller.rect = { top: 100, bottom: 700, height: 600 };
    step.rect = { top: 1100, bottom: 1300, height: 200 };
    expect(scrollIntoNearestScroller(step as unknown as Element, { block: "start" })).toBe(true);
    expect(scroller.scrollTop).toBe(992); // 1100 - 100 - 8
    expect(shell.scrollTop).toBe(0);
    expect(content.scrollTop).toBe(0);
  });

  it("does nothing (no ancestor scroll) when there is no real scroller", () => {
    const { shell, step } = appDoc();
    step.rect = { top: 900, bottom: 1000, height: 100 };
    expect(scrollIntoNearestScroller(step as unknown as Element)).toBe(false);
    expect(shell.scrollTop).toBe(0);
  });
});

describe("scheduleShellLayoutRecovery", () => {
  it("suppresses the slide-in, re-runs recovery after late scrolls, and announces re-measure", () => {
    vi.useFakeTimers();
    const { doc, content } = appDoc();
    const seen: string[] = [];
    doc.defaultView.addEventListener(LAYOUT_RECOVER_EVENT, () => seen.push("recover"));
    doc.defaultView.addEventListener("resize", () => seen.push("resize"));
    scheduleShellLayoutRecovery(doc as unknown as Document);
    expect(doc.documentElement.classList.contains(SHELL_RESUMED_CLASS)).toBe(true);
    vi.advanceTimersByTime(700);
    // A late scrollIntoView after chat history loaded…
    content.scrollTop = 64;
    vi.advanceTimersByTime(1000);
    // …is undone by the next pass.
    expect(content.scrollTop).toBe(0);
    vi.advanceTimersByTime(4000);
    expect(seen.filter((s) => s === "recover")).toHaveLength(5);
    expect(seen.filter((s) => s === "resize")).toHaveLength(5);
    expect(doc.documentElement.classList.contains(SHELL_RESUMED_CLASS)).toBe(false);
  });
});
