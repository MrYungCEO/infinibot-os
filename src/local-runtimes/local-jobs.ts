import crypto from "node:crypto";
import path from "node:path";
import { AGENT_LANE_SUBAGENT } from "../agents/lanes.js";
import { resolveStateDir } from "../config/paths.js";
import { callGateway } from "../gateway/call.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import {
  JobCheckpointStore,
  runCheckpointedJob,
  type JobCheckpoint,
  type JobStepState,
} from "./job-checkpoint.js";
import { emitRunStatus } from "./run-gate.js";

/**
 * Long multi-step jobs on a local model, checkpointed to disk. Each step is
 * its own agent run in a fresh session (small context: goal + capped results
 * of earlier steps + this step), so a 40-minute job never grows one huge
 * transcript. After a crash / gateway restart / timeout the job resumes at
 * the first unfinished step; finished steps are never repeated.
 */

const log = createSubsystemLogger("local-jobs");

export type LocalJobStepInput = { title: string; prompt: string };

let store: JobCheckpointStore | null = null;
const running = new Map<string, Promise<JobCheckpoint>>();

export function localJobStore(): JobCheckpointStore {
  store ??= new JobCheckpointStore(path.join(resolveStateDir(), "local-runtimes", "jobs"));
  return store;
}

function stepPrompt(job: JobCheckpoint, step: JobStepState, prior: JobStepState[]): string {
  const idx = job.steps.indexOf(step) + 1;
  const earlier = prior
    .slice(-6)
    .map((p) => `### ${p.title}\n${(p.result ?? "").slice(0, 1200)}`)
    .join("\n\n");
  const meta = (job.meta ?? {}) as { prompts?: Record<string, string> };
  return [
    `# Job: ${job.goal}`,
    `Step ${idx}/${job.steps.length}: ${step.title}`,
    earlier ? `\n## Results of earlier steps (capped)\n${earlier}` : "",
    `\n## Do this step now\n${meta.prompts?.[step.id] ?? step.title}`,
    "\nDo only this step. End with a short summary of what you produced.",
  ].join("\n");
}

function lastAssistantText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m?.role !== "assistant") continue;
    if (typeof m.content === "string" && m.content.trim()) return m.content;
    if (Array.isArray(m.content)) {
      const t = m.content
        .filter((b: { type?: string }) => b?.type === "text")
        .map((b: { text?: string }) => b.text ?? "")
        .join("");
      if (t.trim()) return t;
    }
  }
  return "";
}

async function runStep(
  job: JobCheckpoint,
  step: JobStepState,
  prior: JobStepState[],
): Promise<string> {
  const idx = job.steps.indexOf(step);
  const sessionKey = `agent:${job.agentId}:ljob-${job.jobId}-s${idx + 1}-a${step.attempts}`;
  if (job.model) {
    await callGateway({
      method: "sessions.patch",
      params: { key: sessionKey, model: job.model },
      timeoutMs: 15_000,
    });
  }
  const runId = crypto.randomUUID();
  emitRunStatus(`ljob-${job.jobId}`, job.sessionKey, {
    phase: "loading",
    message: `job ${job.jobId} · working step ${idx + 1}/${job.steps.length}: ${step.title}`,
  });
  await callGateway({
    method: "agent",
    params: {
      message: stepPrompt(job, step, prior),
      sessionKey,
      idempotencyKey: runId,
      deliver: false,
      lane: AGENT_LANE_SUBAGENT,
      label: `job ${job.jobId} step ${idx + 1}`,
    },
    timeoutMs: 15_000,
  });
  for (;;) {
    const w = (await callGateway({
      method: "agent.wait",
      params: { runId, timeoutMs: 60_000 },
      timeoutMs: 75_000,
    }).catch(() => ({ status: "timeout" }))) as { status?: string; error?: string };
    if (w.status === "timeout") continue;
    if (w.status === "error") throw new Error(w.error ?? "step failed");
    break;
  }
  const hist = (await callGateway({
    method: "chat.history",
    params: { sessionKey, limit: 10 },
    timeoutMs: 15_000,
  })) as { messages?: unknown[] };
  const text = lastAssistantText(hist.messages ?? []);
  if (!text.trim()) throw new Error("step produced no reply");
  return text;
}

function drive(job: JobCheckpoint): Promise<JobCheckpoint> {
  const existing = running.get(job.jobId);
  if (existing) return existing;
  const p = runCheckpointedJob({
    store: localJobStore(),
    job,
    runStep: (step, prior, j) => runStep(j, step, prior),
    onStep: ({ index, total, step, phase }) =>
      log.info(`job ${job.jobId} step ${index + 1}/${total} ${phase}: ${step.title}`),
  }).finally(() => running.delete(job.jobId));
  running.set(job.jobId, p);
  return p;
}

export function startLocalJob(params: {
  goal: string;
  steps: LocalJobStepInput[];
  agentId?: string;
  model?: string;
  sessionKey?: string;
  jobId?: string;
}): JobCheckpoint {
  const jobId =
    params.jobId ?? `lj-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const steps: JobStepState[] = params.steps.map((s, i) => ({
    id: `s${i + 1}`,
    title: s.title,
    status: "pending",
    attempts: 0,
  }));
  const job: JobCheckpoint = {
    version: 1,
    jobId,
    goal: params.goal,
    agentId: params.agentId ?? "main",
    sessionKey: params.sessionKey ?? `agent:${params.agentId ?? "main"}:ljob-${jobId}`,
    model: params.model,
    status: "running",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    resumes: [],
    steps,
    meta: { prompts: Object.fromEntries(params.steps.map((s, i) => [`s${i + 1}`, s.prompt])) },
  };
  localJobStore().save(job);
  void drive(job).catch((err) => log.warn(`job ${jobId} crashed: ${String(err)}`));
  return job;
}

/** Gateway boot: resume every unfinished job from its checkpoint. */
export function resumeLocalJobsAtBoot(delayMs = 8000): void {
  const t = setTimeout(() => {
    for (const job of localJobStore().unfinished()) {
      // An in-process restart (SIGUSR1 config reload) keeps this module: a job
      // still driven here is not resumed a second time.
      if (running.has(job.jobId)) continue;
      job.resumes.push(Date.now());
      const done = job.steps.filter((s) => s.status === "done").length;
      log.info(
        `resuming job ${job.jobId} at step ${done + 1}/${job.steps.length} (${done} done, not repeated)`,
      );
      localJobStore().save(job);
      void drive(job).catch((err) => log.warn(`job ${job.jobId} resume failed: ${String(err)}`));
    }
  }, delayMs);
  (t as { unref?: () => void }).unref?.();
}

export function getLocalJob(jobId: string): JobCheckpoint | null {
  return localJobStore().load(jobId);
}

export function listLocalJobs(): JobCheckpoint[] {
  return localJobStore().list();
}
