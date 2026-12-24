/**
 * The gateway often runs outside the graphical session (systemd/watchdog), so
 * WAYLAND_DISPLAY and HYPRLAND_INSTANCE_SIGNATURE are missing from its env.
 * Find the live Hyprland session under $XDG_RUNTIME_DIR so the hotkey binds,
 * captures and overlays reach the desktop the user is actually looking at.
 */

import fs from "node:fs";
import path from "node:path";

export interface DesktopSessionEnv {
  XDG_RUNTIME_DIR: string;
  HYPRLAND_INSTANCE_SIGNATURE: string;
  WAYLAND_DISPLAY: string;
}

function runtimeDir(env: NodeJS.ProcessEnv): string {
  if (env.XDG_RUNTIME_DIR) return env.XDG_RUNTIME_DIR;
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  return `/run/user/${uid}`;
}

function isSocket(p: string): boolean {
  try {
    return fs.statSync(p).isSocket();
  } catch {
    return false;
  }
}

/** Newest Hyprland instance whose command socket still exists. */
export function findHyprlandInstance(runtime: string): string | null {
  const dir = path.join(runtime, "hypr");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const live = names
    .filter((n) => isSocket(path.join(dir, n, ".socket.sock")))
    .map((n) => {
      let mtime = 0;
      try {
        mtime = fs.statSync(path.join(dir, n)).mtimeMs;
      } catch {
        /* ignore */
      }
      return { n, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return live[0]?.n ?? null;
}

export function findWaylandDisplay(runtime: string): string | null {
  let names: string[] = [];
  try {
    names = fs.readdirSync(runtime);
  } catch {
    return null;
  }
  const sockets = names
    .filter((n) => /^wayland-\d+$/.test(n) && isSocket(path.join(runtime, n)))
    .sort();
  return sockets[0] ?? null;
}

/** Resolve (without mutating) the Hyprland session env, or null when there is none. */
export function resolveDesktopSessionEnv(
  env: NodeJS.ProcessEnv = process.env,
): DesktopSessionEnv | null {
  const runtime = runtimeDir(env);
  const sigFromEnv = env.HYPRLAND_INSTANCE_SIGNATURE;
  const sig =
    sigFromEnv && isSocket(path.join(runtime, "hypr", sigFromEnv, ".socket.sock"))
      ? sigFromEnv
      : findHyprlandInstance(runtime);
  if (!sig) return null;
  const wayland =
    env.WAYLAND_DISPLAY && isSocket(path.join(runtime, env.WAYLAND_DISPLAY))
      ? env.WAYLAND_DISPLAY
      : findWaylandDisplay(runtime);
  if (!wayland) return null;
  return { XDG_RUNTIME_DIR: runtime, HYPRLAND_INSTANCE_SIGNATURE: sig, WAYLAND_DISPLAY: wayland };
}

/**
 * Fill the session vars into process.env when missing (so the existing
 * hyprland_* tools work from a headless-started gateway too). Returns the env.
 */
export function ensureDesktopSessionEnv(
  env: NodeJS.ProcessEnv = process.env,
): DesktopSessionEnv | null {
  const found = resolveDesktopSessionEnv(env);
  if (!found) return null;
  env.XDG_RUNTIME_DIR ||= found.XDG_RUNTIME_DIR;
  env.HYPRLAND_INSTANCE_SIGNATURE = found.HYPRLAND_INSTANCE_SIGNATURE;
  env.WAYLAND_DISPLAY = found.WAYLAND_DISPLAY;
  return found;
}
