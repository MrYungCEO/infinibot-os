/**
 * Action executor on the DesktopAdapter + perception backends.
 *
 *   ring → ~150 ms → act → verify (tree delta, not a screenshot) → ring off
 *
 * Every act first emits `desktopOrb.action` with the element's bounds, so the
 * gold ring (Electron orb / Linux orb-shell) circles what is about to be
 * touched. Element-level actions (AT-SPI Action / EditableText, CDP click /
 * insertText, UIA Invoke / Value) are preferred: they don't move the user's
 * pointer and don't depend on focus. A pointer click at the element centre is
 * the fallback.
 *
 * Safety gates (safety.ts): guarded windows, secret fields / text, side
 * effects before the final transcript, destructive / external acts without an
 * explicit yes.
 */

import net from "node:net";

import type { DesktopAdapter, Rect, WindowRef } from "../control/adapter.js";
import { findApp, launchSpec, toUrl, windowOfApp } from "./apps.js";
import { CdpBackend, rectCenter } from "./cdp.js";
import type { Perception } from "./perception.js";
import {
  actionRisk,
  needsExplicitConfirm,
  secretFieldReason,
  secretTextReason,
  sensitiveWindowReason,
  type GuardConfig,
} from "./safety.js";
import type { TurnTrace } from "./trace.js";
import type { OpAction, OpElement, OpSnapshot, PerceptionBackend } from "./types.js";

export type HighlightFn = (ev: {
  phase: "start" | "end";
  id: string;
  label: string;
  target?: Rect;
  point?: boolean;
  holdMs?: number;
  runId: string;
}) => void;

/** Default highlighter: the gateway's orb feed (+ an explicit orb-shell socket for nested test sessions). */
export function defaultHighlighter(env: NodeJS.ProcessEnv = process.env): HighlightFn {
  const sock = env.INFINIBOT_OPERATOR_ORB_SOCK;
  let emit: ((ev: Record<string, unknown>) => boolean) | null = null;
  void import("../orb/orb-actions.js")
    .then((m) => {
      emit = (ev) => m.emitOrbAction(ev as unknown as Parameters<typeof m.emitOrbAction>[0]);
    })
    .catch(() => undefined);
  return (ev) => {
    const payload = {
      phase: ev.phase,
      toolCallId: ev.id,
      runId: ev.runId,
      tool: "desktop_operator",
      label: ev.label,
      ...(ev.target ? { target: ev.target } : {}),
      ...(ev.point ? { point: true } : {}),
      ...(ev.holdMs ? { holdMs: ev.holdMs } : {}),
      ts: Date.now(),
    };
    try {
      emit?.(payload);
    } catch {
      /* best effort */
    }
    if (sock) {
      const c = net.createConnection(sock, () => {
        c.write(
          `${JSON.stringify({ op: "act", phase: ev.phase, id: ev.id, label: ev.label, ...(ev.target ? { target: ev.target } : {}), ...(ev.point ? { point: true } : {}), ...(ev.holdMs ? { holdMs: ev.holdMs } : {}) })}\n`,
        );
      });
      c.on("data", () => c.end());
      c.on("error", () => undefined);
      c.setTimeout(1500, () => c.destroy());
    }
  };
}

export type ExecOutcome =
  | { status: "ok"; changed: boolean; via?: string; screenChanged?: boolean }
  | { status: "missing"; id: string }
  | { status: "blocked"; reason: string }
  | { status: "needs_final"; action: OpAction }
  | { status: "needs_confirm"; action: OpAction; question: string }
  | { status: "error"; error: string }
  | { status: "done"; say?: string }
  | { status: "fail"; say: string };

export interface ExecContext {
  adapter: DesktopAdapter;
  perception: Perception;
  trace: TurnTrace;
  guard: GuardConfig;
  signal: AbortSignal;
  runId: string;
  highlight: HighlightFn;
  highlightMs: number;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** The final transcript is in (side effects allowed). */
  isFinal: () => boolean;
  /** Actions the user explicitly said yes to (by key). */
  confirmed: Set<string>;
  // mutable per-turn state
  window: WindowRef | null;
  snap: OpSnapshot | null;
  backend: PerceptionBackend | null;
  /** Every element seen this turn (latest wins). */
  seen: Map<string, OpElement>;
}

export function actionKey(a: OpAction): string {
  return JSON.stringify(a);
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true },
    );
  });

function check(ctx: ExecContext): void {
  if (ctx.signal.aborted)
    throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new Error("stopped");
}

/** Focused window (skipping our own orb / overlays). */
export async function activeWindow(adapter: DesktopAdapter): Promise<WindowRef | null> {
  const ws = (await adapter.listWindows()).filter(
    (w) => !/infinibot-orb|orb-shell|infinibot-overlay/i.test(`${w.app} ${w.title}`),
  );
  return ws.find((w) => w.focused) ?? ws[0] ?? null;
}

/** Perceive the current window (guarded). */
export async function perceive(
  ctx: ExecContext,
  w?: WindowRef | null,
  fresh = false,
): Promise<OpSnapshot | { blocked: string }> {
  check(ctx);
  const win = w ?? ctx.window ?? (await activeWindow(ctx.adapter));
  if (!win) {
    ctx.snap = null;
    return { source: "atspi", window: null, elements: [], rev: 0, truncated: false, ms: 0 };
  }
  const pre = sensitiveWindowReason(win, ctx.guard);
  if (pre) {
    ctx.trace.add({ kind: "blocked", note: pre });
    return { blocked: pre };
  }
  // Fresh rect (window may have moved / just mapped).
  const rect = await ctx.adapter.windowRect(win).catch(() => undefined);
  const live = rect ? { ...win, rect } : win;
  const t0 = Date.now();
  const { snap, backend } = await ctx.perception.snapshot(live, { fresh });
  const post = sensitiveWindowReason(
    { app: live.app, title: snap.window?.title ?? live.title },
    ctx.guard,
    snap.url,
  );
  if (post) {
    ctx.trace.add({ kind: "blocked", note: post });
    return { blocked: post };
  }
  ctx.window = live;
  ctx.snap = snap;
  ctx.backend = backend;
  for (const e of snap.elements) ctx.seen.set(e.id, e);
  ctx.trace.add({
    kind: "perceive",
    source: snap.source,
    ms: Date.now() - t0,
    note: `${snap.elements.length} elements${snap.cached ? " (cached)" : ""}${snap.url ? ` ${snap.url}` : ""}`,
  });
  return snap;
}

function labelFor(a: OpAction, el?: OpElement): string {
  const n = el?.name ? `"${el.name.slice(0, 28)}"` : "";
  switch (a.do) {
    case "click":
      return `Clicking ${n || "it"}…`;
    case "type":
      return `Typing "${a.text.slice(0, 24)}"…`;
    case "key":
      return `Pressing ${a.keys}…`;
    case "scroll":
      return "Scrolling…";
    case "menu":
      return `Opening ${a.path.join(" › ")}…`;
    case "open_url":
      return `Opening ${a.url.replace(/^https?:\/\//, "").slice(0, 30)}…`;
    case "launch":
      return `Opening ${a.app}…`;
    case "focus":
      return `Switching to ${a.app ?? a.title ?? "the window"}…`;
    default:
      return "Working…";
  }
}

async function ring(ctx: ExecContext, id: string, a: OpAction, el?: OpElement): Promise<void> {
  ctx.highlight({
    phase: "start",
    id,
    label: labelFor(a, el),
    runId: ctx.runId,
    ...(el ? { target: el.rect } : {}),
  });
  if (el) {
    ctx.trace.add({
      kind: "highlight",
      action: a,
      target: { id: el.id, role: el.role, name: el.name, rect: el.rect },
    });
    await sleep(ctx.highlightMs, ctx.signal);
  }
}

function ringOff(ctx: ExecContext, id: string, el?: OpElement): void {
  ctx.highlight({
    phase: "end",
    id,
    label: "",
    runId: ctx.runId,
    ...(el ? { target: el.rect, holdMs: 350 } : {}),
  });
}

/** "e12" when the screen's ids are "d12": the model copied the prompt's id style. Unique numeric match only. */
export function tolerantId(els: OpElement[], id: string): OpElement | undefined {
  const m = /^[a-z]?(\d+)$/i.exec(id.trim());
  if (!m) return undefined;
  const hits = els.filter((e) => e.id.replace(/^[a-z]+/i, "") === m[1]);
  return hits.length === 1 ? hits[0] : undefined;
}

async function resolveEl(ctx: ExecContext, id: string): Promise<OpElement | undefined> {
  const inSnap =
    ctx.snap?.elements.find((e) => e.id === id) ??
    (ctx.snap ? tolerantId(ctx.snap.elements, id) : undefined);
  if (inSnap) return inSnap;
  // The tree may have changed since the plan: re-read (cached when unchanged).
  const s = await perceive(ctx);
  if ("blocked" in s) return undefined;
  return (
    s.elements.find((e) => e.id === id) ??
    (ctx.snap?.source === "atspi" || ctx.snap?.source === "uia" ? ctx.seen.get(id) : undefined)
  );
}

/** Did the act bring up a different screen (new page / dialog / window), not just a state change? */
export function screenShift(before: OpSnapshot | null, after: OpSnapshot | null): boolean {
  if (!before || !after) return true;
  if ((before.url ?? "") !== (after.url ?? "")) return true;
  if (before.window?.id !== after.window?.id) return true;
  const prev = new Set(before.elements.map((e) => e.id));
  if (!after.elements.length) return prev.size > 0;
  const kept = after.elements.filter((e) => prev.has(e.id)).length;
  return kept / after.elements.length < 0.7;
}

/** After an act that changed the tree: re-read it and tell whether it is a new screen. */
async function settle(ctx: ExecContext, changed: boolean): Promise<boolean> {
  const before = ctx.snap;
  // A dialog / new window took focus (save dialog, popup): follow it.
  const top = await activeWindow(ctx.adapter).catch(() => null);
  if (top && ctx.window && top.id !== ctx.window.id && top.pid === ctx.window.pid) {
    ctx.window = top;
    await perceive(ctx, top, true).catch(() => null);
    return true;
  }
  if (!changed) return false;
  const s = await perceive(ctx, ctx.window, false).catch(() => null);
  if (!s || "blocked" in s) return true;
  return screenShift(before, s);
}

/** CDP only: wait out a navigation the act just started (form submit, link-like rows). */
async function afterNav(ctx: ExecContext, quietMs = 250): Promise<boolean> {
  if (!(ctx.backend instanceof CdpBackend) || !ctx.window || !ctx.snap?.url) return false;
  const t0 = Date.now();
  const nav = await ctx.backend.afterSubmit(ctx.window, ctx.snap.url, quietMs).catch(() => false);
  if (nav) ctx.trace.add({ kind: "verify", ok: true, ms: Date.now() - t0, note: "navigated" });
  return nav;
}

async function verify(ctx: ExecContext, sinceRev: number, ms = 450): Promise<boolean> {
  if (!ctx.backend || !ctx.window) return false;
  const t0 = Date.now();
  const r = await ctx.backend
    .waitChange(ctx.window, sinceRev, ms)
    .catch(() => ({ changed: false, rev: sinceRev }));
  ctx.trace.add({
    kind: "verify",
    ok: r.changed,
    ms: Date.now() - t0,
    note: r.changed ? "tree changed" : "no tree change",
  });
  return r.changed;
}

async function pointerClick(
  ctx: ExecContext,
  el: OpElement,
  a: Extract<OpAction, { do: "click" }>,
) {
  const c = rectCenter(el.rect);
  await ctx.adapter.clickAt(c.x, c.y, {
    ...(a.button ? { button: a.button } : {}),
    ...(a.double ? { double: true } : {}),
  });
}

async function findWindow(
  ctx: ExecContext,
  pred: (w: WindowRef) => boolean,
): Promise<WindowRef | undefined> {
  return (await ctx.adapter.listWindows()).find(pred);
}

/** Make sure a browser window is up; returns it. */
async function ensureBrowser(ctx: ExecContext, url?: string): Promise<WindowRef | undefined> {
  const chrome = findApp("chrome")!;
  const existing = await findWindow(ctx, (w) => chrome.match.test(w.app));
  if (existing) return existing;
  const spec = launchSpec(chrome, ctx.platform, url ? [url] : [], ctx.env);
  const r = await ctx.adapter.launch(spec, { position: "keep", timeoutMs: 10_000 });
  return r.window;
}

/** Execute one action. Never throws for expected failures: returns an outcome. */
export async function execute(ctx: ExecContext, a: OpAction): Promise<ExecOutcome> {
  check(ctx);
  const t0 = Date.now();
  const id = `${ctx.runId}:${ctx.trace.entries.length}`;
  try {
    switch (a.do) {
      case "done":
        return { status: "done", ...(a.say ? { say: a.say } : {}) };
      case "fail":
        return { status: "fail", say: a.say };
      case "confirm":
        return { status: "needs_confirm", action: a, question: a.question };
      case "wait":
        await sleep(a.ms, ctx.signal);
        return { status: "ok", changed: false };

      case "launch": {
        const app = findApp(a.app);
        if (!app) return { status: "error", error: `I don't know the app "${a.app}"` };
        const ws = await ctx.adapter.listWindows();
        const have = windowOfApp(ws, app);
        await ring(ctx, id, a);
        if (have) {
          await ctx.adapter.focus(have);
          ctx.window = have;
        } else {
          const r = await ctx.adapter.launch(launchSpec(app, ctx.platform, [], ctx.env), {
            position: "keep",
            timeoutMs: 10_000,
          });
          if (!r.window) return { status: "error", error: r.note ?? `${app.label} did not open` };
          ctx.window = r.window;
        }
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true });
        ringOff(ctx, id);
        if (!have && ctx.window) await ctx.perception.waitStructured(ctx.window, 2_000);
        await perceive(ctx, ctx.window);
        return { status: "ok", changed: true, screenChanged: true };
      }

      case "focus": {
        const app = a.app ? findApp(a.app) : undefined;
        const w = await findWindow(ctx, (x) =>
          app
            ? app.match.test(x.app)
            : !!a.title && x.title.toLowerCase().includes(a.title.toLowerCase()),
        );
        if (!w) return { status: "error", error: `no window for ${a.app ?? a.title}` };
        await ctx.adapter.focus(w);
        ctx.window = w;
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true });
        await perceive(ctx, w);
        return { status: "ok", changed: true, screenChanged: true };
      }

      case "open_url": {
        const url = toUrl(a.url, ctx.env) ?? a.url;
        await ring(ctx, id, a);
        let w =
          ctx.window && /chrom|brave|edge/i.test(ctx.window.app)
            ? ctx.window
            : await findWindow(ctx, (x) => /chrom|brave|edge/i.test(x.app));
        if (w && ctx.perception.cdp instanceof CdpBackend && (await ctx.perception.cdp.covers(w))) {
          await ctx.perception.cdp.navigate(w, url);
        } else {
          w = await ensureBrowser(ctx, url);
          if (!w) return { status: "error", error: "the browser did not open" };
          if (ctx.perception.cdp instanceof CdpBackend) {
            // Fresh browser: wait for its page to be reachable.
            const deadline = Date.now() + 6_000;
            while (Date.now() < deadline && !(await ctx.perception.cdp.covers(w)))
              await sleep(80, ctx.signal);
          }
        }
        await ctx.adapter.focus(w).catch(() => undefined);
        ctx.window = w;
        ctx.perception.forget(w);
        ctx.trace.add({ kind: "act", action: { ...a, url }, ms: Date.now() - t0, ok: true });
        ringOff(ctx, id);
        await perceive(ctx, w, true);
        return { status: "ok", changed: true, screenChanged: true };
      }

      case "window": {
        const w = ctx.window ?? (await activeWindow(ctx.adapter));
        if (!w) return { status: "error", error: "no window" };
        if (a.op === "close" && !ctx.isFinal()) return { status: "needs_final", action: a };
        await ctx.adapter[a.op](w);
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true });
        return { status: "ok", changed: true, screenChanged: true };
      }

      case "key": {
        const risk = actionRisk(a);
        if (risk !== "normal" && risk !== "prep" && !ctx.isFinal())
          return { status: "needs_final", action: a };
        if (risk === "destructive" && !ctx.confirmed.has(actionKey(a)))
          return {
            status: "needs_confirm",
            action: a,
            question: `Press ${a.keys}? That can close or delete something.`,
          };
        const since = ctx.snap?.rev ?? 0;
        ctx.highlight({ phase: "start", id, label: labelFor(a), runId: ctx.runId });
        let via = "os";
        if (
          ctx.backend instanceof CdpBackend &&
          ctx.window &&
          (await ctx.backend.key(ctx.window, a.keys))
        )
          via = "cdp";
        else await ctx.adapter.key(a.keys, ctx.window ? { window: ctx.window } : {});
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true, note: via });
        ringOff(ctx, id);
        const navigated = /\b(enter|return)\b/i.test(a.keys) ? await afterNav(ctx) : false;
        const changed = navigated || (await verify(ctx, since));
        const shifted = navigated || (await settle(ctx, changed));
        return { status: "ok", changed, via, screenChanged: shifted };
      }

      case "type": {
        const secret = secretTextReason(a.text);
        if (secret) return { status: "blocked", reason: `I won't type that: ${secret}.` };
        const el = a.id
          ? await resolveEl(ctx, a.id)
          : ctx.snap?.elements.find((e) => e.st?.includes("f") && e.st.includes("e"));
        if (a.id && !el) return { status: "missing", id: a.id };
        const field = secretFieldReason(el);
        if (field) return { status: "blocked", reason: `I won't type there: ${field}.` };
        const risk = actionRisk(a, el);
        if (risk === "side_effect" && !ctx.isFinal()) return { status: "needs_final", action: a };
        const since = ctx.snap?.rev ?? 0;
        await ring(ctx, id, a, el);
        let via = "os";
        if (el && ctx.backend && ctx.window) {
          const editableEntry =
            /entry|textbox|searchbox|search|combo|edit/.test(el.role) &&
            !/^text$|document/.test(el.role);
          const mode = a.replace === false || !editableEntry ? "insert_text" : "set_text";
          try {
            via = (await ctx.backend.act(ctx.window, el, mode, a.text)).via;
          } catch {
            await pointerClick(ctx, el, { do: "click", id: el.id });
            await ctx.adapter.typeText(a.text, { window: ctx.window });
          }
        } else {
          await ctx.adapter.typeText(a.text, ctx.window ? { window: ctx.window } : {});
        }
        if (a.enter) {
          if (ctx.backend instanceof CdpBackend && ctx.window)
            await ctx.backend.key(ctx.window, "enter");
          else await ctx.adapter.key("enter", ctx.window ? { window: ctx.window } : {});
        }
        ctx.trace.add({
          kind: "act",
          action: a,
          ms: Date.now() - t0,
          ok: true,
          note: via,
          ...(el ? { target: { id: el.id, role: el.role, name: el.name, rect: el.rect } } : {}),
        });
        ringOff(ctx, id, el);
        const navigated = a.enter ? await afterNav(ctx) : false;
        const changed = navigated || (await verify(ctx, since));
        return { status: "ok", changed, via, ...(a.enter ? { screenChanged: true } : {}) };
      }

      case "click": {
        const el = await resolveEl(ctx, a.id);
        if (!el) return { status: "missing", id: a.id };
        if (el.st?.includes("d")) return { status: "error", error: `"${el.name}" is disabled` };
        const risk = actionRisk(a, el);
        if ((risk === "side_effect" || risk === "destructive") && !ctx.isFinal())
          return { status: "needs_final", action: a };
        if (needsExplicitConfirm(risk, el) && !ctx.confirmed.has(actionKey(a)))
          return { status: "needs_confirm", action: a, question: `Should I click "${el.name}"?` };
        const since = ctx.snap?.rev ?? 0;
        await ring(ctx, id, a, el);
        let via = "pointer";
        if (ctx.backend && ctx.window && !a.double && a.button !== "right") {
          try {
            via = (await ctx.backend.act(ctx.window, el, "click")).via;
          } catch {
            await pointerClick(ctx, el, a);
          }
        } else await pointerClick(ctx, el, a);
        ctx.trace.add({
          kind: "act",
          action: a,
          ms: Date.now() - t0,
          ok: true,
          note: via,
          target: { id: el.id, role: el.role, name: el.name, rect: el.rect },
        });
        ringOff(ctx, id, el);
        const navigated = await afterNav(ctx, 150);
        const changed = navigated || (await verify(ctx, since));
        // Links navigate: the next step re-reads the new page.
        const shifted =
          navigated || el.href || /link/.test(el.role) ? true : await settle(ctx, changed);
        return { status: "ok", changed, via, screenChanged: shifted };
      }

      case "scroll": {
        const el = a.id ? await resolveEl(ctx, a.id) : undefined;
        const r = el?.rect ?? ctx.window?.rect;
        const c = r ? rectCenter(r) : undefined;
        const since = ctx.snap?.rev ?? 0;
        await ctx.adapter.scroll({ dy: a.dy, ...(c ? { x: c.x, y: c.y } : {}) });
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true });
        const changed = await verify(ctx, since, 300);
        return { status: "ok", changed, screenChanged: true };
      }

      case "drag": {
        const from = await resolveEl(ctx, a.from);
        const to = await resolveEl(ctx, a.to);
        if (!from) return { status: "missing", id: a.from };
        if (!to) return { status: "missing", id: a.to };
        const drag = (
          ctx.adapter as DesktopAdapter & {
            drag?: (a: { x: number; y: number }, b: { x: number; y: number }) => Promise<void>;
          }
        ).drag;
        if (!drag) return { status: "error", error: "drag is not supported on this desktop yet" };
        await ring(ctx, id, a, from);
        await drag.call(ctx.adapter, rectCenter(from.rect), rectCenter(to.rect));
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true });
        ringOff(ctx, id, to);
        return {
          status: "ok",
          changed: await verify(ctx, ctx.snap?.rev ?? 0),
          screenChanged: true,
        };
      }

      case "menu": {
        const risk = actionRisk(a);
        if ((risk === "side_effect" || risk === "destructive") && !ctx.isFinal())
          return { status: "needs_final", action: a };
        if (risk === "destructive" && !ctx.confirmed.has(actionKey(a)))
          return { status: "needs_confirm", action: a, question: `Choose ${a.path.join(" › ")}?` };
        for (const label of a.path) {
          const s = await perceive(ctx, ctx.window, true);
          if ("blocked" in s) return { status: "blocked", reason: s.blocked };
          const want = label.toLowerCase();
          const el =
            s.elements.find((e) => /menu|button/.test(e.role) && e.name.toLowerCase() === want) ??
            s.elements.find(
              (e) => /menu|button/.test(e.role) && e.name.toLowerCase().includes(want),
            );
          if (!el) return { status: "error", error: `no menu item "${label}"` };
          const since = s.rev;
          await ring(ctx, id, { do: "click", id: el.id }, el);
          try {
            await ctx.backend!.act(ctx.window!, el, /item/.test(el.role) ? "click" : "expand");
          } catch {
            await pointerClick(ctx, el, { do: "click", id: el.id });
          }
          ringOff(ctx, id, el);
          await verify(ctx, since, 500);
        }
        ctx.trace.add({ kind: "act", action: a, ms: Date.now() - t0, ok: true });
        return { status: "ok", changed: true, screenChanged: true };
      }
    }
  } catch (e) {
    if (ctx.signal.aborted) throw e;
    ctx.trace.add({ kind: "error", action: a, note: e instanceof Error ? e.message : String(e) });
    return { status: "error", error: e instanceof Error ? e.message : String(e) };
  }
  return { status: "error", error: "unknown action" };
}
