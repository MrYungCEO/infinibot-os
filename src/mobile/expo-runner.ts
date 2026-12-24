/**
 * Expo Runner — manage a single `expo start` process for the user's
 * mobile companion app and surface its QR / connection URL to the
 * dashboard.
 *
 * The runner mirrors the user's existing `start-tunnel.js` /
 * `start-expo.js` scripts in a user-selected mobile workspace, but instead of
 * inheriting stdio it captures it so we can:
 *   • parse the `exp://...` URL out of Metro's startup banner
 *   • surface lifecycle events (starting → ready → exited)
 *   • write a `.env.local` first so the Expo app boots already pointed
 *     at this gateway with the right token
 *
 * Single-instance: there's exactly one Expo server per gateway. Start first
 * REUSES a healthy `expo start` already serving this project (a second Metro
 * would hit the inotify limit), else runs the project-local expo CLI in a pty
 * (`script -qfc`) inside its own `systemd-run --user` unit on a free port, so
 * it survives gateway restarts and Stop takes the whole tree. Readiness is the
 * manifest answering `expo-platform: ios`; a startup timeout stops it and
 * surfaces the real log + a fix hint.
 */

import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { resolveInfiniBotPackageRootSync } from "../infra/infinibot-root.js";
import { getTailnetHostname } from "../infra/tailscale.js";
import {
  buildExpoStartArgs,
  buildSystemdRunArgs,
  chooseFreePort,
  classifyExpoFailure,
  cleanPtyText,
  findReusableExpoServer,
  isPortFree,
  listTcpListeners,
  probeManifest,
  qrSvg,
  tailscaleIpv4,
  waitForExpoReady,
  type ExpoHintKind,
} from "./expo-server.js";

// ── Types ─────────────────────────────────────────────────────

export type ExpoStatus = "stopped" | "starting" | "ready" | "exited" | "error";

export type ExpoMode = "tunnel" | "lan" | "localhost" | "tailscale";

export interface ExpoState {
  status: ExpoStatus;
  /** The exp:// URL Metro printed (for QR + manual entry). */
  url: string | null;
  /** The HTTP devtools URL (typically http://lan-ip:8081). */
  devUrl: string | null;
  /** The Metro mode used for this run. */
  mode: ExpoMode;
  /** Process id — handy for the UI's "stop" button. */
  pid: number | null;
  /** The last 200 lines of stdout/stderr — surfaces in the dashboard. */
  log: string[];
  /** Wall-clock when the process was started. */
  startedAt: number | null;
  /** Filled in when the process exits, abnormally or otherwise. */
  exitCode: number | null;
  /** Captured error message, if start() rejected. */
  error: string | null;
  /** Project dir Expo is running from. */
  projectDir: string;
  /** A setup hint for the user (e.g. "log this computer in to Expo"), or null. */
  notice?: string | null;
  /** Whether this run started expo-cli with EXPO_OFFLINE=1. */
  offline?: boolean;
  /** Metro port of the current server. */
  port?: number | null;
  /** Plain-language fix for the current error (Tailscale down, port busy, login…). */
  hint?: string | null;
  failureKind?: ExpoHintKind | null;
  /** True when Start reused a dev server that was already running. */
  reused?: boolean;
  /** QR for `url`, rendered by the gateway (no external QR service). */
  qrSvg?: string | null;
}

export interface StartExpoOptions {
  /** Override the default Expo project dir (env EXPO_PROJECT_DIR / INFINIBOT_MOBILE_DIR). */
  projectDir?: string;
  /** "tunnel" works across networks; "lan" is faster but same-WiFi only. */
  mode?: ExpoMode;
  /** Metro port. Default 8081. */
  port?: number;
  /** The gateway URL the Expo app should auto-connect to. */
  gatewayUrl?: string;
  /** Auth token / password the Expo app should pre-fill. */
  gatewayToken?: string;
  /** Internal: set when the runner is auto-relaunching in LAN mode after a
   * tunnel failure, so we don't loop the fallback. Not for external callers. */
  _lanFallback?: boolean;
  /** Skip reuse of a running server (Restart). */
  fresh?: boolean;
  /**
   * EXPO_OFFLINE policy (config `mobile.expoOffline`): "auto" (default) runs
   * online when expo-cli is logged in, true/false force it. Tunnel mode is
   * always online.
   */
  expoOffline?: ExpoOfflineSetting;
}

export type ExpoOfflineSetting = "auto" | boolean;

/** Is expo-cli logged in on this machine? Reads env + ~/.expo/state.json only (no network). */
export function detectExpoAuth(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): { loggedIn: boolean; via: "token" | "session" | null; username?: string } {
  if (env.EXPO_TOKEN?.trim()) return { loggedIn: true, via: "token" };
  const dir =
    env.__UNSAFE_EXPO_HOME_DIRECTORY?.trim() || env.EXPO_HOME?.trim() || join(home, ".expo");
  try {
    const st = JSON.parse(read(join(dir, "state.json"))) as {
      auth?: { sessionSecret?: unknown; username?: unknown } | null;
    };
    const auth = st?.auth;
    if (auth && typeof auth.sessionSecret === "string" && auth.sessionSecret) {
      return {
        loggedIn: true,
        via: "session",
        ...(typeof auth.username === "string" ? { username: auth.username } : {}),
      };
    }
  } catch {
    /* no state file / unreadable → not logged in */
  }
  return { loggedIn: false, via: null };
}

/**
 * The Expo account this project is bound to: app.json `expo.owner` /
 * `expo.extra.eas.projectId`, overlaid by the gitignored owner env file that
 * app.config.js reads (INFINIBOT_MOBILE_ENV_FILE or `<project>/.env.owner`).
 */
export function readExpoProjectIdentity(
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
  read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): { owner?: string; projectId?: string } {
  const out: { owner?: string; projectId?: string } = {};
  try {
    const app = JSON.parse(read(join(projectDir, "app.json"))) as {
      expo?: { owner?: unknown; extra?: { eas?: { projectId?: unknown } } };
    };
    if (typeof app.expo?.owner === "string" && app.expo.owner) out.owner = app.expo.owner;
    const pid = app.expo?.extra?.eas?.projectId;
    if (typeof pid === "string" && pid) out.projectId = pid;
  } catch {
    /* no / bad app.json */
  }
  const fileVals: Record<string, string> = {};
  try {
    const file = env.INFINIBOT_MOBILE_ENV_FILE || join(projectDir, ".env.owner");
    for (const line of read(file).split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !line.trim().startsWith("#")) fileVals[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    /* no owner file */
  }
  const val = (k: string) => env[k]?.trim() || fileVals[k]?.trim() || undefined;
  const owner = val("INFINIBOT_EXPO_OWNER");
  const projectId = val("INFINIBOT_EAS_PROJECT_ID");
  if (owner) out.owner = owner;
  if (projectId) out.projectId = projectId;
  return out;
}

/**
 * Should `expo start` run with EXPO_OFFLINE=1?
 *
 * Offline, the dev server serves an UNSIGNED manifest (scopeKey @anonymous/…).
 * For a project bound to an Expo owner/EAS project, Expo Go (SDK 57) rejects
 * that with "not logged in to <owner>, run npx expo login". Online with a
 * logged-in CLI the manifest is signed (`expo-signature: keyid="expo-go"`) and
 * works. Offline is still right when the CLI has NO auth: online, a
 * non-interactive expo-cli would stall on "use EXPO_TOKEN to authenticate".
 */
export function decideExpoOffline(input: {
  mode: ExpoMode;
  setting?: ExpoOfflineSetting;
  auth: { loggedIn: boolean; username?: string };
  project: { owner?: string; projectId?: string };
}): { offline: boolean; reason: string; notice?: string } {
  // Tunnel (ngrok) is a network service: EXPO_OFFLINE disables it outright.
  if (input.mode === "tunnel") return { offline: false, reason: "tunnel mode needs the network" };
  if (input.setting === true) return { offline: true, reason: "mobile.expoOffline=true" };
  if (input.setting === false) return { offline: false, reason: "mobile.expoOffline=false" };
  if (input.auth.loggedIn) {
    return {
      offline: false,
      reason: `expo-cli is logged in${input.auth.username ? ` as ${input.auth.username}` : ""} (signed manifest for Expo Go)`,
    };
  }
  const bound = input.project.owner || input.project.projectId;
  return {
    offline: true,
    reason: "expo-cli has no login (offline avoids the EXPO_TOKEN prompt)",
    ...(bound
      ? {
          notice:
            `Expo Go will refuse this app until this computer is logged in to Expo account ` +
            `${input.project.owner ?? `for project ${input.project.projectId}`}: run \`npx expo login\` ` +
            `(or set EXPO_TOKEN), then restart the dev server.`,
        }
      : {}),
  };
}

/**
 * Build the environment for the `npx expo start` child.
 *
 * - PATH: put the gateway's own Node first. `npx` is resolved through PATH
 *   with `shell: true`, and the gateway's runtime PATH can list a system
 *   Node (`/usr/bin/node` v20) ahead of the nvm one it runs on. Expo SDK 58
 *   needs Node >=22.13, so on the wrong Node it warns and Metro dies early.
 * - REACT_NATIVE_PACKAGER_HOSTNAME: in tailscale mode `--lan` would put the
 *   LAN IP into the manifest's launch/bundle URLs, which a phone on the
 *   tailnet (but not the Wi-Fi) can't reach. Pin them to the tailnet host.
 * - EXPO_OFFLINE: only when decideExpoOffline() says so (signed manifests
 *   need it unset).
 */
export function buildExpoSpawnEnv(input: {
  baseEnv?: NodeJS.ProcessEnv;
  execPath?: string;
  offline: boolean;
  mode: ExpoMode;
  packagerHost?: string | null;
}): NodeJS.ProcessEnv {
  const base = input.baseEnv ?? process.env;
  const nodeDir = dirname(input.execPath ?? process.execPath);
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const parts = (base[pathKey] ?? "").split(delimiter).filter((d) => d && d !== nodeDir);
  const env: NodeJS.ProcessEnv = {
    ...base,
    [pathKey]: [nodeDir, ...parts].join(delimiter),
    CI: undefined,
    npm_config_yes: "true",
    EXPO_OFFLINE: input.offline ? "1" : undefined,
  };
  if (input.mode === "tailscale" && input.packagerHost) {
    env.REACT_NATIVE_PACKAGER_HOSTNAME = input.packagerHost;
  }
  return env;
}

/** Turn a known fatal Metro/expo-cli log line into a plain-language error. */
export function explainExpoFailure(line: string): string | null {
  if (/ENOSPC[^\n]*file watchers|System limit for number of file watchers/i.test(line)) {
    return (
      "Metro ran out of file watchers (Linux inotify limit). Stop other Expo/Metro dev " +
      "servers, or raise the limit: sudo sysctl fs.inotify.max_user_watches=524288 " +
      "(and add it to /etc/sysctl.d to keep it), then start again."
    );
  }
  const node = /Node\.js \((v[\d.]+)\) is outdated and unsupported[^(]*\(required: ([^)]+)\)/i.exec(
    line,
  );
  if (node) return `Expo was started on Node ${node[1]}; it needs Node ${node[2]}.`;
  return null;
}

// ── Singleton state ──────────────────────────────────────────

// Guard so legacy-path selection only warns once per distinct path per
// process. Declared before `state` because the initializer below calls
// defaultProjectDir() at module load, which may reach the legacy branch.
const warnedLegacyMobileDirs = new Set<string>();

let state: ExpoState = {
  status: "stopped",
  url: null,
  devUrl: null,
  mode: "tailscale",
  pid: null,
  log: [],
  startedAt: null,
  exitCode: null,
  error: null,
  projectDir: defaultProjectDir(),
  port: null,
  hint: null,
  failureKind: null,
  reused: false,
  qrSvg: null,
};
const listeners = new Set<(state: ExpoState) => void>();

/**
 * The dev server this gateway is driving, persisted to
 * `<state>/mobile/expo-server.json` so a restarted gateway re-adopts it
 * (the server itself lives in its own systemd --user unit).
 */
export interface TrackedExpoServer {
  /** "unit" = we started it via systemd-run; "pid" = direct spawn; "adopted" = reused. */
  kind: "unit" | "pid" | "adopted";
  unit?: string;
  pid?: number;
  port: number;
  projectDir: string;
  mode: ExpoMode;
  logPath?: string;
  startedAt: number;
  notice?: string | null;
  offline?: boolean;
}

let tracked: TrackedExpoServer | null = null;
/** Bumped by every start/stop so an in-flight readiness wait can tell it's stale. */
let startToken = 0;
let tailTimer: ReturnType<typeof setInterval> | null = null;
let logOffset = 0;
let logPartial = "";
let adopting: Promise<void> | null = null;

const MAX_LOG_LINES = 200;
const DEFAULT_START_TIMEOUT_MS = 150_000;

function startTimeoutMs(): number {
  const v = Number(process.env.INFINIBOT_EXPO_START_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_START_TIMEOUT_MS;
}

function mobileStateDir(): string {
  const dir = join(resolveStateDir(), "mobile");
  mkdirSync(dir, { recursive: true });
  return dir;
}
function trackedFile(): string {
  return join(mobileStateDir(), "expo-server.json");
}
function saveTracked(t: TrackedExpoServer | null): void {
  tracked = t;
  try {
    if (t) writeFileSync(trackedFile(), JSON.stringify(t, null, 2));
    else rmSync(trackedFile(), { force: true });
  } catch {
    /* best effort */
  }
}
function loadTracked(): TrackedExpoServer | null {
  try {
    const t = JSON.parse(readFileSync(trackedFile(), "utf-8")) as TrackedExpoServer;
    return t && typeof t.port === "number" ? t : null;
  } catch {
    return null;
  }
}

// ── Public API ───────────────────────────────────────────────

export function getExpoState(): ExpoState {
  return { ...state, log: [...state.log] };
}

export function onExpoStateChange(listener: (state: ExpoState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function pidAlive(pid: number | undefined | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function unitActive(unit: string): boolean {
  const r = spawnSync("systemctl", ["--user", "is-active", "--quiet", unit], { timeout: 4000 });
  return r.status === 0;
}

function trackedAlive(t: TrackedExpoServer): boolean {
  if (t.kind === "unit" && t.unit) return unitActive(t.unit);
  return pidAlive(t.pid);
}

function fail(kind: ExpoHintKind, error: string, hint: string): ExpoState {
  pushLog(`[expo-runner] ${error.split("\n")[0]}`);
  state = { ...state, status: "error", error, hint, failureKind: kind, pid: null };
  notify();
  return getExpoState();
}

function markReady(
  url: string,
  port: number,
  opts: { reused: boolean; pid?: number | null },
): void {
  let svg: string | null = null;
  try {
    svg = qrSvg(url);
  } catch {
    svg = null;
  }
  state = {
    ...state,
    status: "ready",
    url,
    devUrl: `http://${url.replace(/^exps?:\/\//, "")}`,
    port,
    pid: opts.pid ?? state.pid,
    error: null,
    hint: null,
    failureKind: null,
    reused: opts.reused,
    qrSvg: svg,
  };
  notify();
}

/**
 * Re-adopt the tracked dev server after a gateway restart (called by
 * `mobile.expo.status`). Healthy → ready; alive but not serving yet →
 * starting; gone → forget it.
 */
export async function syncExpoState(): Promise<ExpoState> {
  if (state.status === "starting" || state.status === "ready" || tracked) {
    return getExpoState();
  }
  if (adopting) {
    await adopting;
    return getExpoState();
  }
  adopting = (async () => {
    const t = loadTracked();
    if (!t) return;
    if (!trackedAlive(t)) {
      saveTracked(null);
      return;
    }
    const health = await probeManifest(t.port);
    tracked = t;
    state = {
      ...state,
      mode: t.mode,
      projectDir: t.projectDir,
      port: t.port,
      pid: t.pid ?? null,
      startedAt: t.startedAt,
      notice: t.notice ?? null,
      offline: t.offline,
      log: [],
    };
    logOffset = 0;
    logPartial = "";
    startTail();
    if (health.ok && health.expUrl) {
      pushLog(`[expo-runner] re-adopted the dev server on port ${t.port} after a gateway restart`);
      markReady(health.expUrl, t.port, { reused: t.kind === "adopted", pid: t.pid });
    } else {
      state = { ...state, status: "starting" };
      notify();
      void awaitReady(++startToken, t.port);
    }
  })();
  try {
    await adopting;
  } finally {
    adopting = null;
  }
  return getExpoState();
}

function localExpoBin(projectDir: string): string {
  const name = process.platform === "win32" ? "expo.cmd" : "expo";
  return join(projectDir, "node_modules", ".bin", name);
}

function canUseSystemd(): boolean {
  if (process.platform !== "linux") return false;
  if (process.env.INFINIBOT_EXPO_NO_SYSTEMD === "1") return false;
  return existsSync("/usr/bin/systemd-run") && existsSync("/usr/bin/script");
}

export async function startExpo(opts: StartExpoOptions = {}): Promise<ExpoState> {
  if (state.status === "starting" || (state.status === "ready" && tracked)) {
    return getExpoState();
  }
  const token = ++startToken;
  const projectDir = resolve(opts.projectDir ?? defaultProjectDir());
  const mode = opts.mode ?? "tailscale";
  state = {
    status: "starting",
    url: null,
    devUrl: null,
    mode,
    pid: null,
    log: [],
    startedAt: Date.now(),
    exitCode: null,
    error: null,
    projectDir,
    notice: null,
    offline: false,
    port: null,
    hint: null,
    failureKind: null,
    reused: false,
    qrSvg: null,
  };
  notify();

  if (!existsSync(projectDir)) {
    return fail(
      "deps",
      `Expo project not found at ${projectDir}`,
      "Set the mobile project folder in /mobile settings.",
    );
  }

  // Tailscale mode: the manifest must advertise the tailnet IP or the phone
  // can't reach the bundle. `tailscale ip -4` is the source of truth.
  let packagerHost: string | null = null;
  if (mode === "tailscale") {
    packagerHost = tailscaleIpv4() ?? detectTailscaleAddress();
    if (!packagerHost) {
      return fail(
        "tailscale-down",
        "Tailscale isn't connected on this computer (`tailscale ip -4` returned nothing).",
        "Open Tailscale or run `tailscale up`, check the phone is on the same tailnet, then Start again.",
      );
    }
    pushLog(`[expo-runner] tailscale IP: ${packagerHost}`);
  }

  // Reuse a healthy dev server for this project instead of starting another
  // Metro: a second/third Metro runs out of inotify watches (ENOSPC).
  if (!opts.fresh) {
    const reuse = await findReusableExpoServer(projectDir, mode, packagerHost);
    if (token !== startToken) return getExpoState();
    if (reuse) {
      pushLog(
        `[expo-runner] reusing the running dev server on port ${reuse.port} (pid ${reuse.pid})`,
      );
      saveTracked({
        kind: "adopted",
        pid: reuse.pid,
        port: reuse.port,
        projectDir,
        mode,
        startedAt: Date.now(),
      });
      markReady(reuse.expUrl, reuse.port, { reused: true, pid: reuse.pid });
      startTail();
      return getExpoState();
    }
  }

  // Pre-bake gateway connection into .env.local so the app has it at boot.
  if (opts.gatewayUrl || opts.gatewayToken) {
    try {
      writeEnvLocal(projectDir, {
        EXPO_PUBLIC_GATEWAY_URL: opts.gatewayUrl,
        EXPO_PUBLIC_GATEWAY_TOKEN: opts.gatewayToken,
      });
    } catch (err) {
      pushLog(
        `[expo-runner] warning: could not write .env.local — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const offlineDecision = decideExpoOffline({
    mode,
    setting: opts.expoOffline ?? "auto",
    auth: detectExpoAuth(),
    project: readExpoProjectIdentity(projectDir),
  });
  state = { ...state, notice: offlineDecision.notice ?? null, offline: offlineDecision.offline };
  pushLog(
    `[expo-runner] ${offlineDecision.offline ? "EXPO_OFFLINE=1" : "online"}: ${offlineDecision.reason}`,
  );
  if (offlineDecision.notice) pushLog(`[expo-runner] ${offlineDecision.notice}`);
  notify();

  const deps = await ensureDependenciesInstalled(projectDir);
  if (token !== startToken) return getExpoState();
  if (!deps.ok) {
    return fail(
      "deps",
      deps.error ?? "dependency install failed",
      "Run `npm install` in the mobile project folder.",
    );
  }
  const expoBin = localExpoBin(projectDir);
  if (!existsSync(expoBin)) {
    return fail(
      "deps",
      `The project-local expo CLI is missing (${expoBin}).`,
      "Run `npm install` in the mobile project folder, then Start again.",
    );
  }

  // Never kill whoever holds a port — pick the next free one ourselves (Expo
  // would otherwise sit on its "Use port N+1 instead?" prompt).
  const requested = opts.port ?? 8081;
  const busy = new Set(listTcpListeners().map((l) => l.port));
  const port = await chooseFreePort(requested, { busy });
  if (port == null) {
    return fail(
      "port-busy",
      `Ports ${requested}-${requested + 20} are all in use.`,
      "Stop an old dev server (or whatever holds those ports), then Start again.",
    );
  }
  if (port !== requested) pushLog(`[expo-runner] port ${requested} is busy; using ${port}`);

  const env = buildExpoSpawnEnv({ offline: offlineDecision.offline, mode, packagerHost });
  const expoArgs = buildExpoStartArgs(mode, port);
  const logPath = join(mobileStateDir(), `expo-${port}.log`);
  try {
    writeFileSync(logPath, "");
  } catch {
    /* ignore */
  }
  logOffset = 0;
  logPartial = "";

  let next: TrackedExpoServer | null = null;
  if (canUseSystemd()) {
    const unit = `infinibot-expo-${port}-${Date.now().toString(36)}`;
    const r = spawnSync(
      "systemd-run",
      buildSystemdRunArgs({ unit, projectDir, expoBin, expoArgs, logPath, env }),
      {
        encoding: "utf-8",
        timeout: 15000,
        env,
      },
    );
    if (r.status === 0) {
      const mainPid = Number(
        spawnSync("systemctl", ["--user", "show", "-p", "MainPID", "--value", unit], {
          encoding: "utf-8",
          timeout: 4000,
        }).stdout?.trim(),
      );
      next = {
        kind: "unit",
        unit,
        pid: mainPid > 0 ? mainPid : undefined,
        port,
        projectDir,
        mode,
        logPath,
        startedAt: Date.now(),
      };
      pushLog(`[expo-runner] started ${unit}: expo ${expoArgs.join(" ")}`);
    } else {
      pushLog(
        `[expo-runner] systemd-run failed (${(r.stderr || r.error?.message || "").trim()}); spawning directly`,
      );
    }
  }
  if (!next) {
    try {
      const fd = openSync(logPath, "a");
      const child = spawn(expoBin, expoArgs, {
        cwd: projectDir,
        env,
        stdio: ["ignore", fd, fd],
        detached: process.platform !== "win32",
        shell: process.platform === "win32",
      });
      child.on("error", (err) => pushLog(`[expo-runner] spawn error: ${err.message}`));
      child.unref();
      closeSync(fd);
      next = {
        kind: "pid",
        pid: child.pid,
        port,
        projectDir,
        mode,
        logPath,
        startedAt: Date.now(),
      };
      pushLog(`[expo-runner] spawned pid ${child.pid}: expo ${expoArgs.join(" ")}`);
    } catch (err) {
      return fail(
        "exited",
        `Could not start expo: ${err instanceof Error ? err.message : String(err)}`,
        "See the log below.",
      );
    }
  }
  next.notice = offlineDecision.notice ?? null;
  next.offline = offlineDecision.offline;
  saveTracked(next);
  state = { ...state, pid: next.pid ?? null, port };
  notify();
  startTail();
  void awaitReady(token, port, opts);
  return getExpoState();
}

async function awaitReady(token: number, port: number, opts: StartExpoOptions = {}): Promise<void> {
  const timeoutMs = startTimeoutMs();
  const result = await waitForExpoReady({
    probe: () => probeManifest(port),
    isAlive: () => (tracked ? trackedAlive(tracked) : false),
    timeoutMs,
    cancelled: () => token !== startToken,
  });
  if (token !== startToken) return;
  readNewLog();
  if (result.ok && result.health.expUrl) {
    pushLog(`[expo-runner] ready: manifest served on port ${port}`);
    markReady(result.health.expUrl, port, { reused: false });
    return;
  }
  if (!result.ok && result.reason === "cancelled") return;
  const reason = !result.ok && result.reason === "timeout" ? "timeout" : "exited";
  const failure = classifyExpoFailure({ reason, log: state.log, timeoutMs });
  // Never leave a half-started Metro behind.
  if (tracked) killTracked(tracked);
  saveTracked(null);
  stopTail();
  if (
    reason === "exited" &&
    state.mode === "tunnel" &&
    !opts._lanFallback &&
    /tunnel/i.test(state.log.join("\n"))
  ) {
    pushLog("[expo-runner] tunnel failed — relaunching in LAN mode so a QR can still render");
    state = { ...state, status: "stopped" };
    void startExpo({ ...opts, mode: "lan", _lanFallback: true, fresh: true });
    return;
  }
  fail(failure.kind, failure.error, failure.hint);
}

function killTracked(t: TrackedExpoServer): void {
  if (t.kind === "unit" && t.unit) {
    spawnSync("systemctl", ["--user", "stop", t.unit], { timeout: 15000 });
    return;
  }
  const pid = t.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  // A hand-started server usually sits under a `script` pty wrapper: stop
  // that too so nothing is left holding the port.
  const parent = parentScriptPid(pid);
  killExpoTree(pid, "SIGTERM");
  if (parent) killExpoTree(parent, "SIGTERM");
  setTimeout(() => {
    killExpoTree(pid, "SIGKILL");
    if (parent) killExpoTree(parent, "SIGKILL");
  }, 3000).unref();
}

function parentScriptPid(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (!ppid || ppid <= 1) return null;
    const comm = readFileSync(`/proc/${ppid}/comm`, "utf-8").trim();
    return comm === "script" ? ppid : null;
  } catch {
    return null;
  }
}

export async function stopExpo(): Promise<ExpoState> {
  startToken++;
  const t = tracked ?? loadTracked();
  if (t) {
    try {
      killTracked(t);
      pushLog(`[expo-runner] stopped the dev server on port ${t.port}`);
    } catch (err) {
      pushLog(`[expo-runner] stop error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  saveTracked(null);
  stopTail();
  state = {
    ...state,
    status: "stopped",
    url: null,
    devUrl: null,
    pid: null,
    qrSvg: null,
    reused: false,
  };
  notify();
  return getExpoState();
}

/** Stop whatever we drive, then start a brand-new server (no reuse). */
export async function restartExpo(opts: StartExpoOptions = {}): Promise<ExpoState> {
  const port = state.port ?? tracked?.port;
  await stopExpo();
  if (port) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !(await isPortFree(port))) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return startExpo({ ...opts, port: opts.port ?? port ?? undefined, fresh: true });
}

// ── Log tail + liveness ──────────────────────────────────────

function readNewLog(): void {
  const path = tracked?.logPath;
  if (!path) return;
  try {
    const size = statSync(path).size;
    if (size < logOffset) logOffset = 0;
    if (size === logOffset) return;
    const fd = openSync(path, "r");
    const buf = Buffer.alloc(Math.min(size - logOffset, 256 * 1024));
    readSync(fd, buf, 0, buf.length, logOffset);
    closeSync(fd);
    logOffset += buf.length;
    const text = logPartial + cleanPtyText(buf.toString("utf-8"));
    const parts = text.split(/\r?\n|\r/);
    logPartial = parts.pop() ?? "";
    for (const line of parts) pushLog(line);
  } catch {
    /* log not there yet */
  }
}

function startTail(): void {
  if (tailTimer) return;
  tailTimer = setInterval(() => {
    readNewLog();
    if (state.status === "ready" && tracked && !trackedAlive(tracked)) {
      pushLog(`[expo-runner] the dev server on port ${tracked.port} exited`);
      saveTracked(null);
      stopTail();
      state = { ...state, status: "exited", url: null, pid: null, qrSvg: null };
    }
    notify();
  }, 2000);
  tailTimer.unref?.();
}

function stopTail(): void {
  if (tailTimer) clearInterval(tailTimer);
  tailTimer = null;
}

/**
 * Resolve the Tailscale MagicDNS hostname (preferred) or fall back to the raw
 * Tailscale IP (100.x.x.x).
 */
export async function detectTailscaleHost(): Promise<string | null> {
  try {
    const hostname = await getTailnetHostname();
    if (hostname) return hostname;
  } catch {
    /* tailscale binary unavailable — fall back to IP detection */
  }
  return detectTailscaleAddress();
}

/** Synchronous fallback — only checks the CGNAT IP (no tailscale binary). */
export function detectTailscaleAddress(): string | null {
  const ifaces = networkInterfaces();
  for (const [, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const i of list) {
      if (i.family !== "IPv4" || i.internal) continue;
      if (i.address.startsWith("100.")) return i.address;
    }
  }
  return null;
}

/**
 * Signal the Expo child's whole process group (it is spawned detached, so its
 * pid is the group id). Falls back to the single pid. Returns true when a
 * signal was delivered.
 */
export function killExpoTree(pid: number | undefined, signal: NodeJS.Signals): boolean {
  if (!pid) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false; // already gone
    }
  }
}

function pushLog(line: string): void {
  if (!line.trim()) return;
  state.log.push(line);
  if (state.log.length > MAX_LOG_LINES) {
    state.log = state.log.slice(-MAX_LOG_LINES);
  }
}

function notify(): void {
  for (const l of listeners) {
    try {
      l(getExpoState());
    } catch {
      /* ignore */
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────

/**
 * Resolve the default Expo project dir, in priority order:
 *
 *   1. `EXPO_PROJECT_DIR` / `INFINIBOT_MOBILE_DIR` env override.
 *   2. The `mobile/` directory bundled with the InfiniBot package. This is
 *      the canonical default: it points at the in-repo `mobile/` when running
 *      from a checkout, and at `node_modules/infinibot/mobile` when running
 *      from an installed package — so a fresh clone or install works with no
 *      config or hardcoded user paths.
 *   3. Legacy machine-specific candidates (the bot author's historical
 *      layouts). Deprecated and only kept for back-compat — selecting one
 *      logs a one-time deprecation warning so we can drop them next major.
 *   4. The historical default, so a "project not found" error points
 *      somewhere predictable rather than wherever cwd happens to be.
 *
 * An Expo workspace is identified by an `app.json` with an `expo` key, or an
 * `app.config.js`/`.ts` (see {@link isExpoProject}).
 */
export function resolveDefaultProjectDir(): string {
  const env = process.env.EXPO_PROJECT_DIR ?? process.env.INFINIBOT_MOBILE_DIR;
  if (env) return resolve(env);

  // Canonical: the `mobile/` dir shipped with the package / present in the repo.
  const packageRoot = resolveInfiniBotPackageRootSync({
    moduleUrl: import.meta.url,
    argv1: process.argv[1],
    cwd: process.cwd(),
  });
  if (packageRoot) {
    const bundled = join(packageRoot, "mobile");
    if (isExpoProject(bundled)) return bundled;
  }

  // Legacy relative layouts under the current user's home directory.
  const home = homedir();
  const legacy = [
    resolve(home, "Desktop", "Development", "infinibot_mobile_expo"),
    resolve(home, "Desktop", "Development", "infinibot-mobile"),
    resolve(home, "Desktop", "Development", "infinibot_mobile"),
    resolve(home, "infinibot_mobile_expo"),
    resolve(home, "infinibot-mobile"),
    resolve(home, "infinibot"),
    // Sibling to the gateway checkout — handy when cloned next to InfiniBot.
    resolve(process.cwd(), "..", "infinibot_mobile_expo"),
    resolve(process.cwd(), "..", "infinibot-mobile"),
  ];
  for (const dir of legacy) {
    if (isExpoProject(dir)) {
      if (!warnedLegacyMobileDirs.has(dir)) {
        warnedLegacyMobileDirs.add(dir);
        // eslint-disable-next-line no-console
        console.warn(
          `[expo-runner] using deprecated mobile project path "${dir}". ` +
            `Bundle the app at <package>/mobile or set INFINIBOT_MOBILE_DIR; ` +
            `legacy candidate paths will be removed in a future major.`,
        );
      }
      return dir;
    }
  }

  // Nothing matched — return the historical default so the error message
  // points somewhere predictable rather than wherever cwd happens to be.
  return resolve(home, "infinibot");
}

function isExpoProject(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    const appJson = join(dir, "app.json");
    if (existsSync(appJson)) {
      const parsed = JSON.parse(readFileSync(appJson, "utf-8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && "expo" in parsed) return true;
    }
  } catch {
    /* malformed app.json — fall through */
  }
  return existsSync(join(dir, "app.config.js")) || existsSync(join(dir, "app.config.ts"));
}

function defaultProjectDir(): string {
  return resolveDefaultProjectDir();
}

function npmBin(): string {
  // Same rationale as npxBin — `shell: true` resolves `npm.cmd` on Windows.
  return "npm";
}

/** True once the project's own `expo` package is on disk (deps installed). */
function hasInstalledDeps(projectDir: string): boolean {
  return existsSync(join(projectDir, "node_modules", "expo"));
}

/**
 * Ensure the Expo project's dependencies are installed before `expo start`.
 *
 * `npx --yes expo …` fetches only the `expo` CLI into npx's temp cache; it
 * never installs the project's `node_modules`. A freshly-installed package or
 * a clean clone therefore has the app's `app.json` (so the runner selects the
 * dir) but no `expo` module, and `expo start` dies with "Cannot determine the
 * project's Expo SDK version because the module `expo` is not installed". We
 * run a one-time `npm install` to fix that automatically. No-op when deps are
 * already present, so normal starts pay nothing.
 *
 * Conflict resolution: the mobile app pins React 19 while a dev-only test lib
 * (`@testing-library/react-hooks`) still declares a React 16/17 peer, so a
 * plain `npm install` aborts with ERESOLVE on a clean machine. We detect that
 * peer-dependency conflict and retry once with `--legacy-peer-deps` so the
 * spawn self-heals instead of dead-ending the mobile page on "expo not
 * installed". `typescript` is a declared dependency, so the same install also
 * satisfies Expo's "trying to use TypeScript" check.
 *
 * Output is streamed to the runner log so the dashboard shows install
 * progress (and the conflict retry) instead of an opaque "Starting…" spinner.
 */
async function ensureDependenciesInstalled(
  projectDir: string,
): Promise<{ ok: boolean; error?: string }> {
  if (hasInstalledDeps(projectDir)) return { ok: true };
  if (!existsSync(join(projectDir, "package.json"))) {
    return {
      ok: false,
      error: `No package.json in ${projectDir} — cannot install Expo dependencies.`,
    };
  }
  pushLog(
    `[expo-runner] node_modules missing in ${projectDir} — running npm install (first run, this can take a minute)…`,
  );
  notify();
  // First try a clean install. If npm aborts on an ERESOLVE peer-dependency
  // conflict, retry once with --legacy-peer-deps — the conflicting package is
  // a dev-only test lib, so relaxing peer resolution is safe and lets the
  // mobile spawn succeed out of the box.
  let result = await runNpmInstall(projectDir, false);
  if (!result.ok && result.conflicted) {
    pushLog("[expo-runner] npm hit a peer-dependency conflict — retrying with --legacy-peer-deps");
    notify();
    result = await runNpmInstall(projectDir, true);
  }
  if (result.ok && hasInstalledDeps(projectDir)) {
    pushLog("[expo-runner] dependencies installed");
    notify();
    return { ok: true };
  }
  return {
    ok: false,
    error: result.error ?? `could not install Expo dependencies in ${projectDir}`,
  };
}

/**
 * Run a single `npm install` in `projectDir`, streaming output to the runner
 * log. Reports `conflicted: true` when npm's output mentions an ERESOLVE
 * peer-dependency conflict, so the caller can retry with --legacy-peer-deps.
 */
function runNpmInstall(
  projectDir: string,
  legacyPeerDeps: boolean,
): Promise<{ ok: boolean; conflicted: boolean; error?: string }> {
  const args = ["install", "--no-audit", "--no-fund"];
  if (legacyPeerDeps) args.push("--legacy-peer-deps");
  return new Promise((resolveInstall) => {
    const child = spawn(npmBin(), args, {
      cwd: projectDir,
      shell: true,
      // npm_config_yes keeps any nested prompts non-blocking; CI is cleared so
      // npm doesn't switch to its CI reporter (and to mirror the expo spawn).
      env: { ...process.env, CI: undefined, npm_config_yes: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let conflicted = false;
    const onData = (b: Buffer): void => {
      for (const line of b.toString().split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (/ERESOLVE|could not resolve dependency|conflicting peer|peer dep/i.test(line)) {
          conflicted = true;
        }
        pushLog(line);
      }
      notify();
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (err) =>
      resolveInstall({
        ok: false,
        conflicted,
        error: `npm install failed to start: ${err.message}`,
      }),
    );
    child.on("close", (code) => {
      if (code === 0) {
        resolveInstall({ ok: true, conflicted });
      } else {
        resolveInstall({
          ok: false,
          conflicted,
          error: `npm install exited with code ${code} in ${projectDir}`,
        });
      }
    });
  });
}

/**
 * Merge keys into the project's `.env.local`. We never overwrite values
 * the user set themselves — only fill in keys that aren't there yet.
 */
function writeEnvLocal(projectDir: string, vars: Record<string, string | undefined>): void {
  const path = join(projectDir, ".env.local");
  mkdirSync(dirname(path), { recursive: true });
  const existing = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const lines = existing.split(/\r?\n/);
  const present = new Map<string, number>();
  lines.forEach((line, idx) => {
    const m = line.match(/^([A-Z0-9_]+)=/);
    if (m) present.set(m[1], idx);
  });
  for (const [key, value] of Object.entries(vars)) {
    if (value == null) continue;
    const lineText = `${key}=${value}`;
    if (present.has(key)) {
      lines[present.get(key)!] = lineText;
    } else {
      lines.push(lineText);
    }
  }
  writeFileSync(path, lines.filter((l, i) => l.trim() || i === lines.length - 1).join("\n"));
}

/**
 * Resolve an IPv4 LAN address suitable for the `--lan` mode banner.
 * Returns null when no non-loopback v4 interface is available.
 */
/**
 * Pick the IP a phone on the same Wi-Fi can reach. Naively returning the
 * first non-internal IPv4 picks Hyper-V vEthernet (`172.19.x.x`),
 * Tailscale (`100.x.x.x`), or VMware adapters on Windows — none of which
 * route from a phone on the actual home network.
 *
 * Priority order:
 *   1. 192.168.x.x      — typical home Wi-Fi
 *   2. 10.x.x.x         — corporate / mesh router
 *   3. 172.16-31.x.x    — RFC1918 private (skip 172.17/172.18 which are
 *                          Docker / vEthernet)
 *   4. Anything else (last resort)
 *
 * Within each tier, prefer interface names that don't smell virtual
 * (avoid "vEthernet", "Tailscale", "VMware", "Hyper-V", "Loopback").
 */
export function detectLanAddress(): string | null {
  const ifaces = networkInterfaces();
  const VIRTUAL = /vethernet|tailscale|vmware|hyper-?v|loopback|virtualbox|docker|wsl/i;
  type Cand = { addr: string; tier: number; virtual: boolean; name: string };
  const cands: Cand[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const i of list) {
      if (i.family !== "IPv4" || i.internal) continue;
      let tier = 4;
      if (i.address.startsWith("192.168.")) tier = 1;
      else if (i.address.startsWith("10.")) tier = 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(i.address)) tier = 3;
      cands.push({ addr: i.address, tier, virtual: VIRTUAL.test(name), name });
    }
  }
  if (cands.length === 0) return null;
  cands.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier; // lower tier wins
    if (a.virtual !== b.virtual) return a.virtual ? 1 : -1; // physical wins
    return 0;
  });
  return cands[0]!.addr;
}
