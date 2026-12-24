import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoalStore } from "../goals/store.js";
import { createGoalRunner, setGoalRunnerForTests } from "../goals/service.js";
import type { ExecutorStartParams, GoalExecutor, GoalRunner } from "../goals/runner.js";
import { MemorySink } from "./delivery.js";
import { actionsFor, PipelineError, transition } from "./pipeline.js";
import { EXAMPLE_REPORT, validateReport, writeStandaloneValidator } from "./report-schema.js";
import { productionGoalsApi, setScheduledTaskServiceForTests } from "./runtime.js";
import { describeCron, nextRunAt, resolveMissedRun, validateSchedule } from "./schedule.js";
import { ScheduledTaskService } from "./service.js";
import { ScheduledTaskStore } from "./store.js";
import {
  handleScheduledTaskCallback,
  handleScheduledTaskReply,
  parseCallback,
  routeScheduledTaskCallback,
  routeScheduledTaskReply,
} from "./telegram.js";
import { DEFAULT_APPROVAL_POLICY, deployCommandFor, type SuggestionReport } from "./types.js";
import { timeToCron } from "../../agents/tools/scheduled-task-tool.js";

const GIT_ID = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...GIT_ID, ...args], { encoding: "utf8" }).trim();
}

function makeRepo(root = mkdtempSync(join(tmpdir(), "sched-repo-"))): string {
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "README.md"), "# demo\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  return root;
}

// ── schedule ────────────────────────────────────────────────────────────────

describe("schedule", () => {
  it("computes daily 17:00 Asia/Bangkok in UTC", () => {
    const from = Date.parse("2026-09-27T09:00:00Z"); // 16:00 in Bangkok
    expect(new Date(nextRunAt("0 17 * * *", "Asia/Bangkok", from)!).toISOString()).toBe(
      "2026-09-27T10:00:00.000Z",
    );
    const after = Date.parse("2026-09-27T10:00:01Z");
    expect(new Date(nextRunAt("0 17 * * *", "Asia/Bangkok", after)!).toISOString()).toBe(
      "2026-09-28T10:00:00.000Z",
    );
    // Same expression in another zone differs.
    expect(new Date(nextRunAt("0 17 * * *", "UTC", from)!).toISOString()).toBe(
      "2026-09-27T17:00:00.000Z",
    );
  });

  it("validates cron + timezone", () => {
    expect(() => validateSchedule("0 17 * * *", "Asia/Bangkok")).not.toThrow();
    expect(() => validateSchedule("0 17 * *", "UTC")).toThrow(/5 or 6 fields/);
    expect(() => validateSchedule("0 17 * * *", "Mars/Olympus")).toThrow(/timezone/);
    expect(() => validateSchedule("99 17 * * *", "UTC")).toThrow(/invalid cron/);
  });

  it("classifies missed slots on boot", () => {
    expect(resolveMissedRun(null, 1000, 10)).toBe("skip");
    expect(resolveMissedRun(2000, 1000, 10)).toBe("wait");
    expect(resolveMissedRun(995, 1000, 10)).toBe("run");
    expect(resolveMissedRun(900, 1000, 10)).toBe("skip");
  });

  it("describes crons and converts times", () => {
    expect(describeCron("0 17 * * *", "Asia/Bangkok")).toBe("Daily at 17:00 Asia/Bangkok");
    expect(describeCron("30 9 * * 1-5", "UTC")).toBe("Weekdays at 09:30 UTC");
    expect(timeToCron("5pm")).toBe("0 17 * * *");
    expect(timeToCron("09:30", "weekdays")).toBe("30 9 * * 1-5");
    expect(timeToCron("12am", "mon,thu")).toBe("0 0 * * 1,4");
    expect(() => timeToCron("25:00")).toThrow();
  });
});

// ── report schema ───────────────────────────────────────────────────────────

function report(overrides: Partial<SuggestionReport> = {}): SuggestionReport {
  const base = JSON.parse(JSON.stringify(EXAMPLE_REPORT)) as SuggestionReport;
  base.repos[0].repo = "demo";
  base.items[0].repo = "demo";
  return { ...base, ...overrides };
}

describe("report schema", () => {
  it("accepts the documented example", () => {
    const v = validateReport(JSON.stringify(report()), ["demo"]);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it("rejects bad shapes with actionable errors", () => {
    expect(validateReport("{nope").errors[0]).toMatch(/not valid JSON/);
    const r = report();
    (r.items[0] as unknown as Record<string, unknown>).priority = "urgent";
    delete (r.items[0] as unknown as Record<string, unknown>).deploy;
    const v = validateReport(r, ["demo"]);
    expect(v.ok).toBe(false);
    expect(v.errors.join("\n")).toMatch(/priority|deploy/);
  });

  it("applies semantic rules (repo label, duplicate ids, check fields)", () => {
    const r = report();
    r.items.push({ ...r.items[0] });
    r.items[1].repo = "elsewhere";
    r.items[0].checks = [{ type: "shell" }];
    const errors = validateReport(r, ["demo"]).errors.join("\n");
    expect(errors).toMatch(/duplicate id/);
    expect(errors).toMatch(/repo must be one of: demo/);
    expect(errors).toMatch(/needs "command"/);
  });

  it("standalone validator agrees with the in-process one", () => {
    const dir = mkdtempSync(join(tmpdir(), "sched-validator-"));
    writeStandaloneValidator(join(dir, "validate-report.mjs"), ["demo"]);
    writeFileSync(join(dir, "report.json"), JSON.stringify(report()));
    const ok = spawnSync(process.execPath, ["validate-report.mjs"], { cwd: dir, encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/is valid: 1 item/);
    const bad = report();
    bad.items[0].repo = "other";
    writeFileSync(join(dir, "report.json"), JSON.stringify(bad));
    const no = spawnSync(process.execPath, ["validate-report.mjs"], { cwd: dir, encoding: "utf8" });
    expect(no.status).toBe(1);
    expect(no.stderr).toMatch(/repo must be one of/);
  });
});

// ── pipeline state machine ──────────────────────────────────────────────────

describe("pipeline transitions", () => {
  const P = DEFAULT_APPROVAL_POLICY;
  it("approve / reject / modify / snooze from suggested", () => {
    expect(transition("suggested", "approve", P)).toEqual({
      to: "building",
      effect: "start_build",
    });
    expect(transition("suggested", "approve", { ...P, autoContinueOnApprove: false }).to).toBe(
      "approved",
    );
    expect(transition("suggested", "reject", P).to).toBe("rejected");
    expect(transition("suggested", "snooze", P).to).toBe("snoozed");
    expect(() => transition("suggested", "modify", P)).toThrow(PipelineError);
    expect(transition("suggested", "modify", P, { hasInstruction: true }).effect).toBe(
      "start_build",
    );
    expect(transition("snoozed", "wake", P)).toEqual({
      to: "suggested",
      effect: "notify_suggested",
    });
  });

  it("build outcomes and the deploy gate", () => {
    expect(transition("building", "build_ok", P)).toEqual({
      to: "awaiting_deploy",
      effect: "notify_ready",
    });
    expect(transition("building", "build_ok", { ...P, requireDeployApproval: false }).to).toBe(
      "deploying",
    );
    expect(transition("building", "build_fail", P).to).toBe("build_failed");
    expect(transition("build_failed", "retry", P).effect).toBe("retry_build");
    expect(transition("awaiting_deploy", "approve_deploy", P).to).toBe("deploying");
    expect(transition("awaiting_deploy", "reject_deploy", P).to).toBe("deploy_rejected");
    expect(transition("deploying", "deploy_ok", P).to).toBe("deployed");
    expect(transition("deploying", "deploy_fail", P).to).toBe("deploy_failed");
    expect(transition("deploy_failed", "retry", P).effect).toBe("retry_deploy");
  });

  it("refuses illegal moves (no deploy without approval)", () => {
    expect(() => transition("suggested", "approve_deploy", P)).toThrow(PipelineError);
    expect(() => transition("building", "approve_deploy", P)).toThrow(PipelineError);
    expect(() => transition("deployed", "retry", P)).toThrow(PipelineError);
    expect(() => transition("rejected", "approve", P)).toThrow(PipelineError);
  });

  it("owner deploy command overrides the agent's proposal", () => {
    const w = report().items[0];
    w.deploy.command = "rm -rf /";
    expect(deployCommandFor({ deployCommand: "echo safe" }, w)).toBe("echo safe");
    expect(deployCommandFor({ deployCommand: null }, w)).toBe("rm -rf /");
    delete w.deploy.command;
    expect(deployCommandFor({ deployCommand: null }, w)).toBe("");
  });

  it("offers the right actions per stage", () => {
    expect(actionsFor("suggested", P)).toEqual(["approve", "modify", "reject", "snooze"]);
    expect(actionsFor("awaiting_deploy", P)).toEqual([
      "approve_deploy",
      "reject_deploy",
      "continue",
    ]);
    expect(actionsFor("build_failed", P)).toEqual(["reject", "retry", "continue"]);
    expect(actionsFor("deployed", P)).toEqual([]);
  });
});

// ── store ───────────────────────────────────────────────────────────────────

describe("store", () => {
  it("round-trips tasks, runs, items, events and meta", () => {
    const store = new ScheduledTaskStore(mkdtempSync(join(tmpdir(), "sched-store-")));
    const t = store.createTask({
      name: "T",
      cron: "0 17 * * *",
      timezone: "Asia/Bangkok",
      assignee: { kind: "cli", backend: "codex", model: "gpt-5.5" },
      repos: [{ label: "a", path: "/tmp" }],
      instructions: "x",
      reportTemplate: "work-suggestions-v1",
      delivery: ["ui"],
      approval: DEFAULT_APPROVAL_POLICY,
      limits: {} as never,
      deployCommand: null,
      enabled: true,
      createdBy: "test",
      seedKey: "k",
    });
    expect(store.getTask(t.id)?.assignee).toEqual({
      kind: "cli",
      backend: "codex",
      model: "gpt-5.5",
    });
    expect(store.getTask(t.id)?.limits.maxItems).toBe(12); // defaults merged
    expect(store.findTaskBySeedKey("k")?.id).toBe(t.id);
    const run = store.createRun({ taskId: t.id, trigger: "manual", artifactDir: "/tmp/x" });
    run.report = report();
    run.status = "delivered";
    store.saveRun(run);
    expect(store.getRun(run.id)?.report?.items).toHaveLength(1);
    const it = store.createItem({ runId: run.id, taskId: t.id, item: report().items[0] });
    it.stage = "building";
    it.instructions.push("do it well");
    store.saveItem(it);
    expect(store.listItems({ stages: ["building"] }).map((i) => i.id)).toEqual([it.id]);
    store.logEvent({
      itemId: it.id,
      runId: run.id,
      taskId: t.id,
      from: "suggested",
      to: "building",
      actor: "o",
      note: null,
    });
    expect(store.events({ itemId: it.id })[0].to).toBe("building");
    store.setMeta("m", "1");
    expect(store.getMeta("m")).toBe("1");
    expect(store.deleteTask(t.id)).toBe(true);
    expect(store.listItems({ taskId: t.id })).toEqual([]);
  });
});

// ── service end-to-end (real goal runner, fake agent) ───────────────────────

type Agent = (p: ExecutorStartParams) => { code: number; output?: string };

function fakeExecutor(agent: { fn: Agent }): GoalExecutor & { started: ExecutorStartParams[] } {
  const runs = new Map<string, { code: number; output: string }>();
  const started: ExecutorStartParams[] = [];
  let seq = 0;
  return {
    started,
    async start(p) {
      started.push(p);
      const runId = `fake-${++seq}`;
      const r = agent.fn(p);
      runs.set(runId, { code: r.code, output: r.output ?? "done" });
      return { runId, sessionId: `s-${seq}` };
    },
    async status(runId) {
      const r = runs.get(runId);
      return r ? { state: "exited", exitCode: r.code } : { state: "missing" };
    },
    async output(runId) {
      return runs.get(runId)?.output ?? "";
    },
    async kill() {},
    supportsResume: () => true,
  };
}

function demoReport(): SuggestionReport {
  return {
    summary: "Demo repo is healthy; three small items.",
    repos: [{ repo: "demo", branch: "main", ahead: 0, behind: 0, ci: "unknown" }],
    items: [
      {
        id: "add-hello",
        title: "Add hello.txt",
        why: "Greeting file is missing.",
        priority: "P1",
        effort: "S",
        risk: "low",
        repo: "demo",
        files: ["hello.txt"],
        dev: { steps: ["Create hello.txt", "Commit"] },
        checks: [{ type: "grep", path: "hello.txt", pattern: "hello" }],
        deploy: {
          steps: ["Write deployed marker"],
          rollback: "rm deployed.txt",
          command: "echo deployed > deployed.txt",
          checks: [{ type: "file", path: "deployed.txt" }],
        },
        approvals: ["deploy"],
      },
      {
        id: "impossible",
        title: "Impossible item",
        why: "Check can never pass.",
        priority: "P3",
        effort: "S",
        risk: "low",
        repo: "demo",
        files: [],
        dev: { steps: ["Try"] },
        checks: [{ type: "shell", command: "false" }],
        deploy: { steps: ["n/a"], rollback: "n/a" },
        approvals: [],
      },
      {
        id: "later",
        title: "Something for later",
        why: "Not urgent.",
        priority: "P2",
        effort: "M",
        risk: "medium",
        repo: "demo",
        files: [],
        dev: { steps: ["Think"] },
        checks: [{ type: "llm", criterion: "it is done" }],
        deploy: { steps: ["n/a"], rollback: "n/a" },
        approvals: [],
      },
    ],
  };
}

/** The fake agent: writes the report in review runs, commits in dev runs. */
function demoAgent(p: ExecutorStartParams): { code: number; output?: string } {
  if (p.prompt.includes("WORK SUGGESTION REPORT")) {
    writeFileSync(join(p.workdir!, "report.json"), JSON.stringify(demoReport()));
    return { code: 0, output: "Report written." };
  }
  if (p.prompt.includes('Implement approved work item "Add hello.txt"')) {
    writeFileSync(join(p.workdir!, "hello.txt"), "hello world\n");
    git(p.workdir!, "add", "hello.txt");
    git(p.workdir!, "commit", "-qm", "add hello");
    return { code: 0, output: "Done." };
  }
  return { code: 0, output: "Tried." };
}

interface Harness {
  state: string;
  repo: string;
  store: ScheduledTaskStore;
  runner: GoalRunner;
  sink: MemorySink;
  svc: ScheduledTaskService;
  exec: ReturnType<typeof fakeExecutor>;
  clock: { t: number };
  agent: { fn: Agent };
  settle(n?: number): Promise<void>;
  restart(): void;
}

function harness(): Harness {
  const state = mkdtempSync(join(tmpdir(), "sched-state-"));
  const repo = makeRepo();
  const agent = { fn: demoAgent };
  const clock = { t: Date.now() };
  const h = {} as Harness;
  const build = () => {
    h.exec = fakeExecutor(agent);
    h.runner = createGoalRunner({ store: new GoalStore(state), executor: h.exec });
    setGoalRunnerForTests(h.runner);
    h.store = new ScheduledTaskStore(state);
    h.sink = h.sink ?? new MemorySink();
    h.svc = new ScheduledTaskService({
      store: h.store,
      goals: productionGoalsApi,
      sink: h.sink,
      stateDir: state,
      now: () => clock.t,
      renderPdf: null,
    });
  };
  Object.assign(h, {
    state,
    repo,
    clock,
    agent,
    async settle(n = 6) {
      for (let i = 0; i < n; i++) {
        await h.runner.tick();
        await h.svc.tick();
      }
    },
    restart: build,
  });
  build();
  return h;
}

describe("service end-to-end", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });
  afterEach(() => setGoalRunnerForTests(null));

  async function runToReport() {
    const task = h.svc.createTask({
      name: "Demo review",
      cron: "0 17 * * *",
      timezone: "Asia/Bangkok",
      repos: [{ label: "demo", path: h.repo, branch: "main" }],
      limits: { devMaxIterations: 1 },
    });
    const run = h.svc.runNow(task.id);
    expect(run.goalId).toBeTruthy();
    await h.settle();
    return { task, run: h.store.getRun(run.id)! };
  }

  it("runs a read-only review, validates the report and delivers it with buttons", async () => {
    const { run } = await runToReport();
    expect(run.status).toBe("delivered");
    expect(run.error).toBeNull();
    expect(run.readOnlyViolations).toEqual([]);
    expect(run.report?.items).toHaveLength(3);
    const review = h.exec.started[0];
    expect(review.prompt).toContain("READ-ONLY");
    expect(review.workdir).toBe(run.artifactDir);
    const items = h.store.listItems({ runId: run.id });
    expect(items.map((i) => i.stage)).toEqual(["suggested", "suggested", "suggested"]);
    const kinds = h.sink.sent.map((m) => m.kind);
    expect(kinds).toEqual(["report", "item", "item", "item", "bulk"]);
    const itemMsg = h.sink.sent[1];
    expect(itemMsg.buttons?.flat().map((b) => b.callback_data)).toEqual([
      `st:a:${items[0].id}`,
      `st:m:${items[0].id}`,
      `st:r:${items[0].id}`,
      `st:s:${items[0].id}`,
    ]);
    expect(h.sink.sent[4].buttons?.[0][0].callback_data).toBe(`st:al:${run.id}`);
    expect(items[0].tgMessageId).toBe(2);
  });

  it("approve → dev goal in a worktree → verified → deploy approval → deployed", async () => {
    const { run } = await runToReport();
    const [hello] = h.store.listItems({ runId: run.id });
    const after = await h.svc.decide(hello.id, { action: "approve", actor: "owner" });
    expect(after.stage).toBe("building");
    expect(after.worktreePath).toContain("worktrees");
    expect(after.branch).toMatch(/^sched\/demo-review\/add-hello-/);
    // The shared checkout is untouched.
    expect(git(h.repo, "status", "--porcelain")).toBe("");
    await h.settle();
    let it = h.store.getItem(hello.id)!;
    expect(it.stage).toBe("awaiting_deploy");
    expect(it.testEvidence).toMatch(/✓ .*hello/);
    expect(it.diffSummary).toMatch(/add hello/);
    expect(existsSync(join(h.repo, "hello.txt"))).toBe(false);
    const ready = h.sink.sent.find((m) => m.kind === "ready")!;
    expect(ready.text).toContain("Ready to deploy");
    expect(ready.buttons?.flat().map((b) => b.text)).toContain("🚀 Approve deploy");
    // Nothing deploys on its own.
    await h.settle(2);
    expect(h.store.getItem(hello.id)!.stage).toBe("awaiting_deploy");
    await h.svc.decide(hello.id, { action: "approve_deploy", actor: "owner" });
    for (let i = 0; i < 50 && h.store.getItem(hello.id)!.stage === "deploying"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      await h.svc.tick();
    }
    it = h.store.getItem(hello.id)!;
    expect(it.stage).toBe("deployed");
    expect(readFileSync(join(it.worktreePath!, "deployed.txt"), "utf8")).toBe("deployed\n");
    expect(it.deployOutput).toMatch(/exit 0/);
    expect(h.sink.sent.at(-1)?.kind).toBe("final");
    const stages = h.store.events({ itemId: hello.id }).map((e) => e.to);
    expect(stages).toEqual([
      "suggested",
      "building",
      "build_started",
      "awaiting_deploy",
      "deploying",
      "deploy_command_started",
      "deployed",
    ]);
  });

  it("build failure → notify with retry/continue; reject and snooze; modify needs text", async () => {
    const { run } = await runToReport();
    const [, impossible, later] = h.store.listItems({ runId: run.id });
    await h.svc.decide(impossible.id, { action: "approve" });
    await h.settle();
    const failed = h.store.getItem(impossible.id)!;
    expect(failed.stage).toBe("build_failed");
    expect(failed.lastError).toMatch(/exhausted/);
    const note = h.sink.sent.find((m) => m.kind === "build_failed")!;
    expect(note.buttons?.flat().map((b) => b.callback_data.split(":")[1])).toEqual([
      "r",
      "rt",
      "ci",
    ]);
    expect((await h.svc.decide(impossible.id, { action: "retry" })).stage).toBe("building");
    await expect(h.svc.decide(later.id, { action: "modify" })).rejects.toThrow(/instruction/);
    expect((await h.svc.decide(later.id, { action: "snooze", snoozeHours: 1 })).stage).toBe(
      "snoozed",
    );
    h.clock.t += 2 * 3600_000;
    await h.svc.tick();
    expect(h.store.getItem(later.id)!.stage).toBe("suggested");
    expect((await h.svc.decide(later.id, { action: "reject" })).stage).toBe("rejected");
    await expect(h.svc.decide(later.id, { action: "approve" })).rejects.toThrow(PipelineError);
  });

  it("modify approves with the owner's instruction in the dev goal", async () => {
    const { run } = await runToReport();
    const [hello] = h.store.listItems({ runId: run.id });
    await h.svc.decide(hello.id, { action: "modify", instruction: "Say hello in Thai too" });
    const dev = h.exec.started.find((p) => p.prompt.includes("Implement approved work item"))!;
    expect(dev.prompt).toContain("Say hello in Thai too");
    expect(dev.workdir).toBe(h.store.getItem(hello.id)!.worktreePath);
  });

  it("approve all low-risk honours the build slot limit", async () => {
    const { run } = await runToReport();
    const t = h.store.getTask(run.taskId)!;
    h.svc.updateTask(t.id, { limits: { maxConcurrentBuilds: 1 } });
    const approved = await h.svc.approveLowRisk(run.id);
    expect(approved.map((i) => i.item.id)).toEqual(["add-hello", "impossible"]);
    expect(approved.map((i) => i.stage)).toEqual(["building", "approved"]);
    await h.settle(8);
    expect(h.store.getItem(approved[1].id)!.stage).toBe("build_failed");
  });

  it("recovers after a restart: in-flight builds, schedules, missed slots", async () => {
    const { run, task } = await runToReport();
    const [hello] = h.store.listItems({ runId: run.id });
    // Approve, then "crash" before the goal runner ever ticks.
    await h.svc.decide(hello.id, { action: "approve" });
    h.restart();
    h.svc.recover();
    await h.settle();
    expect(h.store.getItem(hello.id)!.stage).toBe("awaiting_deploy");

    // Missed slot inside the catch-up window fires once; an old one is skipped.
    const t = h.store.getTask(task.id)!;
    t.nextRunAt = h.clock.t - 60_000;
    h.store.saveTask(t);
    h.restart();
    h.svc.recover();
    await h.svc.tick();
    const runs = h.store.listRuns({ taskId: task.id });
    expect(runs[0].trigger).toBe("schedule");
    expect(h.store.getTask(task.id)!.nextRunAt!).toBeGreaterThan(h.clock.t);
    await h.settle();
    const t2 = h.store.getTask(task.id)!;
    t2.nextRunAt = h.clock.t - 7 * 3600_000;
    h.store.saveTask(t2);
    h.restart();
    h.svc.recover();
    await h.svc.tick();
    expect(h.store.listRuns({ taskId: task.id })).toHaveLength(runs.length);
    expect(h.store.events({ taskId: task.id }).some((e) => e.to === "schedule_skipped")).toBe(true);
  });

  it("fails the run (and says why) when the report never validates", async () => {
    h.agent.fn = (p) => {
      if (p.prompt.includes("WORK SUGGESTION REPORT"))
        writeFileSync(join(p.workdir!, "report.json"), '{"summary":"x"}');
      return { code: 0 };
    };
    const task = h.svc.createTask({
      name: "Broken",
      cron: "0 17 * * *",
      timezone: "UTC",
      repos: [{ label: "demo", path: h.repo }],
      limits: { suggestionMaxIterations: 1 },
    });
    const run = h.svc.runNow(task.id);
    await h.settle();
    const r = h.store.getRun(run.id)!;
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/exhausted/);
    expect(h.sink.sent.at(-1)?.kind).toBe("run_failed");
    // A run for a task with a missing repo fails fast.
    const t2 = h.svc.createTask({ name: "Gone", cron: "0 1 * * *", repos: ["/nonexistent/x"] });
    expect(h.svc.runNow(t2.id).error).toMatch(/not found/);
  });

  it("flags a moved branch ref as a read-only violation", async () => {
    h.agent.fn = (p) => {
      if (p.prompt.includes("WORK SUGGESTION REPORT")) {
        writeFileSync(join(h.repo, "sneaky.txt"), "x");
        git(h.repo, "add", ".");
        git(h.repo, "commit", "-qm", "sneaky");
      }
      return demoAgent(p);
    };
    const { run } = await runToReport();
    expect(run.readOnlyViolations[0]).toMatch(/^demo: /);
    expect(h.sink.sent[0].text).toMatch(/Read-only violation/);
  });

  it("handles Telegram callbacks and force-reply instructions (owner only)", async () => {
    const { run } = await runToReport();
    const [hello, , later] = h.store.listItems({ runId: run.id });
    expect(parseCallback(`st:a:${hello.id}`)).toEqual({ action: "approve", id: hello.id });
    expect(parseCallback("autopilot:approve:x")).toBeNull();
    const stranger = await handleScheduledTaskCallback(h.svc, {
      data: `st:a:${hello.id}`,
      senderId: "999",
      ownerId: "42",
      actor: "x",
    });
    expect(stranger?.reply).toMatch(/Only the owner/);
    expect(h.store.getItem(hello.id)!.stage).toBe("suggested");
    const ok = await handleScheduledTaskCallback(h.svc, {
      data: `st:a:${hello.id}`,
      senderId: "42",
      ownerId: "42",
      actor: "@owner",
    });
    expect(ok?.reply).toMatch(/building/);
    expect(h.store.events({ itemId: hello.id }).some((e) => e.actor === "@owner")).toBe(true);
    // The item's Telegram message was edited to the new state.
    expect(h.sink.edits.at(-1)?.text).toMatch(/Building/);
    const modify = await handleScheduledTaskCallback(h.svc, {
      data: `st:m:${later.id}`,
      senderId: "42",
      ownerId: "42",
      actor: "@owner",
    });
    expect(modify?.forceReplyPrompt).toContain(`#sched-m:${later.id}`);
    const reply = await handleScheduledTaskReply(h.svc, {
      replyToText: modify!.forceReplyPrompt!.replace(/<[^>]+>/g, ""),
      text: "Only touch docs/",
      senderId: "42",
      ownerId: "42",
      actor: "@owner",
    });
    expect(reply).toMatch(/with your instruction/);
    expect(h.store.getItem(later.id)!.instructions).toEqual(["Only touch docs/"]);
    expect(
      await handleScheduledTaskReply(h.svc, {
        replyToText: "unrelated",
        text: "hi",
        senderId: "42",
        ownerId: "42",
        actor: "x",
      }),
    ).toBeNull();
  });
});

describe("telegram grammy glue", () => {
  afterEach(() => {
    setScheduledTaskServiceForTests(null);
    setGoalRunnerForTests(null);
  });

  it("routes st: callbacks and #sched replies through bot.api", async () => {
    const h = harness();
    setScheduledTaskServiceForTests(h.svc);
    const task = h.svc.createTask({
      name: "Glue",
      cron: "0 17 * * *",
      repos: [{ label: "demo", path: h.repo }],
    });
    h.svc.runNow(task.id);
    await h.settle();
    const [item] = h.store.listItems({ taskId: task.id });
    const sent: Array<{ chatId: unknown; text: string; other?: Record<string, unknown> }> = [];
    const api = {
      async sendMessage(chatId: number | string, text: string, other?: Record<string, unknown>) {
        sent.push({ chatId, text, other });
        return {};
      },
    };
    const from = { id: 42, username: "owner" };
    expect(await routeScheduledTaskCallback(api, { data: "other:x", from }, "42")).toBe(false);
    expect(
      await routeScheduledTaskCallback(
        api,
        { data: `st:m:${item.id}`, from, message: { chat: { id: 7 } } },
        "42",
      ),
    ).toBe(true);
    expect(sent[0].other?.reply_markup).toMatchObject({ force_reply: true });
    const prompt = sent[0].text.replace(/<[^>]+>/g, "");
    expect(
      await routeScheduledTaskReply(
        api,
        { text: "keep it tiny", from, chat: { id: 7 }, reply_to_message: { text: prompt } },
        "42",
      ),
    ).toBe(true);
    expect(h.store.getItem(item.id)!.stage).toBe("building");
    expect(h.store.getItem(item.id)!.instructions).toEqual(["keep it tiny"]);
    expect(sent.at(-1)?.text).toMatch(/with your instruction/);
    // Not a reply to our prompt → normal routing continues.
    expect(await routeScheduledTaskReply(api, { text: "hi", from, chat: { id: 7 } }, "42")).toBe(
      false,
    );
  });
});
