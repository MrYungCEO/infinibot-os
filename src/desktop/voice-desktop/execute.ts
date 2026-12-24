/**
 * Run parsed desktop steps against the DesktopAdapter — deterministic
 * resolution of WHICH window and WHICH screen, then one adapter call per step.
 *
 *   "it" / "that"  → the last window acted on in this voice session (still
 *                    open), else the focused window (never InfiniBot's own UI)
 *   named target   → app / site alias (apps.ts) → most recent matching window,
 *                    else a window whose title contains the words
 *   screens        → the canonical map (screen-map.ts): Screen N, aliases,
 *                    neighbours for "to the left / right"
 *
 * Results are spoken as-is, so every message is one short plain sentence.
 * Nothing here re-verifies a successful adapter call (the adapter throws on
 * failure); the orb ring reads one fresh rect for the glide target.
 */

import type { DesktopAdapter, PlacePosition, Rect, WindowRef } from "../control/adapter.js";
import {
  buildScreenMap,
  resolveScreen,
  screenAt,
  screenById,
  type DesktopVoiceSettings,
  type Screen,
  type ScreenMap,
} from "../screen-map.js";
import { APPS, SITES, launchSpecFor, normAppPhrase, resolveApp, type OsKind } from "./apps.js";
import type { DesktopStep, TargetPhrase } from "./intent.js";

export interface LastWindow {
  id: string;
  app: string;
  label: string;
  at: number;
}

const LAST_TTL_MS = 30 * 60_000;
const lastWindows = new Map<string, LastWindow>();

export function rememberLastWindow(sessionKey: string, w: WindowRef, label: string): void {
  lastWindows.set(sessionKey, { id: w.id, app: w.app, label, at: Date.now() });
  if (lastWindows.size > 200) {
    const oldest = [...lastWindows.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) lastWindows.delete(oldest[0]);
  }
}

export function recallLastWindow(sessionKey: string): LastWindow | undefined {
  const v = lastWindows.get(sessionKey);
  if (!v || Date.now() - v.at > LAST_TTL_MS) return undefined;
  return v;
}

export function clearLastWindowsForTests(): void {
  lastWindows.clear();
}

export interface OrbActionSignal {
  phase: "start" | "end";
  id: string;
  label: string;
  /** Global rect (see adapter coordinate note). */
  target?: Rect;
  holdMs?: number;
  isError?: boolean;
}

export interface DesktopRunContext {
  adapter: DesktopAdapter;
  /** The voice call / chat session — scope of "it". */
  sessionKey: string;
  settings: DesktopVoiceSettings;
  os: OsKind;
  userAliases?: Record<string, { path: string; args?: string }>;
  onAction?: (ev: OrbActionSignal) => void;
  now?: () => number;
}

export type DesktopRunResult =
  /** Done: speak `say`. */
  | { status: "done"; say: string; steps: number; windows: WindowRef[]; map: ScreenMap }
  /** Need one answer from the caller (ambiguous screen / window): speak `say`. */
  | { status: "clarify"; say: string; map?: ScreenMap }
  /** Not something the fast path can do deterministically: fall back (brain / delegate). */
  | { status: "unresolved"; reason: string }
  /** The action failed or the OS can't do it: speak `say`. */
  | { status: "error"; say: string };

class Clarify extends Error {}
class Unresolved extends Error {}

const SELF_TITLE = /\binfinibot\b|\bcontrol ui\b/i;

function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Spoken name of a window: site / app label, else its class. */
export function windowLabel(w: WindowRef): string {
  for (const site of Object.values(SITES)) if (site.title.test(w.title)) return site.label;
  for (const app of Object.values(APPS)) if (app.match.test(w.app)) return app.label;
  const base = w.app
    .replace(/^org\.[a-z]+\./, "")
    .replace(/[-_.]+/g, " ")
    .trim();
  return cap(base || "that window");
}

function screenWords(s: Screen): string {
  return s.label ? `Screen ${s.number}, ${s.label}` : `Screen ${s.number}`;
}

function listScreens(list: Screen[]): string {
  const parts = list.map((s) => `Screen ${s.number}${s.name ? ` (${s.name})` : ""}`);
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} or ${parts.at(-1)}`
    : (parts[0] ?? "");
}

function pickScreen(map: ScreenMap, phrase: string): Screen {
  const r = resolveScreen(map, phrase);
  if (r.ok) return r.screen;
  if (r.reason === "ambiguous") throw new Clarify(`Which one: ${listScreens(r.candidates)}?`);
  throw new Clarify(
    `I only see ${map.screens.length} screen${map.screens.length === 1 ? "" : "s"}: ${listScreens(map.screens)}. Which one?`,
  );
}

function windowScreen(map: ScreenMap, w: WindowRef): Screen | undefined {
  return (
    screenById(map, w.monitorId) ??
    (w.rect ? screenAt(map, w.rect.x + w.rect.width / 2, w.rect.y + w.rect.height / 2) : undefined)
  );
}

function matchesNamed(w: WindowRef, phrase: string, ctx: DesktopRunContext): boolean {
  const resolved = resolveApp(phrase, ctx.settings, ctx.userAliases);
  if (resolved?.kind === "site") return resolved.site.title.test(w.title);
  if (resolved?.kind === "app") return resolved.app.match.test(w.app);
  const words = normAppPhrase(phrase)
    .split(" ")
    .filter((x) => x.length >= 2);
  if (!words.length) return false;
  const hay = `${w.app} ${w.title}`.toLowerCase();
  return words.every((x) => hay.includes(x));
}

async function findWindow(
  t: TargetPhrase,
  ctx: DesktopRunContext,
  windows: WindowRef[],
  optional = false,
): Promise<WindowRef | undefined> {
  if (t.kind === "it") {
    const last = recallLastWindow(ctx.sessionKey);
    const still = last ? windows.find((w) => w.id === last.id) : undefined;
    if (still) return still;
    const focused = windows.find((w) => w.focused) ?? windows[0];
    if (focused && !SELF_TITLE.test(focused.title)) return focused;
    if (optional) return undefined;
    throw new Clarify("Which window do you mean?");
  }
  const hit = windows.find((w) => matchesNamed(w, t.phrase, ctx));
  if (hit) return hit;
  if (optional) return undefined;
  // A phrase that names no window and no known app is probably not a desktop command.
  if (!resolveApp(t.phrase, ctx.settings, ctx.userAliases))
    throw new Unresolved(`no window or app matches "${t.phrase}"`);
  throw new Clarify(`I don't see ${t.phrase} open. Want me to open it?`);
}

function verbPast(action: DesktopStep["action"]): string {
  switch (action) {
    case "maximize":
      return "Maximized";
    case "fullscreen":
      return "Made full screen:";
    case "minimize":
      return "Minimized";
    case "close":
      return "Closed";
    case "focus":
      return "Switched to";
    case "highlight":
      return "That's";
    default:
      return "Done with";
  }
}

function verbIng(action: DesktopStep["action"]): string {
  switch (action) {
    case "launch":
      return "Opening";
    case "move":
      return "Moving";
    case "maximize":
      return "Maximizing";
    case "fullscreen":
      return "Going full screen with";
    case "minimize":
      return "Minimizing";
    case "close":
      return "Closing";
    case "focus":
      return "Switching to";
    default:
      return "Pointing at";
  }
}

/** Execute steps in order; one spoken sentence for the lot. */
export async function runDesktopSteps(
  steps: DesktopStep[],
  ctx: DesktopRunContext,
): Promise<DesktopRunResult> {
  const a = ctx.adapter;
  if (!a.supported)
    return { status: "error", say: a.reason ?? "Desktop control isn't available here." };
  let map: ScreenMap | undefined;
  const said: string[] = [];
  const touched: WindowRef[] = [];
  let actionSeq = 0;
  try {
    const [monitors, windows0] = await Promise.all([a.monitors(), a.listWindows()]);
    map = buildScreenMap(monitors, ctx.settings.screens);
    let windows = windows0;
    const monitorOf = (s: Screen) => monitors.find((m) => m.id === s.id)!;
    let prev: { window: WindowRef; label: string } | undefined;

    for (const step of steps) {
      const id = `voicedesk-${Date.now().toString(36)}-${++actionSeq}`;
      const emit = (ev: Omit<OrbActionSignal, "id">) => {
        try {
          ctx.onAction?.({ id, ...ev });
        } catch {
          /* the ring is decoration */
        }
      };
      // A later step's "it" means the window an earlier step just touched.
      const target: TargetPhrase | undefined = step.target;
      const resolveTarget = async (optional = false) => {
        if (target?.kind === "it" && prev) return prev.window;
        return target ? findWindow(target, ctx, windows, optional) : undefined;
      };

      if (step.action === "launch" || (step.action === "focus" && step.orLaunch)) {
        if (step.action === "focus") {
          const existing = await resolveTarget(true);
          if (existing) {
            const label = windowLabel(existing);
            emit({
              phase: "start",
              label: `Switching to ${label}…`,
              ...(existing.rect ? { target: existing.rect } : {}),
            });
            await a.focus(existing);
            prev = { window: existing, label };
            touched.push(existing);
            emit({
              phase: "end",
              label,
              ...(existing.rect ? { target: existing.rect, holdMs: 1200 } : {}),
            });
            said.push(`Switched to ${label}`);
            continue;
          }
        }
        const app = resolveApp(step.app ?? "", ctx.settings, ctx.userAliases);
        if (!app) throw new Unresolved(`unknown app "${step.app}"`);
        const spec = launchSpecFor(app, ctx.os, step.browser, ctx.settings);
        if ("error" in spec) return { status: "error", say: spec.error };
        const screen = step.screen ? pickScreen(map, step.screen) : undefined;
        const label = spec.label;
        emit({
          phase: "start",
          label: `Opening ${label}…`,
          ...(screen ? { target: screen.rect } : {}),
        });
        const res = await a.launch(spec, {
          ...(screen ? { monitor: monitorOf(screen) } : {}),
          position: step.half ?? "maximized",
        });
        if (!res.window) {
          emit({ phase: "end", label, isError: true });
          said.push(`${label} is starting`);
          continue;
        }
        const rect = (await a.windowRect(res.window).catch(() => undefined)) ?? res.window.rect;
        emit({ phase: "end", label, ...(rect ? { target: rect, holdMs: 1500 } : {}) });
        prev = { window: res.window, label };
        touched.push(res.window);
        windows = [res.window, ...windows];
        const where = screen ?? windowScreen(map, { ...res.window, ...(rect ? { rect } : {}) });
        const browserName =
          app.kind !== "app" && step.browser
            ? ` in ${cap(step.browser.replace(/^google /, ""))}`
            : "";
        said.push(
          `Opened ${label}${browserName}${screen ? ` on ${screenWords(screen)}` : where && map.screens.length > 1 ? ` on ${screenWords(where)}` : ""}`,
        );
        continue;
      }

      const w = await resolveTarget();
      if (!w) throw new Clarify("Which window do you mean?");
      const label = prev && prev.window.id === w.id ? prev.label : windowLabel(w);
      const from = windowScreen(map, w);

      if (step.action === "move") {
        let dest: Screen | undefined;
        let position: PlacePosition = step.half ?? "maximized";
        if (step.screen) dest = pickScreen(map, step.screen);
        else if (step.direction) {
          const n = (from?.number ?? 1) + (step.direction === "left" ? -1 : 1);
          dest = map.screens.find((s) => s.number === n);
          if (!dest) {
            // No neighbour that way: snap to that half of the current screen instead.
            dest = from ?? map.screens[0];
            position = step.direction === "left" ? "left-half" : "right-half";
          }
        } else dest = from ?? map.screens[0];
        if (!dest) throw new Clarify("Which screen?");
        emit({
          phase: "start",
          label: `Moving ${label} to Screen ${dest.number}…`,
          target: dest.rect,
        });
        await a.moveToMonitor(w, monitorOf(dest), position);
        const rect = (await a.windowRect(w).catch(() => undefined)) ?? dest.rect;
        emit({ phase: "end", label, target: rect, holdMs: 1500 });
        const moved = { ...w, monitorId: dest.id, rect };
        prev = { window: moved, label };
        touched.push(moved);
        windows = windows.map((x) => (x.id === w.id ? moved : x));
        const halfWords =
          position === "left-half"
            ? " (left half)"
            : position === "right-half"
              ? " (right half)"
              : "";
        said.push(
          from?.id === dest.id && halfWords
            ? `Snapped ${label} to the ${position === "left-half" ? "left" : "right"} half of ${screenWords(dest)}`
            : `Moved ${label} to ${screenWords(dest)}${halfWords}`,
        );
        continue;
      }

      emit({
        phase: "start",
        label: `${verbIng(step.action)} ${label}…`,
        ...(w.rect ? { target: w.rect } : {}),
      });
      switch (step.action) {
        case "focus":
          await a.focus(w);
          break;
        case "maximize":
          if (step.screen) {
            const dest = pickScreen(map, step.screen);
            await a.moveToMonitor(w, monitorOf(dest), "maximized");
          } else await a.maximize(w);
          break;
        case "fullscreen":
          await a.fullscreen(w);
          break;
        case "minimize":
          await a.minimize(w);
          break;
        case "close":
          await a.close(w);
          break;
        case "highlight":
          break;
      }
      const rect =
        step.action === "close" || step.action === "minimize"
          ? w.rect
          : ((await a.windowRect(w).catch(() => undefined)) ?? w.rect);
      emit({
        phase: "end",
        label,
        ...(rect ? { target: rect, holdMs: step.action === "highlight" ? 4000 : 1200 } : {}),
      });
      if (step.action === "close") {
        windows = windows.filter((x) => x.id !== w.id);
        prev = undefined;
      } else {
        prev = { window: { ...w, ...(rect ? { rect } : {}) }, label };
        touched.push(w);
      }
      if (step.action === "highlight")
        said.push(
          `${verbPast(step.action)} ${label}${from && map.screens.length > 1 ? ` on ${screenWords(from)}` : ""}`,
        );
      else said.push(`${verbPast(step.action)} ${label}`);
    }
    if (prev) rememberLastWindow(ctx.sessionKey, prev.window, prev.label);
    return { status: "done", say: joinSaid(said), steps: steps.length, windows: touched, map };
  } catch (err) {
    if (err instanceof Clarify) {
      // Whatever already happened still counts for "it".
      if (touched.length) {
        const w = touched.at(-1)!;
        rememberLastWindow(ctx.sessionKey, w, windowLabel(w));
      }
      return {
        status: "clarify",
        say: said.length ? `${joinSaid(said)} ${err.message}` : err.message,
        ...(map ? { map } : {}),
      };
    }
    if (err instanceof Unresolved) {
      if (said.length) return { status: "error", say: `${joinSaid(said)} I couldn't do the rest.` };
      return { status: "unresolved", reason: err.message };
    }
    const msg = err instanceof Error ? err.message : String(err);
    if ((err as { code?: string })?.code === "DESKTOP_UNSUPPORTED")
      return { status: "error", say: msg };
    return {
      status: "error",
      say: `${said.length ? `${joinSaid(said)} ` : ""}That didn't work: ${msg.replace(/\s+/g, " ").slice(0, 120)}.`,
    };
  }
}

function joinSaid(parts: string[]): string {
  if (!parts.length) return "Done.";
  const lower = parts.map((p, i) => (i === 0 ? p : p.charAt(0).toLowerCase() + p.slice(1)));
  const s = lower.length > 1 ? `${lower.slice(0, -1).join(", ")} and ${lower.at(-1)}` : lower[0];
  return /[.!?]$/.test(s) ? s : `${s}.`;
}
