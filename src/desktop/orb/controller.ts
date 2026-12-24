/**
 * Desktop orb controller (gateway side).
 *
 *   Linux / Hyprland — binds the two hotkeys with `hyprctl keyword bind` to the
 *   orb shell (extensions/infinibot-overlay/orb-shell.py), which hosts the orb
 *   page (/orb.html) as a transparent layer-shell surface, draws the lasso and
 *   shows the "screen shared" pill. Binds are runtime-only: re-applied on every
 *   gateway start, removed when the feature is switched off. A combo the user
 *   already bound in hyprland.conf is never overridden (reported as a conflict).
 *
 *   Windows / macOS — the Electron desktop app registers the same accelerators
 *   with globalShortcut and opens /orb.html in its own frameless window
 *   (apps/desktop/src/orb-window.ts); this controller only serves settings.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import { loadConfig } from "../../config/config.js";
import { resolveGatewayAuth } from "../../gateway/auth.js";
import { isPrimaryOrbGateway, isOrbShellBind } from "./primary-guard.js";
import {
  findBindConflict,
  hyprBindSpec,
  hyprModmask,
  parseHotkey,
  type HyprBindRow,
} from "./hotkey.js";
import { ensureDesktopSessionEnv, type DesktopSessionEnv } from "./session-env.js";
import {
  loadOrbSettings,
  saveOrbSettings,
  mergeOrbSettings,
  type DesktopOrbSettings,
} from "./settings.js";

const MARKER = "orb-shell.py";

export type OrbPlatform = "hyprland" | "electron" | "unsupported";

export interface OrbBindState {
  combo: string;
  spec: string;
  bound: boolean;
  conflict?: string;
  error?: string;
}

export interface OrbStatus {
  settings: DesktopOrbSettings;
  platform: OrbPlatform;
  reason?: string;
  binds: { orb?: OrbBindState; lasso?: OrbBindState };
  shellRunning: boolean;
  deps: { python: boolean; grim: boolean; hyprctl: boolean; shellScript: boolean };
}

let bound: { orb?: string; lasso?: string } = {};
let lastBinds: OrbStatus["binds"] = {};
let session: DesktopSessionEnv | null = null;
type Log = { info?: (m: string) => void; warn?: (m: string) => void };
let log: Log = {};

export function findOrbShellScript(): string {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "..", "..", "extensions", "infinibot-overlay", "orb-shell.py"),
    path.resolve(here, "..", "..", "..", "..", "extensions", "infinibot-overlay", "orb-shell.py"),
    path.resolve(process.cwd(), "extensions", "infinibot-overlay", "orb-shell.py"),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[0];
}

function gatewayPort(): number {
  const n = Number(process.env.INFINIBOT_GATEWAY_PORT);
  return Number.isFinite(n) && n > 0 ? n : 18789;
}

export function orbRuntimeDir(env: DesktopSessionEnv | null): string {
  const runtime = env?.XDG_RUNTIME_DIR ?? process.env.XDG_RUNTIME_DIR ?? "/tmp";
  return path.join(runtime, "infinibot-orb");
}

export function orbConfigPath(env: DesktopSessionEnv | null, port = gatewayPort()): string {
  return path.join(orbRuntimeDir(env), `${port}.json`);
}

function shellEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...(session ?? {}), GDK_BACKEND: "wayland" };
}

function run(
  cmd: string,
  args: string[],
  timeoutMs = 5000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { env: shellEnv(), timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err
          ? typeof (err as { code?: unknown }).code === "number"
            ? (err as { code: number }).code
            : 1
          : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

async function which(bin: string): Promise<boolean> {
  return (await run("sh", ["-c", `command -v ${bin}`])).code === 0;
}

async function hyprKeyword(name: string, value: string): Promise<string> {
  const r = await run("hyprctl", ["keyword", name, value]);
  return (r.stdout || r.stderr).trim();
}

function shellCommand(cmd: string): string {
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  return `python3 ${q(findOrbShellScript())} --config ${q(orbConfigPath(session))} ${cmd}`;
}

/** Write the 0600 runtime file the shell reads (gateway URL + token + privacy lists). */
function writeShellConfig(settings: DesktopOrbSettings): string {
  const cfg = loadConfig();
  const auth = resolveGatewayAuth({ authConfig: cfg.gateway?.auth, env: process.env });
  const port = gatewayPort();
  const file = orbConfigPath(session, port);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const body = {
    gatewayHttp: `http://127.0.0.1:${port}`,
    token: auth.token ?? "",
    password: auth.password ?? "",
    socket: path.join(orbRuntimeDir(session), `${port}.sock`),
    uiPath: "/orb.html",
    denyClasses: settings.privacy.denyClasses,
    denyTitles: settings.privacy.denyTitles,
  };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

/** Make sure the shell's runtime config (privacy lists, token) exists; returns its path. */
export function ensureShellConfig(): string {
  if (!session) detectPlatform();
  const file = orbConfigPath(session);
  if (!fs.existsSync(file)) writeShellConfig(loadOrbSettings());
  return file;
}

async function currentBinds(): Promise<HyprBindRow[]> {
  const r = await run("hyprctl", ["-j", "binds"]);
  try {
    return JSON.parse(r.stdout) as HyprBindRow[];
  } catch {
    return [];
  }
}

async function unbindOurs(): Promise<void> {
  for (const spec of Object.values(bound)) {
    if (spec) await hyprKeyword("unbind", spec);
  }
  bound = {};
}

/**
 * Remove any existing bind on this combo whose command launches an orb-shell
 * (stale binds from other worktrees / ports), so ours replaces rather than
 * duplicates them. Binds that run something else are left alone (conflict).
 */
async function unbindStaleOrbBinds(
  combos: Array<{ spec: string; parsed: ReturnType<typeof parseHotkey> }>,
  existing: HyprBindRow[],
): Promise<void> {
  for (const { spec, parsed } of combos) {
    const mask = hyprModmask(parsed);
    const stale = existing.some(
      (b) =>
        b.modmask === mask &&
        String(b.key).toUpperCase() === parsed.key.toUpperCase() &&
        isOrbShellBind(b, MARKER),
    );
    if (stale) await hyprKeyword("unbind", spec);
  }
}

async function bindOne(combo: string, cmd: string, existing: HyprBindRow[]): Promise<OrbBindState> {
  let parsed;
  try {
    parsed = parseHotkey(combo);
  } catch (e) {
    return { combo, spec: "", bound: false, error: String((e as Error).message ?? e) };
  }
  const spec = hyprBindSpec(parsed);
  const clash = findBindConflict(parsed, existing, MARKER);
  if (clash) {
    return {
      combo,
      spec,
      bound: false,
      conflict: `${combo} is already bound to "${`${clash.dispatcher ?? ""} ${clash.arg ?? ""}`.trim()}" in your Hyprland config`,
    };
  }
  const out = await hyprKeyword("bind", `${spec}, exec, ${shellCommand(cmd)}`);
  if (out !== "ok") return { combo, spec, bound: false, error: out || "hyprctl refused the bind" };
  return { combo, spec, bound: true };
}

/** Glass: let Hyprland blur behind the orb's translucent pixels. Both rule syntaxes (≤0.52 / ≥0.53). */
async function applyLayerRules(): Promise<void> {
  for (const ns of ["infinibot-orb", "infinibot-share-pill"]) {
    const a = await hyprKeyword("layerrule", `blur on, match:namespace ${ns}`);
    if (a !== "ok") await hyprKeyword("layerrule", `blur, ${ns}`);
    const b = await hyprKeyword("layerrule", `ignore_alpha 0.2, match:namespace ${ns}`);
    if (b !== "ok") await hyprKeyword("layerrule", `ignorealpha 0.2, ${ns}`);
  }
}

export function detectPlatform(): { platform: OrbPlatform; reason?: string } {
  if (process.platform === "win32" || process.platform === "darwin") {
    return { platform: "electron", reason: "hotkeys are registered by the InfiniBot desktop app" };
  }
  session = ensureDesktopSessionEnv();
  if (session) return { platform: "hyprland" };
  // Linux X11 / other Wayland desktops: the packaged desktop app (electron/orb-window.js) owns the hotkeys.
  if (process.env.INFINIBOT_LAUNCHED_BY === "electron")
    return { platform: "electron", reason: "hotkeys are registered by the InfiniBot desktop app" };
  return { platform: "unsupported", reason: "no Hyprland session found under $XDG_RUNTIME_DIR" };
}

/**
 * A non-primary gateway must leave nothing behind: drop any bind whose command
 * points at THIS gateway's own orb config (<port>.json) or that we tracked.
 */
async function removeOwnPortBinds(): Promise<void> {
  await unbindOurs();
  const mine = path.basename(orbConfigPath(session));
  for (const b of await currentBinds()) {
    if (!isOrbShellBind(b, MARKER) || !String(b.arg ?? "").includes(mine)) continue;
    const mods = [
      b.modmask & 64 ? "SUPER" : "",
      b.modmask & 4 ? "CTRL" : "",
      b.modmask & 8 ? "ALT" : "",
      b.modmask & 1 ? "SHIFT" : "",
    ].filter(Boolean);
    await hyprKeyword("unbind", `${mods.join(" ")}, ${b.key}`);
  }
}

/** Bind (or unbind) per the saved settings. Safe to call repeatedly. */
export async function applyDesktopOrb(
  settings: DesktopOrbSettings = loadOrbSettings(),
): Promise<OrbStatus["binds"]> {
  const { platform } = detectPlatform();
  if (platform !== "hyprland") return (lastBinds = {});
  // Side/test gateways never touch the owner's hotkeys.
  if (!isPrimaryOrbGateway()) {
    await removeOwnPortBinds();
    return (lastBinds = {});
  }
  await unbindOurs();
  if (!settings.enabled) {
    await shellRequest("shutdown");
    return (lastBinds = {});
  }
  writeShellConfig(settings);
  await applyLayerRules();
  let existing = await currentBinds();
  const toReplace: Array<{ spec: string; parsed: ReturnType<typeof parseHotkey> }> = [];
  for (const c of [settings.hotkey, ...(settings.lassoEnabled ? [settings.lassoHotkey] : [])]) {
    try {
      const parsed = parseHotkey(c);
      toReplace.push({ spec: hyprBindSpec(parsed), parsed });
    } catch {
      /* bindOne reports the parse error */
    }
  }
  await unbindStaleOrbBinds(toReplace, existing);
  existing = existing.filter((b) => !isOrbShellBind(b, MARKER));
  const binds: OrbStatus["binds"] = {};
  binds.orb = await bindOne(settings.hotkey, "toggle", existing);
  if (binds.orb.bound) bound.orb = binds.orb.spec;
  if (settings.lassoEnabled) {
    binds.lasso = await bindOne(settings.lassoHotkey, "lasso", existing);
    if (binds.lasso.bound) bound.lasso = binds.lasso.spec;
  }
  lastBinds = binds;
  log.info?.(
    `[desktop-orb] hotkeys: orb=${binds.orb.bound ? binds.orb.combo : "unbound"} lasso=${binds.lasso?.bound ? binds.lasso.combo : "unbound"}`,
  );
  return binds;
}

/** Talk to the shell (starts it when needed for show/toggle/lasso). */
export async function shellRequest(
  cmd:
    | "toggle"
    | "show"
    | "hide"
    | "lasso"
    | "ping"
    | "status"
    | "shutdown"
    | "share-off"
    | "share-on",
): Promise<Record<string, unknown>> {
  if (!isPrimaryOrbGateway()) return { ok: false, error: "desktop orb is primary-gateway only" };
  if (!session) detectPlatform();
  if (!session) return { ok: false, error: "no desktop session" };
  const file = orbConfigPath(session);
  if (!fs.existsSync(file)) writeShellConfig(loadOrbSettings());
  const r = await run("python3", [findOrbShellScript(), "--config", file, cmd], 12_000);
  try {
    return JSON.parse(r.stdout.trim().split("\n").pop() || "{}") as Record<string, unknown>;
  } catch {
    return { ok: false, error: r.stderr.trim() || `exit ${r.code}` };
  }
}

/** Start the shell daemon detached and wait (≤ 15 s) for its socket. WebKit cold starts can be slow. */
async function startShellDetached(sock: string): Promise<boolean> {
  const { spawn } = await import("node:child_process");
  const cfg = ensureShellConfig();
  const logPath = sock.replace(/\.sock$/, ".log");
  let out: number | "ignore" = "ignore";
  try {
    out = fs.openSync(logPath, "w", 0o600);
  } catch {
    /* no log */
  }
  const child = spawn("python3", [findOrbShellScript(), "--config", cfg, "daemon"], {
    detached: true,
    stdio: ["ignore", out, out],
    env: shellEnv(),
  });
  child.unref();
  if (typeof out === "number") fs.closeSync(out);
  for (let i = 0; i < 150; i++) {
    if (fs.existsSync(sock)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/**
 * Send any op to the shell, starting it first when needed (cards / share pill).
 * Returns the shell's reply, or { ok:false } off Hyprland.
 */
export async function shellRequestRaw(
  msg: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!session) detectPlatform();
  if (!session) return { ok: false, error: "no desktop session" };
  const sock = path.join(orbRuntimeDir(session), `${gatewayPort()}.sock`);
  if (!fs.existsSync(sock) && !(await startShellDetached(sock))) {
    return { ok: false, error: "the orb shell did not start (see the .log next to its socket)" };
  }
  const net = await import("node:net");
  return await new Promise<Record<string, unknown>>((resolve) => {
    let buf = "";
    const s = net.createConnection(sock, () => s.write(JSON.stringify(msg) + "\n"));
    s.setTimeout(5000, () => {
      s.destroy();
      resolve({ ok: false, error: "shell timeout" });
    });
    s.on("data", (d) => {
      buf += d.toString("utf-8");
      if (!buf.includes("\n")) return;
      s.end();
      try {
        resolve(JSON.parse(buf.split("\n")[0]) as Record<string, unknown>);
      } catch {
        resolve({ ok: false, error: "bad shell reply" });
      }
    });
    s.on("error", (e) => resolve({ ok: false, error: String(e) }));
  });
}

/** Send a raw message (event passthrough) to a running shell; never starts one. */
export async function shellEvent(
  event: string,
  payload: unknown,
  opts: { show?: boolean; mode?: string } = {},
): Promise<boolean> {
  if (!session) detectPlatform();
  if (!session) return false;
  const sock = path.join(orbRuntimeDir(session), `${gatewayPort()}.sock`);
  if (!fs.existsSync(sock)) return false;
  const net = await import("node:net");
  return await new Promise<boolean>((resolve) => {
    const s = net.createConnection(sock, () => {
      s.write(
        JSON.stringify({ op: "event", event, payload, show: opts.show, mode: opts.mode }) + "\n",
      );
    });
    s.setTimeout(3000, () => {
      s.destroy();
      resolve(false);
    });
    s.on("data", () => {
      s.end();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });
}

/**
 * Skydive: relay a desktopOrb.action to a running layer-shell orb (op "act").
 * Never starts a shell. The orb page relays the same event when it is loaded;
 * the shell acts once per (phase, id).
 */
export async function shellAct(msg: Record<string, unknown>): Promise<boolean> {
  if (process.platform !== "linux") return false;
  if (!session) detectPlatform();
  if (!session) return false;
  const sock = path.join(orbRuntimeDir(session), `${gatewayPort()}.sock`);
  if (!fs.existsSync(sock)) return false;
  const net = await import("node:net");
  return await new Promise<boolean>((resolve) => {
    const s = net.createConnection(sock, () =>
      s.write(JSON.stringify({ ...msg, op: "act" }) + "\n"),
    );
    s.setTimeout(3000, () => {
      s.destroy();
      resolve(false);
    });
    s.on("data", () => {
      s.end();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });
}

export async function getDesktopOrbStatus(): Promise<OrbStatus> {
  const settings = loadOrbSettings();
  const { platform, reason } = detectPlatform();
  const [python, grim, hyprctlOk] = await Promise.all([
    which("python3"),
    which("grim"),
    which("hyprctl"),
  ]);
  let shellRunning = false;
  if (platform === "hyprland") {
    const sock = path.join(orbRuntimeDir(session), `${gatewayPort()}.sock`);
    shellRunning = fs.existsSync(sock) && (await shellRequest("ping")).ok === true;
  }
  return {
    settings,
    platform,
    reason,
    binds: lastBinds,
    shellRunning,
    deps: { python, grim, hyprctl: hyprctlOk, shellScript: fs.existsSync(findOrbShellScript()) },
  };
}

/** Fields the orb page writes on its own that never touch hotkeys / the shell. */
const PAGE_ONLY_KEYS = new Set(["voiceAgentId", "lassoAutoListen"]);

export async function updateDesktopOrbSettings(patch: unknown): Promise<OrbStatus> {
  const next = saveOrbSettings(mergeOrbSettings(loadOrbSettings(), patch));
  const keys = patch && typeof patch === "object" ? Object.keys(patch) : [];
  // Picking the voice agent from the orb must not unbind/rebind the hotkeys.
  if (keys.length && keys.every((k) => PAGE_ONLY_KEYS.has(k))) return getDesktopOrbStatus();
  await applyDesktopOrb(next);
  (await import("./overlay-cards.js")).syncActivityCards();
  return getDesktopOrbStatus();
}

/** Gateway boot hook: re-bind when the feature is on. Never throws. */
export async function startDesktopOrb(opts: { log?: Log } = {}): Promise<void> {
  log = opts.log ?? {};
  try {
    const settings = loadOrbSettings();
    (await import("./overlay-cards.js")).syncActivityCards();
    if (!isPrimaryOrbGateway()) {
      log.info?.("[desktop-orb] side gateway: not binding desktop hotkeys / spawning orb-shell");
      return;
    }
    if (!settings.enabled) return;
    await applyDesktopOrb(settings);
  } catch (e) {
    log.warn?.(`[desktop-orb] start failed: ${String(e)}`);
  }
}

export async function stopDesktopOrb(): Promise<void> {
  try {
    if (!isPrimaryOrbGateway()) {
      // Never leave binds behind from a side gateway.
      if (!session) detectPlatform();
      if (session) await removeOwnPortBinds();
      return;
    }
    if (session) {
      await unbindOurs();
      await shellRequest("shutdown");
    }
  } catch {
    /* best effort */
  }
}

/** For tests. */
export function __resetDesktopOrbForTest(): void {
  bound = {};
  lastBinds = {};
  session = null;
}
