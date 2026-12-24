/**
 * Federation work scheduler (master side), 2026-12-06.
 *
 * Persistent queue of repo tasks → capability-matched, load/disk/memory-aware
 * node choice → per-node concurrency limits → dispatch → poll → retries with
 * backoff → failover that RESUMES from the last pushed checkpoint branch.
 *
 * Transport-agnostic: dispatch/poll/cancel are injected (gateway RPC in prod,
 * fakes in tests). State is one JSON file written atomically on every change.
 */

import { missingRequirements, type CapabilityReport } from "./capability-probe.js";
import { readJson, writeJsonAtomic } from "./capability-registry.js";
import { taskBranchName } from "./fed-git.js";

export type WorkRun =
  | { kind: "command"; cmd: string; args?: string[] }
  | {
      kind: "coder";
      backend: "claude" | "codex" | "opencode" | "gemini";
      prompt: string;
      /** Let the CLI run tools (build/test) without prompts. Older devices ignore it. */
      autoApprove?: boolean;
      model?: string;
    };

export interface WorkSpec {
  title: string;
  repo: { remoteUrl?: string };
  baseSha: string;
  targetBranch: string;
  requires: string[];
  prefer?: string[];
  minFreeDiskGB?: number;
  minFreeMemMB?: number;
  run: WorkRun;
  checkpointEverySec?: number;
  maxAttempts?: number;
  pinNode?: string;
  excludeNodes?: string[];
  /**
   * Last resort: when every attempt on other devices failed, or no device
   * could take the task for `fallbackAfterMs`, run ONE more attempt pinned to
   * this node (the master: "local"). Same task id, so nothing runs twice.
   */
  fallbackNode?: string;
  autoMerge?: boolean;
  /** Bundle mode (no shared remote): master ships base as a bundle. */
  bundleB64?: string;
  /** Where the work came from (coder tool offload): used to fetch the result back. */
  origin?: {
    via: "coder-tool" | "sessions-spawn" | "rpc";
    workdir?: string;
    remoteName?: string;
    requesterSessionKey?: string;
    label?: string;
    placement?: string;
  };
}

export type WorkState = "queued" | "dispatching" | "running" | "done" | "failed" | "cancelled";
export type AttemptOutcome =
  | "done"
  | "failed"
  | "node-lost"
  | "dispatch-failed"
  | "cancelled"
  | "fenced";

export interface WorkAttempt {
  n: number;
  nodeId: string;
  nodeName: string;
  branch: string;
  resumedFrom?: string;
  startedAt: number;
  endedAt?: number;
  outcome?: AttemptOutcome;
  lastCheckpointSha?: string;
  checkpoints: number;
  exitCode?: number | null;
  error?: string;
  pollFailures: number;
}

export interface WorkTask {
  id: string;
  spec: WorkSpec;
  state: WorkState;
  attempts: WorkAttempt[];
  nextAttemptAt: number;
  createdAt: number;
  updatedAt: number;
  queueReason?: string;
  /** Nodes an attempt failed on. Soft: used again only when nothing else qualifies.
   *  Kept apart from spec.excludeNodes, which the user set and is always hard. */
  avoidNodes?: string[];
  lastError?: string;
  /** Set when the task moved to spec.fallbackNode (why + from which node). */
  fallback?: { at: number; why: string; toNode: string };
  finalBranch?: string;
  finalSha?: string;
  /** Result branch fetched into the origin workdir (coder offload). */
  sync?: { ok: boolean; ref?: string; sha?: string; error?: string; at: number };
  merge?: {
    state: "merged" | "conflict" | "error";
    sha?: string;
    conflicts?: { branch: string; files: string[] }[];
    error?: string;
    at: number;
  };
}

export interface SchedNode {
  nodeId: string;
  nodeName: string;
  online: boolean;
  report?: CapabilityReport;
  reportStale?: boolean;
  maxConcurrent?: number;
}

export interface RunPayload {
  taskId: string;
  attempt: number;
  title: string;
  repo: { remoteUrl?: string; bundleB64?: string };
  baseSha: string;
  run: WorkRun;
  resumeFromBranch?: string;
  checkpointEverySec: number;
  masterDeviceId?: string;
}

export interface JobStatus {
  taskId: string;
  attempt: number;
  state: "preparing" | "running" | "exited" | "failed" | "cancelled";
  branch?: string;
  lastCheckpointSha?: string;
  checkpoints: number;
  exitCode?: number | null;
  error?: string;
  /** true when HEAD == last pushed checkpoint and the tree is clean. */
  synced?: boolean;
}

export interface SchedulerDeps {
  now(): number;
  listNodes(): SchedNode[];
  dispatch(nodeId: string, payload: RunPayload): Promise<{ ok: boolean; error?: string }>;
  poll(
    nodeId: string,
    taskIds: string[],
  ): Promise<{ ok: boolean; jobs?: JobStatus[]; error?: string }>;
  cancel?(nodeId: string, taskId: string, attempt: number): Promise<void>;
  merge?(task: WorkTask): Promise<WorkTask["merge"]>;
  onEvent?(event: { type: string; taskId: string; [k: string]: unknown }): void;
  persistFile: string | null;
  /** How long a task with spec.fallbackNode may wait for any device (default 2 min). */
  fallbackAfterMs?: number;
  /** Poll failures in a row before an online-looking node is declared lost. */
  lostAfterPollFailures?: number;
  backoffBaseMs?: number;
  defaultMaxConcurrent?: number;
}

export interface NodeRank {
  nodeId: string;
  nodeName: string;
  eligible: boolean;
  score: number;
  reasons: string[];
}

const ACTIVE: WorkState[] = ["dispatching", "running"];

export function rankNodes(
  spec: WorkSpec,
  nodes: SchedNode[],
  running: Map<string, number>,
  defaultMax = 2,
  avoid: readonly string[] = [],
  needGit = true,
): NodeRank[] {
  const ranks: NodeRank[] = [];
  for (const n of nodes) {
    const reasons: string[] = [];
    const rep = n.report;
    if (!n.online) reasons.push("offline");
    if (!rep) reasons.push("no capability report");
    if (n.reportStale) reasons.push("capability report stale");
    if (spec.pinNode && spec.pinNode !== n.nodeId && spec.pinNode !== n.nodeName)
      reasons.push("not the pinned node");
    if (spec.excludeNodes?.includes(n.nodeId) || spec.excludeNodes?.includes(n.nodeName))
      reasons.push("excluded");
    if (avoid.includes(n.nodeId)) reasons.push("an earlier attempt failed here");
    const req = needGit ? ["system.git", ...spec.requires] : [...spec.requires];
    if (spec.run.kind === "coder") req.push(`coder.${spec.run.backend}`);
    const missing = rep ? missingRequirements(rep.ready, req) : req;
    if (missing.length) reasons.push(`missing ${missing.join(", ")}`);
    const max = n.maxConcurrent ?? defaultMax;
    const cur = running.get(n.nodeId) ?? 0;
    if (cur >= max) reasons.push(`at concurrency limit ${cur}/${max}`);
    if (rep?.disk && spec.minFreeDiskGB != null && rep.disk.freeGB < spec.minFreeDiskGB)
      reasons.push(`disk ${rep.disk.freeGB} GB < ${spec.minFreeDiskGB} GB`);
    if (rep && spec.minFreeMemMB != null && rep.memory.freeMB < spec.minFreeMemMB)
      reasons.push(`free RAM ${rep.memory.freeMB} MB < ${spec.minFreeMemMB} MB`);

    let score = 0;
    if (rep) {
      score = 100 - rep.cpu.loadPct * 0.4 - rep.memory.usedPct * 0.3 - cur * 20;
      if (rep.disk) score += Math.min(rep.disk.freeGB, 200) / 10;
      for (const p of spec.prefer ?? [])
        if (missingRequirements(rep.ready, [p]).length === 0) score += 10;
      if (
        spec.requires.some(
          (r) => r.startsWith("gpu") || r.startsWith("video") || r.startsWith("image"),
        )
      ) {
        score += (rep.gpus[0]?.vramFreeMB ?? 0) / 2048;
      }
    }
    ranks.push({
      nodeId: n.nodeId,
      nodeName: n.nodeName,
      eligible: reasons.length === 0,
      score: Math.round(score * 10) / 10,
      reasons,
    });
  }
  return ranks.sort(
    (a, b) =>
      Number(b.eligible) - Number(a.eligible) ||
      b.score - a.score ||
      a.nodeId.localeCompare(b.nodeId),
  );
}

export class WorkScheduler {
  private tasks = new Map<string, WorkTask>();
  private ticking = false;
  private seq = 0;

  constructor(private readonly deps: SchedulerDeps) {
    if (deps.persistFile) {
      const data = readJson<{ tasks?: WorkTask[] }>(deps.persistFile, {});
      for (const t of data.tasks ?? []) {
        // A master restart cannot know if a dispatch landed: keep RUNNING
        // tasks running (the next poll tells the truth), re-queue dispatching.
        if (t.state === "dispatching") t.state = "queued";
        this.tasks.set(t.id, t);
      }
    }
  }

  list(): WorkTask[] {
    return [...this.tasks.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): WorkTask | undefined {
    return this.tasks.get(id);
  }

  submit(spec: WorkSpec, id?: string): WorkTask {
    const now = this.deps.now();
    const taskId = id ?? `w${now.toString(36)}${(this.seq++).toString(36)}`;
    if (this.tasks.has(taskId)) return this.tasks.get(taskId)!; // idempotent
    if (!/^[0-9a-f]{7,40}$/i.test(spec.baseSha))
      throw new Error("baseSha must be a commit sha (record the base explicitly)");
    if (!spec.repo.remoteUrl && !spec.bundleB64)
      throw new Error("repo.remoteUrl or bundleB64 required");
    const task: WorkTask = {
      id: taskId,
      spec: { maxAttempts: 3, checkpointEverySec: 20, ...spec },
      state: "queued",
      attempts: [],
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(taskId, task);
    this.save();
    this.emit("work.queued", task);
    return task;
  }

  async cancel(id: string): Promise<WorkTask | undefined> {
    const t = this.tasks.get(id);
    if (!t) return undefined;
    const a = this.current(t);
    if (a && ACTIVE.includes(t.state)) {
      await this.deps.cancel?.(a.nodeId, t.id, a.n).catch(() => undefined);
      this.endAttempt(a, "cancelled");
    }
    t.state = "cancelled";
    this.touch(t);
    this.emit("work.cancelled", t);
    return t;
  }

  /** Mutate a task outside the scheduling loop (e.g. record result sync) and persist. */
  update(id: string, fn: (t: WorkTask) => void): WorkTask | undefined {
    const t = this.tasks.get(id);
    if (!t) return undefined;
    fn(t);
    this.touch(t);
    return t;
  }

  /** Re-queue a failed task (operator action). Keeps progress via resume. */
  retry(id: string): WorkTask | undefined {
    const t = this.tasks.get(id);
    if (!t || ACTIVE.includes(t.state)) return t;
    t.state = "queued";
    t.spec.maxAttempts = (t.spec.maxAttempts ?? 3) + 1;
    t.nextAttemptAt = this.deps.now();
    this.touch(t);
    return t;
  }

  runningCounts(): Map<string, number> {
    const m = new Map<string, number>();
    for (const t of this.tasks.values()) {
      const a = this.current(t);
      if (a && ACTIVE.includes(t.state)) m.set(a.nodeId, (m.get(a.nodeId) ?? 0) + 1);
    }
    return m;
  }

  explain(id: string): NodeRank[] {
    const t = this.tasks.get(id);
    if (!t) return [];
    const running = this.runningCounts();
    const cur = this.current(t);
    // Don't count the task's own slot against it.
    if (cur && ACTIVE.includes(t.state))
      running.set(cur.nodeId, (running.get(cur.nodeId) ?? 1) - 1);
    return rankNodes(
      t.spec,
      this.deps.listNodes(),
      running,
      this.deps.defaultMaxConcurrent,
      t.avoidNodes,
    );
  }

  /** One scheduling pass. Safe to call often; re-entrant calls are skipped. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.pollRunning();
      await this.dispatchQueued();
    } finally {
      this.ticking = false;
    }
  }

  private current(t: WorkTask): WorkAttempt | undefined {
    return t.attempts[t.attempts.length - 1];
  }

  private async pollRunning(): Promise<void> {
    const nodes = new Map(this.deps.listNodes().map((n) => [n.nodeId, n]));
    const byNode = new Map<string, WorkTask[]>();
    for (const t of this.tasks.values()) {
      const a = this.current(t);
      if (t.state === "running" && a) byNode.set(a.nodeId, [...(byNode.get(a.nodeId) ?? []), t]);
    }
    const lostAfter = this.deps.lostAfterPollFailures ?? 3;
    for (const [nodeId, tasks] of byNode) {
      const node = nodes.get(nodeId);
      if (!node || !node.online) {
        for (const t of tasks) this.nodeLost(t, node ? "node offline" : "node unknown");
        continue;
      }
      const res = await this.deps
        .poll(
          nodeId,
          tasks.map((t) => t.id),
        )
        .catch((err) => ({ ok: false, error: String(err), jobs: undefined }));
      if (!res.ok || !res.jobs) {
        for (const t of tasks) {
          const a = this.current(t)!;
          a.pollFailures += 1;
          a.error = res.error;
          if (a.pollFailures >= lostAfter)
            this.nodeLost(t, `poll failed ${a.pollFailures}x: ${res.error ?? "?"}`);
          else this.touch(t);
        }
        continue;
      }
      for (const t of tasks) {
        const a = this.current(t)!;
        const job = res.jobs.find((j) => j.taskId === t.id && j.attempt === a.n);
        a.pollFailures = 0;
        if (!job) {
          // Device has no record of this attempt (e.g. it restarted and lost
          // its process). Treat as lost so we resume from the last checkpoint.
          this.nodeLost(t, "device has no record of the job");
          continue;
        }
        this.applyJob(t, a, job);
      }
      // Fencing: a device still running an attempt we already gave up on.
      for (const job of res.jobs) {
        const t = this.tasks.get(job.taskId);
        const a = t && this.current(t);
        if (
          t &&
          a &&
          (job.attempt !== a.n || a.nodeId !== nodeId) &&
          (job.state === "running" || job.state === "preparing")
        ) {
          await this.deps.cancel?.(nodeId, job.taskId, job.attempt).catch(() => undefined);
          this.emit("work.fenced", t, { nodeId, attempt: job.attempt });
        }
      }
    }
  }

  private applyJob(t: WorkTask, a: WorkAttempt, job: JobStatus): void {
    if (job.lastCheckpointSha && job.lastCheckpointSha !== a.lastCheckpointSha) {
      a.lastCheckpointSha = job.lastCheckpointSha;
      a.checkpoints = job.checkpoints;
      this.emit("work.checkpoint", t, {
        sha: job.lastCheckpointSha,
        nodeId: a.nodeId,
        branch: a.branch,
      });
    }
    if (job.branch) a.branch = job.branch;
    if (job.state === "exited" && job.exitCode === 0) {
      if (!job.synced) {
        // Exited cleanly but work isn't fully pushed yet: keep polling.
        this.touch(t);
        return;
      }
      this.endAttempt(a, "done", job.exitCode);
      t.state = "done";
      t.finalBranch = a.branch;
      t.finalSha = a.lastCheckpointSha;
      this.touch(t);
      this.emit("work.done", t, { nodeId: a.nodeId, sha: t.finalSha, branch: a.branch });
      if (t.spec.autoMerge && this.deps.merge) void this.mergeTask(t.id);
      return;
    }
    if (job.state === "exited" || job.state === "failed") {
      this.endAttempt(a, "failed", job.exitCode ?? null, job.error);
      this.requeueOrFail(
        t,
        `attempt ${a.n} on ${a.nodeName} failed (exit ${job.exitCode ?? "?"}${job.error ? `: ${job.error}` : ""})`,
        [a.nodeId],
      );
      return;
    }
    if (job.state === "cancelled") {
      this.endAttempt(a, "cancelled");
      this.requeueOrFail(t, "cancelled on device", []);
      return;
    }
    this.touch(t);
  }

  async mergeTask(id: string): Promise<WorkTask | undefined> {
    const t = this.tasks.get(id);
    if (!t || !this.deps.merge) return t;
    try {
      t.merge = await this.deps.merge(t);
    } catch (err) {
      t.merge = {
        state: "error",
        error: err instanceof Error ? err.message : String(err),
        at: this.deps.now(),
      };
    }
    this.touch(t);
    this.emit(`work.merge.${t.merge?.state ?? "error"}`, t, { merge: t.merge });
    return t;
  }

  private nodeLost(t: WorkTask, why: string): void {
    const a = this.current(t);
    if (!a) return;
    this.endAttempt(a, "node-lost", undefined, why);
    this.emit("work.node-lost", t, {
      nodeId: a.nodeId,
      why,
      lastCheckpointSha: a.lastCheckpointSha,
    });
    this.requeueOrFail(t, `${a.nodeName} lost: ${why}`, []);
  }

  /** Move a task to its fallback node once. Returns false when not possible. */
  private moveToFallback(t: WorkTask, why: string): boolean {
    const to = t.spec.fallbackNode;
    if (!to || t.fallback) return false;
    t.fallback = { at: this.deps.now(), why, toNode: to };
    t.spec = {
      ...t.spec,
      pinNode: to,
      excludeNodes: (t.spec.excludeNodes ?? []).filter((n) => n !== to),
    };
    t.avoidNodes = [];
    t.state = "queued";
    t.nextAttemptAt = this.deps.now();
    this.touch(t);
    this.emit("work.fallback", t, { why, toNode: to });
    return true;
  }

  private requeueOrFail(t: WorkTask, why: string, avoid: string[]): void {
    t.lastError = why;
    const max = t.spec.maxAttempts ?? 3;
    // The fallback attempt is the last word: it never retries.
    if (t.fallback) {
      t.state = "failed";
      this.touch(t);
      this.emit("work.failed", t, { why });
      return;
    }
    if (t.attempts.length >= max && this.moveToFallback(t, `all ${max} attempts failed: ${why}`)) {
      return;
    }
    if (t.attempts.length >= max) {
      t.state = "failed";
      this.touch(t);
      this.emit("work.failed", t, { why });
      return;
    }
    const base = this.deps.backoffBaseMs ?? 2000;
    t.state = "queued";
    t.nextAttemptAt = this.deps.now() + Math.min(60_000, base * 2 ** (t.attempts.length - 1));
    if (avoid.length) t.avoidNodes = [...new Set([...(t.avoidNodes ?? []), ...avoid])];
    this.touch(t);
    this.emit("work.requeued", t, { why, nextAttemptAt: t.nextAttemptAt });
  }

  /** The branch holding the furthest pushed progress so far. */
  private resumeSource(t: WorkTask): string | undefined {
    for (let i = t.attempts.length - 1; i >= 0; i--) {
      const a = t.attempts[i];
      if (a.lastCheckpointSha) return a.branch;
      if (a.resumedFrom) return a.resumedFrom;
    }
    return undefined;
  }

  private async dispatchQueued(): Promise<void> {
    const now = this.deps.now();
    const queued = this.list().filter((t) => t.state === "queued" && t.nextAttemptAt <= now);
    if (!queued.length) return;
    const nodes = this.deps.listNodes();
    const running = this.runningCounts();
    for (const t of queued) {
      let ranks = rankNodes(t.spec, nodes, running, this.deps.defaultMaxConcurrent, t.avoidNodes);
      let pick = ranks.find((r) => r.eligible);
      // Failed-here is only a preference: if nothing else qualifies, allow it
      // again. User exclusions (spec.excludeNodes) are never relaxed.
      if (!pick && t.avoidNodes?.length) {
        ranks = rankNodes(t.spec, nodes, running, this.deps.defaultMaxConcurrent);
        pick = ranks.find((r) => r.eligible);
      }
      if (!pick) {
        const reason = ranks.length
          ? ranks.map((r) => `${r.nodeName}: ${r.reasons.join("; ")}`).join(" | ")
          : "no nodes";
        const waited = now - (t.attempts.at(-1)?.endedAt ?? t.createdAt);
        if (
          t.spec.fallbackNode &&
          !t.fallback &&
          waited >= (this.deps.fallbackAfterMs ?? 120_000) &&
          this.moveToFallback(
            t,
            `no device could take it for ${Math.round(waited / 1000)} s (${reason})`,
          )
        ) {
          continue;
        }
        if (t.queueReason !== reason) {
          t.queueReason = reason;
          this.touch(t);
        }
        continue;
      }
      const n = t.attempts.length + 1;
      const resumeFromBranch = this.resumeSource(t);
      const attempt: WorkAttempt = {
        n,
        nodeId: pick.nodeId,
        nodeName: pick.nodeName,
        branch: taskBranchName(t.id, pick.nodeName || pick.nodeId),
        resumedFrom: resumeFromBranch,
        startedAt: now,
        checkpoints: 0,
        pollFailures: 0,
      };
      t.attempts.push(attempt);
      t.state = "dispatching";
      t.queueReason = undefined;
      this.touch(t);
      running.set(pick.nodeId, (running.get(pick.nodeId) ?? 0) + 1);
      const res = await this.deps
        .dispatch(pick.nodeId, {
          taskId: t.id,
          attempt: n,
          title: t.spec.title,
          repo: { remoteUrl: t.spec.repo.remoteUrl, bundleB64: t.spec.bundleB64 },
          baseSha: t.spec.baseSha,
          run: t.spec.run,
          resumeFromBranch,
          checkpointEverySec: t.spec.checkpointEverySec ?? 20,
        })
        .catch((err) => ({ ok: false, error: String(err) }));
      if (!res.ok) {
        running.set(pick.nodeId, (running.get(pick.nodeId) ?? 1) - 1);
        this.endAttempt(attempt, "dispatch-failed", undefined, res.error);
        this.requeueOrFail(t, `dispatch to ${pick.nodeName} failed: ${res.error ?? "?"}`, [
          pick.nodeId,
        ]);
        continue;
      }
      t.state = "running";
      this.touch(t);
      this.emit("work.dispatched", t, {
        nodeId: pick.nodeId,
        nodeName: pick.nodeName,
        score: pick.score,
        resumeFromBranch,
      });
    }
  }

  private endAttempt(
    a: WorkAttempt,
    outcome: AttemptOutcome,
    exitCode?: number | null,
    error?: string,
  ): void {
    a.outcome = outcome;
    a.endedAt = this.deps.now();
    if (exitCode !== undefined) a.exitCode = exitCode;
    if (error) a.error = error;
  }

  private touch(t: WorkTask): void {
    t.updatedAt = this.deps.now();
    this.save();
  }

  private emit(type: string, t: WorkTask, extra: Record<string, unknown> = {}): void {
    try {
      this.deps.onEvent?.({ type, taskId: t.id, state: t.state, title: t.spec.title, ...extra });
    } catch {
      /* listeners never break scheduling */
    }
  }

  private save(): void {
    if (this.deps.persistFile)
      writeJsonAtomic(this.deps.persistFile, { schema: 1, tasks: this.list() });
  }
}
