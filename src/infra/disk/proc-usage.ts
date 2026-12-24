/**
 * "Is anything using this directory?" from /proc: a process whose cwd is inside
 * it, or whose command line names it. Linux only; elsewhere the scan returns
 * null and callers must treat every path as IN USE (never delete on a guess).
 */
import { readdirSync, readFileSync, readlinkSync } from "node:fs";

export interface ProcInfo {
  pid: number;
  cwd: string | null;
  cmdline: string;
}

export function scanProcesses(procRoot = "/proc"): ProcInfo[] | null {
  let names: string[];
  try {
    names = readdirSync(procRoot);
  } catch {
    return null;
  }
  const out: ProcInfo[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === process.pid) continue;
    let cwd: string | null = null;
    let cmdline = "";
    try {
      cwd = readlinkSync(`${procRoot}/${name}/cwd`);
    } catch {
      cwd = null; // other user's process / exited
    }
    try {
      cmdline = readFileSync(`${procRoot}/${name}/cmdline`, "utf8").replace(/\0/g, " ");
    } catch {
      cmdline = "";
    }
    if (cwd === null && !cmdline) continue;
    out.push({ pid, cwd, cmdline });
  }
  return out;
}

function boundaryAfter(s: string, idx: number, len: number): boolean {
  const next = s.charAt(idx + len);
  // "IB-foo" must not match inside "IB-foo-bar" / "IB-foo2".
  return next === "" || !/[A-Za-z0-9_.-]/.test(next);
}

export function textMentionsPath(text: string, p: string): boolean {
  let from = 0;
  for (;;) {
    const idx = text.indexOf(p, from);
    if (idx < 0) return false;
    if (boundaryAfter(text, idx, p.length)) return true;
    from = idx + 1;
  }
}

/** Pids using `dir` (cwd inside it or named on the command line). */
export function processesUsing(dir: string, procs: ProcInfo[]): number[] {
  const d = dir.replace(/\/+$/, "");
  const pids: number[] = [];
  for (const p of procs) {
    const cwdHit = p.cwd !== null && (p.cwd === d || p.cwd.startsWith(`${d}/`));
    if (cwdHit || (p.cmdline && textMentionsPath(p.cmdline, d))) pids.push(p.pid);
  }
  return pids;
}
