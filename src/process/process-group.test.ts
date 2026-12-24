import { describe, expect, it, vi } from "vitest";

import { runCliProcess } from "../agents/cli-runner/stream.js";
import { runCommandWithTimeout } from "./exec.js";
import {
  signalProcessGroup,
  terminateProcessGroup,
  trackedProcessGroupCount,
} from "./process-group.js";

const posix = process.platform !== "win32";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, ms = 5000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

describe("terminateProcessGroup (unit)", () => {
  it("SIGTERMs the group, then SIGKILLs it after the grace if still alive", () => {
    const calls: Array<[number, NodeJS.Signals | 0]> = [];
    let timerFn: (() => void) | null = null;
    const child = { pid: 777, kill: vi.fn(), exitCode: null, signalCode: null };
    terminateProcessGroup(child, {
      graceMs: 10,
      kill: (pid, sig) => {
        calls.push([pid, sig]);
      },
      setTimer: ((fn: () => void) => {
        timerFn = fn;
        return 0;
      }) as unknown as typeof setTimeout,
    });
    if (posix) {
      expect(calls).toEqual([[-777, "SIGTERM"]]);
      timerFn!();
      expect(calls).toEqual([
        [-777, "SIGTERM"],
        [-777, 0],
        [-777, "SIGKILL"],
      ]);
      expect(child.kill).not.toHaveBeenCalled();
    }
  });

  it("never signals pid 0/1 groups", () => {
    const kill = vi.fn();
    expect(signalProcessGroup(1, "SIGKILL", kill)).toBe(false);
    expect(signalProcessGroup(0, "SIGKILL", kill)).toBe(false);
    expect(signalProcessGroup(undefined, "SIGKILL", kill)).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });
});

describe.runIf(posix)("one-shot CLI spawns kill the whole process tree", () => {
  it("runCommandWithTimeout(killTree) kills a hung grandchild on timeout", async () => {
    const started = Date.now();
    let grandchild = 0;
    const res = await runCommandWithTimeout(["sh", "-c", "sleep 300 & echo $! ; sleep 300"], {
      timeoutMs: 400,
      killTree: true,
    });
    grandchild = Number(res.stdout.trim());
    expect(grandchild).toBeGreaterThan(1);
    expect(res.killed).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await waitDead(grandchild)).toBe(true);
    expect(trackedProcessGroupCount()).toBe(0);
  });

  it("runCommandWithTimeout(killTree) reaps leftovers when the leader exits", async () => {
    // Leader exits at once; the background sleep (an "orphaned MCP server")
    // holds stdout open. Without the reap this would block for 300 s.
    const res = await runCommandWithTimeout(["sh", "-c", "sleep 300 & echo $!"], {
      timeoutMs: 20_000,
      killTree: true,
    });
    const grandchild = Number(res.stdout.trim());
    expect(res.code).toBe(0);
    expect(await waitDead(grandchild)).toBe(true);
  });

  it("runCliProcess kills the whole tree on timeout", async () => {
    const lines: string[] = [];
    const res = await runCliProcess({
      argv: ["sh", "-c", "sleep 300 & echo $! ; sleep 300"],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 400,
      onLine: (l) => lines.push(l),
    });
    expect(res.timedOut).toBe(true);
    const grandchild = Number(lines[0]);
    expect(grandchild).toBeGreaterThan(1);
    expect(await waitDead(grandchild)).toBe(true);
  });
});
