import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveStateDir } from "../config/paths.js";
import {
  getRecord,
  listEvents,
  resetVerificationStoreForTests,
  waitForRuns,
} from "../verification/store.js";
import {
  acceptSpawn,
  countLaunchingSpawns,
  findDuplicateSpawn,
  flushPendingSpawns,
  getPendingSpawn,
  markSpawnFailed,
  markSpawnLaunched,
  resetPendingSpawnsForTest,
  SPAWN_DEDUPE_WINDOW_MS,
  spawnRequestKey,
  updatePendingSpawn,
} from "./spawn-accept.js";

const base = {
  kind: "coder" as const,
  tool: "claude_coder",
  label: "probe",
  task: "do the thing",
  requesterSessionKey: "agent:main:main",
};

let n = 0;
const nextRun = () => `coder-probe-${Date.now().toString(36)}-${n++}`;

beforeEach(() => {
  resetPendingSpawnsForTest();
  resetVerificationStoreForTests();
  fs.rmSync(path.join(resolveStateDir(), "subagents", "pending-spawns.json"), { force: true });
});
afterEach(() => resetPendingSpawnsForTest());

describe("spawn fast accept: background failure surfaces as run status", () => {
  it("a launch that fails after accept settles the run as failed with the reason", async () => {
    const runId = nextRun();
    acceptSpawn({ ...base, runId, childSessionKey: `agent:main:subagent:${runId}` });
    expect(getPendingSpawn(runId)?.phase).toBe("launching");
    expect(countLaunchingSpawns("agent:main:main")).toBe(1);

    updatePendingSpawn(runId, { phase: "waiting_for_disk", message: "Waiting for disk space" });
    expect(getPendingSpawn(runId)?.phase).toBe("waiting_for_disk");

    markSpawnFailed(runId, "only 9 GB of disk space is free (the floor is 15 GB)");
    const res = await waitForRuns({ runIds: [runId], timeoutMs: 3000 });
    expect(res.timedOut).toBe(false);
    expect(res.done).toHaveLength(1);
    const rec = res.done[0];
    expect(rec.state).toBe("failed");
    expect(rec.review?.verdict).toBe("FAILED");
    expect(rec.review?.reasons.join(" ")).toContain("only 9 GB of disk space");
    expect(countLaunchingSpawns("agent:main:main")).toBe(0);
    // subagents_events feed carries the terminal event.
    const ev = listEvents({ cursor: 0, runIds: [runId] }).events;
    expect(ev.map((e) => e.type)).toContain("run.terminal");
  });

  it("a successful launch does not create a failed record", async () => {
    const runId = nextRun();
    acceptSpawn({ ...base, runId, childSessionKey: `agent:main:subagent:${runId}` });
    markSpawnLaunched(runId);
    markSpawnFailed(runId, "late failure is ignored once launched");
    await new Promise((r) => setTimeout(r, 20));
    expect(getRecord(runId)).toBeUndefined();
    expect(getPendingSpawn(runId)?.phase).toBe("launched");
  });
});

describe("spawn idempotency", () => {
  it("same requestId → same run (any time within a day)", () => {
    const key = spawnRequestKey({ ...base, requestId: "req-1" });
    const runId = nextRun();
    acceptSpawn({ ...base, runId, childSessionKey: "c", requestKey: key.key });
    const again = spawnRequestKey({ ...base, task: "different text", requestId: "req-1" });
    expect(findDuplicateSpawn(again)?.runId).toBe(runId);
    expect(findDuplicateSpawn(again, Date.now() + SPAWN_DEDUPE_WINDOW_MS * 10)?.runId).toBe(runId);
  });

  it("no requestId: same label+task from the same session within the window dedupes", () => {
    const key = spawnRequestKey(base);
    const runId = nextRun();
    acceptSpawn({ ...base, runId, childSessionKey: "c", requestKey: key.key });
    expect(findDuplicateSpawn(spawnRequestKey(base))?.runId).toBe(runId);
    // Outside the window, another session, or other text: a new run.
    expect(
      findDuplicateSpawn(spawnRequestKey(base), Date.now() + SPAWN_DEDUPE_WINDOW_MS + 1),
    ).toBeUndefined();
    expect(
      findDuplicateSpawn(spawnRequestKey({ ...base, requesterSessionKey: "agent:main:other" })),
    ).toBeUndefined();
    expect(findDuplicateSpawn(spawnRequestKey({ ...base, task: "other" }))).toBeUndefined();
  });

  it("a failed launch is not deduped (the retry starts a fresh run)", () => {
    const key = spawnRequestKey({ ...base, requestId: "req-2" });
    const runId = nextRun();
    acceptSpawn({ ...base, runId, childSessionKey: "c", requestKey: key.key });
    markSpawnFailed(runId, "boom");
    expect(findDuplicateSpawn(key)).toBeUndefined();
  });
});

describe("gateway restart mid-launch", () => {
  it("runs accepted by a previous gateway process settle as failed on load", async () => {
    const runId = nextRun();
    const file = path.join(resolveStateDir(), "subagents", "pending-spawns.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        spawns: [
          {
            ...base,
            runId,
            childSessionKey: "c",
            acceptedAt: Date.now() - 1000,
            phase: "waiting_for_disk",
            pid: process.pid + 100_000,
          },
        ],
      }),
    );
    resetPendingSpawnsForTest();
    expect(getPendingSpawn(runId)?.phase).toBe("failed");
    const res = await waitForRuns({ runIds: [runId], timeoutMs: 3000 });
    expect(res.done[0]?.state).toBe("failed");
    expect(res.done[0]?.review?.reasons.join(" ")).toContain("restarted before this run launched");
    flushPendingSpawns();
  });
});
