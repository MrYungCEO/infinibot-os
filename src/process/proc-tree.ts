/**
 * Minimal /proc process-table reader (Linux). Used to find and kill the whole
 * process tree under a tmux pane (the pane's CLI plus every MCP server it
 * started) and to report RSS per agent session. No-op elsewhere.
 */

import { readdirSync, readFileSync } from "node:fs";

export type ProcEntry = { pid: number; ppid: number; rssKb: number; comm: string };

/** Parse one /proc/<pid>/stat line (comm may contain spaces/parens). */
export function parseProcStat(line: string, pageKb = 4): ProcEntry | null {
  const open = line.indexOf("(");
  const close = line.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = Number(line.slice(0, open).trim());
  const comm = line.slice(open + 1, close);
  const rest = line
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  // rest[0]=state, rest[1]=ppid, ..., rss is field 24 overall → rest[21]
  const ppid = Number(rest[1]);
  const rssPages = Number(rest[21]);
  if (!Number.isFinite(pid) || !Number.isFinite(ppid)) return null;
  return { pid, ppid, comm, rssKb: Number.isFinite(rssPages) ? rssPages * pageKb : 0 };
}

export function readProcTable(procDir = "/proc"): Map<number, ProcEntry> {
  const table = new Map<number, ProcEntry>();
  if (process.platform !== "linux") return table;
  let names: string[] = [];
  try {
    names = readdirSync(procDir);
  } catch {
    return table;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const entry = parseProcStat(readFileSync(`${procDir}/${name}/stat`, "utf8"));
      if (entry) table.set(entry.pid, entry);
    } catch {
      /* exited while reading */
    }
  }
  return table;
}

/** Roots plus every descendant, from a snapshot of the process table. */
export function collectDescendants(
  roots: readonly number[],
  table: Map<number, ProcEntry>,
): number[] {
  const children = new Map<number, number[]>();
  for (const e of table.values()) {
    const list = children.get(e.ppid);
    if (list) list.push(e.pid);
    else children.set(e.ppid, [e.pid]);
  }
  const out: number[] = [];
  const seen = new Set<number>();
  const stack = roots.filter((p) => p > 1);
  while (stack.length) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    if (table.has(pid)) out.push(pid);
    for (const c of children.get(pid) ?? []) stack.push(c);
  }
  return out;
}

export function sumRssMb(pids: readonly number[], table: Map<number, ProcEntry>): number {
  let kb = 0;
  for (const pid of pids) kb += table.get(pid)?.rssKb ?? 0;
  return Math.round(kb / 1024);
}
