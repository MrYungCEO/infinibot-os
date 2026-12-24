/**
 * Live Hyprland instance discovery for the long-lived gateway.
 *
 * A logout/login or compositor restart leaves the startup environment pointing
 * at a dead socket. Resolve on every call: live instances first, then the
 * inherited signature only after a cheap ping proves that it still answers.
 */

import { spawn } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

export interface HyprInstance {
  signature: string;
  runtimeDir: string;
  /** Wayland socket name for this instance (e.g. "wayland-1"), when known. */
  wlSocket?: string;
  source: "live" | "env";
}

export class HyprSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HyprSessionError";
  }
}

export interface HyprRunResult {
  code: number | null;
  stdout: string;
  /** Set when the binary could not be spawned at all (e.g. ENOENT). */
  spawnError?: NodeJS.ErrnoException;
}

export interface HyprInstanceDeps {
  env?: NodeJS.ProcessEnv;
  run?: (args: string[], env: NodeJS.ProcessEnv) => Promise<HyprRunResult>;
  isPidAlive?: (pid: number) => boolean;
  uid?: number;
}

interface RawInstance {
  instance?: unknown;
  time?: unknown;
  pid?: unknown;
  wl_socket?: unknown;
}

const PROBE_TIMEOUT_MS = 2_000;

function defaultRun(args: string[], env: NodeJS.ProcessEnv): Promise<HyprRunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let done = false;
    const finish = (result: HyprRunResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn("hyprctl", args, { stdio: ["ignore", "pipe", "ignore"], env });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, stdout });
    }, PROBE_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    child.on("error", (err) => finish({ code: null, stdout, spawnError: err }));
    child.on("close", (code) => finish({ code, stdout }));
  });
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return undefined;
  }
}

function spawnFailure(result: HyprRunResult): HyprSessionError | undefined {
  if (!result.spawnError) return undefined;
  if (result.spawnError.code === "ENOENT") {
    return new HyprSessionError(
      "hyprctl not found on PATH for the gateway process; install Hyprland's hyprctl or add it to the gateway's PATH, then retry.",
    );
  }
  return new HyprSessionError(
    `could not run hyprctl while discovering the desktop session: ${result.spawnError.message}. Check the gateway's permissions and retry.`,
  );
}

/** Rediscover the live Hyprland instance. Never cached across calls. */
export async function resolveHyprInstance(deps: HyprInstanceDeps = {}): Promise<HyprInstance> {
  const env = deps.env ?? process.env;
  const run = deps.run ?? defaultRun;
  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
  const uid =
    deps.uid ?? (typeof process.getuid === "function" ? process.getuid() : os.userInfo().uid);
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  const cached = env.HYPRLAND_INSTANCE_SIGNATURE || undefined;
  const probeEnv: NodeJS.ProcessEnv = { ...env, XDG_RUNTIME_DIR: runtimeDir };

  const listed = await run(["instances", "-j"], probeEnv);
  const listSpawnFailure = spawnFailure(listed);
  if (listSpawnFailure) throw listSpawnFailure;

  const parsed = listed.code === 0 ? parseJson(listed.stdout) : undefined;
  const live = (Array.isArray(parsed) ? (parsed as RawInstance[]) : [])
    .filter((item) => typeof item.instance === "string" && item.instance.length > 0)
    .filter((item) => typeof item.pid !== "number" || isPidAlive(item.pid));
  if (live.length > 0) {
    const pick =
      live.find((item) => item.instance === cached) ??
      [...live].sort((a, b) => Number(b.time ?? 0) - Number(a.time ?? 0))[0];
    return {
      signature: pick.instance as string,
      runtimeDir,
      wlSocket: typeof pick.wl_socket === "string" && pick.wl_socket ? pick.wl_socket : undefined,
      source: "live",
    };
  }

  if (cached) {
    // Newer Hyprland versions may print "unknown request" for misc; exit 0
    // still proves that this instance's socket accepted the connection.
    const ping = await run(["-j", "misc"], {
      ...probeEnv,
      HYPRLAND_INSTANCE_SIGNATURE: cached,
    });
    const pingSpawnFailure = spawnFailure(ping);
    if (pingSpawnFailure) throw pingSpawnFailure;
    if (ping.code === 0) {
      return { signature: cached, runtimeDir, wlSocket: env.WAYLAND_DISPLAY, source: "env" };
    }
    throw new HyprSessionError(
      `stale Hyprland session: HYPRLAND_INSTANCE_SIGNATURE=${cached} from the gateway's startup environment no longer answers ` +
        `(${path.join(runtimeDir, "hypr", cached, ".socket.sock")}); the validation ping exited ${ping.code ?? "unknown"}. ` +
        "Is Hyprland running? If you logged out or restarted Hyprland, log back into the graphical session and retry; " +
        "the next desktop call will discover the new session without a gateway restart.",
    );
  }

  const discoveryDetail =
    listed.code !== 0
      ? `the instance probe exited ${listed.code ?? "unknown"}`
      : Array.isArray(parsed)
        ? "no listed instance has a running process"
        : "the instance probe returned invalid JSON";
  throw new HyprSessionError(
    `no live Hyprland session found for this user (uid ${uid}, XDG_RUNTIME_DIR=${runtimeDir}): ` +
      `${discoveryDetail} and HYPRLAND_INSTANCE_SIGNATURE is unset. ` +
      "Is Hyprland running? Logged out of the graphical session? Log in to Hyprland and retry.",
  );
}

/** Environment for a child process that must talk to the live session. */
export function hyprSessionEnv(
  inst: HyprInstance,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...base,
    XDG_RUNTIME_DIR: inst.runtimeDir,
    HYPRLAND_INSTANCE_SIGNATURE: inst.signature,
    ...(inst.wlSocket ? { WAYLAND_DISPLAY: inst.wlSocket } : {}),
  };
}

/** Resolve the live session and return a child-process env for it. */
export async function resolveHyprSessionEnv(): Promise<NodeJS.ProcessEnv> {
  return hyprSessionEnv(await resolveHyprInstance());
}
