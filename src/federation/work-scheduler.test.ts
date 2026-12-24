import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CapabilityReport } from "./capability-probe.js";
import { missingRequirements } from "./capability-probe.js";
import {
  rankNodes,
  WorkScheduler,
  type JobStatus,
  type RunPayload,
  type SchedNode,
  type WorkSpec,
} from "./work-scheduler.js";

function report(ready: string[], over: Partial<CapabilityReport> = {}): CapabilityReport {
  return {
    schema: 1,
    hostname: "h",
    platform: "linux",
    arch: "x64",
    osRelease: "x",
    cpu: { model: "cpu", cores: 8, loadPct: 10 },
    memory: { totalMB: 16000, freeMB: 8000, usedPct: 50 },
    disk: { path: "/", totalGB: 500, freeGB: 200, usedPct: 60 },
    gpus: [],
    entries: [],
    ready: ["system.git", ...ready],
    probedAt: 0,
    durationMs: 1,
    ...over,
  };
}

const SHA = "a".repeat(40);
const spec = (over: Partial<WorkSpec> = {}): WorkSpec => ({
  title: "t",
  repo: { remoteUrl: "/tmp/r.git" },
  baseSha: SHA,
  targetBranch: "main",
  requires: [],
  run: { kind: "command", cmd: "true" },
  ...over,
});

function harness(nodes: SchedNode[]) {
  let now = 1_000;
  const dispatched: { nodeId: string; p: RunPayload }[] = [];
  const jobs = new Map<string, JobStatus[]>(); // nodeId → jobs
  const cancelled: string[] = [];
  const events: string[] = [];
  const pollFail = new Set<string>();
  const s = new WorkScheduler({
    now: () => now,
    listNodes: () => nodes,
    dispatch: async (nodeId, p) => {
      dispatched.push({ nodeId, p });
      jobs.set(nodeId, [
        ...(jobs.get(nodeId) ?? []).filter((j) => j.taskId !== p.taskId),
        {
          taskId: p.taskId,
          attempt: p.attempt,
          state: "running",
          checkpoints: 0,
          branch: `fed/${p.taskId}/${nodeId}`,
        },
      ]);
      return { ok: true };
    },
    poll: async (nodeId) =>
      pollFail.has(nodeId)
        ? { ok: false, error: "timeout" }
        : { ok: true, jobs: jobs.get(nodeId) ?? [] },
    cancel: async (nodeId, taskId, attempt) => {
      cancelled.push(`${nodeId}:${taskId}:${attempt}`);
    },
    onEvent: (e) => events.push(e.type),
    persistFile: null,
    backoffBaseMs: 100,
  });
  return {
    s,
    dispatched,
    jobs,
    cancelled,
    events,
    pollFail,
    advance: (ms: number) => {
      now += ms;
    },
    setJob: (nodeId: string, taskId: string, patch: Partial<JobStatus>) => {
      const list = jobs.get(nodeId) ?? [];
      const j = list.find((x) => x.taskId === taskId)!;
      Object.assign(j, patch);
    },
  };
}

describe("capability matching", () => {
  it("supports ids, legacy names and wildcards", () => {
    expect(missingRequirements(["gpu.nvidia", "coder.codex"], ["gpu", "coder.*"])).toEqual([]);
    expect(missingRequirements(["gpu.nvidia"], ["video.h3", "comfyui"])).toEqual([
      "video.h3",
      "image.comfyui",
    ]);
  });

  it("ranks by capability, then load, and explains rejections", () => {
    const nodes: SchedNode[] = [
      {
        nodeId: "busy",
        nodeName: "busy",
        online: true,
        report: report(["video.h3"], { cpu: { model: "", cores: 8, loadPct: 90 } }),
      },
      { nodeId: "idle", nodeName: "idle", online: true, report: report(["video.h3"]) },
      { nodeId: "nogpu", nodeName: "nogpu", online: true, report: report([]) },
      { nodeId: "off", nodeName: "off", online: false, report: report(["video.h3"]) },
      {
        nodeId: "lowdisk",
        nodeName: "lowdisk",
        online: true,
        report: report(["video.h3"], { disk: { path: "/", totalGB: 100, freeGB: 3, usedPct: 97 } }),
      },
    ];
    const r = rankNodes(spec({ requires: ["video.h3"], minFreeDiskGB: 10 }), nodes, new Map());
    expect(r[0].nodeId).toBe("idle");
    expect(r[1].nodeId).toBe("busy");
    expect(r.find((x) => x.nodeId === "nogpu")!.reasons.join()).toContain("missing video.h3");
    expect(r.find((x) => x.nodeId === "off")!.reasons).toContain("offline");
    expect(r.find((x) => x.nodeId === "lowdisk")!.reasons.join()).toContain("disk 3 GB");
  });

  it("requires the coder CLI for coder runs", () => {
    const nodes: SchedNode[] = [
      { nodeId: "a", nodeName: "a", online: true, report: report([]) },
      { nodeId: "b", nodeName: "b", online: true, report: report(["coder.codex"]) },
    ];
    const r = rankNodes(
      spec({ run: { kind: "coder", backend: "codex", prompt: "x" } }),
      nodes,
      new Map(),
    );
    expect(r.filter((x) => x.eligible).map((x) => x.nodeId)).toEqual(["b"]);
  });
});

describe("WorkScheduler", () => {
  it("queues with an honest reason until a capable node appears", async () => {
    const nodes: SchedNode[] = [{ nodeId: "a", nodeName: "a", online: true, report: report([]) }];
    const h = harness(nodes);
    const t = h.s.submit(spec({ requires: ["image.comfyui"] }), "q1");
    await h.s.tick();
    expect(h.s.get("q1")!.state).toBe("queued");
    expect(h.s.get("q1")!.queueReason).toContain("missing image.comfyui");
    nodes.push({ nodeId: "b", nodeName: "b", online: true, report: report(["image.comfyui"]) });
    await h.s.tick();
    expect(t.state).toBe("running");
    expect(h.dispatched[0].nodeId).toBe("b");
  });

  it("enforces per-node concurrency and balances across nodes", async () => {
    const nodes: SchedNode[] = [
      { nodeId: "a", nodeName: "a", online: true, report: report([]), maxConcurrent: 1 },
      {
        nodeId: "b",
        nodeName: "b",
        online: true,
        report: report([], { cpu: { model: "", cores: 8, loadPct: 50 } }),
        maxConcurrent: 1,
      },
    ];
    const h = harness(nodes);
    h.s.submit(spec(), "c1");
    h.s.submit(spec(), "c2");
    h.s.submit(spec(), "c3");
    await h.s.tick();
    expect(h.dispatched.map((d) => d.nodeId)).toEqual(["a", "b"]);
    expect(h.s.get("c3")!.state).toBe("queued");
    expect(h.s.get("c3")!.queueReason).toContain("concurrency limit");
    h.setJob("a", "c1", {
      state: "exited",
      exitCode: 0,
      synced: true,
      lastCheckpointSha: "b".repeat(40),
      checkpoints: 2,
    });
    await h.s.tick();
    expect(h.s.get("c1")!.state).toBe("done");
    expect(h.s.get("c3")!.state).toBe("running");
  });

  it("does not mark done until the device reports everything pushed", async () => {
    const h = harness([{ nodeId: "a", nodeName: "a", online: true, report: report([]) }]);
    h.s.submit(spec(), "p1");
    await h.s.tick();
    h.setJob("a", "p1", { state: "exited", exitCode: 0, synced: false });
    await h.s.tick();
    expect(h.s.get("p1")!.state).toBe("running");
    h.setJob("a", "p1", { synced: true, lastCheckpointSha: "c".repeat(40) });
    await h.s.tick();
    expect(h.s.get("p1")!.state).toBe("done");
  });

  it("fails over a lost node and resumes from its last pushed checkpoint branch", async () => {
    const nodes: SchedNode[] = [
      { nodeId: "a", nodeName: "a", online: true, report: report([]) },
      {
        nodeId: "b",
        nodeName: "b",
        online: true,
        report: report([], { cpu: { model: "", cores: 8, loadPct: 80 } }),
      },
    ];
    const h = harness(nodes);
    h.s.submit(spec(), "f1");
    await h.s.tick();
    expect(h.dispatched[0].nodeId).toBe("a");
    h.setJob("a", "f1", { lastCheckpointSha: "d".repeat(40), checkpoints: 1 });
    await h.s.tick();
    nodes[0].online = false;
    await h.s.tick(); // detect loss → requeue with backoff
    const t = h.s.get("f1")!;
    expect(t.attempts[0].outcome).toBe("node-lost");
    expect(t.state).toBe("queued");
    h.advance(1000);
    await h.s.tick();
    expect(h.dispatched[1].nodeId).toBe("b");
    expect(h.dispatched[1].p.resumeFromBranch).toBe("fed/f1/a");
    expect(h.events).toContain("work.node-lost");

    // Node a comes back still running the stale attempt → fenced (cancelled).
    nodes[0].online = true;
    h.jobs.set("b", [...(h.jobs.get("b") ?? [])]);
    // simulate b's poll also listing a stale job is not needed; poll a directly:
    // a is no longer "current" for any task, so it is only polled if it runs a
    // current attempt — emulate a second task landing on a.
    h.s.submit(spec(), "f2");
    await h.s.tick();
    await h.s.tick();
    expect(h.cancelled).toContain("a:f1:1");
  });

  it("declares a node lost after repeated poll failures and gives up after maxAttempts", async () => {
    const nodes: SchedNode[] = [{ nodeId: "a", nodeName: "a", online: true, report: report([]) }];
    const h = harness(nodes);
    h.s.submit(spec({ maxAttempts: 2 }), "m1");
    await h.s.tick();
    h.pollFail.add("a");
    await h.s.tick();
    await h.s.tick();
    expect(h.s.get("m1")!.state).toBe("running");
    await h.s.tick();
    expect(h.s.get("m1")!.state).toBe("queued");
    h.pollFail.delete("a");
    h.advance(10_000);
    await h.s.tick();
    expect(h.s.get("m1")!.attempts.length).toBe(2);
    h.setJob("a", "m1", { state: "exited", exitCode: 3 });
    await h.s.tick();
    expect(h.s.get("m1")!.state).toBe("failed");
    expect(h.s.get("m1")!.lastError).toContain("exit 3");
  });

  it("never relaxes user exclusions on failover, even when the only other node is full", async () => {
    const nodes: SchedNode[] = [
      { nodeId: "local", nodeName: "master", online: true, report: report([]) },
      { nodeId: "a", nodeName: "a", online: true, report: report([]), maxConcurrent: 1 },
      { nodeId: "b", nodeName: "b", online: true, report: report([]), maxConcurrent: 1 },
    ];
    const h = harness(nodes);
    h.s.submit(spec({ excludeNodes: ["local"] }), "x1");
    h.s.submit(spec({ excludeNodes: ["local"] }), "x2");
    await h.s.tick();
    nodes[1].online = false; // a dies while running x1; b is busy with x2
    await h.s.tick();
    h.advance(5000);
    await h.s.tick();
    expect(h.dispatched.map((d) => d.nodeId)).not.toContain("local");
    expect(h.s.get("x1")!.state).toBe("queued");
    expect(h.s.get("x1")!.queueReason).toContain("master: excluded");
    h.setJob("b", "x2", {
      state: "exited",
      exitCode: 0,
      synced: true,
      lastCheckpointSha: "e".repeat(40),
    });
    await h.s.tick();
    expect(h.s.get("x1")!.attempts.at(-1)!.nodeId).toBe("b");
  });

  it("persists the queue and survives a master restart", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sched-")), "work.json");
    const deps = {
      now: () => 5,
      listNodes: () => [] as SchedNode[],
      dispatch: async () => ({ ok: true }),
      poll: async () => ({ ok: true, jobs: [] }),
      persistFile: file,
    };
    const s1 = new WorkScheduler(deps);
    s1.submit(spec(), "persist1");
    const s2 = new WorkScheduler(deps);
    expect(s2.get("persist1")!.state).toBe("queued");
    expect(() => s2.submit(spec({ baseSha: "main" }))).toThrow(/baseSha/);
  });
});

describe("fallback to the master (fallbackNode)", () => {
  const sat = (online = true): SchedNode => ({
    nodeId: "sat",
    nodeName: "sat",
    online,
    report: report([]),
  });
  const local: SchedNode = {
    nodeId: "local",
    nodeName: "master",
    online: true,
    report: report([]),
  };

  it("runs ONE final attempt on the fallback node after every satellite attempt failed", async () => {
    const h = harness([sat(), local]);
    const t = h.s.submit(spec({ excludeNodes: ["local"], fallbackNode: "local", maxAttempts: 2 }));
    for (let i = 0; i < 2; i++) {
      await h.s.tick();
      h.setJob("sat", t.id, { state: "failed", error: "boom" });
      await h.s.tick();
      h.advance(10_000);
    }
    await h.s.tick();
    const got = h.s.get(t.id)!;
    expect(got.fallback?.toNode).toBe("local");
    expect(got.attempts.at(-1)?.nodeId).toBe("local");
    expect(h.events).toContain("work.fallback");
    // Same task id, one attempt at a time: nothing ran twice in parallel.
    expect(h.dispatched.map((d) => d.nodeId)).toEqual(["sat", "sat", "local"]);
    // The fallback attempt is the last word.
    h.setJob("local", t.id, { state: "failed", error: "still broken" });
    await h.s.tick();
    expect(h.s.get(t.id)!.state).toBe("failed");
  });

  it("falls back when no satellite can take the task for 2 minutes", async () => {
    const h = harness([sat(false), local]);
    const t = h.s.submit(spec({ excludeNodes: ["local"], fallbackNode: "local" }));
    await h.s.tick();
    expect(h.s.get(t.id)!.state).toBe("queued");
    h.advance(121_000);
    await h.s.tick();
    expect(h.s.get(t.id)!.fallback?.why).toMatch(/no device could take it/);
    await h.s.tick();
    expect(h.dispatched.map((d) => d.nodeId)).toEqual(["local"]);
  });

  it("never touches the excluded master without a fallbackNode", async () => {
    const h = harness([sat(false), local]);
    const t = h.s.submit(spec({ excludeNodes: ["local"] }));
    h.advance(600_000);
    await h.s.tick();
    expect(h.s.get(t.id)!.state).toBe("queued");
    expect(h.dispatched).toEqual([]);
  });
});
