/**
 * OOM-killer priority for agent children (Linux).
 *
 * On a small machine the kernel's OOM killer picks the biggest process, which
 * is usually the gateway, and the whole tenant goes down with it. The tenant
 * entrypoint (deploy/fly/gateway/entrypoint.sh, as root) lowers the gateway's
 * oom_score_adj and sets INFINIBOT_OOM_CHILD_ADJ. Children inherit the low
 * value, so this sweeper raises every other process of our uid (coder CLIs,
 * MCP servers, tmux, workers) back to INFINIBOT_OOM_CHILD_ADJ. A runaway agent
 * is then killed before the gateway. Raising a score needs no privilege.
 *
 * Off unless INFINIBOT_OOM_CHILD_ADJ is set; the edge proxy and our own
 * ancestors are left alone.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";

export type ProcInfo = { pid: number; ppid: number; uid: number; adj: number; cmdline: string };

export type OomFs = {
  listPids: () => number[];
  read: (path: string) => string;
  write: (path: string, data: string) => void;
};

const realFs: OomFs = {
  listPids: () =>
    readdirSync("/proc")
      .filter((n) => /^\d+$/.test(n))
      .map(Number),
  read: (p) => readFileSync(p, "utf8"),
  write: (p, d) => writeFileSync(p, d),
};

function readProc(fs: OomFs, pid: number): ProcInfo | null {
  try {
    const status = fs.read(`/proc/${pid}/status`);
    const ppid = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1] ?? -1);
    const uid = Number(/^Uid:\s+(\d+)/m.exec(status)?.[1] ?? -1);
    const adj = Number(fs.read(`/proc/${pid}/oom_score_adj`).trim());
    const cmdline = fs.read(`/proc/${pid}/cmdline`).split(String.fromCharCode(0)).join(" ").trim();
    return { pid, ppid, uid, adj, cmdline };
  } catch {
    return null;
  }
}

/**
 * Raise every same-uid process except `selfPid`, its ancestors and the edge
 * proxy to `childAdj`. Returns the pids it changed.
 */
export function sweepOomPriority(params: {
  selfPid: number;
  uid: number;
  childAdj: number;
  fs?: OomFs;
}): number[] {
  const fs = params.fs ?? realFs;
  const procs = new Map<number, ProcInfo>();
  for (const pid of fs.listPids()) {
    const p = readProc(fs, pid);
    if (p) procs.set(pid, p);
  }
  const protectedPids = new Set<number>();
  for (let cur = procs.get(params.selfPid); cur; cur = procs.get(cur.ppid)) {
    if (protectedPids.has(cur.pid)) break;
    protectedPids.add(cur.pid);
  }
  const changed: number[] = [];
  for (const p of procs.values()) {
    if (p.uid !== params.uid || protectedPids.has(p.pid)) continue;
    if (/edge\.mjs/.test(p.cmdline)) continue;
    if (p.adj >= params.childAdj) continue;
    try {
      fs.write(`/proc/${p.pid}/oom_score_adj`, String(params.childAdj));
      changed.push(p.pid);
    } catch {
      // gone, or not ours: skip
    }
  }
  return changed;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startOomPrioritySweeper(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== "linux" || timer) return false;
  const raw = env.INFINIBOT_OOM_CHILD_ADJ?.trim();
  if (!raw) return false;
  const childAdj = Math.min(1000, Math.max(-1000, Number(raw)));
  if (!Number.isFinite(childAdj)) return false;
  const uid = typeof process.getuid === "function" ? process.getuid() : -1;
  const run = () => {
    try {
      sweepOomPriority({ selfPid: process.pid, uid, childAdj });
    } catch {
      // best effort
    }
  };
  run();
  timer = setInterval(
    run,
    Number(env.INFINIBOT_OOM_SWEEP_MS) > 0 ? Number(env.INFINIBOT_OOM_SWEEP_MS) : 5000,
  );
  timer.unref?.();
  return true;
}
