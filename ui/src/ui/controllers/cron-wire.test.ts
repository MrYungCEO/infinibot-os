import { describe, expect, it } from "vitest";

import { draftFromJob, emptyDraft, fromWireJob, fromWireRun, serializeDraft, toWireJob } from "./cron";

// Shape `cron.list` really returns (src/cron/types.ts).
const wire = {
  id: "job-1",
  name: "Morning brief",
  enabled: true,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  schedule: { kind: "every", everyMs: 3_600_000 },
  sessionTarget: "isolated",
  wakeMode: "now",
  payload: { kind: "agentTurn", message: "Summarize", deliver: true, channel: "telegram" },
  isolation: { postToMainMode: "full" },
  state: { nextRunAtMs: 1_700_000_360_000, lastRunAtMs: 1_699_999_000_000, lastStatus: "error", lastError: "timeout" },
};

describe("cron controller wire format", () => {
  it("reads gateway jobs (id, everyMs, state.*Ms) into the UI model", () => {
    const job = fromWireJob(wire)!;
    expect(job).toMatchObject({
      jobId: "job-1",
      schedule: { kind: "every", intervalMs: 3_600_000 },
      lastRunStatus: "failure",
      lastError: "timeout",
      nextRunAt: new Date(1_700_000_360_000).toISOString(),
      payload: { kind: "agentTurn", message: "Summarize", postToMainMode: "full" },
    });
    expect(fromWireJob({ ...wire, schedule: { kind: "at", atMs: 1_800_000_000_000 } })!.schedule).toEqual({
      kind: "at",
      when: new Date(1_800_000_000_000).toISOString(),
    });
    expect(fromWireJob({ name: "no id" })).toBeNull();
  });

  it("writes gateway params (atMs / everyMs, isolation outside the payload)", () => {
    const d = draftFromJob(fromWireJob(wire)!);
    const out = toWireJob(serializeDraft(d));
    expect(out).toMatchObject({
      schedule: { kind: "every", everyMs: 3_600_000 },
      isolation: { postToMainMode: "full" },
      wakeMode: "now",
    });
    expect((out.payload as Record<string, unknown>).postToMainMode).toBeUndefined();
    expect(out).not.toHaveProperty("jobId");

    const at = { ...emptyDraft(), name: "once", scheduleKind: "at" as const, atIso: "2026-11-05T09:00", systemEventText: "hi" };
    const atOut = toWireJob(serializeDraft(at));
    expect(atOut.schedule).toEqual({ kind: "at", atMs: new Date("2026-11-05T09:00").getTime() });
    expect(atOut.payload).toEqual({ kind: "systemEvent", text: "hi" });
  });

  it("reads run-log entries ({entries:[{ts,status:'ok'}]})", () => {
    expect(fromWireRun({ ts: 2_000, jobId: "j", action: "finished", status: "ok", runAtMs: 1_000, durationMs: 500, summary: "done" })).toMatchObject({
      status: "success",
      startedAt: new Date(1_000).toISOString(),
      finishedAt: new Date(1_500).toISOString(),
      output: "done",
    });
    expect(fromWireRun({ ts: 5, jobId: "j", status: "skipped" })!.status).toBe("cancelled");
  });
});
