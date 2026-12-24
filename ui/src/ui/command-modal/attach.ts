/**
 * Wires the one <ib-command-modal> to every chat composer.
 *
 * A composer opts in with `data-ib-composer="<surface>"` on its <textarea> /
 * <input>. Listeners sit on `document` in the capture phase and read the real
 * target from `composedPath()`, so composers deep inside shadow roots work
 * without per-view code:
 *
 *   "/" at the start of a token   → commands + every data category
 *   "@" at the start of a token   → data only (mention)
 *   Ctrl/⌘+K inside a composer    → palette mode (own search field)
 *
 * Picking writes the token into the composer through the native value setter
 * and an `input` event, so each view's own draft state (Lit props, stores)
 * updates exactly as if the user had typed it.
 */
import { getGatewayClient } from "../gateway-client";
import type { GatewayBrowserClient } from "../gateway";
import "./command-modal";
import type { IbCommandModal } from "./command-modal";
import { registerBuiltins } from "./providers";
import { CommandRegistry } from "./registry";
import { clearTriggerQuery, detectTrigger, insertAt, itemInsertText, readAnchoredQuery } from "./tokens";
import type { CommandItem, ProviderContext, TriggerChar } from "./types";

export const COMPOSER_ATTR = "data-ib-composer";
type Composer = HTMLTextAreaElement | HTMLInputElement;

let registry: CommandRegistry | null = null;
let modal: IbCommandModal | null = null;
let installed = false;
const clientResolvers: Array<() => GatewayBrowserClient | null | undefined> = [];

interface Session {
  el: Composer;
  mode: "trigger" | "palette";
  char: TriggerChar;
  start: number;
  /** Palette mode: selection to replace on pick. */
  selStart: number;
  selEnd: number;
}
let session: Session | null = null;
/** Esc-dismissed trigger: don't reopen until the token changes. */
let suppressed: { el: Composer; start: number } | null = null;
let applying = false;

export function getCommandRegistry(): CommandRegistry {
  if (!registry) {
    registry = new CommandRegistry();
    registerBuiltins(registry);
  }
  return registry;
}

/** Surfaces with their own gateway client (orb window, side apps) register it here. */
export function registerCommandClient(resolve: () => GatewayBrowserClient | null | undefined): () => void {
  clientResolvers.push(resolve);
  return () => {
    const i = clientResolvers.indexOf(resolve);
    if (i >= 0) clientResolvers.splice(i, 1);
  };
}

function resolveClient(): GatewayBrowserClient | null {
  for (const r of clientResolvers) {
    const c = r();
    if (c) return c;
  }
  return getGatewayClient();
}

function providerContext(): ProviderContext | null {
  const client = resolveClient();
  if (!client) return null;
  return {
    request: <T,>(method: string, params?: unknown) => client.request<T>(method, params ?? {}),
    fetchJson: async <T,>(path: string) => {
      const res = await fetch(path, { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return (await res.json()) as T;
    },
  };
}

function getModal(): IbCommandModal {
  if (!modal || !modal.isConnected) {
    modal = document.createElement("ib-command-modal");
    document.body.appendChild(modal);
  }
  return modal;
}

export function isComposer(node: unknown): node is Composer {
  return (
    (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) &&
    node.hasAttribute(COMPOSER_ATTR) &&
    !node.disabled &&
    !node.readOnly
  );
}

function composerFromEvent(e: Event): Composer | null {
  const t = e.composedPath()[0];
  return isComposer(t) ? t : null;
}

/** Write into a (possibly Lit-controlled) field and notify its handlers. */
export function setComposerValue(el: Composer, value: string, caret: number): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  applying = true;
  try {
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  } finally {
    applying = false;
  }
  el.focus();
  try {
    el.setSelectionRange(caret, caret);
  } catch {
    /* some input types */
  }
  // Lit may re-render the bound value on the next frame; keep the caret.
  requestAnimationFrame(() => {
    if (document.activeElement === el || el.getRootNode() instanceof ShadowRoot) {
      try {
        el.setSelectionRange(caret, caret);
      } catch {
        /* ignore */
      }
    }
  });
}

function applyPick(s: Session, item: CommandItem): void {
  const el = s.el;
  const text = itemInsertText(item);
  let res;
  if (s.mode === "trigger") {
    const caret = el.selectionStart ?? el.value.length;
    res = insertAt(el.value, s.start, Math.max(caret, s.start + 1), text);
  } else {
    res = insertAt(el.value, s.selStart, s.selEnd, text);
  }
  setComposerValue(el, res.value, res.caret);
  el.dispatchEvent(
    new CustomEvent("ib-command-pick", { bubbles: true, composed: true, detail: { item, text, surface: el.getAttribute(COMPOSER_ATTR) } }),
  );
}

function open(s: Session, query: string, level?: string): void {
  session = s;
  const m = getModal();
  m.show({
    anchor: s.el,
    mode: s.mode,
    trigger: s.char,
    query,
    level,
    registry: getCommandRegistry(),
    ctx: providerContext(),
    onPick: (item) => {
      const cur = session;
      if (!cur) return;
      // `/skill` used to open the skills browser — now it drills into Skills.
      if (item.kind === "command" && /^\/skills?\s*$/.test(item.insert ?? "")) {
        queueMicrotask(() => reopenAt(cur, "skills"));
        return;
      }
      applyPick(cur, item);
    },
    onClose: (reason) => {
      if (reason === "escape" && session?.mode === "trigger") suppressed = { el: session.el, start: session.start };
      if (session?.mode === "palette" && reason !== "pick") session.el.focus();
      session = null;
    },
    onResetQuery: () => {
      const cur = session;
      if (!cur || cur.mode !== "trigger") return;
      const caret = cur.el.selectionStart ?? cur.el.value.length;
      const res = clearTriggerQuery(cur.el.value, cur, caret);
      setComposerValue(cur.el, res.value, res.caret);
    },
  });
}

function reopenAt(s: Session, level: string): void {
  if (s.mode === "trigger") {
    // Keep the bare trigger char in the composer, drilled into `level`.
    const caret = s.el.selectionStart ?? s.el.value.length;
    const res = clearTriggerQuery(s.el.value, s, caret);
    setComposerValue(s.el, res.value, res.caret);
  }
  open(s, "", level);
}

/** Programmatic open (toolbar buttons, tests). */
export function openCommandModal(el: Composer, opts: { trigger?: TriggerChar; level?: string } = {}): void {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  open({ el, mode: "palette", char: opts.trigger ?? "/", start, selStart: start, selEnd: end }, "", opts.level);
}

export function closeCommandModal(): void {
  modal?.close("api");
}

function onInput(e: Event): void {
  if (applying) return;
  const el = composerFromEvent(e);
  if (!el) return;
  const caret = el.selectionStart ?? el.value.length;
  const m = modal;
  if (session && session.el === el && session.mode === "trigger" && m?.isOpen) {
    const q = readAnchoredQuery(el.value, session, caret);
    if (q === null) {
      m.close("api");
      return;
    }
    // At the root a space ends a command-style token unless it still matches.
    if (m.level === "root" && /\s$/.test(q) && q.trim().length === 0) {
      m.close("api");
      return;
    }
    m.setQuery(q);
    return;
  }
  const trig = detectTrigger(el.value, caret);
  if (!trig) {
    suppressed = null;
    return;
  }
  if (suppressed && suppressed.el === el && suppressed.start === trig.start) return;
  suppressed = null;
  open({ el, mode: "trigger", char: trig.char, start: trig.start, selStart: caret, selEnd: caret }, trig.query);
}

function onKeyDown(e: KeyboardEvent): void {
  const el = composerFromEvent(e);
  if (!el) return;
  const m = modal;
  // Ctrl/⌘+K inside a chat composer: palette (wins over the sidebar's ⌘K).
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "k" || e.key === "K")) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (m?.isOpen && session?.el === el) {
      m.close("api");
      return;
    }
    openCommandModal(el);
    return;
  }
  if (!m?.isOpen || !session || session.el !== el || session.mode !== "trigger") return;
  if (m.handleKey(e)) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}

function onSelectionMove(e: Event): void {
  // Clicking / arrowing the caret out of the trigger token closes the menu.
  const el = composerFromEvent(e);
  if (!el || !session || session.el !== el || session.mode !== "trigger" || !modal?.isOpen) return;
  const caret = el.selectionStart ?? 0;
  if (caret <= session.start) modal.close("api");
}

function onViewportChange(): void {
  modal?.reposition();
}

export function installCommandModal(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("input", onInput, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("mouseup", onSelectionMove, true);
  window.addEventListener("resize", onViewportChange);
  window.visualViewport?.addEventListener("resize", onViewportChange);
}

/** Test hook. */
export function __resetCommandModalForTests(): void {
  session = null;
  suppressed = null;
  registry = null;
}
