/**
 * Desktop orb for the InfiniBot desktop app (Windows / macOS / Linux X11).
 *
 * Same feature as the Hyprland orb shell (extensions/infinibot-overlay/
 * orb-shell.py), built on Electron:
 *   - global shortcuts from <stateDir>/desktop-orb.json (Setup › Desktop orb),
 *     re-read when the file changes; OFF unless `enabled`
 *   - the orb: a frameless, transparent, always-on-top window over the
 *     gateway's /orb.html (pinned agents → voice call, quick voice actions,
 *     lasso send sheet); dragged by its header, Esc / close hides it
 *   - the lasso: freeze-frame — the display under the cursor is captured on
 *     the hotkey (desktopCapturer), shown dimmed full-screen, the user draws a
 *     loop, the page masks the frame to the loop and hands the clip to the orb.
 *     Nothing is written to disk; the frame is dropped when the lasso closes.
 *   - data cards: a click-through window (top-right) over /orb.html#mode=cards
 *     that listens for the gateway's desktopOrb.cards event.
 *   - Skydive acting: when the agent acts on a screen region (the page relays
 *     the gateway's desktopOrb.action event as op "act"), the orb shrinks to
 *     its compact strip, glides next to the target (orb-dock.ts: never over
 *     it, inside the work area, on the target's display) and a click-through
 *     ring window draws a gold ring on the target until the action ends; then
 *     the orb glides back to where it was.
 *
 * On Hyprland the gateway owns all of this (layer-shell); this module stays off.
 */

import {
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  shell,
  type Display,
  type IpcMainEvent,
} from "electron";
import fs from "fs";
import path from "path";
import { dockPlacement, glideAt, glideDuration, ringRectOnDisplay, sanitizeRect, type DisplayLite, type Rect } from "./orb-dock";

export interface OrbSettingsLite {
  enabled: boolean;
  hotkey: string;
  lassoEnabled: boolean;
  lassoHotkey: string;
  overlays?: { enabled?: boolean };
}

const ORB_W = 440;
const ORB_H = 560;
/** Compact "acting" strip (the page switches layout below 220 px of height). */
export const ORB_DOCK_W = 388;
export const ORB_DOCK_H = 164;
/** After the last action ends, the orb glides home after this long. */
const UNDOCK_AFTER_MS = 2200;

/** "Super+Shift+X" (settings) → Electron accelerator. */
export function toAccelerator(combo: string): string {
  return String(combo || "")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const l = p.toLowerCase();
      if (l === "super" || l === "meta" || l === "win" || l === "cmd" || l === "command") return "Super";
      if (l === "ctrl" || l === "control") return "Control";
      if (l === "alt" || l === "option") return "Alt";
      if (l === "shift") return "Shift";
      if (l === "space") return "Space";
      if (l === "return" || l === "enter") return "Enter";
      return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
    })
    .join("+");
}

export function readOrbSettings(stateDir: string): OrbSettingsLite | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, "desktop-orb.json"), "utf-8")) as Partial<OrbSettingsLite>;
    return {
      enabled: raw.enabled === true,
      hotkey: typeof raw.hotkey === "string" ? raw.hotkey : process.platform === "darwin" ? "Alt+Space" : process.platform === "win32" ? "Ctrl+Alt+Space" : "Super+Space",
      lassoEnabled: raw.lassoEnabled !== false,
      lassoHotkey: typeof raw.lassoHotkey === "string" ? raw.lassoHotkey : "Super+Shift+X",
      overlays: { enabled: raw.overlays?.enabled === true },
    };
  } catch {
    return null;
  }
}

/** URL fragment with the gateway credential: token, or password on password-auth gateways. */
function readGatewayAuthFragment(stateDir: string): string {
  const q = new URLSearchParams();
  let token = process.env.INFINIBOT_GATEWAY_TOKEN ?? "";
  let password = process.env.INFINIBOT_GATEWAY_PASSWORD ?? "";
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(stateDir, "infinibot.json"), "utf-8")) as {
      gateway?: { auth?: { token?: string; password?: string } };
    };
    token ||= cfg.gateway?.auth?.token ?? "";
    password ||= cfg.gateway?.auth?.password ?? "";
  } catch {
    /* no config: unauthenticated local gateway */
  }
  q.set("token", token);
  if (password) q.set("password", password);
  return q.toString();
}

export interface DesktopOrbHandle {
  status(): { orb: boolean; lasso: boolean; error?: string };
  /** Same as the hotkeys (tray menu, tests). */
  toggle(): void;
  lasso(): Promise<void>;
  /** Tests / headless: run the lasso on a given frame instead of a capture. */
  lassoWithFrame(frame: string): Promise<void>;
  windows(): { orb: BrowserWindow | null; cards: BrowserWindow | null; lasso: BrowserWindow[]; rings: BrowserWindow[] };
  /** Tests / harness: same as the page's "act" op. */
  act(msg: Record<string, unknown>): void;
  /** Tests: docked state. */
  dockState(): { docked: boolean; home: Rect | null; target: Rect | null };
  dispose(): void;
}

/**
 * Start the desktop orb. `gatewayUrl` = http://127.0.0.1:<port>; `isReady` tells
 * whether the gateway answers (the orb page needs it).
 */
export function initDesktopOrb(opts: { gatewayUrl: string; stateDir: string; isReady: () => boolean; preloadDir: string; log?: (m: string) => void }): DesktopOrbHandle {
  const log = opts.log ?? (() => undefined);
  const onHyprland = process.platform === "linux" && Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE);
  let orb: BrowserWindow | null = null;
  let cards: BrowserWindow | null = null;
  const lassoWins: BrowserWindow[] = [];
  let clip: unknown = null;
  let mode = "orb";
  let dragTimer: NodeJS.Timeout | null = null;
  let registered = { orb: false, lasso: false, error: undefined as string | undefined };
  let current: OrbSettingsLite | null = null;
  // Skydive acting
  const ringWins = new Map<number, BrowserWindow>();
  let glideTimer: NodeJS.Timeout | null = null;
  let undockTimer: NodeJS.Timeout | null = null;
  const ringTimers = new Map<string, NodeJS.Timeout>();
  /** Where the orb was before it docked (null = not docked). */
  let home: Rect | null = null;
  let dockTarget: Rect | null = null;
  let activeAct: string | null = null;

  const pageUrl = (hash: string) => `${opts.gatewayUrl}/orb.html#${readGatewayAuthFragment(opts.stateDir)}&host=electron${hash}`;
  const send = (win: BrowserWindow | null, msg: unknown) => {
    if (win && !win.isDestroyed()) win.webContents.send("orb:host", msg);
  };

  function cursorDisplay(): Display {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  }

  function ensureOrb(): BrowserWindow {
    if (orb && !orb.isDestroyed()) return orb;
    orb = new BrowserWindow({
      width: ORB_W,
      height: ORB_H,
      frame: false,
      transparent: true,
      resizable: false,
      show: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      backgroundColor: "#00000000",
      title: "InfiniBot Orb",
      webPreferences: {
        preload: path.join(opts.preloadDir, "orb-preload.js"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        // Voice calls: the mic's AudioContext is made after the tap (once the
        // mic + voice detector are ready) and must still start.
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    orb.setAlwaysOnTop(true, "screen-saver");
    orb.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Only our own page; anything else opens in the browser.
    orb.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    orb.webContents.on("will-navigate", (e, url) => {
      if (!url.startsWith(opts.gatewayUrl)) {
        e.preventDefault();
        if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      }
    });
    orb.webContents.session.setPermissionRequestHandler((wc, permission, cb) => {
      cb(wc === orb?.webContents && (permission === "media" || permission === "clipboard-sanitized-write"));
    });
    orb.on("blur", () => {
      /* stays open: calls continue while the user works */
    });
    void orb.loadURL(pageUrl(""));
    return orb;
  }

  function showOrb(nextMode = "orb"): void {
    if (!opts.isReady()) return log("[orb] gateway not ready yet");
    const w = ensureOrb();
    mode = nextMode;
    stopGlide();
    home = null;
    dockTarget = null;
    const d = cursorDisplay().workArea;
    // Centred a little above the middle of the cursor's display, never off it.
    w.setBounds({
      x: Math.round(d.x + Math.max(0, (d.width - ORB_W) / 2)),
      y: Math.round(d.y + Math.max(0, (d.height - ORB_H) * 0.38)),
      width: ORB_W,
      height: ORB_H,
    });
    w.show();
    w.focus();
    send(w, { type: "state", mode, visible: true, clip, share: false });
    send(w, { type: "shown", mode });
  }

  function hideOrb(): void {
    stopDrag();
    stopGlide();
    clearRing();
    home = null;
    dockTarget = null;
    if (orb && !orb.isDestroyed()) orb.hide();
    send(orb, { type: "hidden" });
  }

  function toggleOrb(): void {
    if (orb && !orb.isDestroyed() && orb.isVisible()) hideOrb();
    else showOrb("orb");
  }

  function stopDrag(): void {
    if (dragTimer) clearInterval(dragTimer);
    dragTimer = null;
  }

  function startDrag(): void {
    if (!orb) return;
    stopDrag();
    // The user moved it: it stays where they put it (no glide home).
    stopGlide();
    if (undockTimer) clearTimeout(undockTimer);
    undockTimer = null;
    home = null;
    const start = screen.getCursorScreenPoint();
    const [wx, wy] = orb.getPosition();
    dragTimer = setInterval(() => {
      if (!orb || orb.isDestroyed()) return stopDrag();
      const p = screen.getCursorScreenPoint();
      orb.setPosition(wx + p.x - start.x, wy + p.y - start.y);
    }, 16);
  }

  // ── Skydive: glide to the action + ring ────────────────────────────────
  function displaysLite(): DisplayLite[] {
    return screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea }));
  }

  /** Targets come in screen pixels; Windows reports physical px (UIA), Electron wants DIP. */
  function toDip(r: Rect): Rect {
    if (process.platform !== "win32") return r;
    try {
      return screen.screenToDipRect(null, r);
    } catch {
      return r;
    }
  }

  function stopGlide(): void {
    if (glideTimer) clearInterval(glideTimer);
    glideTimer = null;
  }

  /** Eased move of the orb window (~60 fps); instant with reduced motion. */
  function glideTo(to: { x: number; y: number }, size: { width: number; height: number }, reduced: boolean): void {
    const w = orb;
    if (!w || w.isDestroyed()) return;
    stopGlide();
    const [fx, fy] = w.getPosition();
    const from = { x: fx, y: fy };
    w.setSize(size.width, size.height);
    if (reduced) {
      w.setBounds({ ...to, ...size });
      return;
    }
    const duration = glideDuration(from, to);
    const t0 = Date.now();
    glideTimer = setInterval(() => {
      if (!w || w.isDestroyed()) return stopGlide();
      const t = Date.now() - t0;
      const p = glideAt(from, to, t, duration);
      w.setBounds({ ...p, ...size });
      if (t >= duration) stopGlide();
    }, 16);
  }

  function ensureRing(displayId: number): BrowserWindow | null {
    const existing = ringWins.get(displayId);
    if (existing && !existing.isDestroyed()) return existing;
    const d = screen.getAllDisplays().find((x) => x.id === displayId);
    if (!d) return null;
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: "#00000000",
      title: "InfiniBot action ring",
      webPreferences: { preload: path.join(opts.preloadDir, "ring-preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    void win.loadFile(path.join(opts.preloadDir, "..", "src", "renderer", "ring.html")).then(() => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on("closed", () => ringWins.delete(displayId));
    ringWins.set(displayId, win);
    return win;
  }

  function ringSend(win: BrowserWindow, m: unknown): void {
    const go = () => !win.isDestroyed() && win.webContents.send("ring:msg", m);
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", go);
    else go();
  }

  function clearRing(id?: string): void {
    for (const w of ringWins.values()) if (!w.isDestroyed()) ringSend(w, { type: "clear", ...(id ? { id } : {}) });
    if (id) {
      const t = ringTimers.get(id);
      if (t) clearTimeout(t);
      ringTimers.delete(id);
    } else {
      for (const t of ringTimers.values()) clearTimeout(t);
      ringTimers.clear();
    }
  }

  function undock(reduced: boolean): void {
    if (undockTimer) clearTimeout(undockTimer);
    undockTimer = null;
    dockTarget = null;
    activeAct = null;
    const back = home;
    home = null;
    if (back && orb && !orb.isDestroyed()) glideTo({ x: back.x, y: back.y }, { width: back.width, height: back.height }, reduced);
    send(orb, { type: "event", event: "dock", payload: { docked: false } });
  }

  /** The page's "act" op (relayed desktopOrb.action), also used by tests. */
  function onAct(msg: Record<string, unknown>): void {
    const phase = String(msg.phase ?? "");
    const id = String(msg.id ?? msg.toolCallId ?? "act");
    const reduced = msg.reducedMotion === true;
    if (phase === "clear") {
      clearRing();
      if (home) undock(reduced);
      return;
    }
    if (phase === "end") {
      const hold = Math.max(0, Math.min(60_000, Number(msg.holdMs) || 0));
      const raw = sanitizeRect(msg.target);
      if (raw && hold > 0) showRing(id, toDip(raw), String(msg.label ?? ""), msg.point === true, reduced);
      const t = setTimeout(() => clearRing(id), hold || 450);
      ringTimers.set(id, t);
      if (activeAct === id) activeAct = null;
      if (undockTimer) clearTimeout(undockTimer);
      undockTimer = setTimeout(() => {
        if (!activeAct) undock(reduced);
      }, Math.max(UNDOCK_AFTER_MS, hold));
      return;
    }
    if (phase !== "start") return;
    const raw = sanitizeRect(msg.target);
    if (!raw) return; // label-only actions: the page shows the line, nothing moves
    const target = toDip(raw);
    activeAct = id;
    if (undockTimer) clearTimeout(undockTimer);
    undockTimer = null;
    showRing(id, target, String(msg.label ?? ""), msg.point === true, reduced);
    if (!opts.isReady()) return;
    const w = ensureOrb();
    if (!home) {
      const b = w.isVisible() ? w.getBounds() : null;
      home = b ?? { ...centeredBounds(), width: ORB_W, height: ORB_H };
    }
    if (!w.isVisible()) w.showInactive(); // never steal focus from the app being driven
    dockTarget = target;
    const p = dockPlacement({ target, orb: { width: ORB_DOCK_W, height: ORB_DOCK_H }, displays: displaysLite() });
    glideTo({ x: p.x, y: p.y }, { width: ORB_DOCK_W, height: ORB_DOCK_H }, reduced);
    send(w, { type: "event", event: "dock", payload: { docked: true, side: p.side } });
  }

  function showRing(id: string, target: Rect, label: string, point: boolean, reduced: boolean): void {
    const all = displaysLite();
    for (const d of all) {
      const local = ringRectOnDisplay(target, d);
      if (!local) continue;
      const win = ensureRing(d.id);
      if (win) ringSend(win, { type: "show", id, rect: local, label: label.slice(0, 60), point, reducedMotion: reduced });
    }
    const prev = ringTimers.get(id);
    if (prev) clearTimeout(prev);
    // Safety: a start without an end never leaves a ring behind.
    ringTimers.set(id, setTimeout(() => clearRing(id), 30_000));
  }

  function centeredBounds(): { x: number; y: number } {
    const d = cursorDisplay().workArea;
    return { x: Math.round(d.x + Math.max(0, (d.width - ORB_W) / 2)), y: Math.round(d.y + Math.max(0, (d.height - ORB_H) * 0.38)) };
  }

  // ── lasso (freeze-frame) ───────────────────────────────────────────────
  async function startLasso(frameOverride?: string): Promise<void> {
    if (lassoWins.length) return;
    hideOrb();
    await new Promise((r) => setTimeout(r, 120));
    const d = cursorDisplay();
    const scale = d.scaleFactor || 1;
    let frame: string;
    if (frameOverride) frame = frameOverride;
    else try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: Math.round(d.size.width * scale), height: Math.round(d.size.height * scale) },
      });
      const src = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
      if (!src) throw new Error("no screen source");
      frame = src.thumbnail.toDataURL();
    } catch (e) {
      // macOS: Screen Recording permission missing → tell the user in the orb.
      showOrb("lasso");
      send(orb, { type: "clip-error", error: `Screen capture is not allowed (${String((e as Error).message ?? e)}). On macOS: System Settings › Privacy & Security › Screen Recording › InfiniBot.` });
      return;
    }
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      transparent: false,
      fullscreenable: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#000000",
      webPreferences: {
        preload: path.join(opts.preloadDir, "lasso-preload.js"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    lassoWins.push(win);
    win.on("closed", () => {
      const i = lassoWins.indexOf(win);
      if (i >= 0) lassoWins.splice(i, 1);
    });
    await win.loadFile(path.join(opts.preloadDir, "..", "src", "renderer", "lasso.html"));
    win.webContents.send("lasso:init", { frame, width: d.bounds.width, height: d.bounds.height });
    win.show();
    win.focus();
  }

  function closeLasso(): void {
    for (const w of [...lassoWins]) if (!w.isDestroyed()) w.close();
  }

  // ── cards (click-through) ───────────────────────────────────────────────
  function ensureCards(): void {
    if (cards && !cards.isDestroyed()) return;
    if (!opts.isReady()) return;
    const d = screen.getPrimaryDisplay().workArea;
    cards = new BrowserWindow({
      x: d.x + d.width - 440,
      y: d.y + 56,
      width: 430,
      height: Math.min(900, d.height - 80),
      frame: false,
      transparent: true,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: { preload: path.join(opts.preloadDir, "orb-preload.js"), contextIsolation: true, sandbox: true },
    });
    cards.setAlwaysOnTop(true, "screen-saver");
    cards.setIgnoreMouseEvents(true, { forward: true });
    void cards.loadURL(pageUrl("&mode=cards")).then(() => cards?.showInactive());
  }

  // ── IPC from the pages ──────────────────────────────────────────────────
  const onOrbMsg = (e: IpcMainEvent, raw: string) => {
    let msg: { op?: string; [k: string]: unknown };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    const fromOrb = orb && e.sender === orb.webContents;
    const fromCards = cards && e.sender === cards.webContents;
    if (fromCards) {
      if (msg.op === "cards-empty") cards?.hide();
      else if (msg.op === "hello") cards?.showInactive();
      return;
    }
    if (!fromOrb) return;
    switch (msg.op) {
      case "hello":
        send(orb, { type: "state", mode, visible: Boolean(orb?.isVisible()), clip, share: false });
        break;
      case "close":
        hideOrb();
        break;
      case "drag-start":
        startDrag();
        break;
      case "drag-end":
        stopDrag();
        break;
      case "resize": {
        const w = Math.max(240, Math.min(900, Number(msg.w) || ORB_W));
        const h = Math.max(120, Math.min(1000, Number(msg.h) || ORB_H));
        orb?.setSize(w, h);
        break;
      }
      case "lasso":
        void startLasso();
        break;
      case "clip-done":
        clip = null;
        mode = "orb";
        break;
      case "mode":
        mode = String(msg.mode ?? "orb");
        break;
      case "act":
        onAct(msg);
        break;
      case "open-external":
        if (typeof msg.url === "string" && /^https?:\/\//.test(msg.url)) void shell.openExternal(msg.url);
        break;
      default:
        break; // keyboard / share: Hyprland-only ops
    }
  };
  const onLassoDone = (_e: IpcMainEvent, result: { dataUrl?: string; width?: number; height?: number; bbox?: unknown } | null) => {
    closeLasso();
    if (!result?.dataUrl) return;
    clip = { ...result, source: "lasso", privateHidden: 0, capturedAt: Date.now() };
    showOrb("lasso");
  };
  const onLassoCancel = () => closeLasso();
  ipcMain.on("orb:msg", onOrbMsg);
  ipcMain.on("lasso:done", onLassoDone);
  ipcMain.on("lasso:cancel", onLassoCancel);

  // ── shortcuts from the settings file ────────────────────────────────────
  function apply(): void {
    const s = readOrbSettings(opts.stateDir);
    if (JSON.stringify(s) === JSON.stringify(current)) return;
    current = s;
    globalShortcut.unregisterAll();
    registered = { orb: false, lasso: false, error: undefined };
    if (onHyprland || !s?.enabled) {
      if (orb && !orb.isDestroyed()) orb.hide();
      return;
    }
    try {
      registered.orb = globalShortcut.register(toAccelerator(s.hotkey), toggleOrb);
      if (s.lassoEnabled) registered.lasso = globalShortcut.register(toAccelerator(s.lassoHotkey), () => void startLasso());
      if (!registered.orb) registered.error = `${s.hotkey} is taken by another app — pick another in Setup › Desktop orb`;
    } catch (e) {
      registered.error = String((e as Error).message ?? e);
    }
    if (s.overlays?.enabled) ensureCards();
    else if (cards && !cards.isDestroyed()) cards.hide();
    log(`[orb] shortcuts orb=${registered.orb} lasso=${registered.lasso}${registered.error ? ` (${registered.error})` : ""}`);
  }
  apply();
  const file = path.join(opts.stateDir, "desktop-orb.json");
  fs.watchFile(file, { interval: 2000 }, () => apply());

  return {
    status: () => ({ ...registered }),
    toggle: () => toggleOrb(),
    lasso: () => startLasso(),
    lassoWithFrame: (frame: string) => startLasso(frame),
    windows: () => ({ orb, cards, lasso: [...lassoWins], rings: [...ringWins.values()] }),
    act: (m) => onAct(m),
    dockState: () => ({ docked: home !== null, home, target: dockTarget }),
    dispose() {
      fs.unwatchFile(file);
      ipcMain.removeListener("orb:msg", onOrbMsg);
      ipcMain.removeListener("lasso:done", onLassoDone);
      ipcMain.removeListener("lasso:cancel", onLassoCancel);
      globalShortcut.unregisterAll();
      closeLasso();
      stopGlide();
      if (undockTimer) clearTimeout(undockTimer);
      for (const t of ringTimers.values()) clearTimeout(t);
      for (const w of ringWins.values()) if (!w.isDestroyed()) w.destroy();
      for (const w of [orb, cards]) if (w && !w.isDestroyed()) w.destroy();
    },
  };
}
