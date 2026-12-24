/**
 * Expo dev-server helpers for the runner: find an already-running healthy
 * Metro for the same project (so Start reuses it instead of spawning another
 * one that would run out of inotify watches), pick a free port without
 * killing anyone, wait for readiness with a timeout that keeps the real log,
 * explain failures with a fix hint, and render the exp:// QR.
 *
 * Everything with side effects takes injectable deps so the logic is tested
 * without real processes (see expo-server.test.ts).
 */

import { spawnSync } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";

// ── Listener discovery ───────────────────────────────────────

export interface PortListener {
  port: number;
  pids: number[];
}

/** Parse `ss -ltnpH` output into port → pids (pids only when visible to us). */
export function parseSsListeners(text: string): PortListener[] {
  const byPort = new Map<number, Set<number>>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.trim().split(/\s+/);
    // State Recv-Q Send-Q Local:Port Peer:Port [users:(...)]
    const local = cols.find((c, i) => i >= 3 && /:\d+$/.test(c));
    if (!local) continue;
    const port = Number(local.slice(local.lastIndexOf(":") + 1));
    if (!Number.isFinite(port) || port <= 0) continue;
    const set = byPort.get(port) ?? new Set<number>();
    for (const m of line.matchAll(/pid=(\d+)/g)) set.add(Number(m[1]));
    byPort.set(port, set);
  }
  return [...byPort.entries()]
    .map(([port, pids]) => ({ port, pids: [...pids] }))
    .sort((a, b) => a.port - b.port);
}

export function listTcpListeners(): PortListener[] {
  if (process.platform !== "linux") return [];
  const out = spawnSync("ss", ["-ltnpH"], { encoding: "utf-8", timeout: 4000 });
  return out.status === 0 ? parseSsListeners(out.stdout ?? "") : [];
}

/** Choose the first port in [start, start+span] that nobody listens on. */
export async function chooseFreePort(
  start: number,
  opts: {
    span?: number;
    busy?: Set<number>;
    isFree?: (port: number) => Promise<boolean>;
  } = {},
): Promise<number | null> {
  const span = opts.span ?? 20;
  const isFree = opts.isFree ?? isPortFree;
  for (let p = start; p <= start + span; p++) {
    if (opts.busy?.has(p)) continue;
    if (await isFree(p)) return p;
  }
  return null;
}

export function isPortFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const srv = createServer();
    srv.once("error", () => done(false));
    srv.once("listening", () => srv.close(() => done(true)));
    srv.listen(port, "0.0.0.0");
  });
}

// ── Manifest health ──────────────────────────────────────────

export interface ManifestHealth {
  ok: boolean;
  /** Host the manifest tells phones to load the bundle from. */
  host?: string;
  /** Port in the bundle URL (absent for https tunnels). */
  port?: number;
  /** exp:// URL for the QR. */
  expUrl?: string;
  error?: string;
}

/** Judge a dev-server manifest body (the `expo-platform: ios` response). */
export function judgeManifest(body: string, fallbackPort: number): ManifestHealth {
  let json: { launchAsset?: { url?: unknown } } | null = null;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, error: "manifest is not JSON" };
  }
  const raw = json?.launchAsset?.url;
  if (typeof raw !== "string") return { ok: false, error: "manifest has no launchAsset.url" };
  try {
    const u = new URL(raw);
    const host = u.hostname;
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? undefined : fallbackPort;
    const expUrl = port ? `exp://${host}:${port}` : `exp://${host}`;
    return { ok: true, host, ...(port ? { port } : {}), expUrl };
  } catch {
    return { ok: false, error: `bad launchAsset.url ${raw}` };
  }
}

export type ManifestProbe = (port: number) => Promise<ManifestHealth>;

/** GET the manifest the way Expo Go / the dev client does (expo-platform: ios). */
export const probeManifest: ManifestProbe = async (port) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { "expo-platform": "ios", accept: "application/expo+json,application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ok: false, error: `manifest HTTP ${res.status}` };
    return judgeManifest(await res.text(), port);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

// ── Reuse detection ──────────────────────────────────────────

export interface ExpoServerCandidate {
  port: number;
  pid: number;
  cwd: string;
  cmdline: string;
}

export interface ReusableServer {
  port: number;
  pid: number;
  host: string;
  expUrl: string;
}

export interface DiscoverDeps {
  listeners?: () => PortListener[];
  readCmdline?: (pid: number) => string | null;
  readCwd?: (pid: number) => string | null;
  probe?: ManifestProbe;
}

function readProcCmdline(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0").join(" ").trim();
  } catch {
    return null;
  }
}
function readProcCwd(pid: number): string | null {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}
function canonical(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** Is this command line an `expo start` dev server? */
export function isExpoStartCmdline(cmd: string): boolean {
  return (
    /(?:^|[\s/])(?:expo|cli)(?:\.js)?\s+start\b/.test(cmd) || /@expo\/cli.*\sstart\b/.test(cmd)
  );
}

/**
 * Which host a reused server must advertise for this mode. Tailscale wants
 * the tailnet IP; LAN accepts any non-loopback host; localhost anything;
 * tunnel needs a tunnel host.
 */
export function hostFitsMode(host: string, mode: string, wantHost?: string | null): boolean {
  if (mode === "tailscale") return wantHost ? host === wantHost : host.startsWith("100.");
  if (mode === "lan") return host !== "127.0.0.1" && host !== "localhost";
  if (mode === "tunnel") return /exp\.direct$|tunnel\.expo\.(dev|app)$/i.test(host);
  return true;
}

/**
 * Find a healthy `expo start` for `projectDir` already listening on this
 * machine (ours from an earlier gateway, or one the owner started by hand).
 */
export async function findReusableExpoServer(
  projectDir: string,
  mode: string,
  wantHost: string | null,
  deps: DiscoverDeps = {},
): Promise<ReusableServer | null> {
  const listeners = (deps.listeners ?? listTcpListeners)();
  const readCmd = deps.readCmdline ?? readProcCmdline;
  const readCwd = deps.readCwd ?? readProcCwd;
  const probe = deps.probe ?? probeManifest;
  const want = canonical(projectDir);
  const found: ReusableServer[] = [];
  for (const l of listeners) {
    for (const pid of l.pids) {
      const cmd = readCmd(pid);
      if (!cmd || !isExpoStartCmdline(cmd)) continue;
      const cwd = readCwd(pid);
      if (!cwd || canonical(cwd) !== want) continue;
      const health = await probe(l.port);
      if (!health.ok || !health.host || !health.expUrl) continue;
      if (!hostFitsMode(health.host, mode, wantHost)) continue;
      found.push({ port: l.port, pid, host: health.host, expUrl: health.expUrl });
      break;
    }
  }
  return found[0] ?? null;
}

// ── Tailscale ────────────────────────────────────────────────

/** `tailscale ip -4` (null when the binary is missing or Tailscale is down). */
export function tailscaleIpv4(
  run: () => { status: number | null; stdout: string } = () => {
    const r = spawnSync("tailscale", ["ip", "-4"], { encoding: "utf-8", timeout: 4000 });
    return { status: r.status, stdout: r.stdout ?? "" };
  },
): string | null {
  try {
    const r = run();
    if (r.status !== 0) return null;
    const ip = r.stdout
      .split(/\s+/)
      .map((s) => s.trim())
      .find((s) => /^100\.\d+\.\d+\.\d+$/.test(s));
    return ip ?? null;
  } catch {
    return null;
  }
}

// ── Readiness + failures ─────────────────────────────────────

export interface WaitReadyDeps {
  probe: () => Promise<ManifestHealth>;
  isAlive: () => boolean;
  timeoutMs: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Abort (e.g. Stop clicked) → resolves { ok:false, reason:"cancelled" }. */
  cancelled?: () => boolean;
}

export type WaitReadyResult =
  | { ok: true; health: ManifestHealth }
  | { ok: false; reason: "timeout" | "exited" | "cancelled"; lastError?: string };

/** Poll the manifest until healthy, the process dies, or the timeout hits. */
export async function waitForExpoReady(deps: WaitReadyDeps): Promise<WaitReadyResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + deps.timeoutMs;
  let lastError: string | undefined;
  for (;;) {
    if (deps.cancelled?.()) return { ok: false, reason: "cancelled" };
    const h = await deps.probe();
    if (h.ok) return { ok: true, health: h };
    lastError = h.error;
    if (!deps.isAlive()) return { ok: false, reason: "exited", lastError };
    if (now() >= deadline) return { ok: false, reason: "timeout", lastError };
    await sleep(deps.intervalMs ?? 1500);
  }
}

export type ExpoHintKind =
  | "tailscale-down"
  | "port-busy"
  | "login-needed"
  | "inotify"
  | "node-version"
  | "deps"
  | "timeout"
  | "exited";

export interface ExpoFailure {
  kind: ExpoHintKind;
  error: string;
  hint: string;
}

/** Strip ANSI escapes / carriage-return redraws from pty output. */
export function cleanPtyText(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b[()][A-Z0-9]/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}

/** Last meaningful log lines (skips our own runner lines and blanks). */
export function logTail(lines: string[], n = 8): string[] {
  const useful = lines.filter(
    (l) =>
      l.trim() &&
      !l.startsWith("[expo-runner]") &&
      !/^\s+at\s/.test(l) &&
      !/^Script (started|done) on/.test(l),
  );
  return useful.slice(-n);
}

/** Exit code from util-linux `script`'s trailer line, when present. */
export function scriptExitCode(lines: string[]): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /COMMAND_EXIT_CODE="?(\d+)"?/.exec(lines[i]!);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * Turn a failed start (timeout / early exit) and its log into a plain error
 * plus a fix hint. The real log tail is kept in `error` so the UI shows what
 * expo actually said.
 */
export function classifyExpoFailure(input: {
  reason: "timeout" | "exited";
  log: string[];
  timeoutMs?: number;
  exitCode?: number | null;
}): ExpoFailure {
  const text = input.log.join("\n");
  const tail = logTail(input.log).join("\n");
  const withTail = (msg: string) => (tail ? `${msg}\n\nLast output:\n${tail}` : msg);
  if (/ENOSPC[^\n]*(file watchers|watch)|System limit for number of file watchers/i.test(text)) {
    return {
      kind: "inotify",
      error: withTail("Metro ran out of file watchers (Linux inotify limit)."),
      hint:
        "Another Metro is already using the watcher budget. Stop the other Expo servers, or raise the limit: " +
        "sudo sysctl fs.inotify.max_user_watches=524288 (persist it in /etc/sysctl.d).",
    };
  }
  if (/expo login|EXPO_TOKEN|not logged in|Log in to EAS|You are not logged in/i.test(text)) {
    return {
      kind: "login-needed",
      error: withTail("Expo asked for a login."),
      hint: "Run `npx expo login` on this computer (or set EXPO_TOKEN), then Start again.",
    };
  }
  if (/EADDRINUSE|already in use|Use port \d+ instead/i.test(text)) {
    return {
      kind: "port-busy",
      error: withTail("The Metro port is already taken."),
      hint: "Another process holds the port. Stop it or Start again (a free port is picked automatically).",
    };
  }
  const node = /Node\.js \((v[\d.]+)\) is outdated[^(]*\(required: ([^)]+)\)/i.exec(text);
  if (node) {
    return {
      kind: "node-version",
      error: withTail(`Expo was started on Node ${node[1]}; it needs Node ${node[2]}.`),
      hint: "Install a newer Node (nvm install 22) and restart the gateway on it.",
    };
  }
  if (
    /Cannot determine the project's Expo SDK version|module `expo` is not installed/i.test(text)
  ) {
    return {
      kind: "deps",
      error: withTail("The mobile project's dependencies are missing."),
      hint: "Run `npm install` in the mobile project folder, then Start again.",
    };
  }
  if (input.reason === "timeout") {
    const secs = Math.round((input.timeoutMs ?? 0) / 1000);
    return {
      kind: "timeout",
      error: withTail(`Expo didn't serve a manifest within ${secs} s, so it was stopped.`),
      hint: "Check the log below for a prompt or error. A first start can be slow; Start again to retry.",
    };
  }
  return {
    kind: "exited",
    error: withTail(
      `Expo exited before it was ready (code ${input.exitCode ?? scriptExitCode(input.log) ?? "?"}).`,
    ),
    hint: "See the log below for the cause.",
  };
}

// ── systemd-run command ──────────────────────────────────────

const PASS_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "SHELL",
  "EXPO_TOKEN",
  "EXPO_HOME",
  "__UNSAFE_EXPO_HOME_DIRECTORY",
  "INFINIBOT_MOBILE_ENV_FILE",
  "INFINIBOT_EXPO_OWNER",
  "INFINIBOT_EAS_PROJECT_ID",
  "REACT_NATIVE_PACKAGER_HOSTNAME",
  "EXPO_OFFLINE",
  "npm_config_yes",
  "NODE_OPTIONS",
  "NVM_DIR",
];

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * argv for `systemd-run --user` that runs expo inside a pty (`script -qfc`),
 * writing the pty transcript to `logPath`. Its own unit, so it survives
 * gateway restarts and `systemctl --user stop` takes the whole tree.
 */
export function buildSystemdRunArgs(input: {
  unit: string;
  projectDir: string;
  expoBin: string;
  expoArgs: string[];
  logPath: string;
  env: NodeJS.ProcessEnv;
}): string[] {
  const cmd = `exec ${[input.expoBin, ...input.expoArgs].map(shQuote).join(" ")}`;
  const args = [
    "--user",
    `--unit=${input.unit}`,
    "--collect",
    "--quiet",
    "--description=InfiniBot Expo dev server",
    `--working-directory=${input.projectDir}`,
    "-p",
    "StandardOutput=null",
    "-p",
    "StandardError=null",
    "-p",
    "KillMode=control-group",
    "-p",
    "TimeoutStopSec=8",
    // No CI var at all: an empty CI= makes expo's getenv.boolish throw.
    "--setenv=TERM=xterm-256color",
  ];
  for (const k of PASS_ENV) {
    const v = input.env[k];
    if (v !== undefined && v !== "") args.push(`--setenv=${k}=${v}`);
  }
  args.push("/usr/bin/script", "-qfc", cmd, input.logPath);
  return args;
}

/** expo start flags for a mode (tailscale = --lan + REACT_NATIVE_PACKAGER_HOSTNAME). */
export function buildExpoStartArgs(mode: string, port: number): string[] {
  const flag = mode === "tailscale" ? "lan" : mode;
  return ["start", `--${flag}`, "--port", String(port), "--max-workers", "2"];
}

// ── QR ───────────────────────────────────────────────────────

let QRCodeCtor: any = null;
function loadQr(): any {
  if (QRCodeCtor) return QRCodeCtor;
  const id = "qrcode-terminal/vendor/QRCode/index.js";
  let lastErr: unknown;
  for (const base of [import.meta.url, resolve(process.cwd(), "package.json")]) {
    try {
      QRCodeCtor = createRequire(base)(id);
      return QRCodeCtor;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function qrMatrix(text: string): boolean[][] {
  const QRCode = loadQr();
  const qr = new QRCode(-1, 1 /* M */);
  qr.addData(text);
  qr.make();
  const n: number = qr.moduleCount;
  const rows: boolean[][] = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < n; c++) row.push(Boolean(qr.isDark(r, c)));
    rows.push(row);
  }
  return rows;
}

export function qrSvg(text: string): string {
  const m = qrMatrix(text);
  const n = m.length;
  const pad = 4;
  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (m[r]![c]) d += `M${c + pad} ${r + pad}h1v1h-1z`;
  }
  const size = n + pad * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Grayscale PNG of the QR (for Telegram, which won't render SVG). */
export function qrPng(text: string, scale = 10): Buffer {
  const m = qrMatrix(text);
  const pad = 4;
  const n = m.length + pad * 2;
  const px = n * scale;
  const raw = Buffer.alloc((px + 1) * px, 255);
  for (let y = 0; y < px; y++) {
    raw[y * (px + 1)] = 0; // filter: none
    const r = Math.floor(y / scale) - pad;
    for (let x = 0; x < px; x++) {
      const c = Math.floor(x / scale) - pad;
      if (r >= 0 && c >= 0 && r < m.length && c < m.length && m[r]![c])
        raw[y * (px + 1) + 1 + x] = 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
