import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CronJob } from "../../cron/types.js";
import { _resetScheduleChatRegistry } from "../../schedules/chat-registry.js";
import {
  createScheduleProposeTool,
  createScheduleShowTool,
  describeProposalOutcome,
} from "../../agents/tools/schedule-chat-tools.js";
import { schedulesHandlers } from "./schedules.js";

// Never touch the live state dir: scheduled tasks / daily review / alerts read from here.
vi.hoisted(() => {
  const nodeFs = require("node:fs") as typeof import("node:fs");
  const nodeOs = require("node:os") as typeof import("node:os");
  const nodePath = require("node:path") as typeof import("node:path");
  const tmp = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "sch-state-"));
  process.env.INFINIBOT_STATE_DIR = tmp;
  process.env.INFINIBOT_CONFIG_DIR = tmp;
  process.env.INFINIBOT_SCHEDULES_SYSTEMD = "0";
});

vi.mock("../../config/config.js", () => ({
  loadConfig: () => ({ agents: { defaults: { userTimezone: "UTC" } } }),
}));
// Keep the aggregator to the cron source in this test.
vi.mock("../../schedules/aggregate.js", async (orig) => {
  const mod = await orig<typeof import("../../schedules/aggregate.js")>();
  return { ...mod, listInfinibotSystemdTimers: async () => [] };
});

function fakeCron() {
  const jobs: CronJob[] = [];
  let n = 0;
  return {
    jobs,
    list: vi.fn(async () => jobs),
    add: vi.fn(async (input: Partial<CronJob>) => {
      const job = {
        ...input,
        id: `job-${++n}`,
        createdAtMs: 1,
        updatedAtMs: 1,
        state: { nextRunAtMs: Date.now() + 60_000 },
      } as CronJob;
      jobs.push(job);
      return job;
    }),
    update: vi.fn(async (id: string, patch: Partial<CronJob>) => {
      const job = jobs.find((j) => j.id === id)!;
      Object.assign(job, patch);
      return job;
    }),
    remove: vi.fn(async (id: string) => {
      jobs.splice(
        jobs.findIndex((j) => j.id === id),
        1,
      );
      return { ok: true };
    }),
    run: vi.fn(async () => ({ ok: true })),
  };
}

type Resp = { ok: boolean; payload: unknown; error: unknown };
async function call(
  method: string,
  params: Record<string, unknown>,
  cron: ReturnType<typeof fakeCron>,
): Promise<Resp> {
  let out: Resp = { ok: false, payload: undefined, error: "no response" };
  await schedulesHandlers[method]!({
    params,
    respond: (ok: boolean, payload?: unknown, error?: unknown) => {
      out = { ok, payload, error };
    },
    context: { cron, cronStorePath: "/nonexistent/jobs.json" },
    client: null,
  } as never);
  return out;
}

describe("schedules RPCs", () => {
  let dir: string;
  let cron: ReturnType<typeof fakeCron>;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sch-rpc-"));
    _resetScheduleChatRegistry({ dir });
    cron = fakeCron();
    process.env.INFINIBOT_SCHEDULES_SYSTEMD = "0";
  });
  afterEach(() => {
    _resetScheduleChatRegistry();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("propose → confirm (edited) writes the cron job and shows it in schedules.list", async () => {
    const proposed = await call(
      "schedule_chat.propose",
      {
        action: "create",
        draft: {
          cadence: { kind: "cron", expr: "0 9 * * 1" },
          target: { kind: "workflow", workflowId: "weekly" },
        },
        sessionKey: "agent:main:webchat-1",
      },
      cron,
    );
    expect(proposed.ok).toBe(true);
    const id = (proposed.payload as { id: string }).id;
    expect(cron.add).not.toHaveBeenCalled(); // nothing is written until the person confirms

    const confirmed = await call(
      "schedule_chat.confirm",
      {
        id,
        draft: {
          cadence: { kind: "cron", expr: "0 8 * * 1-5" },
          target: { kind: "workflow", workflowId: "weekly" },
        },
      },
      cron,
    );
    expect(confirmed.payload).toMatchObject({
      ok: true,
      record: { status: "confirmed", result: { jobId: "job-1", edited: true } },
    });
    expect(cron.jobs[0]).toMatchObject({
      description: "workflow:weekly",
      schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: "UTC" },
    });

    const list = await call("schedules.list", {}, cron);
    const entries = (
      list.payload as {
        entries: Array<{ id: string; workflowId?: string; cadenceLabel: string; bucket: string }>;
      }
    ).entries;
    expect(entries.find((e) => e.id === "cron:job-1")).toMatchObject({
      workflowId: "weekly",
      cadenceLabel: "Weekdays at 8:00",
      bucket: "weekly",
    });
  });

  it("update proposals start from the current job; toggle / run / remove dispatch to cron", async () => {
    await cron.add({
      name: "Brief",
      enabled: true,
      schedule: { kind: "cron", expr: "0 9 * * *" },
      sessionTarget: "isolated",
      wakeMode: "now",
      payload: { kind: "agentTurn", message: "brief" },
    });
    const p = await call(
      "schedule_chat.propose",
      {
        action: "update",
        jobId: "cron:job-1",
        draft: { cadence: { kind: "cron", expr: "0 7 * * *" } },
      },
      cron,
    );
    expect(p.payload).toMatchObject({
      action: "update",
      jobId: "job-1",
      draft: {
        name: "Brief",
        cadence: { expr: "0 7 * * *" },
        target: { kind: "prompt", message: "brief" },
      },
    });
    expect((p.payload as { entries: unknown[] }).entries).toHaveLength(1);

    expect((await call("schedules.toggle", { id: "cron:job-1", enabled: false }, cron)).ok).toBe(
      true,
    );
    expect(cron.update).toHaveBeenCalledWith("job-1", { enabled: false });
    expect((await call("schedules.run", { id: "cron:job-1" }, cron)).ok).toBe(true);
    expect(cron.run).toHaveBeenCalledWith("job-1", "force");
    expect((await call("schedules.run", { id: "heartbeat:main" }, cron)).ok).toBe(false);
    expect((await call("schedules.remove", { id: "cron:job-1" }, cron)).ok).toBe(true);
    expect(cron.jobs).toHaveLength(0);
  });

  it("preview labels cadences and flags bad ones", async () => {
    const ok = await call(
      "schedules.preview",
      { cadence: { kind: "cron", expr: "0 9 1 * *" } },
      cron,
    );
    expect(ok.payload).toMatchObject({
      ok: true,
      label: "1st of every month at 9:00",
      bucket: "monthly",
    });
    expect((ok.payload as { upcoming: number[] }).upcoming).toHaveLength(5);
    const bad = await call("schedules.preview", { cadence: { kind: "cron", expr: "0 9 *" } }, cron);
    expect(bad.payload).toMatchObject({ ok: false });
  });

  it("schedule_chat.card snapshots matching schedules for the session", async () => {
    await cron.add({
      name: "Brief",
      enabled: true,
      schedule: { kind: "cron", expr: "0 9 * * *" },
      sessionTarget: "isolated",
      wakeMode: "now",
      payload: { kind: "agentTurn", message: "brief" },
    });
    const card = await call("schedule_chat.card", { jobId: "job-1", sessionKey: "main" }, cron);
    expect(card.payload).toMatchObject({
      kind: "card",
      status: "shown",
      title: "Brief",
      requester: { sessionKey: "main" },
    });
    const listed = await call(
      "schedule_chat.list",
      { status: "all", sessionKey: "agent:main:main" },
      cron,
    );
    expect((listed.payload as { records: unknown[] }).records).toHaveLength(1);
  });

  it("tools route through the RPCs (CLI brains via MCP get the same behaviour)", async () => {
    const caller = (m: string, p: Record<string, unknown>) =>
      call(m, p, cron).then((r) =>
        r.ok
          ? r.payload
          : Promise.reject(new Error(String((r.error as { message?: string })?.message))),
      );
    const propose = createScheduleProposeTool(
      { agentSessionKey: "agent:main:main", agentChannel: "webchat" },
      caller,
    );
    const res = await propose.execute("t1", {
      name: "Weekly plan",
      cadence: { kind: "cron", expr: "0 9 * * 1" },
      target: { kind: "prompt", message: "Plan my week" },
      waitSec: 0,
    });
    const body = JSON.parse((res.content[0] as { text: string }).text);
    expect(body).toMatchObject({ status: "pending", action: "create" });

    await call("schedule_chat.confirm", { id: body.proposalId }, cron);
    const show = createScheduleShowTool({ agentSessionKey: "agent:main:main" }, caller);
    const shown = JSON.parse(
      ((await show.execute("t2", { source: "cron" })).content[0] as { text: string }).text,
    );
    expect(shown).toMatchObject({
      status: "shown",
      count: 1,
      schedules: [{ name: "Weekly plan", cadence: "Every Mon 9:00", bucket: "weekly" }],
    });

    // Non-UI channel: a link + instruction, never a silent wait.
    const tg = createScheduleProposeTool(
      { agentSessionKey: "agent:main:telegram:1", agentChannel: "telegram" },
      caller,
    );
    const tgBody = JSON.parse(
      (
        (
          await tg.execute("t3", {
            cadence: { kind: "cron", expr: "0 9 * * *" },
            target: { kind: "reminder", text: "Water" },
          })
        ).content[0] as { text: string }
      ).text,
    );
    expect(tgBody.status).toBe("pending");
    expect(tgBody.instruction).toMatch(/no schedule modal/);
  });

  it("describes a confirmed-with-edits outcome so the agent reports the final version", () => {
    const out = describeProposalOutcome({
      id: "sch_1",
      kind: "proposal",
      action: "create",
      title: "x",
      note: "",
      ownerTz: "UTC",
      requester: { agentId: null, sessionKey: null, label: null, channel: null },
      status: "confirmed",
      createdAt: 0,
      expiresAt: 0,
      draft: {
        name: "N",
        enabled: true,
        cadence: { kind: "cron", expr: "0 9 * * *" },
        target: { kind: "reminder", text: "hi" },
      },
      result: { jobId: "j", edited: true },
    });
    expect(out).toMatchObject({ status: "confirmed", jobId: "j", edited: true });
    expect(out.instruction).toMatch(/FINAL/);
  });
});
