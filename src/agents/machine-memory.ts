/**
 * Effective machine memory (VM /proc/meminfo vs container cgroup limit) and the
 * small-machine helpers built on it. No config / logging imports, so spawn
 * paths (coder env, MCP registration) can use it without import cycles.
 */

import { readFileSync } from "node:fs";

/** Machines below this much memory queue spawns and cap child heaps. */
export const SMALL_MACHINE_MB = 8192;

// ── Reading memory ───────────────────────────────────────────────────────────

function meminfoField(meminfo: string, field: string): number | null {
  const m = new RegExp(`^${field}:\\s+(\\d+)\\s*kB`, "m").exec(meminfo);
  if (!m) return null;
  return Math.floor(Number(m[1]) / 1024);
}

/** Parse MemAvailable (MB) from /proc/meminfo text; null when absent. */
export function parseMemAvailableMb(meminfo: string): number | null {
  return meminfoField(meminfo, "MemAvailable");
}

/** Parse MemTotal (MB) from /proc/meminfo text; null when absent. */
export function parseMemTotalMb(meminfo: string): number | null {
  return meminfoField(meminfo, "MemTotal");
}

export type CgroupMemory = { limitMb: number; usedMb: number };

/**
 * The container's memory limit and its non-reclaimable use, from cgroup v2
 * (memory.max / memory.current / memory.stat inactive_file) or v1. Null when
 * there is no limit ("max" or the v1 "unlimited" huge number) or no cgroup fs.
 */
export function readCgroupMemory(
  read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): CgroupMemory | null {
  const tryRead = (p: string): string | null => {
    try {
      return read(p).trim();
    } catch {
      return null;
    }
  };
  const inactiveFile = (stat: string | null, key: string): number => {
    const m = stat ? new RegExp(`^${key}\\s+(\\d+)`, "m").exec(stat) : null;
    return m ? Number(m[1]) : 0;
  };
  const toResult = (limitB: number, curB: number, inactiveB: number): CgroupMemory | null => {
    // v1 reports "no limit" as a number near 2^63; anything over 1 PB is "none".
    if (!Number.isFinite(limitB) || limitB <= 0 || limitB > 2 ** 50) return null;
    const used = Math.max(0, curB - inactiveB);
    return { limitMb: Math.floor(limitB / 1048576), usedMb: Math.floor(used / 1048576) };
  };
  const v2max = tryRead("/sys/fs/cgroup/memory.max");
  if (v2max !== null) {
    if (v2max === "max") return null;
    const cur = Number(tryRead("/sys/fs/cgroup/memory.current") ?? "0");
    const stat = tryRead("/sys/fs/cgroup/memory.stat");
    return toResult(Number(v2max), cur, inactiveFile(stat, "inactive_file"));
  }
  const v1max = tryRead("/sys/fs/cgroup/memory/memory.limit_in_bytes");
  if (v1max !== null) {
    const cur = Number(tryRead("/sys/fs/cgroup/memory/memory.usage_in_bytes") ?? "0");
    const stat = tryRead("/sys/fs/cgroup/memory/memory.stat");
    return toResult(Number(v1max), cur, inactiveFile(stat, "total_inactive_file"));
  }
  return null;
}

export type MachineMemory = { totalMb: number; availableMb: number };

/**
 * Effective machine memory: the smaller of the VM (/proc/meminfo) and the
 * container limit (cgroup), for both total and available. Null off Linux.
 */
export function computeMachineMemory(
  meminfo: string,
  cgroup: CgroupMemory | null,
): MachineMemory | null {
  const total = parseMemTotalMb(meminfo);
  const avail = parseMemAvailableMb(meminfo);
  if (avail === null) return null;
  let totalMb = total ?? avail;
  let availableMb = avail;
  if (cgroup && cgroup.limitMb < totalMb) {
    totalMb = cgroup.limitMb;
    availableMb = Math.min(availableMb, Math.max(0, cgroup.limitMb - cgroup.usedMb));
  }
  return { totalMb, availableMb };
}

export function readMachineMemory(): MachineMemory | null {
  if (process.platform !== "linux") return null;
  try {
    return computeMachineMemory(readFileSync("/proc/meminfo", "utf8"), readCgroupMemory());
  } catch {
    return null;
  }
}

export function readMemAvailableMb(): number | null {
  return readMachineMemory()?.availableMb ?? null;
}

let cachedTotalMb: number | null | undefined;
/** Effective total memory (MB) of this machine; cached (it does not change). */
export function readMemTotalMb(): number | null {
  if (cachedTotalMb === undefined) cachedTotalMb = readMachineMemory()?.totalMb ?? null;
  return cachedTotalMb;
}

/** True on machines under 8 GB (cloud tenants, small VPSes). */
export function isSmallMachine(totalMb: number | null = readMemTotalMb()): boolean {
  return totalMb !== null && totalMb > 0 && totalMb < SMALL_MACHINE_MB;
}

// ── Small-machine footprint for spawned CLIs + MCP servers ───────────────────

/** V8 heap cap (MB) for node children on a small machine; null on large ones. */
export function smallMachineHeapCapMb(totalMb: number | null = readMemTotalMb()): number | null {
  if (!isSmallMachine(totalMb)) return null;
  return Math.min(1024, Math.max(256, Math.round((totalMb as number) * 0.15)));
}

/**
 * NODE_OPTIONS for a spawned node child (CLI or MCP server) on a small machine:
 * the existing options with --max-old-space-size lowered to the small-machine
 * cap (an explicit smaller value is kept). Returns `current` unchanged on large
 * machines.
 */
export function capNodeOptionsForSmallMachine(
  current: string | undefined,
  totalMb: number | null = readMemTotalMb(),
): string | undefined {
  const cap = smallMachineHeapCapMb(totalMb);
  if (cap === null) return current;
  const cur = current ?? "";
  const m = /--max-old-space-size[= ](\d+)/.exec(cur);
  if (m && Number(m[1]) <= cap) return current;
  const rest = cur
    .replace(/--max-old-space-size[= ]\d+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [rest, `--max-old-space-size=${cap}`].filter(Boolean).join(" ");
}

/** Mutates `env` so node children get the small-machine heap cap. */
export function applySmallMachineNodeCap(env: NodeJS.ProcessEnv | Record<string, string>): void {
  const next = capNodeOptionsForSmallMachine(env.NODE_OPTIONS);
  if (next !== undefined && next !== env.NODE_OPTIONS) env.NODE_OPTIONS = next;
}
