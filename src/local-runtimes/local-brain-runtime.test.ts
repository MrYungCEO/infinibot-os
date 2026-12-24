import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  computeContextBudget,
  overflows,
  planTruncatedToolCallRetry,
  shouldCompact,
} from "./context-budget.js";
import { buildHandoffPack, formatChildResults, parseChildResult } from "./handoff-pack.js";
import { JobCheckpointStore, runCheckpointedJob, type JobCheckpoint } from "./job-checkpoint.js";
import { startProgressWatchdog } from "./progress-watchdog.js";
import { LocalRequestQueue, QueueAbortedError, type QueueStatus } from "./request-queue.js";
import { LlamaSlotCache, slotFileName, type SlotFetch } from "./slot-cache.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("request queue: FIFO, slots, leases", () => {
  it("grants FIFO with one slot and reports queue position + ETA", async () => {
    const q = new LocalRequestQueue({ slotsFor: () => 1, defaultHoldMs: 30_000 });
    const a = await q.acquire("rt", { sessionKey: "A" });
    const order: string[] = [];
    const statusB: QueueStatus[] = [];
    const statusC: QueueStatus[] = [];
    const pb = q.acquire("rt", { sessionKey: "B", onStatus: (s) => statusB.push(s) }).then((l) => {
      order.push("B");
      return l;
    });
    const pc = q.acquire("rt", { sessionKey: "C", onStatus: (s) => statusC.push(s) }).then((l) => {
      order.push("C");
      return l;
    });
    await tick();
    expect(statusB.at(-1)).toMatchObject({ position: 1, phase: "queued", etaSec: 30 });
    expect(statusC.at(-1)).toMatchObject({ position: 2, etaSec: 60 });
    expect(statusC.at(-1)!.message).toMatch(/^queued #2 · 1\/1 slot busy/);
    a.release();
    const b = await pb;
    expect(order).toEqual(["B"]);
    expect(statusC.at(-1)!.position).toBe(1);
    b.release();
    (await pc).release();
    expect(order).toEqual(["B", "C"]);
  });

  it("keeps a session on its own slot (cache affinity) and uses parallel slots", async () => {
    const q = new LocalRequestQueue({ slotsFor: () => 2 });
    const a = await q.acquire("rt", { sessionKey: "A" });
    const b = await q.acquire("rt", { sessionKey: "B" });
    expect(new Set([a.slotId, b.slotId]).size).toBe(2);
    const aSlot = a.slotId;
    a.release();
    b.release();
    const a2 = await q.acquire("rt", { sessionKey: "A" });
    expect(a2.slotId).toBe(aSlot);
    a2.release();
  });

  it("release is idempotent and an aborted waiter leaves the queue", async () => {
    const q = new LocalRequestQueue({ slotsFor: () => 1 });
    const a = await q.acquire("rt", { sessionKey: "A" });
    const ctl = new AbortController();
    const pb = q.acquire("rt", { sessionKey: "B", signal: ctl.signal });
    await tick();
    expect(q.snapshot("rt").waiting).toEqual(["B"]);
    ctl.abort();
    await expect(pb).rejects.toBeInstanceOf(QueueAbortedError);
    expect(q.snapshot("rt").waiting).toEqual([]);
    a.release();
    a.release();
    const c = await q.acquire("rt", { sessionKey: "C" });
    expect(q.snapshot("rt").slots[0]).toMatchObject({ busy: true, occupant: "C" });
    c.release();
  });

  it("calls the slot hook on owner change only (save previous, restore new)", async () => {
    const prepare = vi.fn(async () => ({ restored: true }));
    const q = new LocalRequestQueue({ slotsFor: () => 1, hooks: { prepare } });
    (await q.acquire("rt", { sessionKey: "A" })).release();
    (await q.acquire("rt", { sessionKey: "A" })).release(); // same owner: no hook
    (await q.acquire("rt", { sessionKey: "B" })).release();
    expect(prepare.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { runtimeId: "rt", slotId: 0, owner: "A", previous: null },
      { runtimeId: "rt", slotId: 0, owner: "B", previous: "A" },
    ]);
  });
});

describe("deadlock-free parent/child wait", () => {
  it("parent holding the only slot deadlocks without suspend", async () => {
    const q = new LocalRequestQueue({ slotsFor: () => 1 });
    const parent = await q.acquire("rt", { sessionKey: "parent" });
    const child = q.acquire("rt", { sessionKey: "child" });
    const winner = await Promise.race([
      child.then(() => "child-ran"),
      new Promise((r) => setTimeout(() => r("deadlock"), 50)),
    ]);
    expect(winner).toBe("deadlock");
    parent.release();
    (await child).release();
  });

  it("parent suspends (save + free), two children run in turn, parent resumes first in line", async () => {
    const saves: string[] = [];
    const prepares: Array<[string | null, string]> = [];
    const q = new LocalRequestQueue({
      slotsFor: () => 1,
      hooks: {
        save: async ({ owner }) => {
          saves.push(owner);
        },
        prepare: async ({ previous, owner }) => {
          prepares.push([previous, owner]);
        },
      },
    });
    const parent = await q.acquire("rt", { sessionKey: "parent" });
    const log: string[] = [];
    const runChild = async (name: string) => {
      const l = await q.acquire("rt", { sessionKey: name });
      log.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 5));
      log.push(`${name}:end`);
      l.release();
    };
    await parent.suspend();
    expect(parent.suspended).toBe(true);
    // A new unrelated request arrives while children run: the resuming parent must beat it.
    const children = Promise.all([runChild("c1"), runChild("c2")]);
    await children;
    const late = q.acquire("rt", { sessionKey: "late" });
    // Re-occupy the slot so both the parent and "late" have to queue.
    const blocker = await Promise.race([late, new Promise((r) => setTimeout(() => r(null), 5))]);
    if (blocker) (blocker as { release: () => void }).release();
    await parent.resume();
    expect(parent.suspended).toBe(false);
    expect(log).toEqual(["c1:start", "c1:end", "c2:start", "c2:end"]);
    expect(saves).toEqual(["parent"]);
    // Slot went parent → c1 → c2 → (late) → parent, restoring at each owner change.
    expect(prepares[0]).toEqual([null, "parent"]);
    expect(prepares.at(-1)![1]).toBe("parent");
    parent.release();
  });

  it("a resuming parent goes ahead of queued new arrivals", async () => {
    const q = new LocalRequestQueue({ slotsFor: () => 1 });
    const parent = await q.acquire("rt", { sessionKey: "P" });
    await parent.suspend();
    const child = await q.acquire("rt", { sessionKey: "child" });
    const order: string[] = [];
    const newcomer = q.acquire("rt", { sessionKey: "N" }).then((l) => {
      order.push("N");
      return l;
    });
    await tick();
    const resumed = parent.resume().then(() => order.push("P"));
    await tick();
    expect(q.snapshot("rt").waiting).toEqual(["P", "N"]);
    child.release();
    await resumed;
    expect(order).toEqual(["P"]);
    parent.release();
    (await newcomer).release();
    expect(order).toEqual(["P", "N"]);
  });
});

describe("llama-server slot cache", () => {
  function fakeServer() {
    const calls: Array<{ url: string; body?: string; method: string }> = [];
    const saved = new Set<string>();
    const slots = [{ id: 0, n_prompt_tokens: 1200 }];
    const fetch: SlotFetch = async (url, init) => {
      calls.push({ url, body: init.body, method: init.method });
      if (url.endsWith("/slots") && init.method === "GET") {
        return { ok: true, status: 200, json: async () => slots, text: async () => "" };
      }
      const action = /action=(\w+)/.exec(url)?.[1];
      const filename = init.body
        ? (JSON.parse(init.body).filename as string | undefined)
        : undefined;
      if (action === "save" && filename) saved.add(filename);
      if (action === "restore" && filename && !saved.has(filename)) {
        return { ok: false, status: 400, json: async () => ({}), text: async () => "no file" };
      }
      const body =
        action === "save"
          ? { n_saved: 1200, n_written: 9_000_000, timings: { save_ms: 42 } }
          : action === "restore"
            ? { n_restored: 1200, n_read: 9_000_000, timings: { restore_ms: 37 } }
            : { n_erased: 1200 };
      return { ok: true, status: 200, json: async () => body, text: async () => "" };
    };
    return { calls, saved, slots, fetch };
  }

  it("prepare saves the previous owner, restores the new one, erases when nothing saved", async () => {
    const srv = fakeServer();
    const cache = new LlamaSlotCache({
      resolve: () => ({ root: "http://127.0.0.1:8095", saveDir: "/x" }),
      fetch: srv.fetch,
      exists: (_d, f) => srv.saved.has(f),
    });
    const h = cache.hooks();
    // B arrives on A's slot: save A; B has nothing saved → erase (no bleed of A into B).
    const r1 = await h.prepare!({ runtimeId: "rt", slotId: 0, owner: "B", previous: "A" });
    expect(r1).toMatchObject({ saved: true, restored: false });
    expect(srv.calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      "http://127.0.0.1:8095/slots/0?action=save",
      "http://127.0.0.1:8095/slots/0?action=erase",
    ]);
    expect(JSON.parse(srv.calls[1]!.body!).filename).toBe(slotFileName("A"));
    // A comes back: save B, restore A from its file.
    srv.calls.length = 0;
    const r2 = await h.prepare!({ runtimeId: "rt", slotId: 0, owner: "A", previous: "B" });
    expect(r2).toMatchObject({ saved: true, restored: true });
    const restore = cache.events.find((e) => e.action === "restore" && e.ok);
    expect(restore).toMatchObject({ owner: "A", tokens: 1200, ms: 37 });
  });

  it("never overwrites a good file with an empty slot (server restarted)", async () => {
    const srv = fakeServer();
    srv.slots[0]!.n_prompt_tokens = 0;
    const cache = new LlamaSlotCache({
      resolve: () => ({ root: "http://h", saveDir: "/x" }),
      fetch: srv.fetch,
      exists: () => false,
    });
    await cache.hooks().prepare!({ runtimeId: "rt", slotId: 0, owner: "B", previous: "A" });
    expect(srv.calls.some((c) => c.url.includes("action=save"))).toBe(false);
  });

  it("is a no-op when the runtime has no slotSaveDir", async () => {
    const srv = fakeServer();
    const cache = new LlamaSlotCache({ resolve: () => null, fetch: srv.fetch });
    expect(
      await cache.hooks().prepare!({ runtimeId: "rt", slotId: 0, owner: "B", previous: "A" }),
    ).toBeUndefined();
    expect(srv.calls).toEqual([]);
  });

  it("file names are per-session and filesystem safe", () => {
    expect(slotFileName("agent:main:a")).not.toBe(slotFileName("agent:main:b"));
    expect(slotFileName("agent:main:a")).toMatch(/^ib-[0-9a-f]{20}\.bin$/);
  });
});

describe("context budget", () => {
  it("reserves the reply + safety so a 102,400 window never takes a 102,424 prompt", () => {
    const b = computeContextBudget({ contextWindow: 102_400, maxTokens: 8192, thinkLevel: "high" });
    expect(b.replyReserve).toBe(8192);
    expect(b.safetyMargin).toBe(2048);
    expect(b.usablePrompt).toBe(102_400 - 8192 - 2048);
    expect(b.compactAt).toBeLessThan(b.usablePrompt);
    expect(overflows(b, 102_424 - 8192)).toBe(true);
    expect(overflows(b, b.usablePrompt)).toBe(false);
    expect(shouldCompact(b, b.compactAt)).toBe(true);
    expect(shouldCompact(b, b.compactAt - 1)).toBe(false);
  });

  it("caps thinking so the answer / tool JSON always has room", () => {
    // xhigh (8192 thinking) + 2048 answer > 8192 → max_tokens raised to 10240 (fits ctx/4).
    const big = computeContextBudget({
      contextWindow: 102_400,
      maxTokens: 8192,
      thinkLevel: "xhigh",
    });
    expect(big.maxTokens).toBe(10_240);
    expect(big.maxTokens - big.thinkingBudget).toBeGreaterThanOrEqual(2048);
    // Small window: ctx/4 = 4096 can't hold high (4096) + 2048 → thinking drops to "medium" (2048 + 2048).
    const small = computeContextBudget({
      contextWindow: 16_384,
      maxTokens: 8192,
      thinkLevel: "high",
    });
    expect(small.maxTokens).toBe(4096);
    expect(small.thinkLevel).toBe("medium");
    expect(small.maxTokens - small.thinkingBudget).toBeGreaterThanOrEqual(2048);
  });

  it("retries a truncated tool call once with lower thinking and a smaller step", () => {
    const r = planTruncatedToolCallRetry({ stopReason: "length", attempt: 0, thinkLevel: "high" });
    expect(r).toMatchObject({ thinkLevel: "low" });
    expect(r!.nudge).toMatch(/smaller step/);
    expect(
      planTruncatedToolCallRetry({
        argumentsJson: '{"path":"a.ts","content":"x',
        attempt: 0,
        thinkLevel: "low",
      }),
    ).toMatchObject({ thinkLevel: "minimal" });
    expect(
      planTruncatedToolCallRetry({ stopReason: "length", attempt: 1, thinkLevel: "high" }),
    ).toBeNull();
    expect(
      planTruncatedToolCallRetry({
        stopReason: "toolUse",
        argumentsJson: "{}",
        attempt: 0,
        thinkLevel: "high",
      }),
    ).toBeNull();
  });
});

describe("handoff pack sizing", () => {
  const child = {
    contextWindow: 102_400,
    maxTokens: 8192,
    thinkLevel: "high",
    overheadTokens: 30_000,
  };

  it("fits the child's context and keeps the fixed sections", () => {
    const pack = buildHandoffPack({
      goal: "Write src/a.ts that exports add()",
      acceptance: ["add(1,2) === 3", "file compiles"],
      constraints: ["only touch src/a.ts"],
      files: ["/repo/src/a.ts"],
      allowedTools: ["read", "write", "exec", "local_delegate"],
      memory: Array.from({ length: 200 }, (_, i) => ({
        source: `mem${i}`,
        text: "x".repeat(4000),
        relevance: i,
      })),
      history: Array.from({ length: 200 }, (_, i) => ({
        role: i % 2 ? "assistant" : "user",
        text: `turn ${i} ${"y".repeat(3000)}`,
      })),
      child,
      depth: 0,
      maxDepth: 2,
    });
    // usable = 102400 - 8192 - 2048 = 92160; minus 30k overhead = 62160; 30% share.
    expect(pack.capTokens).toBe(Math.floor(62_160 * 0.3));
    expect(pack.tokens).toBeLessThanOrEqual(pack.capTokens + 200);
    expect(pack.workTokens).toBeGreaterThan(40_000);
    expect(pack.text).toContain("## Goal");
    expect(pack.text).toContain("add(1,2) === 3");
    expect(pack.text).toContain("/repo/src/a.ts");
    expect(pack.text).toContain("<<<RESULT");
    expect(pack.dropped.memory + pack.dropped.history).toBeGreaterThan(100);
    // Most relevant memory first, newest history kept.
    expect(pack.text.indexOf("[mem199]")).toBeGreaterThan(0);
    expect(pack.text).toContain("turn 199");
    expect(pack.text).not.toContain("turn 0 ");
    expect(pack.canSpawnChildren).toBe(true);
  });

  it("removes delegation at the depth limit and shrinks for a small child window", () => {
    const pack = buildHandoffPack({
      goal: "g",
      allowedTools: ["read", "local_delegate"],
      child: { contextWindow: 16_384, maxTokens: 4096, overheadTokens: 6000 },
      depth: 1,
      maxDepth: 2,
      history: Array.from({ length: 50 }, () => ({ role: "user", text: "z".repeat(2000) })),
    });
    expect(pack.allowedTools).toEqual(["read"]);
    expect(pack.canSpawnChildren).toBe(false);
    expect(pack.text).toContain("Do not delegate further.");
    expect(pack.capTokens).toBeLessThan(3000);
    expect(pack.tokens).toBeLessThanOrEqual(pack.capTokens + 200);
  });

  it("parses + caps child RESULTs and merges them for the parent", () => {
    const ok = parseChildResult(
      'done.\n<<<RESULT\n{"status":"done","summary":"wrote a.ts","changed_files":["src/a.ts"],"evidence":["tsc ok"],"open_issues":[]}\nRESULT>>>',
    );
    expect(ok).toEqual({
      status: "done",
      summary: "wrote a.ts",
      changed_files: ["src/a.ts"],
      evidence: ["tsc ok"],
      open_issues: [],
    });
    const none = parseChildResult("I did it but forgot the block");
    expect(none.synthesized).toBe(true);
    expect(none.open_issues).toContain("child returned no RESULT block");
    const huge = parseChildResult(
      `<<<RESULT\n${JSON.stringify({ status: "done", summary: "s".repeat(50_000) })}\nRESULT>>>`,
      500,
    );
    expect(huge.summary.length).toBeLessThanOrEqual(720);
    const merged = formatChildResults([
      { label: "child 1", result: ok },
      { label: "child 2", result: none },
    ]);
    expect(merged).toContain("### child 1 — done");
    expect(merged).toContain("changed: src/a.ts");
  });
});

describe("progress watchdog + checkpointed jobs", () => {
  it("aborts only after idle time with no progress, pauses while waiting", async () => {
    let now = 0;
    const timeouts: string[] = [];
    const wd = startProgressWatchdog({
      idleMs: 100,
      tickMs: 10,
      now: () => now,
      onTimeout: (r) => timeouts.push(r.kind),
    });
    for (let i = 0; i < 10; i++) {
      now += 60;
      wd.touch("token");
      await new Promise((r) => setTimeout(r, 12));
    }
    expect(timeouts).toEqual([]); // 600 ms of wall time, but progress every 60
    wd.pause();
    now += 1000;
    await new Promise((r) => setTimeout(r, 25));
    expect(timeouts).toEqual([]); // paused (waiting on children)
    wd.resume();
    now += 150;
    await new Promise((r) => setTimeout(r, 25));
    expect(timeouts).toEqual(["no-progress"]);
    wd.stop();
  });

  it("resumes after a crash at the first unfinished step, never repeating finished ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-jobs-"));
    const store = new JobCheckpointStore(dir);
    const job: JobCheckpoint = {
      version: 1,
      jobId: "job1",
      goal: "g",
      agentId: "a",
      sessionKey: "s",
      status: "running",
      createdAt: 0,
      updatedAt: 0,
      resumes: [],
      steps: ["s1", "s2", "s3", "s4"].map((id) => ({
        id,
        title: id,
        status: "pending",
        attempts: 0,
      })),
    };
    const ran: string[] = [];
    const ctl = new AbortController();
    await runCheckpointedJob({
      store,
      job,
      signal: ctl.signal,
      runStep: async (step) => {
        ran.push(step.id);
        if (step.id === "s3") {
          ctl.abort(); // "gateway killed" mid-step
          throw new Error("killed");
        }
        return `out ${step.id}`;
      },
    });
    const saved = store.load("job1")!;
    expect(saved.steps.map((s) => s.status)).toEqual(["done", "done", "pending", "pending"]);
    expect(store.unfinished().map((j) => j.jobId)).toEqual(["job1"]);
    // New process: load from disk and continue.
    const resumed = store.load("job1")!;
    const ran2: string[] = [];
    const final = await runCheckpointedJob({
      store,
      job: resumed,
      runStep: async (step, prior) => {
        ran2.push(`${step.id}<-${prior.map((p) => p.id).join(",")}`);
        return `out ${step.id}`;
      },
    });
    expect(ran).toEqual(["s1", "s2", "s3"]);
    expect(ran2).toEqual(["s3<-s1,s2", "s4<-s1,s2,s3"]);
    expect(final.status).toBe("done");
    expect(store.unfinished()).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
