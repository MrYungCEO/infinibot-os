import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CronJob } from "../cron/types.js";
import { collectSchedules, cronJobToEntry, filterEntries } from "./aggregate.js";
import { cadenceBucket, cronError, describeCadence, nextRuns } from "./cadence.js";
import {
  _resetScheduleChatRegistry,
  cancelScheduleProposal,
  confirmScheduleProposal,
  createScheduleProposal,
  listScheduleChatRecords,
  loadScheduleChatRegistry,
  onScheduleChatEvent,
  postScheduleCard,
  sameSession,
  waitForScheduleProposal,
  type ScheduleChatEvent,
} from "./chat-registry.js";
import {
  cronJobToDraft,
  cronJobWorkflowId,
  draftToCronCreate,
  draftToCronPatch,
  normalizeDraft,
} from "./draft.js";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0); // Tue 2026-11-03 12:00 UTC

function cronJob(over: Partial<CronJob> = {}): CronJob {
  return {
    id: "job-1",
    name: "Morning brief",
    enabled: true,
    createdAtMs: NOW - 1000,
    updatedAtMs: NOW - 1000,
    schedule: { kind: "cron", expr: "0 9 * * 1", tz: "UTC" },
    sessionTarget: "isolated",
    wakeMode: "now",
    payload: { kind: "agentTurn", message: "Summarize my inbox" },
    state: { nextRunAtMs: NOW + 3_600_000, lastRunAtMs: NOW - 86_400_000, lastStatus: "ok" },
    ...over,
  };
}

describe("cadence", () => {
  it("describes common cron shapes in plain words", () => {
    expect(describeCadence({ kind: "cron", expr: "0 9 * * 1" })).toBe("Every Mon 9:00");
    expect(describeCadence({ kind: "cron", expr: "0 9 * * *" })).toBe("Daily at 9:00");
    expect(describeCadence({ kind: "cron", expr: "30 8 * * 1-5" })).toBe("Weekdays at 8:30");
    expect(describeCadence({ kind: "cron", expr: "0 6 1 * *" })).toBe("1st of every month at 6:00");
    expect(describeCadence({ kind: "cron", expr: "*/15 * * * *" })).toBe("Every 15 minutes");
    expect(describeCadence({ kind: "cron", expr: "0 9 * * 1,3,5" })).toBe(
      "Every Mon, Wed, Fri 9:00",
    );
    expect(describeCadence({ kind: "every", everyMs: 7 * 86_400_000 })).toBe("Every week");
    expect(describeCadence({ kind: "every", everyMs: 30 * 60_000 })).toBe("Every 30 minutes");
  });

  it("names a foreign timezone only when it differs from the owner's", () => {
    expect(
      describeCadence(
        { kind: "cron", expr: "0 9 * * *", tz: "Asia/Bangkok" },
        { ownerTz: "Asia/Bangkok" },
      ),
    ).toBe("Daily at 9:00");
    expect(
      describeCadence({ kind: "cron", expr: "0 9 * * *", tz: "UTC" }, { ownerTz: "Asia/Bangkok" }),
    ).toBe("Daily at 9:00 (UTC)");
  });

  it("buckets daily / weekly / monthly / hourly / custom / once", () => {
    expect(cadenceBucket({ kind: "cron", expr: "0 9 * * *" })).toBe("daily");
    expect(cadenceBucket({ kind: "cron", expr: "0 9 * * 1-5" })).toBe("weekly");
    expect(cadenceBucket({ kind: "cron", expr: "0 9 * * 0-6" })).toBe("daily");
    expect(cadenceBucket({ kind: "cron", expr: "0 9 1 * *" })).toBe("monthly");
    expect(cadenceBucket({ kind: "cron", expr: "*/5 * * * *" })).toBe("hourly");
    expect(cadenceBucket({ kind: "cron", expr: "0 9 1 1 *" })).toBe("custom");
    expect(cadenceBucket({ kind: "every", everyMs: 86_400_000 })).toBe("daily");
    expect(cadenceBucket({ kind: "every", everyMs: 3_600_000 })).toBe("hourly");
    expect(cadenceBucket({ kind: "at", atMs: NOW })).toBe("once");
  });

  it("computes next runs with croner in the cadence timezone", () => {
    const runs = nextRuns({ kind: "cron", expr: "0 9 * * 1", tz: "UTC" }, NOW, 2);
    expect(runs.map((r) => new Date(r).toISOString())).toEqual([
      "2026-11-09T09:00:00.000Z",
      "2026-11-16T09:00:00.000Z",
    ]);
    expect(nextRuns({ kind: "every", everyMs: 3_600_000, anchorMs: NOW - 1 }, NOW, 1)[0]).toBe(
      NOW - 1 + 3_600_000,
    );
    expect(nextRuns({ kind: "at", atMs: NOW - 1 }, NOW)).toEqual([]);
  });

  it("validates cron + timezone", () => {
    expect(cronError("0 9 * * 1")).toBeNull();
    expect(cronError("0 9 * *")).toMatch(/5 fields/);
    expect(cronError("0 99 * * *")).toBeTruthy();
    expect(cronError("0 9 * * *", "Mars/Olympus")).toMatch(/timezone/);
  });
});

describe("draft ↔ cron job", () => {
  it("normalizes a workflow draft and tags the cron job with the workflow id", () => {
    const d = normalizeDraft(
      {
        cadence: { kind: "cron", expr: "0 9 * * 1" },
        target: { kind: "workflow", workflowId: "weekly-report", workflowName: "Weekly report" },
      },
      "Asia/Bangkok",
    );
    expect(d.name).toBe("Workflow: Weekly report");
    expect(d.cadence).toEqual({ kind: "cron", expr: "0 9 * * 1", tz: "Asia/Bangkok" });
    const create = draftToCronCreate(d);
    expect(create.description).toBe("workflow:weekly-report");
    expect(create.sessionTarget).toBe("isolated");
    expect(create.payload.kind).toBe("agentTurn");
    expect(cronJobWorkflowId({ description: create.description, payload: create.payload })).toBe(
      "weekly-report",
    );
    // Round-trips back to the same draft.
    const job = { ...cronJob(), ...create, id: "x", state: {} } as CronJob;
    expect(cronJobToDraft(job).target).toMatchObject({
      kind: "workflow",
      workflowId: "weekly-report",
      workflowName: "Weekly report",
    });
  });

  it("maps reminders to main-session system events and prompts with delivery", () => {
    const r = draftToCronCreate(
      normalizeDraft({
        cadence: { kind: "every", everyMs: 3_600_000 },
        target: { kind: "reminder", text: "Stretch" },
      }),
    );
    expect(r).toMatchObject({
      sessionTarget: "main",
      payload: { kind: "systemEvent", text: "Stretch" },
    });
    const p = draftToCronCreate(
      normalizeDraft({
        cadence: { kind: "cron", expr: "0 8 * * *" },
        target: { kind: "prompt", message: "News", channel: "telegram", agentId: "ceo" },
      }),
    );
    expect(p).toMatchObject({
      agentId: "ceo",
      payload: { kind: "agentTurn", deliver: true, channel: "telegram" },
    });
    const patch = draftToCronPatch(
      normalizeDraft({
        cadence: { kind: "cron", expr: "0 8 * * *" },
        target: { kind: "prompt", message: "x" },
      }),
    );
    expect(patch.description).toBe("");
  });

  it("recognises legacy page-generated workflow prompts", () => {
    const job = cronJob({
      payload: {
        kind: "agentTurn",
        message:
          'Run the workflow named "Inbox zero" using the workflows tool. Workflow id: inbox-zero.',
      },
    });
    expect(cronJobWorkflowId(job)).toBe("inbox-zero");
  });

  it("rejects bad drafts with readable errors", () => {
    expect(() =>
      normalizeDraft({ cadence: { kind: "cron", expr: "nope" }, target: { message: "x" } }),
    ).toThrow(/cadence/);
    expect(() =>
      normalizeDraft({ cadence: { kind: "every", everyMs: 1000 }, target: { message: "x" } }),
    ).toThrow(/1 minute/);
    expect(() =>
      normalizeDraft({
        cadence: { kind: "cron", expr: "0 9 * * *" },
        target: { kind: "workflow" },
      }),
    ).toThrow(/workflowId/);
  });
});

describe("aggregate", () => {
  it("merges every source, sorts by next run and isolates a failing source", async () => {
    const res = await collectSchedules({
      nowMs: NOW,
      ownerTz: "UTC",
      hostTz: "UTC",
      listCronJobs: async () => [
        cronJob(),
        cronJob({
          id: "wf",
          name: "Workflow: Weekly",
          description: "workflow:weekly",
          state: { nextRunAtMs: NOW + 60_000 },
        }),
      ],
      listScheduledTasks: () => [
        {
          id: "t1",
          name: "Repo review",
          cron: "0 7 * * *",
          timezone: "UTC",
          enabled: true,
          nextRunAt: NOW + 7_200_000,
          lastRunAt: null,
          lastStatus: "failed",
          assignee: { kind: "cli", backend: "codex" },
        },
      ],
      readDailyReviewConfig: () => ({
        telegram: { enabled: false, time: "21:30" },
        summary: { autoTime: "21:15" },
      }),
      listAlerts: async () => [
        {
          id: "a1",
          eventTitle: "Standup",
          fireAtMs: NOW + 120_000,
          channel: "telegram",
          message: "Standup in 10",
        },
        {
          id: "a2",
          eventTitle: "Old",
          fireAtMs: NOW - 1,
          channel: "telegram",
          message: "done",
          firedAtMs: NOW - 1,
        },
      ],
      listPostingTargets: () => {
        throw new Error("studio offline");
      },
      listHeartbeats: () => [{ agentId: "main", enabled: true, everyMs: 30 * 60_000 }],
      listWorkflowLoops: () => [{ runId: "r1", workflowId: "loop", iterationCount: 3 }],
      listSystemdTimers: async () => [
        {
          unit: "infinibot-daily-review.timer",
          nextMs: NOW + 900_000,
          lastMs: NOW - 1,
          everyLabel: "Every 15min",
        },
      ],
      listGoalRuns: () => [
        {
          id: "g1",
          title: "Ship docs",
          status: "running",
          target: { kind: "cli", backend: "codex" },
          limits: { checkIntervalSec: 120 },
          startedAt: NOW - 60_000,
          lastCheckAt: NOW - 30_000,
          iterations: [{}],
        },
        { id: "g-done", title: "Old", status: "completed" },
      ],
      listQueueEntries: () => [
        {
          id: "q1",
          title: "Refactor",
          status: "paused",
          phaseSpec: [{ name: "plan", agent: "main" }, { name: "build" }],
          currentPhaseIdx: 0,
        },
        { id: "q-done", title: "Done", status: "done" },
      ],
    });
    const ids = res.entries.map((e) => e.id);
    expect(ids[0]).toBe("cron:wf"); // soonest first
    expect(ids).toEqual(
      expect.arrayContaining([
        "cron:job-1",
        "scheduled-task:t1",
        "daily-review:summary",
        "daily-review:telegram",
        "reminder:a1",
        "heartbeat:main",
        "workflow-loop:r1",
        "systemd:infinibot-daily-review.timer",
        "goal:g1",
        "queue:q1",
      ]),
    );
    expect(ids).not.toContain("goal:g-done");
    expect(ids).not.toContain("queue:q-done");
    const goal = res.entries.find((e) => e.id === "goal:g1")!;
    expect(goal).toMatchObject({
      bucket: "once",
      owner: "codex",
      lastStatus: "running",
      nextRunAtMs: NOW - 30_000 + 120_000,
      cadenceLabel: "Goal run · checks every 2m",
    });
    const q = res.entries.find((e) => e.id === "queue:q1")!;
    expect(q).toMatchObject({
      bucket: "once",
      enabled: false,
      owner: "main",
      cadenceLabel: "Queue run · phase 1/2 (plan)",
    });
    expect(ids).not.toContain("reminder:a2");
    expect(res.sources.find((s) => s.source === "content-posting")).toMatchObject({
      count: 0,
      error: "studio offline",
    });
    const wf = res.entries.find((e) => e.id === "cron:wf")!;
    expect(wf.workflowId).toBe("weekly");
    const task = res.entries.find((e) => e.id === "scheduled-task:t1")!;
    expect(task).toMatchObject({
      owner: "codex",
      lastStatus: "error",
      bucket: "daily",
      cadenceLabel: "Daily at 7:00",
    });
    const tg = res.entries.find((e) => e.id === "daily-review:telegram")!;
    expect(tg).toMatchObject({
      enabled: false,
      nextRunAtMs: null,
      actions: ["run", "toggle", "edit"],
    });
    expect(filterEntries(res.entries, { bucket: "weekly" }).map((e) => e.id)).toEqual([
      "cron:wf",
      "cron:job-1",
    ]);
    expect(filterEntries(res.entries, { query: "standup" }).map((e) => e.id)).toEqual([
      "reminder:a1",
    ]);
  });

  it("maps cron job state to entry fields", () => {
    const e = cronJobToEntry(
      cronJob({
        enabled: false,
        state: { lastStatus: "error", lastError: "boom", lastRunAtMs: NOW - 5 },
      }),
      { nowMs: NOW, ownerTz: "UTC" },
    );
    expect(e).toMatchObject({
      enabled: false,
      nextRunAtMs: null,
      lastStatus: "error",
      lastError: "boom",
      cadenceLabel: "Every Mon 9:00",
      bucket: "weekly",
    });
    expect(e.upcoming).toEqual([]);
  });
});

describe("schedule chat registry", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sch-chat-"));
    _resetScheduleChatRegistry({ dir, now: () => NOW });
  });
  afterEach(() => {
    _resetScheduleChatRegistry();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const draft = {
    cadence: { kind: "cron", expr: "0 9 * * 1" },
    target: { kind: "prompt", message: "Plan my week" },
  };

  it("proposal → edited confirm applies through the applier and wakes the waiter", async () => {
    const events: ScheduleChatEvent[] = [];
    onScheduleChatEvent((e) => events.push(e));
    const rec = createScheduleProposal({
      action: "create",
      draft,
      ownerTz: "UTC",
      requester: { sessionKey: "agent:main:main" },
    });
    expect(rec.status).toBe("pending");
    const waiting = waitForScheduleProposal(rec.id, 5_000);
    const applied: unknown[] = [];
    const r = await confirmScheduleProposal(
      rec.id,
      { ...draft, cadence: { kind: "cron", expr: "0 10 * * 2" } },
      "ui",
      async (p) => {
        applied.push(p);
        return { jobId: "new-job" };
      },
    );
    expect(r.ok).toBe(true);
    const done = await waiting;
    expect(done).toMatchObject({ status: "confirmed", result: { jobId: "new-job", edited: true } });
    expect((applied[0] as { draft: { cadence: { expr: string } } }).draft.cadence.expr).toBe(
      "0 10 * * 2",
    );
    expect(events.map((e) => e.type)).toEqual(["requested", "resolved"]);
  });

  it("a failed apply keeps the proposal pending with the error", async () => {
    const rec = createScheduleProposal({ action: "create", draft, ownerTz: "UTC" });
    const r = await confirmScheduleProposal(rec.id, undefined, "ui", async () => {
      throw new Error("cron store locked");
    });
    expect(r).toMatchObject({ ok: false, error: "cron store locked" });
    expect(listScheduleChatRecords({ status: "pending" }).map((x) => x.id)).toEqual([rec.id]);
    // Invalid edits are rejected before applying.
    const bad = await confirmScheduleProposal(
      rec.id,
      { ...draft, cadence: { kind: "cron", expr: "x" } },
      "ui",
      async () => ({}),
    );
    expect(bad.ok).toBe(false);
  });

  it("cancel, update/delete need a jobId, and cards are shown at once", () => {
    const rec = createScheduleProposal({ action: "create", draft, ownerTz: "UTC" });
    expect(cancelScheduleProposal(rec.id, undefined, "ui")).toMatchObject({
      ok: true,
      record: { status: "cancelled", result: { reason: "declined by the user" } },
    });
    expect(() => createScheduleProposal({ action: "delete", ownerTz: "UTC" })).toThrow(/jobId/);
    const card = postScheduleCard({
      title: "Cron jobs",
      entries: [],
      ownerTz: "UTC",
      requester: { sessionKey: "webchat-abc" },
    });
    expect(card.status).toBe("shown");
    expect(
      listScheduleChatRecords({
        status: "all",
        kind: "card",
        sessionKey: "agent:ceo:webchat-abc",
      }).map((x) => x.id),
    ).toEqual([card.id]);
  });

  it("survives a restart: pending proposals reload, expired ones resolve", () => {
    const live = createScheduleProposal({
      action: "create",
      draft,
      ownerTz: "UTC",
      timeoutMs: 60_000,
    });
    const old = createScheduleProposal({
      action: "create",
      draft,
      ownerTz: "UTC",
      timeoutMs: 10_000,
    });
    _resetScheduleChatRegistry({ dir, now: () => NOW + 30_000 });
    loadScheduleChatRegistry();
    const pending = listScheduleChatRecords({ status: "pending" }).map((r) => r.id);
    expect(pending).toEqual([live.id]);
    expect(listScheduleChatRecords({ status: "expired" }).map((r) => r.id)).toEqual([old.id]);
  });

  it("matches alias and canonical session keys", () => {
    expect(sameSession("main", "agent:main:main")).toBe(true);
    expect(sameSession("agent:ceo:webchat-1", "webchat-1")).toBe(true);
    expect(sameSession("agent:ceo:webchat-1", "agent:main:webchat-1")).toBe(false);
    expect(sameSession("webchat-1", "webchat-2")).toBe(false);
  });
});

describe("systemd timer env", () => {
  it("adds /run/user/<uid> when XDG_RUNTIME_DIR is missing (gateway started without a login session)", async () => {
    const { systemctlUserEnv } = await import("./aggregate.js");
    expect(systemctlUserEnv({ XDG_RUNTIME_DIR: "/x" }).XDG_RUNTIME_DIR).toBe("/x");
    const uid = process.getuid?.();
    if (uid !== undefined && fs.existsSync(`/run/user/${uid}`)) {
      expect(systemctlUserEnv({}).XDG_RUNTIME_DIR).toBe(`/run/user/${uid}`);
    }
  });
});
