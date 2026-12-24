/**
 * Sway / wlroots DesktopAdapter. It speaks the i3/sway IPC protocol straight
 * to $SWAYSOCK, with no swaymsg process per call.
 *
 * Two uses:
 *   - owners on sway (same Wayland model as Hyprland: layout px are global coords)
 *   - the operator's nested HEADLESS test compositor (WLR_BACKENDS=headless), so
 *     e2e runs never touch the owner's Hyprland session.
 *
 * Input:
 *   pointer  `seat - cursor set X Y` + `cursor press/release button1`
 *            (button4/5 = wheel), compositor-native, no uinput
 *   keys     wtype (virtual-keyboard protocol) on this compositor's WAYLAND_DISPLAY
 *   capture  grim (-o output / -g region)
 */

import { execFile, spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";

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

const MAGIC = Buffer.from("i3-ipc");
export const SWAY_IPC = { RUN_COMMAND: 0, GET_WORKSPACES: 1, GET_OUTPUTS: 3, GET_TREE: 4 } as const;

export type SwayIpcFn = (type: number, payload?: string) => Promise<unknown>;

/** One request/response over the sway socket (new connection per call: ~1 ms). */
export function swayIpc(sock: string): SwayIpcFn {
  return (type, payload = "") =>
    new Promise((resolve, reject) => {
      const c = net.createConnection(sock);
      const body = Buffer.from(payload, "utf8");
      const head = Buffer.alloc(14);
      MAGIC.copy(head, 0);
      head.writeUInt32LE(body.length, 6);
      head.writeUInt32LE(type, 10);
      let buf = Buffer.alloc(0);
      const timer = setTimeout(() => {
        c.destroy();
        reject(new Error("sway ipc timeout"));
      }, 4_000);
      c.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      c.on("data", (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        if (buf.length >= 14) {
          const len = buf.readUInt32LE(6);
          if (buf.length >= 14 + len) {
            clearTimeout(timer);
            c.end();
            try {
              resolve(JSON.parse(buf.subarray(14, 14 + len).toString("utf8")));
            } catch (e) {
              reject(e);
            }
          }
        }
      });
      c.write(Buffer.concat([head, body]));
    });
}

export interface SwayNode {
  id: number;
  type: string;
  name: string | null;
  app_id?: string | null;
  pid?: number;
  focused?: boolean;
  rect: Rect;
  window_properties?: { class?: string; title?: string };
  nodes?: SwayNode[];
  floating_nodes?: SwayNode[];
  fullscreen_mode?: number;
  visible?: boolean;
  output?: string;
}

export interface SwayOutput {
  name: string;
  make?: string;
  model?: string;
  active: boolean;
  focused?: boolean;
  rect: Rect;
  scale?: number;
}

/** Leaf windows of a sway tree, with the output each one is on. */
export function swayWindows(tree: SwayNode): Array<SwayNode & { output: string }> {
  const out: Array<SwayNode & { output: string }> = [];
  const walk = (n: SwayNode, output: string) => {
    const o = n.type === "output" ? (n.name ?? output) : output;
    const kids = [...(n.nodes ?? []), ...(n.floating_nodes ?? [])];
    if ((n.type === "con" || n.type === "floating_con") && !kids.length && n.pid) {
      out.push({ ...n, output: o });
    }
    for (const k of kids) walk(k, o);
  };
  walk(tree, "");
  return out;
}

export function swayNodeToRef(n: SwayNode & { output: string }): WindowRef {
  return {
    id: String(n.id),
    app: String(n.app_id || n.window_properties?.class || "").toLowerCase(),
    title: n.name ?? "",
    ...(n.pid ? { pid: n.pid } : {}),
    monitorId: n.output,
    rect: { x: n.rect.x, y: n.rect.y, width: n.rect.width, height: n.rect.height },
    focused: !!n.focused,
    maximized: n.fullscreen_mode === 1,
  };
}

/** wtype args for a chord ("ctrl+s" → -M ctrl -k s -m ctrl). */
export function wtypeChordArgs(combo: string): string[] {
  const { mods, key } = parseKeyChord(combo);
  const KEYS: Record<string, string> = {
    enter: "Return",
    escape: "Escape",
    tab: "Tab",
    space: "space",
    backspace: "BackSpace",
    delete: "Delete",
    home: "Home",
    end: "End",
    pageup: "Prior",
    pagedown: "Next",
    left: "Left",
    right: "Right",
    up: "Up",
    down: "Down",
  };
  const MOD: Record<string, string> = { ctrl: "ctrl", shift: "shift", alt: "alt", super: "logo" };
  const k = KEYS[key] ?? (/^f\d{1,2}$/.test(key) ? key.toUpperCase() : key);
  const args: string[] = [];
  for (const m of mods) args.push("-M", MOD[m]);
  args.push("-k", k);
  for (const m of [...mods].reverse()) args.push("-m", MOD[m]);
  return args;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 5_000, env }, (err) => (err ? reject(err) : resolve())),
  );
}

export function createSwayAdapter(
  opts: { env?: NodeJS.ProcessEnv; ipc?: SwayIpcFn; exec?: typeof run } = {},
): DesktopAdapter {
  const env = opts.env ?? process.env;
  const sock = env.SWAYSOCK ?? "";
  const ipc = opts.ipc ?? swayIpc(sock);
  const exec = opts.exec ?? run;
  const cmd = async (c: string) => {
    const res = (await ipc(SWAY_IPC.RUN_COMMAND, c)) as Array<{ success: boolean; error?: string }>;
    const bad = Array.isArray(res) ? res.find((r) => !r.success) : null;
    if (bad) throw new Error(`sway: ${bad.error ?? "command failed"} (${c})`);
  };
  const tree = async () => (await ipc(SWAY_IPC.GET_TREE)) as SwayNode;
  const outputs = async () =>
    ((await ipc(SWAY_IPC.GET_OUTPUTS)) as SwayOutput[]).filter((o) => o.active);
  const windows = async () => swayWindows(await tree());
  const sel = (w: WindowRef) => `[con_id=${Number(w.id)}]`;

  const toScreen = (o: SwayOutput): ScreenMonitor => ({
    id: o.name,
    ...(o.make ? { make: o.make } : {}),
    ...(o.model ? { model: o.model } : {}),
    x: o.rect.x,
    y: o.rect.y,
    width: o.rect.width,
    height: o.rect.height,
    scale: o.scale ?? 1,
    focused: !!o.focused,
  });

  const adapter: DesktopAdapter & {
    drag(a: { x: number; y: number }, b: { x: number; y: number }): Promise<void>;
  } = {
    platform: "sway",
    supported: true,
    capabilities: ALL_CAPABILITIES,
    async monitors() {
      return (await outputs()).map(toScreen);
    },
    async listWindows() {
      const ws = (await windows()).map(swayNodeToRef);
      return ws.sort((a, b) => Number(!!b.focused) - Number(!!a.focused));
    },
    async windowRect(w) {
      const n = (await windows()).find((x) => String(x.id) === w.id);
      return n ? { ...n.rect } : undefined;
    },
    async screenshot(o = {}) {
      const out =
        o.out ??
        path.join(
          os.tmpdir(),
          `ib-desk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`,
        );
      const args: string[] = [];
      let region = o.region;
      if (region) args.push("-g", `${region.x},${region.y} ${region.width}x${region.height}`);
      else if (o.monitorId) {
        const m = (await outputs()).find((x) => x.name === o.monitorId);
        if (!m) throw new Error(`monitor ${o.monitorId} is not connected`);
        region = { ...m.rect };
        args.push("-o", m.name);
      }
      await exec("grim", [...args, out], env);
      return { path: out, ...(region ? { region } : {}) };
    },
    async launch(spec: LaunchSpec, lo) {
      const before = new Set((await windows()).map((n) => n.id));
      const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore", env });
      child.on("error", () => undefined);
      child.unref();
      const pid = child.pid;
      const deadline = Date.now() + (lo.timeoutMs ?? 8_000);
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 60));
        const fresh = (await windows()).filter((n) => !before.has(n.id));
        const hit =
          fresh.find((n) => n.pid === pid) ??
          fresh.find((n) => (spec.matchApp ? spec.matchApp.test(n.app_id ?? "") : true));
        if (hit) return { window: swayNodeToRef(hit), ...(pid ? { pid } : {}) };
      }
      return { ...(pid ? { pid } : {}), note: `${spec.label} started but no window appeared yet` };
    },
    async focus(w) {
      await cmd(`${sel(w)} focus`);
    },
    async maximize(w) {
      await cmd(`${sel(w)} focus; ${sel(w)} fullscreen enable`);
    },
    async fullscreen(w) {
      await cmd(`${sel(w)} fullscreen enable`);
    },
    async minimize(w) {
      await cmd(`${sel(w)} move scratchpad`);
    },
    async close(w) {
      await cmd(`${sel(w)} kill`);
    },
    async moveToMonitor(w, monitor, position: PlacePosition) {
      await cmd(`${sel(w)} move container to output ${monitor.id}; ${sel(w)} focus`);
      if (position === "maximized") await cmd(`${sel(w)} fullscreen enable`);
    },
    async clickAt(x, y, o = {}) {
      const b = o.button === "right" ? "button3" : o.button === "middle" ? "button2" : "button1";
      const one = `seat - cursor press ${b}; seat - cursor release ${b}`;
      await cmd(
        `seat - cursor set ${Math.round(x)} ${Math.round(y)}; ${one}${o.double ? `; ${one}` : ""}`,
      );
    },
    async typeText(text, o = {}) {
      if (!text) return;
      if (o.window) await cmd(`${sel(o.window)} focus`).catch(() => undefined);
      await exec("wtype", ["--", text], env);
    },
    async key(combo, o = {}) {
      // Keys go to the focused surface: focus the target first. wtype uploads a
      // fresh keymap per run; a short leading delay lets the client apply it.
      if (o.window) await cmd(`${sel(o.window)} focus`).catch(() => undefined);
      await exec("wtype", ["-s", "30", ...wtypeChordArgs(combo)], env);
    },
    /** Pointer drag (sway seat cursor; operator extension, not part of DesktopAdapter). */
    async drag(from: { x: number; y: number }, to: { x: number; y: number }) {
      await cmd(
        `seat - cursor set ${Math.round(from.x)} ${Math.round(from.y)}; seat - cursor press button1; ` +
          `seat - cursor set ${Math.round((from.x + to.x) / 2)} ${Math.round((from.y + to.y) / 2)}; ` +
          `seat - cursor set ${Math.round(to.x)} ${Math.round(to.y)}; seat - cursor release button1`,
      );
    },
    async scroll(o) {
      const parts: string[] = [];
      if (typeof o.x === "number" && typeof o.y === "number")
        parts.push(`seat - cursor set ${Math.round(o.x)} ${Math.round(o.y)}`);
      const dy = Math.round(o.dy ?? 0);
      const dx = Math.round(o.dx ?? 0);
      const notch = (b: string, n: number) => {
        for (let i = 0; i < n; i++)
          parts.push(`seat - cursor press ${b}`, `seat - cursor release ${b}`);
      };
      notch(dy > 0 ? "button5" : "button4", Math.abs(dy));
      notch(dx > 0 ? "button7" : "button6", Math.abs(dx));
      if (parts.length) await cmd(parts.join("; "));
    },
  };
  return adapter;
}
