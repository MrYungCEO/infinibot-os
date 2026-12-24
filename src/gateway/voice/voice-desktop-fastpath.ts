/**
 * Voice desktop fast path — "open Google Calendar in Chrome", "move it to
 * screen 2", "maximize", "close it" done INSIDE the voice turn in ~1 s
 * instead of a 45 s delegated agent run (measured 2026-12-16: 15 s to start
 * an infinibot-manager session with ~667 skills of prefill, then ~30 s of an
 * agent loop re-verifying a <1 s hyprctl call).
 *
 * Order, cheapest first (owner calls only):
 *   1. deterministic parse (desktop/voice-desktop/intent.ts) → run the steps on
 *      the DesktopAdapter (resolution: app/site aliases, "it" = last window of
 *      this call, the canonical screen map) → orb ring → one short sentence;
 *   2. a desktop-looking utterance the parser could not split → ONE call of the
 *      already-loaded voice brain with a tiny `desktop_steps` schema (~300
 *      prompt tokens) → same executor;
 *   3. still not simple (in-app clicks/typing, long multi-step) → tell the
 *      caller to delegate with the lean "desktop-windows" profile (or the
 *      desktop-operator registered through setComplexDesktopHandler).
 *
 * Anything that is not about the desktop returns null and the normal voice
 * turn runs unchanged.
 */

import type { Context, Tool } from "@mariozechner/pi-ai";
import { Type } from "@sinclair/typebox";

import type { DesktopAdapter, Rect } from "../../desktop/control/adapter.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  buildScreenMap,
  describeScreenMap,
  loadDesktopVoiceSettings,
  type DesktopVoiceSettings,
  type ScreenMap,
} from "../../desktop/screen-map.js";
import {
  classifyDesktopUtterance,
  DESKTOP_ACTIONS,
  looksLikeDesktopRequest,
  normaliseUtterance,
  parseDesktopCommand,
  type DesktopAction,
  type DesktopStep,
  type ScreenPhraseTest,
} from "../../desktop/voice-desktop/intent.js";
import {
  runDesktopSteps,
  type DesktopRunResult,
  type OrbActionSignal,
} from "../../desktop/voice-desktop/execute.js";
import type { OsKind } from "../../desktop/voice-desktop/apps.js";

const log = createSubsystemLogger("voice/desktop");

export type DesktopFastOutcome =
  /** Spoken and done (or a one-line clarification / error). */
  | {
      kind: "spoken";
      say: string;
      status: DesktopRunResult["status"];
      via: "parser" | "brain";
      steps: DesktopStep[];
      timings: DesktopFastTimings;
    }
  /** Not simple: hand it off (lean profile or the registered operator). */
  | {
      kind: "delegate";
      profile: "desktop-windows" | "desktop-operator";
      reason: string;
      screenLine?: string;
    };

export interface DesktopFastTimings {
  parseMs: number;
  brainMs?: number;
  actMs: number;
  totalMs: number;
}

export interface DesktopFastDeps {
  adapter?: () => Promise<DesktopAdapter>;
  settings?: () => DesktopVoiceSettings;
  /** The voice brain for the tiny schema (step 2). Omitted = skip step 2. */
  brain?: (ctx: Context, signal?: AbortSignal) => Promise<BrainCall | null>;
  publish?: (ev: OrbActionSignal & { sessionKey: string; agentId?: string }) => void;
  /** Speculative turns: resolves once the transcript is confirmed (called before any side effect). */
  gate?: () => Promise<void>;
  now?: () => number;
}

export type BrainCall = { tool: string; args: Record<string, unknown> };

// ── step 3 hook for the desktop-operator branch ────────────────────────────────

export type ComplexDesktopHandler = (p: {
  text: string;
  sessionKey: string;
  agentId: string;
}) => boolean;
let complexHandler: ComplexDesktopHandler | null = null;

/** The desktop operator registers here; returning true = it took the utterance. */
export function setComplexDesktopHandler(fn: ComplexDesktopHandler | null): void {
  complexHandler = fn;
}
export function complexDesktopHandler(): ComplexDesktopHandler | null {
  return complexHandler;
}

// ── helpers ───────────────────────────────────────────────────────────────────

export function desktopFastPathEnabled(
  settings: DesktopVoiceSettings,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const flag = env.INFINIBOT_VOICE_DESKTOP_FASTPATH?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") return false;
  return settings.fastPath !== false;
}

function osKind(a: DesktopAdapter): OsKind {
  return a.platform === "windows" ? "windows" : a.platform === "macos" ? "macos" : "linux";
}

let mapCache: { at: number; map: ScreenMap } | null = null;
const MAP_CACHE_MS = 15_000;

/** Last known screen map (refreshed by every run; read by the parser's screen-phrase test). */
export function cachedScreenMap(): ScreenMap | null {
  return mapCache && Date.now() - mapCache.at < 10 * 60_000 ? mapCache.map : null;
}

export async function currentScreenMap(
  adapter: DesktopAdapter,
  settings: DesktopVoiceSettings,
): Promise<ScreenMap> {
  if (mapCache && Date.now() - mapCache.at < MAP_CACHE_MS) return mapCache.map;
  const map = buildScreenMap(await adapter.monitors(), settings.screens);
  mapCache = { at: Date.now(), map };
  return map;
}

/** The screen-map line delegated agents get (same numbers as the voice replies). */
export function describeScreenMapLine(map: ScreenMap): string {
  return describeScreenMap(map);
}

export function clearDesktopFastCachesForTests(): void {
  mapCache = null;
}

/** Screen phrase test: "screen 2", "main", plus every alias of the known screens ("the asus"). */
export function screenPhraseTest(map: ScreenMap | null): ScreenPhraseTest {
  const aliases = new Set<string>();
  for (const s of map?.screens ?? [])
    for (const a of s.aliases) if (!/^\d+$/.test(a)) aliases.add(a);
  return (p) => {
    const t = p
      .toLowerCase()
      .replace(/^(?:the|my)\s+/, "")
      .replace(/\s+(?:one|screen|monitor|display)$/, "")
      .trim();
    if (/\b(?:screen|monitor|display)s?\b/.test(p) || /^(?:main|primary)$/.test(t)) return true;
    return aliases.has(t);
  };
}

/** Windows rects are physical px; the Electron orb draws in DIPs (approx: divide by the monitor's scale). */
function orbRect(
  rect: Rect | undefined,
  adapter: DesktopAdapter,
  map: ScreenMap | null,
): Rect | undefined {
  if (!rect || !map) return rect;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const s =
    map.screens.find(
      (x) =>
        cx >= x.rect.x &&
        cx < x.rect.x + x.rect.width &&
        cy >= x.rect.y &&
        cy < x.rect.y + x.rect.height,
    ) ?? map.screens[0];
  // The orb draws its ring ~6 px OUTSIDE the target; a maximized window flush with
  // the screen edges would put the ring off-screen. Keep the ring inside its screen.
  const r = s ? insetIntoScreen(rect, s.rect, RING_INSET) : rect;
  if (adapter.platform !== "windows") return r;
  const k = s?.scale && s.scale > 0 ? s.scale : 1;
  return {
    x: Math.round(r.x / k),
    y: Math.round(r.y / k),
    width: Math.round(r.width / k),
    height: Math.round(r.height / k),
  };
}

const RING_INSET = 12;

/** `rect` clipped to `screen` shrunk by `pad` on every side (unchanged when that leaves nothing). */
export function insetIntoScreen(rect: Rect, screen: Rect, pad: number): Rect {
  const x = Math.max(rect.x, screen.x + pad);
  const y = Math.max(rect.y, screen.y + pad);
  const right = Math.min(rect.x + rect.width, screen.x + screen.width - pad);
  const bottom = Math.min(rect.y + rect.height, screen.y + screen.height - pad);
  if (right - x < 8 || bottom - y < 8) return rect;
  return { x, y, width: right - x, height: bottom - y };
}

export async function publishDesktopOrbAction(
  ev: OrbActionSignal & { sessionKey: string; agentId?: string },
) {
  const { publishOrbAction } = await import("../../desktop/orb/orb-actions.js");
  publishOrbAction({
    phase: ev.phase,
    toolCallId: ev.id,
    runId: ev.id,
    sessionKey: ev.sessionKey,
    ...(ev.agentId ? { agentId: ev.agentId } : {}),
    tool: "desktop_voice",
    label: ev.label,
    ...(ev.target ? { target: ev.target } : {}),
    ...(ev.holdMs ? { holdMs: ev.holdMs } : {}),
    ...(ev.isError ? { isError: true } : {}),
    ts: Date.now(),
  });
}

// ── step 2: the voice brain with a tiny schema ────────────────────────────────

export const DESKTOP_STEPS_TOOL = "desktop_steps";
export const NOT_SIMPLE_TOOL = "not_simple";

const STEP_SCHEMA = Type.Object({
  action: Type.Union(DESKTOP_ACTIONS.map((a) => Type.Literal(a))),
  target: Type.Optional(
    Type.String({
      description: 'Window it acts on: "it" for the last/current window, else the app or site name',
    }),
  ),
  app: Type.Optional(Type.String({ description: "launch: app or site name, or a URL" })),
  browser: Type.Optional(
    Type.String({ description: 'launch: browser named by the user ("chrome")' }),
  ),
  screen: Type.Optional(
    Type.String({ description: 'Screen as the user said it ("screen 2", "the asus", "main")' }),
  ),
  direction: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("right")])),
  half: Type.Optional(Type.Union([Type.Literal("left-half"), Type.Literal("right-half")])),
});

export const DESKTOP_BRAIN_TOOLS: Tool[] = [
  {
    name: DESKTOP_STEPS_TOOL,
    description: "Run 1-3 simple window steps on the user's desktop.",
    parameters: Type.Object({ steps: Type.Array(STEP_SCHEMA, { minItems: 1, maxItems: 3 }) }),
  },
  {
    name: NOT_SIMPLE_TOOL,
    description:
      "The request is not 1-3 simple window steps (clicking or typing inside an app, a long job) or not about the desktop at all.",
    parameters: Type.Object({
      desktop: Type.Boolean({ description: "true when it is still about the desktop" }),
    }),
  },
];

export function desktopBrainContext(text: string, map: ScreenMap | null): Context {
  return {
    systemPrompt: [
      "Turn the user's spoken desktop request into tool calls. Call exactly one tool.",
      `${DESKTOP_STEPS_TOOL}: actions ${DESKTOP_ACTIONS.join(", ")}. Use the user's own words for app, target and screen. "it"/"that" = the window they just worked with.`,
      `${NOT_SIMPLE_TOOL}: anything else.`,
      map ? describeScreenMap(map) : "",
    ]
      .filter(Boolean)
      .join("\n"),
    messages: [{ role: "user", content: text, timestamp: Date.now() }],
    tools: DESKTOP_BRAIN_TOOLS,
  };
}

/** Validate the brain's steps (never trust a small model's shape). */
export function stepsFromBrain(args: Record<string, unknown>): DesktopStep[] | null {
  const raw = Array.isArray(args.steps) ? args.steps : null;
  if (!raw || !raw.length || raw.length > 3) return null;
  const steps: DesktopStep[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    const action = String(r?.action ?? "") as DesktopAction;
    if (!DESKTOP_ACTIONS.includes(action)) return null;
    const str = (v: unknown) =>
      typeof v === "string" && v.trim() ? v.trim().toLowerCase() : undefined;
    const target = str(r.target);
    const step: DesktopStep = { action };
    if (action === "launch") {
      const app = str(r.app) ?? target;
      if (!app) return null;
      step.app = app;
    } else {
      step.target =
        !target || /^(it|that|this|the window|current|active)$/.test(target)
          ? { kind: "it" }
          : { kind: "named", phrase: target.replace(/^(the|my)\s+/, "") };
    }
    if (str(r.browser)) step.browser = str(r.browser);
    if (str(r.screen)) step.screen = str(r.screen);
    if (r.direction === "left" || r.direction === "right") step.direction = r.direction;
    if (r.half === "left-half" || r.half === "right-half") step.half = r.half;
    if (action === "move" && !step.screen && !step.direction && !step.half) return null;
    steps.push(step);
  }
  return steps;
}

// ── the fast path ─────────────────────────────────────────────────────────────

/**
 * Try the desktop fast path on one owner utterance. Returns null when it is
 * not a desktop command (the normal voice turn continues). The caller passes
 * the commit gate BEFORE calling (side effects).
 */
export async function runVoiceDesktopFastPath(
  p: { text: string; sessionKey: string; agentId?: string; signal?: AbortSignal },
  deps: DesktopFastDeps = {},
): Promise<DesktopFastOutcome | null> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  // Tests run inside the owner's desktop session: never drive the REAL desktop
  // from a test that did not inject an adapter.
  if (!deps.adapter && (process.env.VITEST || process.env.NODE_ENV === "test")) return null;
  const settings = (deps.settings ?? loadDesktopVoiceSettings)();
  if (!desktopFastPathEnabled(settings)) return null;

  const text = p.text.replace(/\n\n\[[\s\S]*$/, "").trim(); // drop appended screen-context hints
  if (!text || text.length > 300) return null;
  const isScreen = screenPhraseTest(cachedScreenMap());
  const cls = classifyDesktopUtterance(text, isScreen);
  if (cls === "none") return null;

  const adapter = await (
    deps.adapter ??
    (async () => (await import("../../desktop/control/adapter.js")).getDesktopAdapter())
  )();
  // Linux without Hyprland (or an unknown OS): this machine has no desktop to drive.
  if (!adapter.supported && adapter.platform === "unsupported") return null;

  // The live screen map (cached 15 s) teaches the parser this desk's aliases ("the big LG", labels).
  const liveMap = adapter.supported
    ? await currentScreenMap(adapter, settings).catch(() => cachedScreenMap())
    : null;
  let steps: DesktopStep[] | null =
    parseDesktopCommand(text, screenPhraseTest(liveMap))?.steps ?? null;
  const parseMs = now() - t0;
  let brainMs: number | undefined;
  let via: "parser" | "brain" = "parser";

  if (!steps && cls === "complex-desktop") {
    if (complexHandler?.({ text, sessionKey: p.sessionKey, agentId: p.agentId ?? "main" }))
      return {
        kind: "delegate",
        profile: "desktop-operator",
        reason: "in-app desktop work (operator)",
      };
    return { kind: "delegate", profile: "desktop-windows", reason: "in-app desktop work" };
  }

  if (!steps && deps.brain && looksLikeDesktopRequest(text)) {
    const b0 = now();
    const map = adapter.supported
      ? await currentScreenMap(adapter, settings).catch(() => null)
      : null;
    const call = await deps
      .brain(desktopBrainContext(normaliseUtterance(text), map), p.signal)
      .catch((err) => {
        log.warn(`desktop brain call failed: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      });
    brainMs = now() - b0;
    if (call?.tool === DESKTOP_STEPS_TOOL) {
      steps = stepsFromBrain(call.args);
      via = "brain";
    } else if (call?.tool === NOT_SIMPLE_TOOL && call.args.desktop === false) {
      return null;
    }
  }
  if (!steps) {
    return {
      kind: "delegate",
      profile: "desktop-windows",
      reason: "desktop request that is not a simple window command",
    };
  }

  await deps.gate?.();
  const a0 = now();
  const publish = deps.publish ?? ((ev) => void publishDesktopOrbAction(ev).catch(() => undefined));
  const map0 = liveMap;
  const result = await runDesktopSteps(steps, {
    adapter,
    sessionKey: p.sessionKey,
    settings,
    os: osKind(adapter),
    onAction: (ev) =>
      publish({
        ...ev,
        ...(ev.target ? { target: orbRect(ev.target, adapter, map0) } : {}),
        sessionKey: p.sessionKey,
        ...(p.agentId ? { agentId: p.agentId } : {}),
      }),
  });
  if ((result.status === "done" || result.status === "clarify") && result.map)
    mapCache = { at: now(), map: result.map };
  if (result.status === "unresolved") {
    // "close the deal", "focus on revenue": parsed like a window command but
    // names no window or app — not a desktop request after all.
    if (!looksLikeDesktopRequest(text)) return null;
    log.info(`desktop fast path unresolved (${result.reason}) → delegate`);
    return { kind: "delegate", profile: "desktop-windows", reason: result.reason };
  }
  const actMs = now() - a0;
  const timings: DesktopFastTimings = {
    parseMs,
    ...(brainMs !== undefined ? { brainMs } : {}),
    actMs,
    totalMs: now() - t0,
  };
  log.info(
    `desktop fast path ${result.status} via=${via} steps=${steps.map((s) => s.action).join("+")} parse=${parseMs}ms${brainMs !== undefined ? ` brain=${brainMs}ms` : ""} act=${actMs}ms: ${result.say}`,
  );
  return { kind: "spoken", say: result.say, status: result.status, via, steps, timings };
}
