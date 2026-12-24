import { afterEach, describe, expect, it } from "vitest";

import {
  agentProcs,
  agentTrees,
  cgroupRelPath,
  commandBasename,
  createMemoryGuard,
  describeAgentMemoryKill,
  isMemoryCritical,
  listGuardProcs,
  memoryKillForRun,
  onAgentMemoryKill,
  pickVictimTree,
  planAgentLimitMb,
  recentAgentMemoryKill,
  recordAgentMemoryKill,
  resetAgentMemoryKillsForTest,
  resolveThresholds,
  setMemoryGuardPollForTest,
  sweepIntoCgroup,
  type GuardFs,
} from "./memory-guard.js";

type FakeProc = {
  pid: number;
  ppid: number;
  uid: number;
  rssMb: number;
  cmd: string;
  cg?: string;
};

const CG = "/sys/fs/cgroup/memory/ib-agents";

/** Fly canary layout: tini (root) → entrypoint bash → gateway + edge; agents under the gateway. */
function machine(extra: FakeProc[] = []): FakeProc[] {
  return [
    { pid: 1, ppid: 0, uid: 0, rssMb: 2, cmd: "/fly/init" },
    { pid: 600, ppid: 1, uid: 0, rssMb: 1, cmd: "tini -- /app/deploy/fly/gateway/entrypoint.sh" },
    { pid: 622, ppid: 600, uid: 1000, rssMb: 3, cmd: "bash /app/deploy/fly/gateway/entrypoint.sh" },
    { pid: 640, ppid: 622, uid: 1000, rssMb: 700, cmd: "node dist/entry.js gateway --port 18080" },
    { pid: 650, ppid: 622, uid: 1000, rssMb: 40, cmd: "node deploy/fly/gateway/edge.mjs" },
    ...extra,
  ];
}

function fakeFs(
  procs: FakeProc[],
  opts: { meminfo?: string; psi?: string; oomControl?: string; limitBytes?: string } = {},
) {
  const list = [...procs];
  const writes: Array<[string, string]> = [];
  const state = {
    meminfo: opts.meminfo ?? "MemTotal: 2014000 kB\nMemAvailable: 900000 kB\n",
    psi:
      opts.psi ??
      "some avg10=0.00 avg60=0 avg300=0 total=0\nfull avg10=0.00 avg60=0 avg300=0 total=0\n",
    oomControl: opts.oomControl ?? "oom_kill_disable 0\nunder_oom 0\noom_kill 0\n",
    limitBytes: opts.limitBytes ?? String(1267 * 1024 * 1024),
  };
  const fs: GuardFs = {
    listPids: () => list.map((p) => p.pid),
    read: (path) => {
      if (path === "/proc/meminfo") return state.meminfo;
      if (path === "/proc/pressure/memory") return state.psi;
      if (path === `${CG}/memory.oom_control`) return state.oomControl;
      if (path === `${CG}/memory.limit_in_bytes`) return state.limitBytes;
      const m = /^\/proc\/(\d+)\/(.+)$/.exec(path);
      if (!m) throw new Error(`ENOENT ${path}`);
      const p = list.find((x) => x.pid === Number(m[1]));
      if (!p) throw new Error("ENOENT");
      if (m[2] === "status")
        return `Name:\tx\nPPid:\t${p.ppid}\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\nVmRSS:\t${p.rssMb * 1024} kB\n`;
      if (m[2] === "cmdline") return p.cmd.split(" ").join("\0");
      if (m[2] === "cgroup") return `12:cpu,cpuacct:/\n9:memory:${p.cg ?? "/"}\n0::/\n`;
      throw new Error("ENOENT");
    },
    write: (path, data) => {
      writes.push([path, data]);
      if (path === `${CG}/cgroup.procs`) {
        const p = list.find((x) => x.pid === Number(data));
        if (!p) throw new Error("ESRCH");
        p.cg = "/ib-agents";
      }
    },
  };
  return { fs, writes, list, state };
}

afterEach(() => resetAgentMemoryKillsForTest());

describe("agent process selection", () => {
  it("never the gateway, its ancestors, the edge or root; everything else of our uid", () => {
    const { fs } = fakeFs(
      machine([
        {
          pid: 700,
          ppid: 640,
          uid: 1000,
          rssMb: 300,
          cmd: "node /data/home/.npm-global/bin/codex exec",
        },
        { pid: 701, ppid: 700, uid: 1000, rssMb: 50, cmd: "/usr/bin/rg foo" },
        { pid: 710, ppid: 640, uid: 1000, rssMb: 60, cmd: "npx some-mcp-server" },
        { pid: 800, ppid: 1, uid: 0, rssMb: 5, cmd: "/usr/sbin/sshd" },
      ]),
    );
    const procs = listGuardProcs(fs);
    const agents = agentProcs({ procs, selfPid: 640, uid: 1000 })
      .map((p) => p.pid)
      .sort();
    expect(agents).toEqual([700, 701, 710]);
  });

  it("moves agents into the cgroup once (already-moved ones are skipped)", () => {
    const { fs, writes } = fakeFs(
      machine([
        { pid: 700, ppid: 640, uid: 1000, rssMb: 300, cmd: "codex" },
        { pid: 701, ppid: 700, uid: 1000, rssMb: 50, cmd: "rg", cg: "/ib-agents" },
      ]),
    );
    expect(sweepIntoCgroup({ cgroupDir: CG, selfPid: 640, uid: 1000, fs })).toEqual([700]);
    expect(writes).toEqual([[`${CG}/cgroup.procs`, "700"]]);
    expect(sweepIntoCgroup({ cgroupDir: CG, selfPid: 640, uid: 1000, fs })).toEqual([]);
  });

  it("cgroupRelPath for v1, v2 and the hybrid unified mount", () => {
    expect(cgroupRelPath("/sys/fs/cgroup/memory/ib-agents")).toBe("/ib-agents");
    expect(cgroupRelPath("/sys/fs/cgroup/ib/agents/")).toBe("/ib/agents");
    expect(cgroupRelPath("/sys/fs/cgroup/unified/x")).toBe("/x");
  });

  it("victim = the agent tree using the most memory (sum of the tree)", () => {
    const { fs } = fakeFs(
      machine([
        { pid: 700, ppid: 640, uid: 1000, rssMb: 200, cmd: "codex" },
        { pid: 701, ppid: 700, uid: 1000, rssMb: 500, cmd: "node build.js" },
        { pid: 710, ppid: 640, uid: 1000, rssMb: 600, cmd: "tmux" },
      ]),
    );
    const agents = agentProcs({ procs: listGuardProcs(fs), selfPid: 640, uid: 1000 });
    expect(
      agentTrees(agents)
        .map((t) => t.root.pid)
        .sort(),
    ).toEqual([700, 710]);
    const v = pickVictimTree(agents)!;
    expect(v.root.pid).toBe(700);
    expect(v.pids.sort()).toEqual([700, 701]);
    expect(v.rssKb).toBe(700 * 1024);
  });

  it("commandBasename keeps only the program name (script for node)", () => {
    expect(
      commandBasename(
        "node /data/home/.npm-global/lib/node_modules/@openai/codex/bin/codex.js exec --secret x",
      ),
    ).toBe("codex.js");
    expect(commandBasename("/usr/local/bin/claude -p hello")).toBe("claude");
    expect(commandBasename("")).toBe("unknown");
  });
});

describe("thresholds", () => {
  it("defaults 200 MB / PSI full 25 / headroom 350; env overrides", () => {
    const t = resolveThresholds({});
    expect(t).toMatchObject({ minAvailableMb: 200, psiFullLimit: 25, strikes: 2, headroomMb: 350 });
    expect(resolveThresholds({ INFINIBOT_MEM_GUARD_HEADROOM_MB: "0" }).headroomMb).toBe(0);
    expect(resolveThresholds({ INFINIBOT_MEM_GUARD_MIN_MB: "200" }).minAvailableMb).toBe(200);
    const r = { totalMb: 1967, psiSome10: 0 };
    expect(isMemoryCritical({ ...r, availableMb: 199, psiFull10: 0 }, t)).toBe(true);
    expect(isMemoryCritical({ ...r, availableMb: 500, psiFull10: 25.5 }, t)).toBe(true);
    expect(isMemoryCritical({ ...r, availableMb: 500, psiFull10: 25 }, t)).toBe(false);
    expect(isMemoryCritical({ ...r, availableMb: null, psiFull10: null }, t)).toBe(false);
  });
});

describe("createMemoryGuard", () => {
  function guardOn(
    procs: FakeProc[],
    opts: Parameters<typeof fakeFs>[1] = {},
    cgroupDir: string | null = CG,
  ) {
    const f = fakeFs(machine(procs), opts);
    const killed: Array<[number, string]> = [];
    const lows: number[] = [];
    let now = 1_000_000;
    const guard = createMemoryGuard({
      fs: f.fs,
      selfPid: 640,
      uid: 1000,
      cgroupDir,
      thresholds: resolveThresholds({}),
      now: () => now,
      kill: (pid, sig) => {
        killed.push([pid, sig]);
        const i = f.list.findIndex((p) => p.pid === pid);
        if (i >= 0) f.list.splice(i, 1);
      },
      onLowMemory: (r) => lows.push(r.availableMb ?? -1),
    });
    return { ...f, guard, killed, lows, advance: (ms: number) => (now += ms), now: () => now };
  }

  it("low memory twice in a row → SIGKILLs the biggest agent tree, never the gateway/edge, and records it", () => {
    const seen: unknown[] = [];
    onAgentMemoryKill((k) => seen.push(k));
    const g = guardOn(
      [
        { pid: 700, ppid: 640, uid: 1000, rssMb: 900, cmd: "node /x/codex.js exec" },
        { pid: 701, ppid: 700, uid: 1000, rssMb: 100, cmd: "rg" },
        { pid: 710, ppid: 640, uid: 1000, rssMb: 60, cmd: "mcp-server" },
      ],
      { meminfo: "MemTotal: 2014000 kB\nMemAvailable: 153600 kB\n" },
    );
    expect(g.guard.tick().killed).toBeNull(); // first strike (150 MB: low, not severe)
    g.advance(1000);
    const r = g.guard.tick();
    expect(r.killed).toMatchObject({
      pid: 700,
      command: "codex.js",
      rssMb: 1000,
      reason: "low_memory",
      limitMb: 1267,
      totalMb: 1967,
    });
    expect(g.killed.map(([pid]) => pid).sort()).toEqual([700, 701]);
    expect(g.killed.every(([, s]) => s === "SIGKILL")).toBe(true);
    expect(g.killed.some(([pid]) => [1, 600, 622, 640, 650].includes(pid))).toBe(false);
    expect(seen).toHaveLength(1);
    expect(recentAgentMemoryKill(0, 701)?.pid).toBe(700);
    expect(g.lows.length).toBeGreaterThan(0);
  });

  it("one bad reading is not enough; recovery resets the strikes", () => {
    const g = guardOn([{ pid: 700, ppid: 640, uid: 1000, rssMb: 900, cmd: "codex" }], {
      meminfo: "MemTotal: 2014000 kB\nMemAvailable: 150000 kB\n",
    });
    g.guard.tick();
    g.state.meminfo = "MemTotal: 2014000 kB\nMemAvailable: 800000 kB\n";
    g.guard.tick();
    g.state.meminfo = "MemTotal: 2014000 kB\nMemAvailable: 150000 kB\n";
    expect(g.guard.tick().killed).toBeNull();
    expect(g.killed).toEqual([]);
  });

  it("PSI full avg10 > 25 twice → kill, even with MemAvailable fine", () => {
    const g = guardOn([{ pid: 700, ppid: 640, uid: 1000, rssMb: 400, cmd: "claude" }], {
      psi: "some avg10=60.00 avg60=1 avg300=1 total=1\nfull avg10=41.00 avg60=1 avg300=1 total=1\n",
    });
    g.guard.tick();
    expect(g.guard.tick().killed?.pid).toBe(700);
  });

  it("nothing to kill (only gateway + edge) → no kill, gateway untouched", () => {
    const g = guardOn([], { meminfo: "MemTotal: 2014000 kB\nMemAvailable: 10000 kB\n" });
    g.guard.tick();
    g.guard.tick();
    g.guard.tick();
    expect(g.killed).toEqual([]);
  });

  it("cooldown: no second kill within 5 s", () => {
    const g = guardOn(
      [
        { pid: 700, ppid: 640, uid: 1000, rssMb: 900, cmd: "a" },
        { pid: 710, ppid: 640, uid: 1000, rssMb: 800, cmd: "b" },
      ],
      { meminfo: "MemTotal: 2014000 kB\nMemAvailable: 150000 kB\n" },
    );
    g.guard.tick();
    expect(g.guard.tick().killed?.pid).toBe(700);
    g.advance(1000);
    g.guard.tick();
    expect(g.guard.tick().killed).toBeNull();
    g.advance(5000);
    g.guard.tick();
    expect(g.killed.map(([p]) => p)).toEqual([700, 710]);
  });

  it("a cgroup OOM kill (oom_kill counter up) is recorded against the vanished process", () => {
    const g = guardOn([
      { pid: 700, ppid: 640, uid: 1000, rssMb: 50, cmd: "codex" },
      { pid: 701, ppid: 700, uid: 1000, rssMb: 1200, cmd: "node /w/build.js" },
    ]);
    expect(g.guard.tick().cgroupKill).toBeNull();
    // kernel kills 701 inside the cgroup
    g.list.splice(
      g.list.findIndex((p) => p.pid === 701),
      1,
    );
    g.state.oomControl = "oom_kill_disable 0\nunder_oom 0\noom_kill 1\n";
    const r = g.guard.tick();
    expect(r.cgroupKill).toMatchObject({
      pid: 701,
      command: "build.js",
      rssMb: 1200,
      reason: "cgroup_limit",
      limitMb: 1267,
      totalMb: 1967,
    });
    // the CLI (700) is an ancestor → its run matches
    expect(recentAgentMemoryKill(0, 700)?.pid).toBe(701);
    expect(g.guard.tick().cgroupKill).toBeNull();
  });

  it("without a cgroup (FLEET_TENANT_ID only) the watchdog still works and nothing is moved", () => {
    const g = guardOn(
      [{ pid: 700, ppid: 640, uid: 1000, rssMb: 900, cmd: "codex" }],
      { meminfo: "MemTotal: 2014000 kB\nMemAvailable: 150000 kB\n" },
      null,
    );
    expect(g.guard.tick().moved).toEqual([]);
    const k = g.guard.tick().killed;
    expect(k).toMatchObject({ pid: 700, limitMb: null });
    expect(g.writes).toEqual([]);
  });
});

describe("tuned agents limit (canary 2026-12-21: a fixed reserve still thrashed)", () => {
  it("planAgentLimitMb = usage + available − headroom, clamped", () => {
    const base = { totalMb: 1971, headroomMb: 350 };
    // canary at rest: gateway 640 MB outside, agents 60 MB, 1130 MB available
    expect(planAgentLimitMb({ ...base, usageMb: 60, availableMb: 1130 })).toBe(840);
    // a run grows by 500 MB: available drops by the same → the limit doesn't move
    expect(planAgentLimitMb({ ...base, usageMb: 560, availableMb: 630 })).toBe(840);
    // the gateway grows by 300 MB → agents get 300 MB less
    expect(planAgentLimitMb({ ...base, usageMb: 60, availableMb: 830 })).toBe(540);
    expect(planAgentLimitMb({ ...base, usageMb: 0, availableMb: 100 })).toBe(128);
    expect(planAgentLimitMb({ ...base, usageMb: 0, availableMb: 5000 })).toBe(1621);
    expect(planAgentLimitMb({ ...base, usageMb: null, availableMb: 900 })).toBeNull();
    expect(planAgentLimitMb({ ...base, headroomMb: 0, usageMb: 1, availableMb: 900 })).toBeNull();
  });

  function tuned(opts: { availKb: number; usageMb: number; limitMb: number; refuse?: boolean }) {
    const procs = machine([
      { pid: 700, ppid: 640, uid: 1000, rssMb: 500, cmd: "codex", cg: "/ib-agents" },
    ]);
    const list = [...procs];
    const writes: Array<[string, string]> = [];
    let limitBytes = String(opts.limitMb * 1024 * 1024);
    const fs: GuardFs = {
      listPids: () => list.map((p) => p.pid),
      read: (p) => {
        if (p === "/proc/meminfo")
          return `MemTotal: 2018304 kB\nMemAvailable: ${opts.availKb} kB\n`;
        if (p === "/proc/pressure/memory") throw new Error("ENOENT");
        if (p === `${CG}/memory.usage_in_bytes`) return String(opts.usageMb * 1024 * 1024);
        if (p === `${CG}/memory.limit_in_bytes`) return limitBytes;
        if (p === `${CG}/memory.oom_control`) return "oom_kill 0\n";
        const m = /^\/proc\/(\d+)\/(.+)$/.exec(p);
        const pr = m && list.find((x) => x.pid === Number(m[1]));
        if (!pr) throw new Error("ENOENT");
        if (m![2] === "status")
          return `PPid:\t${pr.ppid}\nUid:\t${pr.uid}\t${pr.uid}\nVmRSS:\t${pr.rssMb * 1024} kB\n`;
        if (m![2] === "cmdline") return pr.cmd;
        return `9:memory:${pr.cg ?? "/"}\n`;
      },
      write: (p, d) => {
        writes.push([p, d]);
        if (p.endsWith("memory.max")) throw new Error("ENOENT");
        if (p.endsWith("memory.limit_in_bytes")) {
          if (opts.refuse) throw new Error("EBUSY");
          limitBytes = d;
        }
      },
    };
    const killed: number[] = [];
    const guard = createMemoryGuard({
      fs,
      selfPid: 640,
      uid: 1000,
      cgroupDir: CG,
      thresholds: resolveThresholds({}),
      now: () => 5_000_000,
      kill: (pid) => void killed.push(pid),
    });
    return { guard, writes, killed, limit: () => Number(limitBytes) / 1024 / 1024 };
  }

  it("re-tunes the limit to what the Machine can spare (kernel enforces it, no timer needed)", () => {
    const t = tuned({ availKb: 900 * 1024, usageMb: 500, limitMb: 971 });
    expect(t.guard.tick().tunedLimitMb).toBe(1050);
    expect(t.limit()).toBe(1050);
    expect(t.killed).toEqual([]);
  });

  it("small drift (< 16 MB) is not rewritten", () => {
    const t = tuned({ availKb: 900 * 1024, usageMb: 500, limitMb: 1045 });
    expect(t.guard.tick().tunedLimitMb).toBeNull();
    expect(t.writes.filter(([p]) => p.includes("limit"))).toEqual([]);
  });

  it("kernel refuses a lower limit (agents already above it) → stop the biggest run now", () => {
    const t = tuned({ availKb: 300 * 1024, usageMb: 900, limitMb: 1200, refuse: true });
    const r = t.guard.tick();
    expect(r.killed).toMatchObject({ pid: 700, reason: "low_memory" });
    expect(t.killed).toEqual([700]);
  });
});

describe("run exit before the guard's tick (canary 2026-12-21 race)", () => {
  it("memoryKillForRun runs a guard pass when nothing is recorded yet, then matches", () => {
    let polls = 0;
    setMemoryGuardPollForTest(() => {
      polls++;
      recordAgentMemoryKill({
        at: 2000,
        pid: 1550,
        command: "mem-hog.mjs",
        rssMb: 756,
        reason: "cgroup_limit",
        limitMb: 829,
        totalMb: 1971,
        pids: [1550],
      });
    });
    expect(
      memoryKillForRun({ startedAt: 1000, pid: 1550, code: null, signal: "SIGKILL" }),
    ).toMatchObject({
      pid: 1550,
      reason: "cgroup_limit",
    });
    expect(polls).toBe(1);
  });

  it("a clean exit never polls", () => {
    let polls = 0;
    setMemoryGuardPollForTest(() => void polls++);
    expect(memoryKillForRun({ startedAt: 1000, pid: 5, code: 0, signal: null })).toBeNull();
    expect(polls).toBe(0);
  });
});

describe("severe low memory", () => {
  it("under half the minimum (< 100 MB) → stop on the first read", () => {
    const f = fakeFs(machine([{ pid: 700, ppid: 640, uid: 1000, rssMb: 900, cmd: "codex" }]), {
      meminfo: "MemTotal: 2014000 kB\nMemAvailable: 17408 kB\n",
    });
    const killed: number[] = [];
    const guard = createMemoryGuard({
      fs: f.fs,
      selfPid: 640,
      uid: 1000,
      cgroupDir: CG,
      thresholds: resolveThresholds({}),
      now: () => 1_000_000,
      kill: (pid) => void killed.push(pid),
    });
    expect(guard.tick().killed?.pid).toBe(700);
  });

  it("the gateway's own worker process is not an agent (never moved, never stopped)", () => {
    const procs = machine([
      {
        pid: 699,
        ppid: 640,
        uid: 1000,
        rssMb: 70,
        cmd: "/usr/local/bin/node --max-old-space-size=1222 /app/dist/reports/worker/index.js",
      },
      { pid: 700, ppid: 640, uid: 1000, rssMb: 300, cmd: "codex" },
    ]);
    const f = fakeFs(procs);
    const agents = agentProcs({ procs: listGuardProcs(f.fs), selfPid: 640, uid: 1000 }).map(
      (p) => p.pid,
    );
    expect(agents).toEqual([700]);
  });
});

describe("kill records + run matching", () => {
  const base = {
    command: "codex",
    rssMb: 900,
    reason: "low_memory" as const,
    limitMb: 1267,
    totalMb: 1967,
  };

  it("recentAgentMemoryKill filters by time and pid/tree", () => {
    recordAgentMemoryKill({ ...base, at: 100, pid: 5, pids: [5, 6] });
    recordAgentMemoryKill({ ...base, at: 200, pid: 9, pids: [9] });
    expect(recentAgentMemoryKill(150)?.pid).toBe(9);
    expect(recentAgentMemoryKill(50, 6)?.pid).toBe(5);
    expect(recentAgentMemoryKill(150, 6)).toBeNull();
    expect(recentAgentMemoryKill(300)).toBeNull();
  });

  it("memoryKillForRun: own tree for any exit; SIGKILL/137 with any stop during the run", () => {
    recordAgentMemoryKill({ ...base, at: 1000, pid: 77, pids: [77] });
    expect(memoryKillForRun({ startedAt: 500, pid: 77, code: 1, signal: null })?.pid).toBe(77);
    expect(memoryKillForRun({ startedAt: 500, pid: 12, code: 1, signal: null })).toBeNull();
    expect(memoryKillForRun({ startedAt: 500, pid: 12, code: null, signal: "SIGKILL" })?.pid).toBe(
      77,
    );
    expect(memoryKillForRun({ startedAt: 500, pid: 12, code: 137, signal: null })?.pid).toBe(77);
    // started after the stop → not this run
    expect(memoryKillForRun({ startedAt: 2000, pid: 77, code: 137, signal: null })).toBeNull();
  });

  it("plain message", () => {
    expect(describeAgentMemoryKill({ totalMb: 1967 })).toBe(
      "This task needed more memory than your plan has (2 GB), so it was stopped to keep your workspace running. Try a smaller task, or upgrade for more memory.",
    );
  });
});
