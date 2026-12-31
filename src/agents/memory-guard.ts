/**
 * Memory guard for hosted tenant Machines (Linux).
 *
 * A 2 GB wake-on-use Machine has no swap. A runaway coder CLI run there used to
 * push MemAvailable from ~900 MB to 17 MB; the kernel did not OOM-kill, it
 * thrashed page cache (memory PSI ~40%, iowait 170%) and the gateway hung for
 * minutes. Two layers stop that:
 *
 *  1. The entrypoint (as root) creates an agents memory cgroup capped at
 *     MemTotal − reserve and exports INFINIBOT_AGENT_CGROUP. This module moves
 *     every agent process (the same set oom-priority.ts raises: same uid, not
 *     the gateway, its ancestors or the edge) into it, so a runaway run hits
 *     ITS limit and the kernel kills it inside the cgroup. The gateway stays out.
 *     The cgroup limit is RE-TUNED every tick to what the Machine can actually
 *     spare: agents usage + MemAvailable − INFINIBOT_MEM_GUARD_HEADROOM_MB
 *     (default 350). A fixed "MemTotal − reserve" was proven wrong on the canary
 *     (2026-12-21): next to a 640 MB gateway it still let a run push MemAvailable
 *     to 0 and page cache to 12 MB, and the box thrashed for 7 minutes without an
 *     OOM kill. With the tuned limit the KERNEL stops the run inside the cgroup,
 *     so it works even when the gateway itself is too starved to run this timer.
 *  2. A watchdog on MemAvailable + memory PSI: below INFINIBOT_MEM_GUARD_MIN_MB
 *     (default 200) or PSI full avg10 > INFINIBOT_MEM_GUARD_PSI_FULL (default 25),
 *     two reads in a row (one when under half the minimum), it SIGKILLs the agent
 *     process tree using the most memory. Works without the cgroup too.
 *
 * Every stop (ours or a cgroup OOM kill) is recorded, so a failed CLI run can
 * tell the member "this task needed more memory than your plan has" instead of
 * a cryptic "killed", and reported to the orchestrator (tenant.agent_memory_stopped).
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createSubsystemLogger } from "../logging/subsystem.js";

const log = createSubsystemLogger("memory-guard");

export type GuardFs = {
  listPids: () => number[];
  read: (p: string) => string;
  write: (p: string, data: string) => void;
};

const realFs: GuardFs = {
  listPids: () =>
    readdirSync("/proc")
      .filter((n) => /^\d+$/.test(n))
      .map(Number),
  read: (p) => readFileSync(p, "utf8"),
  write: (p, d) => writeFileSync(p, d),
};

export type GuardProc = {
  pid: number;
  ppid: number;
  uid: number;
  rssKb: number;
  /** argv joined with spaces. */
  cmdline: string;
  /** Memory cgroup path of the process (v1 "memory" line, else the v2 "0::" line). */
  cgroup: string | null;
};

export type AgentMemoryKillReason = "cgroup_limit" | "low_memory";

export type AgentMemoryKill = {
  at: number;
  pid: number;
  /** Basename of the program only (never arguments). */
  command: string;
  rssMb: number;
  reason: AgentMemoryKillReason;
  limitMb: number | null;
  totalMb: number | null;
  /** Every pid in the stopped tree plus the victim's agent ancestors (for run matching). */
  pids: number[];
};

// ── /proc parsing ───────────────────────────────────────────────────────────

function memoryCgroupOf(text: string): string | null {
  let v2: string | null = null;
  for (const line of text.split("\n")) {
    const m = /^(\d+):([^:]*):(.*)$/.exec(line.trim());
    if (!m) continue;
    if (m[2]!.split(",").includes("memory")) return m[3]!;
    if (m[1] === "0" && m[2] === "") v2 = m[3]!;
  }
  return v2;
}

export function readGuardProc(fs: GuardFs, pid: number): GuardProc | null {
  try {
    const status = fs.read(`/proc/${pid}/status`);
    const ppid = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1] ?? -1);
    const uid = Number(/^Uid:\s+(\d+)/m.exec(status)?.[1] ?? -1);
    const rssKb = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
    let cmdline = "";
    try {
      cmdline = fs.read(`/proc/${pid}/cmdline`).split("\0").join(" ").trim();
    } catch {
      /* zombie */
    }
    let cgroup: string | null = null;
    try {
      cgroup = memoryCgroupOf(fs.read(`/proc/${pid}/cgroup`));
    } catch {
      /* no cgroup info */
    }
    return { pid, ppid, uid, rssKb, cmdline, cgroup };
  } catch {
    return null;
  }
}

export function listGuardProcs(fs: GuardFs): Map<number, GuardProc> {
  const procs = new Map<number, GuardProc>();
  let pids: number[] = [];
  try {
    pids = fs.listPids();
  } catch {
    return procs;
  }
  for (const pid of pids) {
    const p = readGuardProc(fs, pid);
    if (p) procs.set(pid, p);
  }
  return procs;
}

/** Self + ancestors (never moved or killed). */
export function protectedPids(procs: Map<number, GuardProc>, selfPid: number): Set<number> {
  const out = new Set<number>([selfPid]);
  const seen = new Set<number>();
  for (let cur = procs.get(selfPid); cur && !seen.has(cur.pid); cur = procs.get(cur.ppid)) {
    seen.add(cur.pid);
    out.add(cur.pid);
  }
  return out;
}

function isEdge(p: GuardProc): boolean {
  return /edge\.mjs/.test(p.cmdline);
}

/** Agent processes: same uid, not protected, not the edge (and not the edge's children). */
export function agentProcs(params: {
  procs: Map<number, GuardProc>;
  selfPid: number;
  uid: number;
}): GuardProc[] {
  const prot = protectedPids(params.procs, params.selfPid);
  const edges = new Set([...params.procs.values()].filter(isEdge).map((p) => p.pid));
  const underEdge = (p: GuardProc): boolean => {
    const seen = new Set<number>();
    for (let cur: GuardProc | undefined = p; cur && !seen.has(cur.pid); ) {
      seen.add(cur.pid);
      if (edges.has(cur.pid)) return true;
      cur = params.procs.get(cur.ppid);
    }
    return false;
  };
  // The gateway's own worker threads-as-processes (reports worker etc.) are part of
  // the gateway, not an agent run: leave them with the gateway.
  const gatewayWorker = (p: GuardProc): boolean =>
    p.ppid === params.selfPid && /\/dist\/\S*worker/.test(p.cmdline);
  return [...params.procs.values()].filter(
    (p) => p.uid === params.uid && !prot.has(p.pid) && !underEdge(p) && !gatewayWorker(p),
  );
}

/** Relative cgroup path ("/ib-agents") for a mounted cgroup directory. */
export function cgroupRelPath(cgroupDir: string): string {
  const norm = cgroupDir.replace(/\/+$/, "");
  for (const mount of ["/sys/fs/cgroup/memory", "/sys/fs/cgroup/unified", "/sys/fs/cgroup"]) {
    if (norm === mount) return "/";
    if (norm.startsWith(`${mount}/`)) return norm.slice(mount.length);
  }
  return norm;
}

/** Which agent processes still need moving into the agents cgroup. */
export function pidsToMove(agents: GuardProc[], relPath: string): number[] {
  return agents.filter((p) => p.cgroup !== null && p.cgroup !== relPath).map((p) => p.pid);
}

/** Move agent processes into the cgroup; returns the pids moved. */
export function sweepIntoCgroup(params: {
  cgroupDir: string;
  selfPid: number;
  uid: number;
  fs?: GuardFs;
  procs?: Map<number, GuardProc>;
}): number[] {
  const fs = params.fs ?? realFs;
  const procs = params.procs ?? listGuardProcs(fs);
  const agents = agentProcs({ procs, selfPid: params.selfPid, uid: params.uid });
  const moved: number[] = [];
  for (const pid of pidsToMove(agents, cgroupRelPath(params.cgroupDir))) {
    try {
      fs.write(path.posix.join(params.cgroupDir, "cgroup.procs"), String(pid));
      moved.push(pid);
    } catch {
      // gone, a kernel thread, or not ours: skip
    }
  }
  return moved;
}

// ── trees + victim choice ──────────────────────────────────────────────────

export type AgentTree = { root: GuardProc; pids: number[]; rssKb: number };

/**
 * Agent process trees: each agent whose parent is not an agent (a direct child
 * of the gateway, usually) is a root; its descendants belong to it.
 */
export function agentTrees(agents: GuardProc[]): AgentTree[] {
  const byPid = new Map(agents.map((p) => [p.pid, p]));
  const children = new Map<number, GuardProc[]>();
  for (const p of agents) {
    const list = children.get(p.ppid);
    if (list) list.push(p);
    else children.set(p.ppid, [p]);
  }
  const trees: AgentTree[] = [];
  for (const root of agents) {
    if (byPid.has(root.ppid)) continue;
    const pids: number[] = [];
    let rssKb = 0;
    const stack = [root];
    const seen = new Set<number>();
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      pids.push(p.pid);
      rssKb += p.rssKb;
      for (const c of children.get(p.pid) ?? []) stack.push(c);
    }
    trees.push({ root, pids, rssKb });
  }
  return trees;
}

/** The agent tree using the most memory (null when there is none worth stopping). */
export function pickVictimTree(agents: GuardProc[], minRssKb = 16 * 1024): AgentTree | null {
  let best: AgentTree | null = null;
  for (const t of agentTrees(agents)) {
    if (t.rssKb < minRssKb) continue;
    if (!best || t.rssKb > best.rssKb) best = t;
  }
  return best;
}

export function commandBasename(cmdline: string): string {
  const argv = cmdline.split(" ").filter(Boolean);
  let prog = argv[0] ?? "";
  // "node /path/codex.js" → the script is the program people know.
  if (/(^|\/)(node|nodejs|bun|python3?|deno)$/.test(prog) && argv[1] && !argv[1].startsWith("-")) {
    prog = argv[1];
  }
  return (path.posix.basename(prog) || "unknown").slice(0, 60);
}

// ── memory readings ────────────────────────────────────────────────────────

export type MemReading = {
  availableMb: number | null;
  totalMb: number | null;
  psiSome10: number | null;
  psiFull10: number | null;
};

export function parseMeminfo(text: string): Pick<MemReading, "availableMb" | "totalMb"> {
  const kb = (k: string) => {
    const m = new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(text);
    return m ? Number(m[1]) : null;
  };
  const total = kb("MemTotal");
  const avail = kb("MemAvailable");
  return {
    availableMb: avail === null ? null : Math.round(avail / 1024),
    totalMb: total === null ? null : Math.round(total / 1024),
  };
}

export function parsePsi(text: string): Pick<MemReading, "psiSome10" | "psiFull10"> {
  const avg = (kind: string) => {
    const m = new RegExp(`^${kind}\\s.*?avg10=([\\d.]+)`, "m").exec(text);
    return m ? Number(m[1]) : null;
  };
  return { psiSome10: avg("some"), psiFull10: avg("full") };
}

export function readMemReading(fs: GuardFs = realFs): MemReading {
  let mem: Pick<MemReading, "availableMb" | "totalMb"> = { availableMb: null, totalMb: null };
  let psi: Pick<MemReading, "psiSome10" | "psiFull10"> = { psiSome10: null, psiFull10: null };
  try {
    mem = parseMeminfo(fs.read("/proc/meminfo"));
  } catch {
    /* not Linux */
  }
  try {
    psi = parsePsi(fs.read("/proc/pressure/memory"));
  } catch {
    /* kernel without PSI */
  }
  return { ...mem, ...psi };
}

/** Cgroup OOM-kill counter (v1 memory.oom_control "oom_kill", v2 memory.events). */
export function readCgroupOomKills(fs: GuardFs, cgroupDir: string): number | null {
  for (const file of ["memory.events", "memory.oom_control"]) {
    try {
      const m = /^oom_kill\s+(\d+)/m.exec(fs.read(path.posix.join(cgroupDir, file)));
      if (m) return Number(m[1]);
    } catch {
      /* other cgroup version */
    }
  }
  return null;
}

/** The cgroup's memory limit in MB (null when unlimited / unreadable). */
export function readCgroupLimitMb(fs: GuardFs, cgroupDir: string): number | null {
  for (const file of ["memory.max", "memory.limit_in_bytes"]) {
    try {
      const raw = fs.read(path.posix.join(cgroupDir, file)).trim();
      if (raw === "max") return null;
      const n = Number(raw);
      // v1 "unlimited" is a huge page-aligned number.
      if (Number.isFinite(n) && n > 0 && n < 2 ** 60) return Math.round(n / 1024 / 1024);
    } catch {
      /* other version */
    }
  }
  return null;
}

/** Memory the agents cgroup is using now, in MB (v2 memory.current, v1 memory.usage_in_bytes). */
export function readCgroupUsageMb(fs: GuardFs, cgroupDir: string): number | null {
  for (const file of ["memory.current", "memory.usage_in_bytes"]) {
    try {
      const n = Number(fs.read(path.posix.join(cgroupDir, file)).trim());
      if (Number.isFinite(n) && n >= 0) return Math.round(n / 1024 / 1024);
    } catch {
      /* other version */
    }
  }
  return null;
}

/**
 * The agents limit the Machine can afford right now: what agents use plus what is
 * still available, minus a headroom the gateway's page cache keeps. Agents growing
 * moves MB from "available" to "usage" (the sum stays put), so the limit only drops
 * when something OUTSIDE the cgroup (the gateway) grows.
 */
export function planAgentLimitMb(p: {
  availableMb: number | null;
  usageMb: number | null;
  totalMb: number | null;
  headroomMb: number;
  floorMb?: number;
}): number | null {
  if (p.availableMb === null || p.usageMb === null || p.headroomMb <= 0) return null;
  const floor = p.floorMb ?? 128;
  const ceiling = p.totalMb !== null ? Math.max(floor, p.totalMb - p.headroomMb) : Infinity;
  return Math.round(Math.min(ceiling, Math.max(floor, p.usageMb + p.availableMb - p.headroomMb)));
}

/** Write the agents limit (v2 memory.max, else v1 memory.limit_in_bytes). Throws on EBUSY etc. */
export function writeCgroupLimitMb(fs: GuardFs, cgroupDir: string, mb: number): void {
  const bytes = String(Math.round(mb) * 1024 * 1024);
  let lastErr: unknown = null;
  for (const file of ["memory.max", "memory.limit_in_bytes"]) {
    try {
      fs.write(path.posix.join(cgroupDir, file), bytes);
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("no limit file");
}

// ── decisions ──────────────────────────────────────────────────────────────

export type GuardThresholds = {
  minAvailableMb: number;
  psiFullLimit: number;
  /** Consecutive bad reads before a kill. */
  strikes: number;
  /** After a kill, wait this long for memory to come back before another. */
  cooldownMs: number;
  /** "Memory is getting low" report threshold. */
  warnAvailableMb: number;
  warnPsiFull: number;
  /** MemAvailable the agents cgroup limit keeps free for the gateway (0 = fixed limit). */
  headroomMb: number;
};

export function resolveThresholds(env: NodeJS.ProcessEnv = process.env): GuardThresholds {
  const n = (v: string | undefined, d: number) => {
    const x = Number(v);
    return v?.trim() && Number.isFinite(x) && x >= 0 ? x : d;
  };
  const minAvailableMb = n(env.INFINIBOT_MEM_GUARD_MIN_MB, 200);
  return {
    minAvailableMb,
    psiFullLimit: n(env.INFINIBOT_MEM_GUARD_PSI_FULL, 25),
    strikes: 2,
    cooldownMs: 5000,
    warnAvailableMb: Math.max(minAvailableMb + 60, 150),
    warnPsiFull: 10,
    headroomMb: n(env.INFINIBOT_MEM_GUARD_HEADROOM_MB, 350),
  };
}

export function isMemoryCritical(r: MemReading, t: GuardThresholds): boolean {
  return (
    (r.availableMb !== null && r.availableMb < t.minAvailableMb) ||
    (r.psiFull10 !== null && r.psiFull10 > t.psiFullLimit)
  );
}

export function isMemoryLow(r: MemReading, t: GuardThresholds): boolean {
  return (
    isMemoryCritical(r, t) ||
    (r.availableMb !== null && r.availableMb < t.warnAvailableMb) ||
    (r.psiFull10 !== null && r.psiFull10 > t.warnPsiFull)
  );
}

// ── kill records ───────────────────────────────────────────────────────────

const RING_MAX = 32;
const kills: AgentMemoryKill[] = [];
type KillListener = (k: AgentMemoryKill) => void;
const listeners = new Set<KillListener>();

export function recordAgentMemoryKill(k: AgentMemoryKill): void {
  kills.push(k);
  while (kills.length > RING_MAX) kills.shift();
  for (const l of listeners) {
    try {
      l(k);
    } catch {
      /* never break the guard */
    }
  }
}

export function onAgentMemoryKill(l: KillListener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/**
 * The most recent memory stop at or after `sinceMs`. With `pid`, only a stop
 * that hit that process or its tree (the CLI itself, or something it started).
 */
export function recentAgentMemoryKill(sinceMs: number, pid?: number): AgentMemoryKill | null {
  for (let i = kills.length - 1; i >= 0; i--) {
    const k = kills[i]!;
    if (k.at < sinceMs) break;
    if (pid === undefined || k.pid === pid || k.pids.includes(pid)) return k;
  }
  return null;
}

/**
 * Did the memory guard (or the agents cgroup) stop this CLI run? A stop that hit
 * the run's own process tree counts whatever the exit; a SIGKILL / exit 137
 * with any stop recorded during the run counts too (the kill may have named a
 * wrapper the run started).
 */
export function memoryKillForRun(run: {
  startedAt: number;
  pid?: number;
  code: number | null;
  signal: NodeJS.Signals | null;
}): AgentMemoryKill | null {
  const found = matchMemoryKill(run);
  if (found || !pollGuardNow || (run.code === 0 && run.signal === null)) return found;
  // The kernel's cgroup OOM kill is only RECORDED on the guard's next tick, and the CLI's
  // exit can be handled first (the user would see the CLI's last stderr
  // line instead of the memory message). Run a pass now, then look again.
  try {
    pollGuardNow();
  } catch {
    /* best effort */
  }
  return matchMemoryKill(run);
}

/** Set while a guard runs: one synchronous pass (see memoryKillForRun). */
let pollGuardNow: (() => void) | null = null;

export function setMemoryGuardPollForTest(fn: (() => void) | null): void {
  pollGuardNow = fn;
}

function matchMemoryKill(run: {
  startedAt: number;
  pid?: number;
  code: number | null;
  signal: NodeJS.Signals | null;
}): AgentMemoryKill | null {
  if (typeof run.pid === "number") {
    const own = recentAgentMemoryKill(run.startedAt, run.pid);
    if (own) return own;
  }
  if (run.signal === "SIGKILL" || run.code === 137) return recentAgentMemoryKill(run.startedAt);
  return null;
}

export function resetAgentMemoryKillsForTest(): void {
  kills.length = 0;
  listeners.clear();
  pollGuardNow = null;
}

/** Plain-English message for a run the guard stopped. */
export function describeAgentMemoryKill(k: Pick<AgentMemoryKill, "totalMb">): string {
  const gb = k.totalMb ? Math.max(1, Math.round(k.totalMb / 1024)) : null;
  const plan = gb ? `your plan has (${gb} GB)` : "your plan has";
  return `This task needed more memory than ${plan}, so it was stopped to keep your workspace running. Try a smaller task, or upgrade for more memory.`;
}

// ── the guard ──────────────────────────────────────────────────────────────

export type GuardDeps = {
  fs: GuardFs;
  selfPid: number;
  uid: number;
  cgroupDir: string | null;
  thresholds: GuardThresholds;
  now: () => number;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  onLowMemory?: (r: MemReading) => void;
};

/**
 * One guard instance. `tick()` runs a full pass (move into cgroup, check
 * memory, detect cgroup OOM kills); exported for tests with a fake fs.
 */
export function createMemoryGuard(deps: GuardDeps) {
  let strikes = 0;
  let lastKillAt = 0;
  let oomKills: number | null = deps.cgroupDir ? readCgroupOomKills(deps.fs, deps.cgroupDir) : null;
  /** Previous pass's agents, to name the process a cgroup OOM kill took. */
  let lastAgents = new Map<number, GuardProc>();
  let lastAncestry = new Map<number, number[]>();

  const limitMb = () => (deps.cgroupDir ? readCgroupLimitMb(deps.fs, deps.cgroupDir) : null);

  function ancestryOf(p: GuardProc, byPid: Map<number, GuardProc>): number[] {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let cur = byPid.get(p.ppid); cur && !seen.has(cur.pid); cur = byPid.get(cur.ppid)) {
      seen.add(cur.pid);
      out.push(cur.pid);
    }
    return out;
  }

  function tick(): {
    moved: number[];
    killed: AgentMemoryKill | null;
    cgroupKill: AgentMemoryKill | null;
    tunedLimitMb: number | null;
  } {
    const procs = listGuardProcs(deps.fs);
    const agents = agentProcs({ procs, selfPid: deps.selfPid, uid: deps.uid });
    const byPid = new Map(agents.map((p) => [p.pid, p]));
    let moved: number[] = [];
    if (deps.cgroupDir) {
      moved = sweepIntoCgroup({
        cgroupDir: deps.cgroupDir,
        selfPid: deps.selfPid,
        uid: deps.uid,
        fs: deps.fs,
        procs,
      });
    }

    // (iii) kernel OOM kills inside the agents cgroup.
    let cgroupKill: AgentMemoryKill | null = null;
    if (deps.cgroupDir) {
      const cur = readCgroupOomKills(deps.fs, deps.cgroupDir);
      if (cur !== null && oomKills !== null && cur > oomKills) {
        const gone = [...lastAgents.values()].filter((p) => !procs.has(p.pid));
        gone.sort((a, b) => b.rssKb - a.rssKb);
        const victim = gone[0];
        const reading = readMemReading(deps.fs);
        cgroupKill = {
          at: deps.now(),
          pid: victim?.pid ?? 0,
          command: victim ? commandBasename(victim.cmdline) : "unknown",
          rssMb: victim ? Math.round(victim.rssKb / 1024) : 0,
          reason: "cgroup_limit",
          limitMb: limitMb(),
          totalMb: reading.totalMb,
          pids: victim ? [victim.pid, ...(lastAncestry.get(victim.pid) ?? [])] : [],
        };
        recordAgentMemoryKill(cgroupKill);
        log.warn(
          `agent memory limit hit: kernel stopped ${cgroupKill.command} (pid ${cgroupKill.pid}, ~${cgroupKill.rssMb} MB; limit ${cgroupKill.limitMb ?? "?"} MB)`,
        );
      }
      if (cur !== null) oomKills = cur;
    }
    lastAgents = byPid;
    lastAncestry = new Map(agents.map((p) => [p.pid, ancestryOf(p, byPid)]));

    // (ii) MemAvailable / PSI watchdog.
    const reading = readMemReading(deps.fs);
    let killed: AgentMemoryKill | null = null;

    // (i b) re-tune the agents limit to what the Machine can spare right now. When the
    // kernel refuses (agents already above it: the gateway grew), stop the biggest run.
    let overLimit = false;
    let tunedLimitMb: number | null = null;
    if (deps.cgroupDir && deps.thresholds.headroomMb > 0) {
      const want = planAgentLimitMb({
        availableMb: reading.availableMb,
        usageMb: readCgroupUsageMb(deps.fs, deps.cgroupDir),
        totalMb: reading.totalMb,
        headroomMb: deps.thresholds.headroomMb,
      });
      const cur = limitMb();
      if (want !== null && (cur === null || Math.abs(want - cur) >= 16)) {
        try {
          writeCgroupLimitMb(deps.fs, deps.cgroupDir, want);
          tunedLimitMb = want;
        } catch {
          overLimit = want < (cur ?? Infinity);
        }
      }
    }

    if (isMemoryLow(reading, deps.thresholds)) deps.onLowMemory?.(reading);
    const severe =
      overLimit ||
      (reading.availableMb !== null && reading.availableMb < deps.thresholds.minAvailableMb / 2);
    if (isMemoryCritical(reading, deps.thresholds) || severe)
      strikes += severe ? deps.thresholds.strikes : 1;
    else strikes = 0;
    if (
      strikes >= deps.thresholds.strikes &&
      deps.now() - lastKillAt >= deps.thresholds.cooldownMs
    ) {
      const tree = pickVictimTree(agents);
      if (tree) {
        // Children first, so nothing re-parents and lingers.
        for (const pid of [...tree.pids].reverse()) {
          try {
            deps.kill(pid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
        lastKillAt = deps.now();
        strikes = 0;
        killed = {
          at: deps.now(),
          pid: tree.root.pid,
          command: commandBasename(tree.root.cmdline),
          rssMb: Math.round(tree.rssKb / 1024),
          reason: "low_memory",
          limitMb: limitMb(),
          totalMb: reading.totalMb,
          pids: tree.pids,
        };
        recordAgentMemoryKill(killed);
        log.warn(
          `memory low (${reading.availableMb ?? "?"} MB available, PSI full ${reading.psiFull10 ?? "?"}): stopped ${killed.command} (pid ${killed.pid}, ${tree.pids.length} processes, ~${killed.rssMb} MB)`,
        );
      }
    }
    return { moved, killed, cgroupKill, tunedLimitMb };
  }

  return { tick };
}

// ── wiring ─────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Start on a hosted Linux Machine (INFINIBOT_AGENT_CGROUP or FLEET_TENANT_ID).
 * INFINIBOT_MEM_GUARD=0 turns it off.
 */
export function startMemoryGuard(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== "linux" || timer) return false;
  if (["0", "off", "false"].includes((env.INFINIBOT_MEM_GUARD ?? "").trim().toLowerCase()))
    return false;
  const cgroupDir = env.INFINIBOT_AGENT_CGROUP?.trim() || null;
  if (!cgroupDir && !env.FLEET_TENANT_ID?.trim()) return false;
  const uid = typeof process.getuid === "function" ? process.getuid() : -1;
  const report = (fn: (r: import("../open-core/hosted-compat/ops-reporter.js").OpsReporter) => void) => {
    void import("../open-core/hosted-compat/ops-reporter.js")
      .then((m) => {
        const r = m.getOpsReporter();
        if (r) fn(r);
      })
      .catch(() => {});
  };
  onAgentMemoryKill((k) => report((r) => r.recordAgentMemoryStopped(k)));
  const guard = createMemoryGuard({
    fs: realFs,
    selfPid: process.pid,
    uid,
    cgroupDir,
    thresholds: resolveThresholds(env),
    now: Date.now,
    kill: (pid, sig) => process.kill(pid, sig),
    // The reporter rate-limits this to one per 10 min.
    onLowMemory: (reading) => report((r) => void r.recordMemoryLow(reading)),
  });
  const run = () => {
    try {
      guard.tick();
    } catch {
      // best effort
    }
  };
  run();
  pollGuardNow = run;
  const ms = Number(env.INFINIBOT_MEM_GUARD_MS);
  timer = setInterval(run, Number.isFinite(ms) && ms >= 200 ? ms : 500);
  timer.unref?.();
  log.info(`memory guard on${cgroupDir ? ` (agents cgroup ${cgroupDir})` : " (no agents cgroup)"}`);
  return true;
}
