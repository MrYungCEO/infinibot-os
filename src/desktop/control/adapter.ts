/**
 * DesktopAdapter — the ONE OS-agnostic seam for driving a desktop: the voice
 * desktop fast path, the slim desktop-operator delegate and the full
 * perceive→act loop all act through it. Voice / agent code never imports an
 * OS backend directly.
 *
 *   linux + Hyprland  → hyprland.ts  (hyprctl IPC batch, grim, wtype/wl-copy, ydotool for wheel)
 *   linux + sway      → sway.ts      (swaymsg IPC — owned by the desktop-operator branch; optional here)
 *   win32             → windows.ts   (one persistent PowerShell worker: user32 + SendInput,
 *                                      per-monitor DPI aware v2)
 *   darwin            → macos.ts     (every call: clear "not supported yet")
 *   anything else     → unsupportedAdapter (reason says why)
 *
 * Coordinates: ONE global space per OS. Hyprland: layout (logical) px — the
 * space hyprctl monitors x/y and clients at/size use. Windows: physical px
 * (the worker is DPI aware, so monitor rects, window rects, clicks and
 * captures agree on mixed-DPI desks). Monitor numbering for humans is NOT
 * the OS order: map monitors() through screen-map.ts (Screen 1..N, left to
 * right, owner-editable).
 *
 * Errors: an unsupported OS throws DesktopUnsupportedError (code
 * DESKTOP_UNSUPPORTED) with a sentence that can be spoken / returned as-is.
 * A missing helper binary (ydotool, wtype) throws with an install hint.
 */

import type { ScreenMonitor } from "../screen-map.js";

export type DesktopPlatform = "hyprland" | "sway" | "windows" | "macos" | "unsupported";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowRef {
  /** Hyprland address ("0x55…") / Windows HWND (decimal string). */
  id: string;
  /** Hyprland class / Windows process name (lower-case, no ".exe"). */
  app: string;
  title: string;
  pid?: number;
  /** ScreenMonitor.id the window is on. */
  monitorId?: string;
  /** Global rect (see coordinate note above). */
  rect?: Rect;
  focused?: boolean;
  minimized?: boolean;
  maximized?: boolean;
}

export interface LaunchSpec {
  /** Executable (Linux: binary on PATH, Windows: exe name or path). No shell. */
  command: string;
  args: string[];
  /** Matches the launched window's app (class / process name). */
  matchApp?: RegExp;
  /** Human name for replies ("Chrome", "Google Calendar"). */
  label: string;
}

export type PlacePosition = "maximized" | "left-half" | "right-half" | "keep";

export type MouseButton = "left" | "right" | "middle";

export type DesktopCapability =
  | "monitors"
  | "list_windows"
  | "launch"
  | "window_ops"
  | "click_at"
  | "type"
  | "key"
  | "scroll"
  | "screenshot";

export interface ScreenshotResult {
  path: string;
  /** What was captured, in global coordinates (whole monitor when region is omitted). */
  region?: Rect;
  width?: number;
  height?: number;
}

export interface DesktopAdapter {
  readonly platform: DesktopPlatform;
  readonly supported: boolean;
  /** Why not supported (spoken / returned as-is). */
  readonly reason?: string;
  readonly capabilities: ReadonlySet<DesktopCapability>;

  // ── perceive ──────────────────────────────────────────────────────────────
  monitors(): Promise<ScreenMonitor[]>;
  /** Visible top-level windows, most recently focused first. */
  listWindows(): Promise<WindowRef[]>;
  /** Fresh rect of one window (undefined when it is gone). */
  windowRect(w: WindowRef): Promise<Rect | undefined>;
  /**
   * PNG capture. `region` (global coords) wins over `monitorId`; neither =
   * every monitor. `out` defaults to a temp file the caller owns.
   */
  screenshot(opts?: { region?: Rect; monitorId?: string; out?: string }): Promise<ScreenshotResult>;

  // ── windows ───────────────────────────────────────────────────────────────
  launch(
    spec: LaunchSpec,
    opts: { monitor?: ScreenMonitor; position?: PlacePosition; timeoutMs?: number },
  ): Promise<{ window?: WindowRef; pid?: number; note?: string }>;
  focus(w: WindowRef): Promise<void>;
  maximize(w: WindowRef): Promise<void>;
  fullscreen(w: WindowRef): Promise<void>;
  minimize(w: WindowRef): Promise<void>;
  close(w: WindowRef): Promise<void>;
  moveToMonitor(w: WindowRef, monitor: ScreenMonitor, position: PlacePosition): Promise<void>;

  // ── input ─────────────────────────────────────────────────────────────────
  /** Click at global coordinates. */
  clickAt(x: number, y: number, opts?: { button?: MouseButton; double?: boolean }): Promise<void>;
  /** Type text into the focused widget (layout-independent where the OS allows). */
  typeText(text: string, opts?: { window?: WindowRef }): Promise<void>;
  /** Key or chord: "enter", "ctrl+l", "super+shift+s", "alt+f4". */
  key(combo: string, opts?: { window?: WindowRef }): Promise<void>;
  /** Wheel notches: dy > 0 scrolls down, dx > 0 right. Moves the pointer to (x, y) first when given. */
  scroll(opts: { dy?: number; dx?: number; x?: number; y?: number }): Promise<void>;
}

/** @deprecated name kept for early callers; use DesktopAdapter. */
export type DesktopActionAdapter = DesktopAdapter;

export class DesktopUnsupportedError extends Error {
  readonly code = "DESKTOP_UNSUPPORTED" as const;
  constructor(
    readonly platform: DesktopPlatform,
    message: string,
  ) {
    super(message);
    this.name = "DesktopUnsupportedError";
  }
}

export const ALL_CAPABILITIES: ReadonlySet<DesktopCapability> = new Set<DesktopCapability>([
  "monitors",
  "list_windows",
  "launch",
  "window_ops",
  "click_at",
  "type",
  "key",
  "scroll",
  "screenshot",
]);

/** Parsed key chord ("ctrl+shift+t" → { mods: ["ctrl","shift"], key: "t" }). */
export interface KeyChord {
  mods: Array<"ctrl" | "shift" | "alt" | "super">;
  key: string;
}

const MOD_ALIASES: Record<string, KeyChord["mods"][number]> = {
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  opt: "alt",
  super: "super",
  win: "super",
  windows: "super",
  meta: "super",
  cmd: "super",
  command: "super",
  mod: "super",
};

const KEY_ALIASES: Record<string, string> = {
  return: "enter",
  esc: "escape",
  del: "delete",
  bksp: "backspace",
  pgup: "pageup",
  "page up": "pageup",
  pgdn: "pagedown",
  "page down": "pagedown",
  spacebar: "space",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
};

export function parseKeyChord(combo: string): KeyChord {
  const parts = String(combo ?? "")
    .toLowerCase()
    .split(/\s*[+,]\s*|\s+(?=[a-z0-9])/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) throw new Error("key: empty chord");
  const mods: KeyChord["mods"] = [];
  let key = "";
  for (const p of parts) {
    const m = MOD_ALIASES[p];
    if (m && !mods.includes(m)) mods.push(m);
    else if (!m) key = KEY_ALIASES[p] ?? p;
  }
  if (!key) {
    // "ctrl" alone: press the modifier itself.
    key = mods.pop()!;
  }
  return { mods, key };
}

/** An adapter whose every call fails with the same clear reason. */
export function unsupportedAdapter(platform: DesktopPlatform, reason: string): DesktopAdapter {
  const fail = async (): Promise<never> => {
    throw new DesktopUnsupportedError(platform, reason);
  };
  return {
    platform,
    supported: false,
    reason,
    capabilities: new Set(),
    monitors: fail,
    listWindows: fail,
    windowRect: fail,
    screenshot: fail,
    launch: fail,
    focus: fail,
    maximize: fail,
    fullscreen: fail,
    minimize: fail,
    close: fail,
    moveToMonitor: fail,
    clickAt: fail,
    typeText: fail,
    key: fail,
    scroll: fail,
  };
}

let override: DesktopAdapter | null = null;
let cached: DesktopAdapter | null = null;

/** Tests (and e2e harnesses) swap the adapter. */
export function setDesktopAdapterForTests(a: DesktopAdapter | null): void {
  override = a;
  cached = null;
}
/** @deprecated alias. */
export const setDesktopActionAdapterForTests = setDesktopAdapterForTests;

/** The adapter for this host (cached). */
export async function getDesktopAdapter(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<DesktopAdapter> {
  if (override) return override;
  if (cached) return cached;
  cached = await detectDesktopAdapter(env, platform);
  return cached;
}
/** @deprecated alias. */
export const getDesktopActionAdapter = getDesktopAdapter;

export async function detectDesktopAdapter(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<DesktopAdapter> {
  if (platform === "win32") {
    const { createWindowsAdapter } = await import("./windows.js");
    return createWindowsAdapter();
  }
  if (platform === "darwin") {
    const { createMacosAdapter } = await import("./macos.js");
    return createMacosAdapter();
  }
  if (platform === "linux") {
    if (env.HYPRLAND_INSTANCE_SIGNATURE && env.XDG_RUNTIME_DIR) {
      const { createHyprlandAdapter } = await import("./hyprland.js");
      return createHyprlandAdapter();
    }
    if (env.SWAYSOCK && env.WAYLAND_DISPLAY) {
      // sway.ts ships with the desktop-operator branch; indirect specifier so
      // this file compiles (and degrades cleanly) without it.
      const spec = "./sway.js";
      try {
        const mod = (await import(spec)) as { createSwayAdapter?: () => DesktopAdapter };
        if (mod.createSwayAdapter) return mod.createSwayAdapter();
      } catch {
        /* fall through */
      }
    }
    return unsupportedAdapter(
      "unsupported",
      "Desktop control on Linux needs a Hyprland session (HYPRLAND_INSTANCE_SIGNATURE is not set).",
    );
  }
  return unsupportedAdapter("unsupported", `Desktop control is not supported on ${platform}.`);
}
