/**
 * Pick up a newly deployed control UI without the user doing anything.
 *
 * index.html is served no-cache and every bundle is content-hashed, but an
 * already-open tab (iOS Safari restores tabs from memory, a phone left on the
 * chat for hours) keeps running the JS it loaded until it reloads, so a UI
 * swap on the gateway is invisible to it. Here: when the page comes back to
 * the foreground (and every few minutes while visible), re-fetch index.html
 * and compare its entry bundle with the one this page runs. If it changed,
 * reload on that return to the foreground when it loses nothing (no typed
 * draft, nothing focused); otherwise (or when found by the poll) show a small "New version · Reload" chip.
 */

const ENTRY_RE = /assets\/(main-[\w-]+\.js)/;
const MIN_GAP_MS = 20_000;
const POLL_MS = 5 * 60_000;

let running: string | null = null;
let indexUrl: string | null = null;
let lastCheck = 0;
let inFlight = false;
let chipShown = false;

/** The hashed entry bundle this page was loaded with, e.g. "main-DHDGOu_Z.js". */
export function currentEntryFromDocument(doc: Document = document): { entry: string; index: string } | null {
  for (const s of Array.from(doc.querySelectorAll<HTMLScriptElement>("script[src]"))) {
    const m = ENTRY_RE.exec(s.src);
    if (m) return { entry: m[1], index: new URL("../", s.src).toString() };
  }
  return null;
}

/** Entry bundle named in an index.html body, or null. */
export function entryFromHtml(html: string): string | null {
  return ENTRY_RE.exec(html)?.[1] ?? null;
}

function deepFind(root: Document | ShadowRoot, pred: (el: Element) => boolean): Element | null {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (pred(el)) return el;
    if (el.shadowRoot) {
      const hit = deepFind(el.shadowRoot, pred);
      if (hit) return hit;
    }
  }
  return null;
}

/** True when a reload would throw away something the user typed. */
function userIsTyping(): boolean {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  // An empty, autofocused composer is not a draft; text anywhere is.
  if (a && (a as HTMLElement).isContentEditable && (a.textContent ?? "").trim()) return true;
  if (a && a.tagName === "INPUT" && (a as HTMLInputElement).value) return true;
  return !!deepFind(document, (el) => el.tagName === "TEXTAREA" && !!(el as HTMLTextAreaElement).value.trim());
}

function showChip(): void {
  if (chipShown) return;
  chipShown = true;
  const b = document.createElement("button");
  b.type = "button";
  b.dataset.testid = "ui-update-chip";
  b.textContent = "New version · Reload";
  b.style.cssText =
    "position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 8px);transform:translateX(-50%);z-index:2147483000;" +
    "padding:8px 14px;border-radius:999px;border:1px solid rgba(232,185,49,.6);background:rgba(20,16,8,.92);" +
    "color:#f5d47a;font:600 13px/1.2 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.45);cursor:pointer";
  b.addEventListener("click", () => location.reload());
  document.body.appendChild(b);
}

/** `resume`: the page just came back to the foreground, the only moment a reload can't interrupt reading. */
async function check(force = false, resume = false): Promise<void> {
  if (!running || !indexUrl || inFlight) return;
  if (!force && Date.now() - lastCheck < MIN_GAP_MS) return;
  lastCheck = Date.now();
  inFlight = true;
  try {
    const res = await fetch(indexUrl, { cache: "no-store", credentials: "same-origin", headers: { accept: "text/html" } });
    if (!res.ok) return;
    const latest = entryFromHtml(await res.text());
    if (!latest || latest === running) return;
    if (resume && document.visibilityState === "visible" && !userIsTyping()) location.reload();
    else showChip();
  } catch {
    /* offline / gateway restarting: try again next time */
  } finally {
    inFlight = false;
  }
}

export function installUiUpdateCheck(): void {
  if (typeof window === "undefined" || location.protocol === "file:") return;
  const cur = currentEntryFromDocument();
  if (!cur) return; // dev server (no hashed entry)
  running = cur.entry;
  indexUrl = cur.index;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check(true, true);
  });
  // iOS back/forward cache and tab restore.
  window.addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) void check(true, true);
  });
  window.addEventListener("online", () => void check(true));
  window.addEventListener("focus", () => void check());
  setInterval(() => {
    if (document.visibilityState === "visible") void check();
  }, POLL_MS);
}
