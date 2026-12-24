import fs from "node:fs";
import path from "node:path";

/**
 * Disk checkpoints for multi-step local jobs. Each finished step is written
 * atomically (tmp + rename) before the next starts, so a crash, gateway
 * restart or timeout resumes at the first unfinished step and never repeats
 * finished work.
 */
export type JobStepState = {
  id: string;
  title: string;
  status: "pending" | "running" | "done" | "failed";
  /** Capped step output carried into later steps. */
  result?: string;
  startedAt?: number;
  finishedAt?: number;
  attempts: number;
  error?: string;
};

export type JobCheckpoint = {
  version: 1;
  jobId: string;
  goal: string;
  agentId: string;
  sessionKey: string;
  model?: string;
  status: "running" | "done" | "failed" | "paused";
  createdAt: number;
  updatedAt: number;
  /** Gateway boots that resumed this job (proof of resume). */
  resumes: number[];
  steps: JobStepState[];
  meta?: Record<string, unknown>;
};

export class JobCheckpointStore {
  constructor(private readonly dir: string) {}

  private file(jobId: string): string {
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(jobId)) throw new Error(`invalid job id ${jobId}`);
    return path.join(this.dir, `${jobId}.json`);
  }

  save(cp: JobCheckpoint): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const f = this.file(cp.jobId);
    const tmp = `${f}.${process.pid}.tmp`;
    cp.updatedAt = Date.now();
    fs.writeFileSync(tmp, JSON.stringify(cp, null, 2));
    fs.renameSync(tmp, f);
  }

  load(jobId: string): JobCheckpoint | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(jobId), "utf8")) as JobCheckpoint;
    } catch {
      return null;
    }
  }

  list(): JobCheckpoint[] {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => this.load(f.slice(0, -5)))
        .filter((x): x is JobCheckpoint => Boolean(x));
    } catch {
      return [];
    }
  }

  /** Jobs to resume after a restart: running/paused with unfinished steps. */
  unfinished(): JobCheckpoint[] {
    return this.list().filter(
      (j) =>
        (j.status === "running" || j.status === "paused") &&
        j.steps.some((s) => s.status !== "done"),
    );
  }

  /** A step that was "running" when the process died is retried (it never committed). */
  static nextStep(cp: JobCheckpoint): JobStepState | null {
    return cp.steps.find((s) => s.status !== "done") ?? null;
  }
}

/** Run the job's remaining steps, checkpointing after each. */
export async function runCheckpointedJob(params: {
  store: JobCheckpointStore;
  job: JobCheckpoint;
  runStep: (step: JobStepState, prior: JobStepState[], job: JobCheckpoint) => Promise<string>;
  maxAttempts?: number;
  onStep?: (info: {
    index: number;
    total: number;
    step: JobStepState;
    phase: "start" | "done" | "failed";
  }) => void;
  signal?: AbortSignal;
}): Promise<JobCheckpoint> {
  const { store, job } = params;
  const total = job.steps.length;
  job.status = "running";
  store.save(job);
  for (;;) {
    if (params.signal?.aborted) {
      job.status = "paused";
      store.save(job);
      return job;
    }
    const step = JobCheckpointStore.nextStep(job);
    if (!step) break;
    const index = job.steps.indexOf(step);
    step.status = "running";
    step.startedAt = Date.now();
    step.attempts += 1;
    store.save(job);
    params.onStep?.({ index, total, step, phase: "start" });
    try {
      const prior = job.steps.slice(0, index).filter((s) => s.status === "done");
      const out = await params.runStep(step, prior, job);
      step.result = out.length > 4000 ? `${out.slice(0, 4000)}\n…[truncated]` : out;
      step.status = "done";
      step.finishedAt = Date.now();
      step.error = undefined;
      store.save(job);
      params.onStep?.({ index, total, step, phase: "done" });
    } catch (err) {
      step.error = String(err instanceof Error ? err.message : err);
      if (params.signal?.aborted) {
        step.status = "pending";
        job.status = "paused";
        store.save(job);
        return job;
      }
      if (step.attempts >= (params.maxAttempts ?? 2)) {
        step.status = "failed";
        job.status = "failed";
        store.save(job);
        params.onStep?.({ index, total, step, phase: "failed" });
        return job;
      }
      step.status = "pending";
      store.save(job);
    }
  }
  job.status = "done";
  store.save(job);
  return job;
}
