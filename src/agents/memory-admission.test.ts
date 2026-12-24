import { describe, expect, it, vi } from "vitest";

import {
  admitAgentSpawn,
  capNodeOptionsForSmallMachine,
  computeMachineMemory,
  defaultFloorsForTotal,
  getMemoryAdmissionQueue,
  parseMemAvailableMb,
  readCgroupMemory,
  resetMemoryAdmissionQueueForTest,
  resolveMemoryGuard,
  smallMachineHeapCapMb,
  toolQueueReporter,
  type MemoryQueueStatus,
} from "./memory-admission.js";

const noSleep = async () => {};

function deps(mem: number[] | number | null, extra: Record<string, unknown> = {}) {
  const seq = Array.isArray(mem) ? [...mem] : null;
  let last = Array.isArray(mem) ? mem[0] : mem;
  return {
    cfg: {},
    env: {},
    // A large (64 GB) host unless a test says otherwise: the original behaviour.
    totalMb: 65536,
    sleep: noSleep,
    waitMs: 0,
    readMem: () => {
      if (seq && seq.length) last = seq.shift()!;
      return last;
    },
    reap: vi.fn(async () => ({ reaped: [] })),
    topSessions: vi.fn(async () => [
      { session: "infinibot_spawn_coder_big_one", rssMb: 900 },
      { session: "infinibot_spawn_coder_small", rssMb: 130 },
    ]),
    ...extra,
  };
}

describe("parseMemAvailableMb", () => {
  it("reads MemAvailable in MB", () => {
    expect(parseMemAvailableMb("MemTotal:       32000000 kB\nMemAvailable:    4194304 kB\n")).toBe(
      4096,
    );
    expect(parseMemAvailableMb("MemTotal: 1 kB\n")).toBeNull();
  });
});

describe("admitAgentSpawn", () => {
  it("admits above the soft floor without reaping", async () => {
    const d = deps(8000);
    expect(await admitAgentSpawn("coder", d)).toBeNull();
    expect(d.reap).not.toHaveBeenCalled();
  });

  it("between floors: reaps, then admits", async () => {
    const d = deps(3000);
    expect(await admitAgentSpawn("coder", d)).toBeNull();
    expect(d.reap).toHaveBeenCalledTimes(1);
    expect(d.topSessions).not.toHaveBeenCalled();
  });

  it("below the hard floor: reaps, still low → refuses with top sessions and advice", async () => {
    const d = deps(1500);
    const res = await admitAgentSpawn("coder", d);
    expect(d.reap).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ code: "memory_pressure", availableMb: 1500, hardFloorMb: 2048 });
    expect(res!.message).toContain("Not starting a new coder agent");
    expect(res!.message).toContain("1.5 GB");
    expect(res!.message).toContain("coder_big_one (900 MB)");
    expect(res!.message).toContain("subagents_list");
    expect(res!.message).toContain("memoryGuard.hardFloorMb");
  });

  it("below the hard floor but the reap freed enough → admits", async () => {
    const d = deps([1500, 5000], { waitMs: 50 });
    expect(await admitAgentSpawn("agent", d)).toBeNull();
  });

  it("honours custom floors and 0 = disabled", async () => {
    expect(
      await admitAgentSpawn(
        "coder",
        deps(1000, {
          cfg: {
            agents: {
              defaults: { subagents: { memoryGuard: { hardFloorMb: 0, softFloorMb: 0 } } },
            },
          },
        }),
      ),
    ).toBeNull();
    const d = deps(1000, {
      cfg: {
        agents: {
          defaults: { subagents: { memoryGuard: { softFloorMb: 1200, hardFloorMb: 500 } } },
        },
      },
    });
    expect(await admitAgentSpawn("coder", d)).toBeNull(); // reaped, above hard floor
    expect(d.reap).toHaveBeenCalled();
    expect(resolveMemoryGuard(undefined, 65536)).toEqual({
      softMb: 4096,
      hardMb: 2048,
      queueMaxWaitMs: 20 * 60_000,
    });
  });

  it("no-op when memory is unreadable (non-Linux) or the env opt-out is set", async () => {
    expect(await admitAgentSpawn("coder", deps(null))).toBeNull();
    expect(
      await admitAgentSpawn("coder", deps(100, { env: { INFINIBOT_SKIP_MEMORY_GUARD: "1" } })),
    ).toBeNull();
  });

  it("a failing reaper never crashes the spawn path", async () => {
    const d = deps(1000, {
      reap: async () => {
        throw new Error("tmux exploded");
      },
      topSessions: async () => {
        throw new Error("proc unreadable");
      },
    });
    const res = await admitAgentSpawn("group-chat", d);
    expect(res?.code).toBe("memory_pressure");
    expect(res?.message).toContain("this group-chat agent");
  });
});

const GB = 1024;
const meminfo = (totalMb: number, availMb: number) =>
  `MemTotal: ${totalMb * 1024} kB\nMemFree: 1 kB\nMemAvailable: ${availMb * 1024} kB\n`;

describe("floors scale with the machine", () => {
  it("2 GB machine (cloud tenant): hard ~205, soft ~512", () => {
    // Fly 2 GB Machine reports MemTotal 2018280 kB = 1970 MB.
    expect(defaultFloorsForTotal(1970)).toEqual({ hardMb: 197, softMb: 493 });
    expect(defaultFloorsForTotal(2 * GB)).toEqual({ hardMb: 205, softMb: 512 });
  });
  it("tiny machine keeps a 192 MB hard minimum", () => {
    expect(defaultFloorsForTotal(1 * GB)).toEqual({ hardMb: 192, softMb: 256 });
  });
  it("4 GB machine: hard 410, soft 1024", () => {
    expect(defaultFloorsForTotal(4 * GB)).toEqual({ hardMb: 410, softMb: 1024 });
  });
  it("32 GB host keeps the old 2048 / 4096", () => {
    expect(defaultFloorsForTotal(32 * GB)).toEqual({ hardMb: 2048, softMb: 4096 });
    expect(defaultFloorsForTotal(64 * GB)).toEqual({ hardMb: 2048, softMb: 4096 });
  });
  it("unknown total → the old ceilings", () => {
    expect(defaultFloorsForTotal(null)).toEqual({ hardMb: 2048, softMb: 4096 });
  });
  it("explicit config wins over the scaled defaults", () => {
    const cfg = {
      agents: {
        defaults: {
          subagents: {
            memoryGuard: { softFloorMb: 600, hardFloorMb: 256, queueMaxWaitMinutes: 5 },
          },
        },
      },
    };
    expect(resolveMemoryGuard(cfg as never, 2 * GB)).toEqual({
      softMb: 600,
      hardMb: 256,
      queueMaxWaitMs: 300_000,
    });
    expect(resolveMemoryGuard(cfg as never, 64 * GB)).toEqual({
      softMb: 600,
      hardMb: 256,
      queueMaxWaitMs: 300_000,
    });
    const onlyHard = {
      agents: { defaults: { subagents: { memoryGuard: { hardFloorMb: 3000 } } } },
    };
    expect(resolveMemoryGuard(onlyHard as never, 2 * GB).hardMb).toBe(3000);
  });
  it("2 GB tenant with 1.1 GB free (the outage) is admitted with no config", async () => {
    // Before: absolute 2048 hard floor refused every spawn on these Machines.
    const d = deps(1150, { totalMb: 1970 });
    expect(await admitAgentSpawn("coder", d)).toBeNull();
    expect(d.reap).not.toHaveBeenCalled();
  });
});

describe("cgroup limit", () => {
  const files = (m: Record<string, string>) => (p: string) => {
    if (p in m) return m[p];
    throw new Error("ENOENT");
  };
  it("v2 limit below MemTotal becomes the total; available = limit - (current - inactive_file)", () => {
    const cg = readCgroupMemory(
      files({
        "/sys/fs/cgroup/memory.max": String(2 * 1024 ** 3),
        "/sys/fs/cgroup/memory.current": String(1536 * 1024 ** 2),
        "/sys/fs/cgroup/memory.stat": "anon 1\ninactive_file " + String(512 * 1024 ** 2) + "\n",
      }),
    );
    expect(cg).toEqual({ limitMb: 2048, usedMb: 1024 });
    expect(computeMachineMemory(meminfo(32 * GB, 20 * GB), cg)).toEqual({
      totalMb: 2048,
      availableMb: 1024,
    });
  });
  it("v2 'max' and v1 'unlimited' mean no limit; VM numbers are used", () => {
    expect(readCgroupMemory(files({ "/sys/fs/cgroup/memory.max": "max" }))).toBeNull();
    expect(
      readCgroupMemory(
        files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712" }),
      ),
    ).toBeNull();
    expect(readCgroupMemory(files({}))).toBeNull();
    expect(computeMachineMemory(meminfo(1970, 1100), null)).toEqual({
      totalMb: 1970,
      availableMb: 1100,
    });
  });
  it("v1 limit", () => {
    expect(
      readCgroupMemory(
        files({
          "/sys/fs/cgroup/memory/memory.limit_in_bytes": String(4 * 1024 ** 3),
          "/sys/fs/cgroup/memory/memory.usage_in_bytes": String(1024 ** 3),
          "/sys/fs/cgroup/memory/memory.stat": "total_inactive_file 0\n",
        }),
      ),
    ).toEqual({ limitMb: 4096, usedMb: 1024 });
  });
});

describe("small machine: queue instead of refuse", () => {
  // A virtual clock so the queue's polling runs instantly.
  function clock() {
    let t = 1_000_000;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  }

  it("one spawn always runs when no other agent is alive", async () => {
    resetMemoryAdmissionQueueForTest();
    const d = deps(120, { totalMb: 1970, runningAgents: async () => 0 });
    expect(await admitAgentSpawn("coder", d)).toBeNull();
    expect(d.reap).toHaveBeenCalledTimes(1); // reaped first
  });

  it("queues with 'waiting for memory, position N', then starts once memory frees", async () => {
    resetMemoryAdmissionQueueForTest();
    const c = clock();
    const mem = [100, 100, 100, 100, 100, 100, 100, 600];
    const statuses: MemoryQueueStatus[] = [];
    const d = deps(mem, {
      totalMb: 1970,
      runningAgents: async () => 2,
      onQueued: (s: MemoryQueueStatus) => statuses.push(s),
      ...c,
      queuePollMs: 1000,
      queueSettleMs: 0,
    });
    expect(await admitAgentSpawn("coder", d)).toBeNull();
    expect(statuses[0]).toMatchObject({ state: "waiting", position: 1, hardFloorMb: 197 });
    expect(statuses[0].message).toMatch(
      /^Waiting for memory, position 1: a new coder agent starts by itself/,
    );
    expect(getMemoryAdmissionQueue()).toEqual([]); // left the line
  });

  it("starts when the other agents finish even if memory stays low", async () => {
    resetMemoryAdmissionQueueForTest();
    const c = clock();
    let running = 2;
    const d = deps(100, {
      totalMb: 1970,
      runningAgents: async () => running,
      ...c,
      sleep: async (ms: number) => {
        await c.sleep(ms);
        running = 0;
      },
      queueSettleMs: 0,
    });
    expect(await admitAgentSpawn("agent", d)).toBeNull();
  });

  it("FIFO: the second waiter reports position 2 and goes after the first", async () => {
    resetMemoryAdmissionQueueForTest();
    let mem = 100;
    const order: string[] = [];
    const s2: number[] = [];
    const real = {
      sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 5))),
    };
    const a = admitAgentSpawn(
      "coder",
      deps(0, {
        totalMb: 1970,
        readMem: () => mem,
        runningAgents: async () => 1,
        ...real,
        queuePollMs: 5,
        queueSettleMs: 0,
      }),
    ).then((r) => order.push(r ? "a-refused" : "a"));
    await new Promise((r) => setTimeout(r, 20));
    const b = admitAgentSpawn(
      "coder",
      deps(0, {
        totalMb: 1970,
        readMem: () => mem,
        runningAgents: async () => 1,
        ...real,
        queuePollMs: 5,
        queueSettleMs: 30,
        onQueued: (s: MemoryQueueStatus) => s2.push(s.position),
      }),
    ).then((r) => order.push(r ? "b-refused" : "b"));
    await new Promise((r) => setTimeout(r, 20));
    expect(getMemoryAdmissionQueue().map((q) => q.position)).toEqual([1, 2]);
    mem = 900;
    await Promise.all([a, b]);
    expect(order).toEqual(["a", "b"]);
    expect(s2[0]).toBe(2);
    expect(s2).toContain(1);
  });

  it("refuses with a clear error only after the wait runs out (real OOM risk)", async () => {
    resetMemoryAdmissionQueueForTest();
    const c = clock();
    const d = deps(90, {
      totalMb: 1970,
      runningAgents: async () => 3,
      cfg: { agents: { defaults: { subagents: { memoryGuard: { queueMaxWaitMinutes: 2 } } } } },
      ...c,
    });
    const res = await admitAgentSpawn("coder", d);
    expect(res).toMatchObject({ code: "memory_pressure", availableMb: 90, hardFloorMb: 197 });
    expect(res!.message).toContain("90 MB of memory free after waiting 2 min");
  });

  it("an aborted wait leaves the line and says so", async () => {
    resetMemoryAdmissionQueueForTest();
    const ac = new AbortController();
    const c = clock();
    const d = deps(90, {
      totalMb: 1970,
      runningAgents: async () => 1,
      signal: ac.signal,
      ...c,
      sleep: async (ms: number) => {
        await c.sleep(ms);
        ac.abort();
      },
    });
    const res = await admitAgentSpawn("coder", d);
    expect(res?.message).toContain("cancelled");
    expect(getMemoryAdmissionQueue()).toEqual([]);
  });

  it("large machine keeps the immediate refusal (no queue)", async () => {
    resetMemoryAdmissionQueueForTest();
    const onQueued = vi.fn();
    const res = await admitAgentSpawn(
      "coder",
      deps(1500, { runningAgents: async () => 0, onQueued }),
    );
    expect(res?.code).toBe("memory_pressure");
    expect(onQueued).not.toHaveBeenCalled();
  });

  it("toolQueueReporter streams the status through a tool's onUpdate", () => {
    const onUpdate = vi.fn();
    toolQueueReporter(onUpdate)!({
      state: "waiting",
      kind: "coder",
      position: 3,
      availableMb: 150,
      hardFloorMb: 197,
      message: "Waiting for memory, position 3: x",
    });
    expect(onUpdate).toHaveBeenCalledWith({
      content: [{ type: "text", text: "Waiting for memory, position 3: x" }],
      details: expect.objectContaining({ status: "waiting_for_memory", position: 3 }),
    });
    expect(toolQueueReporter(undefined)).toBeUndefined();
  });
});

describe("small-machine heap cap for spawned node children", () => {
  it("caps on 2 GB, leaves large hosts alone", () => {
    expect(smallMachineHeapCapMb(1970)).toBe(296);
    expect(smallMachineHeapCapMb(64 * GB)).toBeNull();
    expect(capNodeOptionsForSmallMachine(undefined, 1970)).toBe("--max-old-space-size=296");
    expect(capNodeOptionsForSmallMachine("--max-old-space-size=4096 --no-warnings", 1970)).toBe(
      "--no-warnings --max-old-space-size=296",
    );
    expect(capNodeOptionsForSmallMachine("--max-old-space-size=200", 1970)).toBe(
      "--max-old-space-size=200",
    );
    expect(capNodeOptionsForSmallMachine("--max-old-space-size=8192", 64 * GB)).toBe(
      "--max-old-space-size=8192",
    );
  });
});
