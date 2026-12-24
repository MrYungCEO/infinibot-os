/**
 * Shell layout recovery after a gateway restart.
 *
 * Setup steps (brain, voice, plugins, any config.patch) restart the gateway.
 * While the socket is down the control UI swaps the whole app shell for the
 * "Reconnecting…" screen and mounts it again on the next hello. Three things
 * used to leave that fresh shell offset until a manual refresh, most visibly
 * in the desktop app (title-bar inset + 0.7/0.8 zoom):
 *
 *  1. The remounted shell replays its `dashboard-enter` slide-in
 *     (translateY(12px)). Code that measures geometry on mount (the setup
 *     screen's top offset, guides, panels) measured the shell mid-slide and
 *     cached a shifted value; a ResizeObserver never fires for a transform.
 *  2. `scrollIntoView` on the remounted setup step scrolls EVERY ancestor,
 *     including the overflow:hidden shell frame. Nothing scrolls that back.
 *  3. Overlays torn down by the shell swap never ran their close path, so
 *     their body/html locks (position:fixed + top, padding-right, overflow)
 *     stayed on the document.
 *
 * `recoverShellLayout` undoes all of that; `scheduleShellLayoutRecovery`
 * runs it a few times after a reconnect (late history loads re-run scroll
 * code); `installShellScrollGuard` keeps the frame from ever staying scrolled.
 * The pure parts take a document so they're testable without a browser.
 */

/** Fired on window after a recovery pass; geometry-caching code re-measures. */
export const LAYOUT_RECOVER_EVENT = "ib:layout-recover";

/** Class put on html while a reconnect remount must not replay the slide-in. */
export const SHELL_RESUMED_CLASS = "shell-resumed";

/** The fixed app frame. An axis that is hidden/clip stays pinned; an axis
 *  that is auto/scroll is a real scroller and keeps its offset. */
const FRAME_SELECTORS = ["infinibot-app", ".shell", ".shell > *"] as const;

/** Inline body/html properties a scroll-lock or drag leaves behind. */
const STALE_LOCK_PROPS = [
  "position",
  "top",
  "left",
  "right",
  "padding-right",
  "margin-right",
  "transform",
  "zoom",
  "height",
  "width",
  "cursor",
  "user-select",
  "-webkit-user-select",
] as const;

export type RecoveryReport = {
  /** Elements whose stuck scroll offset was reset (tag.class@top,left). */
  unscrolled: string[];
  /** body/html inline properties removed. */
  clearedStyles: string[];
  /** True when the window/document itself had to be scrolled back. */
  windowReset: boolean;
};

function describe(el: Element): string {
  const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
  return `${el.tagName.toLowerCase()}${cls}`;
}

function axisOf(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase();
}

/** hidden/clip: this axis is not a scroller and must stay at 0. */
function axisClips(value: string): boolean {
  return value === "hidden" || value === "clip";
}

/** auto/scroll: a real scroller. Never clear this axis. */
function axisScrolls(value: string): boolean {
  return value === "auto" || value === "scroll";
}

/** Used overflow per axis. Longhands win; the shorthand fills a missing one. */
function overflowAxes(win: Window, el: Element): { x: string; y: string } {
  try {
    const cs = win.getComputedStyle(el);
    const shorthand = axisOf(cs.overflow);
    return {
      x: axisOf(cs.overflowX) || shorthand,
      y: axisOf(cs.overflowY) || shorthand,
    };
  } catch {
    return { x: "", y: "" };
  }
}

/** True when either axis clips. A scrolling axis does not make the other one safe. */
function clipsOverflow(win: Window, el: Element): boolean {
  const axes = overflowAxes(win, el);
  return axisClips(axes.x) || axisClips(axes.y);
}

/**
 * Pin only clipped axes. `overflow-y: auto` + `overflow-x: hidden` (main.content)
 * keeps scrollTop and still loses scrollLeft. Returns true when an axis moved.
 */
function pinClippedAxes(win: Window, el: Element): boolean {
  const h = el as HTMLElement;
  const axes = overflowAxes(win, el);
  let changed = false;
  if (h.scrollTop && axisClips(axes.y) && !axisScrolls(axes.y)) {
    h.scrollTop = 0;
    changed = true;
  }
  if (h.scrollLeft && axisClips(axes.x) && !axisScrolls(axes.x)) {
    h.scrollLeft = 0;
    changed = true;
  }
  return changed;
}

/** The app shell is mounted and clips its content, so the document itself
 *  must never scroll (narrow/print layouts that let it flow are left alone). */
export function shellClipsDocument(doc: Document): boolean {
  const win = doc.defaultView;
  const shell = doc.querySelector("infinibot-app > .shell, .shell");
  return Boolean(win && shell && clipsOverflow(win, shell));
}

/** A modal/dialog is really open, so a body scroll-lock is legitimate. */
export function hasOpenModal(doc: Document): boolean {
  try {
    return Boolean(doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])'));
  } catch {
    return false;
  }
}

/** The app frame elements in document order (html, body, app, shell, its regions). */
export function frameElements(doc: Document): Element[] {
  const out: Element[] = [];
  const add = (el: Element | null | undefined) => {
    if (el && !out.includes(el)) out.push(el);
  };
  add(doc.documentElement);
  add(doc.body);
  for (const sel of FRAME_SELECTORS) {
    try {
      doc.querySelectorAll(sel).forEach(add);
    } catch {
      /* selector unsupported */
    }
  }
  return out;
}

function* walk(root: ParentNode, cap: number): Generator<Element> {
  let n = 0;
  const stack: ParentNode[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    for (const el of Array.from(node.children ?? [])) {
      if (++n > cap) return;
      yield el;
      if ((el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot) stack.push((el as Element).shadowRoot!);
      stack.push(el);
    }
  }
}

/**
 * Put the shell back where it belongs. Safe to call any time. Each axis is
 * judged on its own: auto/scroll keeps its offset, hidden/clip is pinned to 0.
 * The window still resets when the shell clips the document.
 */
export function recoverShellLayout(doc: Document = document): RecoveryReport {
  const win = (doc.defaultView ?? (typeof window !== "undefined" ? window : null)) as Window | null;
  const report: RecoveryReport = { unscrolled: [], clearedStyles: [], windowReset: false };
  if (!win) return report;

  // 1) The window/document never scrolls while the 100vh shell clips.
  const se = doc.scrollingElement as HTMLElement | null;
  const clipped = shellClipsDocument(doc);
  if (clipped && ((se && (se.scrollTop || se.scrollLeft)) || win.scrollX || win.scrollY)) {
    report.windowReset = true;
    try {
      win.scrollTo(0, 0);
    } catch {
      /* jsdom */
    }
    if (se) {
      se.scrollTop = 0;
      se.scrollLeft = 0;
    }
  }

  // 2) Stale body/html locks from overlays the shell swap tore down.
  const modalOpen = hasOpenModal(doc);
  for (const el of [doc.documentElement, doc.body] as HTMLElement[]) {
    if (!el?.style) continue;
    const props: string[] = [...STALE_LOCK_PROPS];
    if (!modalOpen) props.push("overflow", "overflow-x", "overflow-y");
    for (const p of props) {
      if (el.style.getPropertyValue(p)) {
        el.style.removeProperty(p);
        report.clearedStyles.push(`${el.tagName.toLowerCase()}:${p}`);
      }
    }
  }

  // 3) Clipped axes scrolled by scrollIntoView. html/body still go to 0,0
  //    while the shell clips the document (that is the window, not a page
  //    scroller). Every other element is pinned per axis: hidden/clip → 0,
  //    auto/scroll stays. A horizontal clip must not wipe a vertical scroller.
  const note = (el: Element, top: number, left: number) => {
    report.unscrolled.push(`${describe(el)}@${Math.round(top)},${Math.round(left)}`);
  };
  const resetAll = (el: Element) => {
    const h = el as HTMLElement;
    if (!h.scrollTop && !h.scrollLeft) return;
    note(el, h.scrollTop, h.scrollLeft);
    h.scrollTop = 0;
    h.scrollLeft = 0;
  };
  const resetClipped = (el: Element) => {
    const h = el as HTMLElement;
    const top = h.scrollTop;
    const left = h.scrollLeft;
    if (pinClippedAxes(win, el)) note(el, top, left);
  };
  const frame = frameElements(doc);
  for (const el of frame) {
    if (el === doc.documentElement || el === doc.body) {
      if (clipped) resetAll(el);
      continue;
    }
    resetClipped(el);
  }
  const appRoot = doc.querySelector("infinibot-app");
  if (appRoot) {
    for (const el of walk(appRoot, 25_000)) {
      if (frame.includes(el)) continue;
      const h = el as HTMLElement;
      if ((h.scrollTop || h.scrollLeft) && !h.hasAttribute?.("data-scroll-clipped-ok")) resetClipped(el);
    }
  }
  return report;
}

/** Scroll `el` into view inside its nearest real scroller only (never the shell frame). */
export function scrollIntoNearestScroller(
  el: Element | null | undefined,
  opts: { block?: "start" | "center" | "nearest"; behavior?: ScrollBehavior } = {},
): boolean {
  if (!el) return false;
  const win = el.ownerDocument?.defaultView;
  if (!win) return false;
  let node: Element | null = el;
  while (node) {
    const parent: Element | null =
      node.parentElement ?? (((node.getRootNode?.() as ShadowRoot | undefined)?.host as Element | undefined) ?? null);
    if (!parent || parent === el.ownerDocument.documentElement || parent === el.ownerDocument.body) return false;
    const cs = win.getComputedStyle(parent);
    if (/(auto|scroll)/.test(cs.overflowY) && parent.scrollHeight > parent.clientHeight + 1) {
      const pr = parent.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const ratio = pr.height > 0 ? parent.clientHeight / pr.height : 1;
      const block = opts.block ?? "start";
      let delta = 0;
      if (block === "start") delta = r.top - pr.top - 8;
      else if (block === "center") delta = r.top + r.height / 2 - (pr.top + pr.height / 2);
      else if (r.top < pr.top) delta = r.top - pr.top - 8;
      else if (r.bottom > pr.bottom) delta = r.bottom - pr.bottom + 8;
      const top = parent.scrollTop + delta * ratio;
      if (typeof (parent as HTMLElement).scrollTo === "function") {
        (parent as HTMLElement).scrollTo({ top, behavior: opts.behavior ?? "auto" });
      } else {
        parent.scrollTop = top;
      }
      return true;
    }
    node = parent;
  }
  return false;
}

/** Delays (ms after hello) at which recovery re-runs: first paint, after the
 *  remount, after chat history + setup scroll code, after slow late loads. */
export const RECOVERY_DELAYS_MS = [0, 120, 600, 1500, 3500] as const;

let recoveryTimers: ReturnType<typeof setTimeout>[] = [];

/**
 * After a reconnect: skip the shell's slide-in for this remount, then run the
 * recovery pass a few times and tell geometry-caching code to re-measure.
 */
export function scheduleShellLayoutRecovery(doc: Document = document): void {
  const win = doc.defaultView;
  if (!win) return;
  for (const t of recoveryTimers) clearTimeout(t);
  recoveryTimers = [];
  doc.documentElement.classList.add(SHELL_RESUMED_CLASS);
  for (const ms of RECOVERY_DELAYS_MS) {
    recoveryTimers.push(
      setTimeout(() => {
        const report = recoverShellLayout(doc);
        if (report.unscrolled.length || report.clearedStyles.length || report.windowReset) {
          console.info("[layout] recovered shell after reconnect", report);
        }
        try {
          win.dispatchEvent(new CustomEvent(LAYOUT_RECOVER_EVENT, { detail: report }));
          // Code that sizes itself on window resize (canvases, charts, panels).
          win.dispatchEvent(new Event("resize"));
        } catch {
          /* no window events (tests) */
        }
      }, ms),
    );
  }
  // Later page switches (a fresh shell from login etc.) animate normally again.
  recoveryTimers.push(setTimeout(() => doc.documentElement.classList.remove(SHELL_RESUMED_CLASS), 5000));
}

let guardInstalled = false;

/**
 * The shell frame is overflow:hidden and must never sit scrolled. Scroll
 * events don't bubble, so listen in the capture phase and pin each clipped
 * axis. A frame child that scrolls on one axis (main.content: overflow-y
 * auto, overflow-x hidden) keeps that axis.
 */
export function installShellScrollGuard(doc: Document = document): void {
  if (guardInstalled || !doc.defaultView) return;
  guardInstalled = true;
  const win = doc.defaultView;
  let queued = false;
  doc.addEventListener(
    "scroll",
    (e) => {
      const t = e.target;
      const el = t === doc ? doc.scrollingElement : (t as Element | null);
      if (!el || queued) return;
      const isDoc = el === doc.documentElement || el === doc.body || el === doc.scrollingElement;
      if (isDoc && !shellClipsDocument(doc)) return;
      const isFrame =
        isDoc ||
        (typeof (el as Element).matches === "function" && FRAME_SELECTORS.some((s) => (el as Element).matches(s)) && clipsOverflow(win, el));
      if (!isFrame) return;
      queued = true;
      win.requestAnimationFrame(() => {
        queued = false;
        const h = el as HTMLElement;
        // The document scroll is the window. Pin it only while the shell
        // clips the page. Frame elements are pinned per axis so a vertical
        // scroller is not snapped back by a horizontal clip.
        if (isDoc) {
          if (shellClipsDocument(doc) && (h.scrollTop || h.scrollLeft)) {
            h.scrollTop = 0;
            h.scrollLeft = 0;
          }
        } else {
          pinClippedAxes(win, el);
        }
        if ((win.scrollX || win.scrollY) && shellClipsDocument(doc)) win.scrollTo(0, 0);
      });
    },
    { capture: true, passive: true },
  );
}

/** Test hook. */
export function _resetLayoutRecoveryForTests(): void {
  for (const t of recoveryTimers) clearTimeout(t);
  recoveryTimers = [];
  guardInstalled = false;
}
