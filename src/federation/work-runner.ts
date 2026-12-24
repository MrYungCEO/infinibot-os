/**
 * Federation work runner (device side), 2026-12-06.
 *
 * Executes a RunPayload from the master's scheduler inside a per-task git
 * worktree, auto-checkpointing (commit + push to its own branch) on a timer and
 * on exit. Job records persist so that after a crash/restart the device flushes
 * whatever the interrupted job left behind (commit + push, never force) and
 * reports it as interrupted — the master then resumes from that branch.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJsonAtomic } from "./capability-registry.js";
import { checkpoint, prepareTaskWorktree, worktreeStatus, type GitRunner } from "./fed-git.js";
import type { JobStatus, RunPayload, WorkRun } from "./work-scheduler.js";

export interface RunnerJob extends JobStatus {
  title: string;
  worktree?: string;
  baseSha: string;
  transport: "push" | "bundle";
  startedAt: number;
  endedAt?: number;
  pid?: number;
  log: string[];
}

export function coderCommand(run: Extract<WorkRun, { kind: "coder" }>): {
  cmd: string;
  args: string[];
} {
  switch (run.backend) {
    case "claude":
      return {
        cmd: "claude",
        args: [
          "-p",
          run.prompt,
          "--permission-mode",
          run.autoApprove ? "bypassPermissions" : "acceptEdits",
          ...(run.model ? ["--model", run.model] : []),
        ],
      };
    case "codex":
      return {
        cmd: "codex",
        args: [
          "exec",
          ...(run.autoApprove ? ["--dangerously-bypass-approvals-and-sandbox"] : ["--full-auto"]),
          ...(run.model ? ["-m", run.model] : []),
          run.prompt,
        ],
      };
    case "opencode":
      return { cmd: "opencode", args: ["run", run.prompt] };
    case "gemini":
      return { cmd: "gemini", args: ["-p", run.prompt, "--yolo"] };
  }
}

/** Env passed to task processes: no gateway tokens/passwords leak into repo work. */
export function taskEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (/^(INFINIBOT|MOLTBOT|OPENCLAW)_.*(TOKEN|PASSWORD|SECRET|KEY)/i.test(k)) continue;
    if (/^INFINIBOT_(STATE_DIR|CONFIG_PATH|GATEWAY_)/.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

export interface WorkRunnerOptions {
  stateDir: string;
  deviceName: string;
  git?: GitRunner;
  now?: () => number;
  /** For tests: override process spawning. */
  spawnFn?: typeof spawn;
}

export class WorkRunner {
  private jobs = new Map<string, RunnerJob>();
  private procs = new Map<string, ChildProcess>();
  private timers = new Map<string, NodeJS.Timeout>();
  private locks = new Map<string, Promise<unknown>>();
  private readonly file: string;
  private readonly now: () => number;
  readonly ready: Promise<void>;

  constructor(private readonly opts: WorkRunnerOptions) {
    this.file = path.join(opts.stateDir, "federation", "work", "jobs.json");
    this.now = opts.now ?? Date.now;
    for (const j of readJson<{ jobs?: RunnerJob[] }>(this.file, {}).jobs ?? [])
      this.jobs.set(j.taskId, j);
    this.ready = this.recoverInterrupted();
  }

  private key(taskId: string): string {
    return taskId;
  }

  /** Jobs that were running when this process died: flush + mark interrupted. */
  private async recoverInterrupted(): Promise<void> {
    for (const j of this.jobs.values()) {
      if (j.state !== "running" && j.state !== "preparing") continue;
      j.error = "interrupted (device restarted)";
      if (j.worktree && fs.existsSync(j.worktree)) {
        await this.doCheckpoint(j, "recovered work after interruption").catch((err) => {
          j.error += `; flush failed: ${String(err)}`;
        });
        await this.refreshSynced(j);
      }
      j.state = "failed";
      j.endedAt = this.now();
      this.save();
    }
  }

  status(taskIds?: string[]): JobStatus[] {
    const out: JobStatus[] = [];
    for (const j of this.jobs.values()) {
      if (taskIds && taskIds.length && !taskIds.includes(j.taskId)) continue;
      out.push({
        taskId: j.taskId,
        attempt: j.attempt,
        state: j.state,
        branch: j.branch,
        lastCheckpointSha: j.lastCheckpointSha,
        checkpoints: j.checkpoints,
        exitCode: j.exitCode,
        error: j.error,
        synced: j.synced,
      });
    }
    return out;
  }

  detail(taskId: string): RunnerJob | undefined {
    return this.jobs.get(taskId);
  }

  async run(p: RunPayload): Promise<{ ok: boolean; error?: string; branch?: string }> {
    await this.ready;
    const existing = this.jobs.get(this.key(p.taskId));
    if (
      existing &&
      existing.attempt === p.attempt &&
      (existing.state === "running" || existing.state === "preparing")
    ) {
      return { ok: true, branch: existing.branch }; // idempotent re-dispatch
    }
    if (existing && (existing.state === "running" || existing.state === "preparing")) {
      await this.cancel(p.taskId, existing.attempt);
    }
    const job: RunnerJob = {
      taskId: p.taskId,
      attempt: p.attempt,
      title: p.title,
      state: "preparing",
      checkpoints: 0,
      baseSha: p.baseSha,
      transport: p.repo.remoteUrl ? "push" : "bundle",
      startedAt: this.now(),
      log: [],
    };
    this.jobs.set(this.key(p.taskId), job);
    this.save();
    // Prepare synchronously so dispatch errors (bad base, non-descendant resume) surface to the master.
    try {
      const repoKey = createHash("sha1")
        .update(p.repo.remoteUrl ?? `bundle:${p.baseSha}`)
        .digest("hex")
        .slice(0, 12);
      const prepared = await prepareTaskWorktree({
        git: this.opts.git,
        repoDir: path.join(this.opts.stateDir, "federation", "repos", repoKey),
        worktreeRoot: path.join(this.opts.stateDir, "federation", "worktrees", repoKey),
        source: { remoteUrl: p.repo.remoteUrl, bundleB64: p.repo.bundleB64 },
        baseSha: p.baseSha,
        taskId: p.taskId,
        deviceId: this.opts.deviceName,
        resumeFromBranch: p.resumeFromBranch,
      });
      job.worktree = prepared.worktree;
      job.branch = prepared.branch;
      job.log.push(
        `worktree ${prepared.worktree} on ${prepared.branch} from ${prepared.startSha.slice(0, 10)}${prepared.resumedFrom ? ` (resumed from ${prepared.resumedFrom})` : ""}${prepared.reused ? " [reused]" : ""}`,
      );
      if (prepared.startSha !== p.baseSha && prepared.resumedFrom)
        job.lastCheckpointSha = prepared.startSha;
    } catch (err) {
      job.state = "failed";
      job.error = err instanceof Error ? err.message : String(err);
      job.endedAt = this.now();
      this.save();
      return { ok: false, error: job.error };
    }

    const { cmd, args } =
      p.run.kind === "coder" ? coderCommand(p.run) : { cmd: p.run.cmd, args: p.run.args ?? [] };
    const spawnFn = this.opts.spawnFn ?? spawn;
    let child: ChildProcess;
    try {
      child = spawnFn(cmd, args, {
        cwd: job.worktree,
        env: taskEnv(process.env, {
          FED_TASK_ID: p.taskId,
          FED_ATTEMPT: String(p.attempt),
          FED_WORKTREE: job.worktree!,
          FED_BRANCH: job.branch!,
        }),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      job.state = "failed";
      job.error = `spawn ${cmd} failed: ${String(err)}`;
      this.save();
      return { ok: false, error: job.error };
    }
    job.pid = child.pid;
    job.state = "running";
    this.procs.set(p.taskId, child);
    const tail = (b: Buffer) => {
      for (const line of b.toString("utf8").split(/\r?\n/).filter(Boolean)) {
        job.log.push(line.slice(0, 400));
        if (job.log.length > 60) job.log.splice(0, job.log.length - 60);
      }
    };
    child.stdout?.on("data", tail);
    child.stderr?.on("data", tail);
    child.on("error", (err) => {
      job.error = `process error: ${err.message}`;
    });
    child.on("exit", (code, signal) => {
      this.procs.delete(p.taskId);
      clearInterval(this.timers.get(p.taskId));
      this.timers.delete(p.taskId);
      void this.finish(job, code, signal);
    });
    const every = Math.max(2, p.checkpointEverySec) * 1000;
    this.timers.set(
      p.taskId,
      setInterval(() => {
        void this.doCheckpoint(job, "auto checkpoint").catch((err) => {
          job.error = `checkpoint: ${String(err)}`;
        });
      }, every),
    );
    this.save();
    return { ok: true, branch: job.branch };
  }

  private async finish(
    job: RunnerJob,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    if (job.state === "cancelled") {
      await this.doCheckpoint(job, "checkpoint on cancel").catch(() => undefined);
      await this.refreshSynced(job);
      this.save();
      return;
    }
    try {
      await this.doCheckpoint(
        job,
        code === 0 ? "final checkpoint" : `checkpoint after exit ${code ?? signal}`,
      );
    } catch (err) {
      job.error = `final checkpoint: ${String(err)}`;
    }
    await this.refreshSynced(job);
    job.exitCode = code;
    job.state = "exited";
    if (code !== 0 && !job.error) job.error = signal ? `killed by ${signal}` : `exit ${code}`;
    job.endedAt = this.now();
    this.save();
  }

  private async refreshSynced(job: RunnerJob): Promise<void> {
    if (!job.worktree || !fs.existsSync(job.worktree)) return;
    try {
      const st = await worktreeStatus(job.worktree, { git: this.opts.git, baseSha: job.baseSha });
      job.synced = st.dirtyFiles.length === 0 && st.unpushed === 0;
    } catch {
      job.synced = false;
    }
  }

  /** Serialised per job so the timer and exit never race on the index. */
  private doCheckpoint(job: RunnerJob, message: string): Promise<void> {
    const prev = this.locks.get(job.taskId) ?? Promise.resolve();
    const next = prev.then(async () => {
      if (!job.worktree) return;
      const res = await checkpoint({
        git: this.opts.git,
        worktree: job.worktree,
        message: `${job.title}: ${message}`,
        taskId: job.taskId,
        deviceId: this.opts.deviceName,
        transport: job.transport,
        baseSha: job.baseSha,
      });
      if (res.blockedSecrets.length)
        job.log.push(`blocked secret files (not synced): ${res.blockedSecrets.join(", ")}`);
      if (res.transport === "rejected")
        job.error = `push rejected (no force used): ${res.error ?? ""}`;
      if (res.pushed || res.transport === "bundle") {
        if (res.sha !== job.lastCheckpointSha) {
          job.lastCheckpointSha = res.sha;
          job.checkpoints += 1;
        }
      }
      this.save();
    });
    this.locks.set(
      job.taskId,
      next.catch(() => undefined),
    );
    return next;
  }

  async cancel(taskId: string, attempt?: number): Promise<boolean> {
    const job = this.jobs.get(taskId);
    if (!job || (attempt != null && job.attempt !== attempt)) return false;
    if (job.state !== "running" && job.state !== "preparing") return false;
    job.state = "cancelled";
    job.endedAt = this.now();
    const child = this.procs.get(taskId);
    if (child && !child.killed) child.kill("SIGTERM");
    this.save();
    return true;
  }

  stopAll(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }

  private save(): void {
    writeJsonAtomic(this.file, { schema: 1, jobs: [...this.jobs.values()] });
  }
}
