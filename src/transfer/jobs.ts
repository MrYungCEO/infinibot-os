/** In-process registry of export/import/transfer jobs (progress for the UI + CLI). */

import crypto from "node:crypto";

import type { ProgressEvent } from "./types.js";

export type TransferJob = {
  id: string;
  kind: "export" | "import" | "send" | "receive" | "backup";
  status: "running" | "done" | "failed";
  phase: string;
  done: number;
  total: number;
  bytes: number;
  totalBytes: number;
  startedAt: number;
  finishedAt?: number;
  label?: string;
  result?: unknown;
  error?: string;
  /** Send: how the other PC was reached ("relay", "tailscale", …) + plain words. */
  via?: string;
  viaLabel?: string;
};

const jobs = new Map<string, TransferJob>();
const MAX_JOBS = 40;

export function createJob(kind: TransferJob["kind"], label?: string): TransferJob {
  const job: TransferJob = {
    id: `${kind}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
    kind,
    status: "running",
    phase: "starting",
    done: 0,
    total: 0,
    bytes: 0,
    totalBytes: 0,
    startedAt: Date.now(),
    label,
  };
  jobs.set(job.id, job);
  if (jobs.size > MAX_JOBS) {
    const oldest = [...jobs.values()]
      .filter((j) => j.status !== "running")
      .sort((a, b) => a.startedAt - b.startedAt)[0];
    if (oldest) jobs.delete(oldest.id);
  }
  return job;
}

export function progressInto(job: TransferJob): (e: ProgressEvent) => void {
  return (e) => {
    job.phase = e.phase;
    job.done = e.done;
    job.total = e.total;
    if (e.bytes !== undefined) job.bytes = e.bytes;
    if (e.totalBytes !== undefined) job.totalBytes = e.totalBytes;
  };
}

export async function runJob<T>(job: TransferJob, fn: () => Promise<T>): Promise<T> {
  try {
    const res = await fn();
    job.status = "done";
    job.phase = "done";
    job.result = res;
    return res;
  } catch (err) {
    job.status = "failed";
    job.error = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    job.finishedAt = Date.now();
  }
}

export function getJob(id: string): TransferJob | undefined {
  return jobs.get(id);
}

export function listJobs(): TransferJob[] {
  return [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt);
}
