/**
 * Desktop orb "acting" feed (Skydive-style) — gateway side.
 *
 * Every agent tool call becomes one `desktopOrb.action` gateway event:
 *   start → { phase:"start", label:"Opening Chrome…", target?: screen rect }
 *   end   → { phase:"end", target?: rect found in the result, holdMs? }
 * The desktop app's orb shows the label as the agent's current action and,
 * when there is a screen target, glides next to it and rings it.
 *
 * Read-only: nothing is stored, and the event carries only the tool name, a
 * plain-words label and (when the tool acts on the screen) a rectangle — no
 * args or results. Independent of the session's verbose setting on purpose:
 * the user sees what is happening on their own screen.
 */

import { onAgentEvent, type AgentEventPayload } from "../../infra/agent-events.js";
import { loadOrbSettings } from "./settings.js";

export const ORB_ACTION_EVENT = "desktopOrb.action";

export interface OrbRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OrbActionEvent {
  phase: "start" | "end";
  toolCallId: string;
  runId: string;
  sessionKey?: string;
  agentId?: string;
  /** Plain tool name, e.g. "hyprland_input". */
  tool: string;
  /** Plain words: "Clicking on screen…". */
  label: string;
  /** Screen rectangle the action touches (global logical px). */
  target?: OrbRect;
  /** Point actions (clicks): the ring is drawn around it. */
  point?: boolean;
  /** end: keep the ring this long (highlights that stay on screen). */
  holdMs?: number;
  isError?: boolean;
  ts: number;
}

const POINT_BOX = 56;

/** "mcp__infinibot__desktop_screen" / "infinibot_desktop_ui" → "desktop_screen" / "desktop_ui". */
export function plainToolName(name: string): string {
  return String(name || "tool")
    .replace(/^mcp__.+?__/, "")
    .replace(/^infinibot_/, "")
    .trim()
    .toLowerCase();
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Any {x,y,width,height} (or {left,top,right,bottom}) object → rect. */
export function asRect(v: unknown): OrbRect | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const x = num(o.x) ?? num(o.left);
  const y = num(o.y) ?? num(o.top);
  let w = num(o.width) ?? num(o.w);
  let h = num(o.height) ?? num(o.h);
  if (w === null && num(o.right) !== null && x !== null) w = (o.right as number) - x;
  if (h === null && num(o.bottom) !== null && y !== null) h = (o.bottom as number) - y;
  if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
}

function pointBox(x: number, y: number): OrbRect {
  return {
    x: Math.round(x - POINT_BOX / 2),
    y: Math.round(y - POINT_BOX / 2),
    width: POINT_BOX,
    height: POINT_BOX,
  };
}

function short(s: unknown, n = 32): string {
  const t = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

const APP_NAMES: Record<string, string> = {
  "google-chrome": "Chrome",
  chrome: "Chrome",
  chromium: "Chromium",
  firefox: "Firefox",
  brave: "Brave",
  "brave-browser": "Brave",
  code: "VS Code",
  kitty: "the terminal",
  alacritty: "the terminal",
  foot: "the terminal",
  nautilus: "Files",
  thunar: "Files",
  explorer: "Explorer",
  slack: "Slack",
  discord: "Discord",
  spotify: "Spotify",
};

function appName(raw: unknown): string {
  const s = short(raw, 40);
  if (!s) return "";
  const base = s
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(exe|desktop|app)$/i, "");
  return APP_NAMES[base.toLowerCase()] ?? base.charAt(0).toUpperCase() + base.slice(1);
}

/** Generic "web_search" → "Web search". */
function humanize(tool: string): string {
  const s = tool.replace(/[_-]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Working";
}

/** Start of a tool call → label + screen target (pure). */
export function describeOrbAction(
  name: string,
  args: Record<string, unknown> = {},
): { label: string; target?: OrbRect; point?: boolean } {
  const tool = plainToolName(name);
  const action = String(args.action ?? args.op ?? "").toLowerCase();
  switch (tool) {
    case "hyprland_input": {
      const x = num(args.x);
      const y = num(args.y);
      const where = short(args.titleContains ?? args.classExact);
      if (action === "type") return { label: `Typing "${short(args.text, 28)}"…` };
      if (action === "hotkey") return { label: `Pressing ${short(args.keys, 20) || "keys"}…` };
      if (
        (action === "click_at" || action === "mouse_move" || action === "mouse_click") &&
        x !== null &&
        y !== null
      )
        return {
          label: action === "mouse_move" ? "Moving the pointer…" : "Clicking on screen…",
          target: pointBox(x, y),
          point: true,
        };
      if (action === "click_window" || action === "click_relative")
        return { label: where ? `Clicking in ${appName(where)}…` : "Clicking in a window…" };
      return { label: "Using the keyboard and mouse…" };
    }
    case "hyprland_highlight": {
      const t = (args.target ?? {}) as Record<string, unknown>;
      const rect = asRect(t.geometry);
      const style = (args.style ?? {}) as Record<string, unknown>;
      const caption = short(style.label, 28);
      if (action === "clear" || action === "clear_all" || action === "list")
        return { label: "Clearing highlights…" };
      return {
        label: caption ? `Pointing at ${caption}…` : "Pointing something out…",
        ...(rect ? { target: rect } : {}),
      };
    }
    case "hyprland_window": {
      const who = appName(args.classExact ?? args.titleContains ?? "");
      const rect = asRect(args.geometry);
      const verb: Record<string, string> = {
        focus: "Switching to",
        close: "Closing",
        move: "Moving",
        place: "Placing",
        resize: "Resizing",
        fullscreen: "Going full screen with",
        maximize: "Maximizing",
      };
      if (action === "list" || action === "info") return { label: "Looking at your windows…" };
      return {
        label: `${verb[action] ?? "Arranging"} ${who || "a window"}…`,
        ...(rect ? { target: rect } : {}),
      };
    }
    case "hyprland_launch":
    case "desktop_app": {
      const who = appName(args.app ?? args.command ?? args.name ?? args.alias ?? args.class ?? "");
      if (action === "list" || action === "status") return { label: "Checking your apps…" };
      if (action === "close" || action === "quit") return { label: `Closing ${who || "an app"}…` };
      return { label: `Opening ${who || "an app"}…` };
    }
    case "desktop_ui": {
      const who = appName(args.alias ?? args.process ?? "");
      const el = short(args.name ?? args.nameContains ?? args.automationId, 28);
      const inWho = who ? ` in ${who}` : "";
      if (action === "invoke")
        return { label: el ? `Clicking "${el}"${inWho}…` : `Clicking${inWho}…` };
      if (action === "set_value")
        return { label: el ? `Filling "${el}"${inWho}…` : `Typing${inWho}…` };
      if (action === "keys")
        return { label: `Pressing ${short(args.keys, 20) || "keys"}${inWho}…` };
      if (action === "focus") return { label: `Switching to ${who || el || "a window"}…` };
      if (action === "find" || action === "wait_for")
        return { label: el ? `Finding "${el}"${inWho}…` : `Searching${inWho}…` };
      return { label: `Reading the screen${inWho}…` };
    }
    case "desktop_screen":
    case "hyprland_capture":
    case "screen_analyze":
      if (action === "highlight")
        return {
          label: args.label ? `Pointing at ${short(args.label, 28)}…` : "Pointing something out…",
        };
      if (action === "clear") return { label: "Clearing highlights…" };
      return { label: "Looking at your screen…" };
    case "browser": {
      const url = short(args.targetUrl ?? args.url, 40).replace(/^https?:\/\/(www\.)?/, "");
      const kind = String(
        (args.request as Record<string, unknown> | undefined)?.kind ?? "",
      ).toLowerCase();
      if (action === "open" || action === "navigate")
        return { label: url ? `Opening ${url}…` : "Opening a page…" };
      if (action === "act")
        return {
          label:
            kind === "type"
              ? "Typing in the browser…"
              : kind === "click"
                ? "Clicking in the browser…"
                : "Working in the browser…",
        };
      if (action === "snapshot" || action === "screenshot") return { label: "Reading the page…" };
      return { label: "Using the browser…" };
    }
    case "web_search":
      return { label: args.query ? `Searching "${short(args.query, 28)}"…` : "Searching the web…" };
    case "web_fetch":
    case "web_read":
      return { label: "Reading a web page…" };
    case "message":
    case "telegram_send":
      return { label: "Sending a message…" };
    case "memory_search":
      return { label: "Checking memory…" };
    default:
      return { label: `${humanize(tool)}…` };
  }
}

function parseResultObjects(result: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (!result || typeof result !== "object") return out;
  const r = result as Record<string, unknown>;
  if (r.details && typeof r.details === "object") out.push(r.details as Record<string, unknown>);
  if (Array.isArray(r.content)) {
    for (const c of r.content as Array<Record<string, unknown>>) {
      if (c?.type !== "text" || typeof c.text !== "string" || c.text.length > 20000) continue;
      try {
        const j = JSON.parse(c.text) as unknown;
        if (j && typeof j === "object") out.push(j as Record<string, unknown>);
      } catch {
        /* prose */
      }
    }
  }
  out.push(r);
  return out;
}

const RESULT_RECT_KEYS = [
  "screen",
  "screenRect",
  "geometry",
  "bounds",
  "boundingRectangle",
  "rect",
  "target",
];

/** End of a tool call → the screen rect its result names (pure); null when none. */
export function resultTarget(
  name: string,
  result: unknown,
): { target: OrbRect; holdMs?: number } | null {
  const tool = plainToolName(name);
  if (!/^(desktop_ui|desktop_screen|hyprland_(input|highlight|window))$/.test(tool)) return null;
  for (const o of parseResultObjects(result)) {
    for (const k of RESULT_RECT_KEYS) {
      const rect = asRect(o[k]) ?? asRect((o[k] as Record<string, unknown> | undefined)?.geometry);
      if (!rect) continue;
      const secs = num(o.clearsInSeconds);
      return { target: rect, ...(secs ? { holdMs: Math.min(60, secs) * 1000 } : {}) };
    }
    const el = o.element as Record<string, unknown> | undefined;
    const rect = asRect(el?.bounds) ?? asRect(el?.rect);
    if (rect) return { target: rect };
  }
  return null;
}

const agentOfSession = (sk?: string): string | undefined => /^agent:([^:]+):/.exec(sk ?? "")?.[1];

/** One agent event → the orb action event, or null (pure). */
export function orbActionFromAgentEvent(
  evt: Pick<AgentEventPayload, "runId" | "stream" | "data" | "sessionKey" | "ts">,
): OrbActionEvent | null {
  if (evt.stream !== "tool") return null;
  const d = evt.data ?? {};
  const phase = d.phase;
  if (phase !== "start" && phase !== "result") return null;
  const rawName = String(d.name ?? "tool");
  const tool = plainToolName(rawName);
  if (tool === "overlay_cards") return null;
  const toolCallId = typeof d.toolCallId === "string" ? d.toolCallId : `${evt.runId}:${tool}`;
  const base = {
    toolCallId,
    runId: evt.runId,
    tool,
    ts: evt.ts || Date.now(),
    ...(evt.sessionKey
      ? { sessionKey: evt.sessionKey, agentId: agentOfSession(evt.sessionKey) }
      : {}),
  };
  if (phase === "start") {
    const args = d.args && typeof d.args === "object" ? (d.args as Record<string, unknown>) : {};
    const a = describeOrbAction(rawName, args);
    return {
      phase: "start",
      ...base,
      label: a.label,
      ...(a.target ? { target: a.target } : {}),
      ...(a.point ? { point: true } : {}),
    };
  }
  const found = d.isError === true ? null : resultTarget(rawName, d.result);
  return {
    phase: "end",
    ...base,
    label: "",
    ...(found ? { target: found.target, holdMs: found.holdMs ?? 1600 } : {}),
    ...(d.isError === true ? { isError: true } : {}),
  };
}

type BroadcastFn = (event: string, payload: unknown, opts?: { dropIfSlow?: boolean }) => void;
let unsubscribe: (() => void) | null = null;
/** The running feed's sinks, for actions that do not come from an agent run (publishOrbAction). */
let publisher: ((ev: OrbActionEvent) => boolean) | null = null;

/**
 * Publish one orb action that is NOT an agent tool call — the voice desktop
 * fast path acts without an agent run, but the orb should still glide to and
 * ring what it touched. Same gate (orb on), same broadcast, same shell relay.
 * Returns false when the feed is not running or the orb is off.
 */
export function publishOrbAction(ev: OrbActionEvent): boolean {
  try {
    return publisher ? publisher(ev) : false;
  } catch {
    return false;
  }
}

/** Alias used by the desktop operator (same feed, same gate). */
export function emitOrbAction(ev: OrbActionEvent): boolean {
  return publishOrbAction(ev);
}

/** The feed only runs while Setup › Desktop orb is on (checked at most every 3 s). */
function orbEnabledGate(): () => boolean {
  let at = 0;
  let on = false;
  return () => {
    const now = Date.now();
    if (now - at > 3000) {
      at = now;
      try {
        on = loadOrbSettings().enabled === true;
      } catch {
        on = false;
      }
    }
    return on;
  };
}

/** The layer-shell orb's "act" message for an event (null = nothing to move / ring). */
export function shellActMessage(
  ev: OrbActionEvent,
  docked: Set<string>,
): Record<string, unknown> | null {
  if (ev.phase === "start") {
    if (!ev.target) return null;
    docked.add(ev.toolCallId);
  } else {
    // Ends only matter for actions that moved the orb or carry a hold ring.
    const had = docked.delete(ev.toolCallId);
    if (!had && !(ev.target && ev.holdMs)) return null;
  }
  if (docked.size > 256) docked.clear();
  return {
    phase: ev.phase,
    id: ev.toolCallId,
    label: ev.label,
    ...(ev.target ? { target: ev.target } : {}),
    ...(ev.point ? { point: true } : {}),
    ...(ev.holdMs ? { holdMs: ev.holdMs } : {}),
  };
}

export type ShellRelayFn = (msg: Record<string, unknown>) => void;

/** Linux: hand screen actions to the Hyprland orb shell, if one is running. */
const defaultShellRelay: ShellRelayFn = (msg) => {
  if (process.platform !== "linux") return;
  void import("./controller.js").then((m) => m.shellAct(msg)).catch(() => {});
};

/** server.impl: start the feed with the gateway broadcast (idempotent). */
export function startOrbActionFeed(
  broadcast: BroadcastFn,
  enabled: () => boolean = orbEnabledGate(),
  shellRelay: ShellRelayFn = defaultShellRelay,
): () => void {
  const docked = new Set<string>();
  publisher = (ev) => {
    if (!enabled()) return false;
    try {
      broadcast(ORB_ACTION_EVENT, ev, { dropIfSlow: true });
    } catch {
      /* best effort */
    }
    try {
      const msg = shellActMessage(ev, docked);
      if (msg) shellRelay(msg);
    } catch {
      /* best effort */
    }
    return true;
  };
  unsubscribe?.();
  unsubscribe = onAgentEvent((evt) => {
    if (evt.stream !== "tool" || !enabled()) return;
    let ev: OrbActionEvent | null = null;
    try {
      ev = orbActionFromAgentEvent(evt);
    } catch {
      return;
    }
    if (!ev) return;
    try {
      broadcast(ORB_ACTION_EVENT, ev, { dropIfSlow: true });
    } catch {
      /* best effort */
    }
    try {
      const msg = shellActMessage(ev, docked);
      if (msg) shellRelay(msg);
    } catch {
      /* best effort */
    }
  });
  return () => {
    unsubscribe?.();
    unsubscribe = null;
    publisher = null;
  };
}
