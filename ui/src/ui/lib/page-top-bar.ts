/**
 * Page-owned top bars on phones.
 *
 * The phone shell hides its own top bar on the Chat tab, where the chat page's
 * header (menu / new chat / agent / model) IS the top control bar. Floating
 * layers (toasts, the notifications panel) read `--ib-top-inset`
 * (styles/shell-layers.css), so the page publishes its header's bottom edge
 * here as `--ib-page-bar-h` and they stay below it instead of covering it.
 *
 * Several surfaces may register at once (a group chat inside the chat page):
 * the lowest visible bottom edge wins. Desktop and tablet ignore the value.
 */

const PHONE_QUERY = "(max-width: 600px)";
const VAR = "--ib-page-bar-h";

type Entry = { el: Element; ro: ResizeObserver | null };
const entries = new Map<object, Entry>();

/** Bottom edge (CSS px from the viewport top) of every visible registered bar. */
export function pageBarInset(rects: Array<{ top: number; bottom: number; height: number }>): number {
  let max = 0;
  for (const r of rects) {
    if (r.height < 2 || r.bottom <= 0) continue;
    if (r.top > 160) continue; // not a top bar any more (scrolled / laid out lower)
    max = Math.max(max, Math.round(r.bottom));
  }
  return max;
}

let raf = 0;
function publish(): void {
  if (typeof requestAnimationFrame !== "function") return publishNow();
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    publishNow();
  });
}

function publishNow(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const phone = typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches;
  const rects = phone ? [...entries.values()].map((e) => e.el.getBoundingClientRect()) : [];
  const h = pageBarInset(rects);
  if (h > 0) root.style.setProperty(VAR, `${h}px`);
  else root.style.removeProperty(VAR);
}

/** Track `el` as `owner`'s top bar (call from updated(); cheap when unchanged). */
export function trackPageTopBar(owner: object, el: Element | null | undefined): void {
  const cur = entries.get(owner);
  if (!el) {
    if (cur) untrackPageTopBar(owner);
    return;
  }
  if (cur?.el === el) {
    publish(); // the bar may have moved (a banner above it) without resizing
    return;
  }
  cur?.ro?.disconnect();
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => publish()) : null;
  ro?.observe(el);
  entries.set(owner, { el, ro });
  // A bar can also MOVE without resizing (an error pill appears above it):
  // re-read once a second while anything is tracked (1–3 rect reads).
  if (!ticker && typeof setInterval === "function") ticker = setInterval(publish, 1000);
  publish();
}

let ticker: ReturnType<typeof setInterval> | null = null;

export function untrackPageTopBar(owner: object): void {
  const cur = entries.get(owner);
  if (!cur) return;
  cur.ro?.disconnect();
  entries.delete(owner);
  if (entries.size === 0 && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  publish();
}
