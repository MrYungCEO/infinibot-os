/**
 * Process-group helpers for one-shot CLI spawns (claude -p, codex exec,
 * opencode run, gemini, grok, the cli-routing connect probe, the CLI planner).
 *
 * Why: those CLIs are often wrappers (npm node shims → real binary) and spawn
 * their own MCP servers. Killing only the direct child on timeout orphans the
 * rest (measured: `opencode run` probes alive 14 h, ~320 MB each). Spawning
 * the CLI as its own process-group leader (detached: true on POSIX) lets us
 * signal the WHOLE tree with `process.kill(-pid, sig)`.
 *
 * Every tracked group is SIGKILLed when this process exits, so a gateway
 * shutdown never leaves probes behind. Windows: no process groups — falls back
 * to `child.kill()`.
 */

import type { ChildProcess } from "node:child_process";

export const DEFAULT_GROUP_KILL_GRACE_MS = 3000;

const IS_WINDOWS = process.platform === "win32";

/** Spread into spawn options to make the child a process-group leader (POSIX). */
export function processGroupSpawnOptions(): { detached?: boolean } {
  return IS_WINDOWS ? {} : { detached: true };
}

type Kill = (pid: number, signal: NodeJS.Signals | 0) => void;

/** Signal every process in the group led by `pid`. False when the group is gone. */
export function signalProcessGroup(
  pid: number | undefined,
  signal: NodeJS.Signals | 0,
  kill: Kill = (p, s) => process.kill(p, s),
): boolean {
  if (!pid || pid <= 1 || IS_WINDOWS) return false;
  try {
    kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

export function processGroupAlive(pid: number | undefined, kill?: Kill): boolean {
  return signalProcessGroup(pid, 0, kill);
}

const tracked = new Set<number>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const pid of tracked) signalProcessGroup(pid, "SIGKILL");
    tracked.clear();
  });
}

/** Kill this group if the current process exits. Returns an untrack function. */
export function trackProcessGroup(pid: number | undefined): () => void {
  if (!pid || IS_WINDOWS) return () => {};
  installExitHook();
  tracked.add(pid);
  return () => {
    tracked.delete(pid);
  };
}

/** Test seam. */
export function trackedProcessGroupCount(): number {
  return tracked.size;
}

/**
 * SIGTERM the child's whole group, then SIGKILL after `graceMs` if anything in
 * the group is still alive. Safe to call after the leader exited (reaps
 * leftover grandchildren such as orphaned MCP bridges).
 */
export function terminateProcessGroup(
  child: Pick<ChildProcess, "pid" | "kill" | "exitCode" | "signalCode">,
  opts: { graceMs?: number; kill?: Kill; setTimer?: typeof setTimeout } = {},
): void {
  const graceMs = opts.graceMs ?? DEFAULT_GROUP_KILL_GRACE_MS;
  const pid = child.pid;
  const viaGroup = signalProcessGroup(pid, "SIGTERM", opts.kill);
  const leaderAlive = child.exitCode === null && child.signalCode === null;
  if (!viaGroup) {
    if (!leaderAlive) return;
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
  const setTimer = opts.setTimer ?? setTimeout;
  const t = setTimer(() => {
    if (viaGroup) {
      if (processGroupAlive(pid, opts.kill)) signalProcessGroup(pid, "SIGKILL", opts.kill);
      return;
    }
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }, graceMs);
  (t as { unref?: () => void }).unref?.();
}
