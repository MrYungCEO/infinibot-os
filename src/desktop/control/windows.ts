/**
 * Windows desktop action adapter — talks to ONE persistent PowerShell worker
 * (scripts/desktop-voice.ps1) over JSON lines. The worker compiles its user32
 * helpers once and is per-monitor DPI aware (v2), so monitor and window rects
 * are physical pixels that agree with each other on mixed-DPI desks.
 *
 * Screen numbering is NOT Windows' \\.\DISPLAYn order: the monitors go
 * through the same canonical left-to-right map (screen-map.ts) as Linux.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import type { ScreenMonitor } from "../screen-map.js";
import {
  ALL_CAPABILITIES,
  parseKeyChord,
  type DesktopAdapter,
  type LaunchSpec,
  type PlacePosition,
  type Rect,
  type WindowRef,
} from "./adapter.js";

/** One request → one response (the worker protocol, minus ids). */
export type WinBridge = (
  op: string,
  args?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export interface WinMonitorRaw {
  device: string;
  x: number;
  y: number;
  width: number;
  height: number;
  dpi?: number;
  scale?: number;
  primary?: boolean;
}

export interface WinWindowRaw {
  hwnd: string | number;
  pid?: number;
  app?: string;
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized?: boolean;
  maximized?: boolean;
  focused?: boolean;
  monitor?: string | null;
}

function scriptPath(): string {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "..", "..", "scripts", "desktop-voice.ps1"),
    path.resolve(here, "..", "..", "..", "..", "scripts", "desktop-voice.ps1"),
    path.resolve(process.cwd(), "scripts", "desktop-voice.ps1"),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[0];
}

/** "\\\\.\\DISPLAY2" → 2 (the number Windows Settings shows). */
export function displayNumber(device: string): number | undefined {
  const m = /(\d+)\s*$/.exec(device);
  return m ? Number(m[1]) : undefined;
}

export function winMonitorToScreen(m: WinMonitorRaw): ScreenMonitor {
  const scale = m.scale && m.scale > 0 ? m.scale : m.dpi ? m.dpi / 96 : 1;
  const n = displayNumber(m.device);
  return {
    id: m.device,
    ...(n !== undefined ? { osIndex: n } : {}),
    description: `Display ${n ?? m.device}`,
    x: m.x,
    y: m.y,
    width: m.width,
    height: m.height,
    scale,
    primary: !!m.primary,
  };
}

export function winWindowToRef(w: WinWindowRaw): WindowRef {
  return {
    id: String(w.hwnd),
    app: String(w.app ?? "")
      .toLowerCase()
      .replace(/\.exe$/, ""),
    title: w.title ?? "",
    ...(typeof w.pid === "number" ? { pid: w.pid } : {}),
    ...(w.monitor ? { monitorId: w.monitor } : {}),
    rect: { x: w.x, y: w.y, width: w.width, height: w.height },
    focused: !!w.focused,
    minimized: !!w.minimized,
    maximized: !!w.maximized,
  };
}

/** The real worker: spawned lazily, kept warm, killed after idle. */
export function createPowerShellBridge(
  opts: { idleMs?: number; timeoutMs?: number } = {},
): WinBridge {
  let child: ChildProcessWithoutNullStreams | null = null;
  let buf = "";
  let seq = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<
    number,
    {
      resolve: (v: Record<string, unknown>) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const failAll = (err: Error) => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
  };
  const start = () => {
    const c = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath()],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    c.stdout.setEncoding("utf8");
    c.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          const p = pending.get(Number(msg.id));
          if (!p) continue;
          pending.delete(Number(msg.id));
          clearTimeout(p.timer);
          if (msg.ok === false) p.reject(new Error(String(msg.error ?? "desktop worker error")));
          else p.resolve(msg);
        } catch {
          /* non-JSON noise */
        }
      }
    });
    c.on("exit", () => {
      child = null;
      failAll(new Error("desktop worker exited"));
    });
    c.on("error", (e) => {
      child = null;
      failAll(e);
    });
    child = c;
  };
  return (op, args = {}) =>
    new Promise((resolve, reject) => {
      if (process.platform !== "win32") {
        reject(new Error("the Windows desktop worker only runs on Windows"));
        return;
      }
      if (!child) start();
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => child?.kill(), opts.idleMs ?? 10 * 60_000);
      idle.unref?.();
      const id = ++seq;
      const timer = setTimeout(
        () => {
          pending.delete(id);
          reject(new Error(`desktop worker ${op} timed out`));
        },
        opts.timeoutMs ?? (op === "launch" ? 15_000 : 8_000),
      );
      pending.set(id, { resolve, reject, timer });
      child!.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
}

export function createWindowsAdapter(bridgeIn?: WinBridge): DesktopAdapter {
  let bridge: WinBridge | null = bridgeIn ?? null;
  const call: WinBridge = (op, args) => (bridge ??= createPowerShellBridge())(op, args);
  const hwnd = (w: WindowRef) => ({ hwnd: w.id });

  return {
    platform: "windows",
    supported: true,
    capabilities: ALL_CAPABILITIES,
    async monitors() {
      const res = await call("monitors");
      return ((res.monitors as WinMonitorRaw[] | undefined) ?? []).map(winMonitorToScreen);
    },
    async listWindows() {
      const res = await call("windows");
      // EnumWindows is Z-order: the foreground window first.
      const list = ((res.windows as WinWindowRaw[] | undefined) ?? []).map(winWindowToRef);
      return list.sort((a, b) => Number(!!b.focused) - Number(!!a.focused));
    },
    async launch(spec: LaunchSpec, opts) {
      const res = await call("launch", {
        command: spec.command,
        args: spec.args,
        ...(spec.matchApp ? { matchApp: spec.matchApp.source } : {}),
        timeoutMs: opts.timeoutMs ?? 8_000,
      });
      const raw = res.window as WinWindowRaw | undefined;
      let window = raw ? winWindowToRef(raw) : undefined;
      if (window && opts.monitor) {
        const moved = await call("move", {
          ...hwnd(window),
          device: opts.monitor.id,
          position: opts.position ?? "maximized",
        });
        if (moved.window) window = winWindowToRef(moved.window as WinWindowRaw);
      }
      return {
        ...(window ? { window } : {}),
        ...(typeof res.pid === "number" ? { pid: res.pid } : {}),
        ...(typeof res.note === "string" ? { note: res.note } : {}),
      };
    },
    async focus(w) {
      await call("focus", hwnd(w));
    },
    async maximize(w) {
      await call("maximize", hwnd(w));
    },
    async fullscreen(w) {
      // Win32 has no generic fullscreen; maximized is the closest safe state.
      await call("maximize", hwnd(w));
    },
    async minimize(w) {
      await call("minimize", hwnd(w));
    },
    async close(w) {
      await call("close", hwnd(w));
    },
    async moveToMonitor(w, monitor, position: PlacePosition) {
      await call("move", { ...hwnd(w), device: monitor.id, position });
    },
    async windowRect(w): Promise<Rect | undefined> {
      const res = await call("rect", hwnd(w)).catch(() => null);
      const raw = res?.window as WinWindowRaw | undefined;
      return raw ? { x: raw.x, y: raw.y, width: raw.width, height: raw.height } : undefined;
    },
    async screenshot(opts = {}) {
      const out =
        opts.out ??
        path.join(
          (await import("node:os")).tmpdir(),
          `ib-desk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`,
        );
      const res = await call("screenshot", {
        out,
        ...(opts.region ? { region: opts.region } : {}),
        ...(opts.monitorId ? { device: opts.monitorId } : {}),
      });
      const r = res.region as Rect | undefined;
      return { path: out, ...(r ? { region: r, width: r.width, height: r.height } : {}) };
    },
    async clickAt(x, y, opts = {}) {
      await call("click", {
        x: Math.round(x),
        y: Math.round(y),
        button: opts.button ?? "left",
        double: !!opts.double,
      });
    },
    async typeText(text, opts = {}) {
      await call("type", { text, ...(opts.window ? { hwnd: opts.window.id } : {}) });
    },
    async key(combo, opts = {}) {
      const chord = parseKeyChord(combo);
      await call("key", {
        mods: chord.mods,
        key: chord.key,
        ...(opts.window ? { hwnd: opts.window.id } : {}),
      });
    },
    async scroll(opts) {
      await call("scroll", {
        dy: Math.round(opts.dy ?? 0),
        dx: Math.round(opts.dx ?? 0),
        ...(typeof opts.x === "number" && typeof opts.y === "number"
          ? { x: Math.round(opts.x), y: Math.round(opts.y) }
          : {}),
      });
    },
  };
}

/** @deprecated alias. */
export const createWindowsActionAdapter = createWindowsAdapter;
