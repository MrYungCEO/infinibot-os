/**
 * Agent control modal — what to show when the occupant changes or LEAVES
 * while the modal is open. Pure, unit-tested.
 *
 * The office only seats pinned agents + running runs, so a run that ends
 * disappears from the office list. The modal must not blank or crash: it
 * keeps the last snapshot (name, task, session — so chat history stays) and
 * switches to a "Run finished" banner with the verdict.
 */
import type { OfficeAgentData, OfficeStatus } from "../agent-binding";

export type Presence = "live" | "finished" | "gone";

export interface ModalSubjectState {
  /** Last known occupant data (never null once opened). */
  snapshot: OfficeAgentData;
  presence: Presence;
  /** Run outcome / verdict text once known. */
  verdict?: string;
  /** ms epoch the occupant was last seen in the office. */
  lastSeenAt: number;
}

const DONE = new Set(["completed", "complete", "done", "succeeded", "success", "failed", "error", "cancelled", "canceled", "stopped", "killed", "ended"]);

/** Did this run report a terminal status itself (before it leaves the office)? */
export function runEnded(a: Pick<OfficeAgentData, "run"> | undefined): boolean {
  const s = String(a?.run?.status ?? "").toLowerCase();
  return DONE.has(s);
}

export function initialState(a: OfficeAgentData, now: number): ModalSubjectState {
  return { snapshot: a, presence: runEnded(a) ? "finished" : "live", lastSeenAt: now };
}

/**
 * Fold the latest office occupant list into the modal's subject state.
 * `current` is the occupant with the open id (undefined once it left).
 */
export function nextState(prev: ModalSubjectState, current: OfficeAgentData | undefined, now: number, endedRunId?: string | null): ModalSubjectState {
  // The gateway already reported this run ended (subagents.detail endedAt) — a stale
  // live model that still shows it working must not flip the modal back to "live".
  if (current && endedRunId && current.run?.runId === endedRunId) {
    return { ...prev, snapshot: current, presence: "finished", lastSeenAt: now };
  }
  if (current) {
    if (runEnded(current)) return { ...prev, snapshot: current, presence: "finished", lastSeenAt: now, verdict: prev.verdict ?? verdictFromStatus(current.run?.status) };
    return { snapshot: current, presence: "live", lastSeenAt: now, verdict: undefined };
  }
  if (prev.presence !== "live") return prev;
  // A run that left the office has finished; a configured agent that left was unpinned / removed.
  const wasRun = !!prev.snapshot.run;
  return { ...prev, presence: wasRun ? "finished" : "gone", snapshot: { ...prev.snapshot, status: (wasRun ? "idle" : prev.snapshot.status) as OfficeStatus } };
}

export function verdictFromStatus(status: unknown): string | undefined {
  const s = String(status ?? "").toLowerCase();
  if (!s) return undefined;
  if (s === "failed" || s === "error") return "Failed";
  if (s === "cancelled" || s === "canceled" || s === "stopped" || s === "killed") return "Stopped";
  if (DONE.has(s)) return "Completed";
  return undefined;
}

/** Human verdict from subagents.detail (outcome + verification verdict when present). */
export function verdictFromDetail(detail: unknown): string | undefined {
  const d = detail as { run?: { outcome?: { status?: string; error?: string }; endedAt?: number; verdict?: string; verification?: { verdict?: string } } } | null;
  const run = d?.run;
  if (!run) return undefined;
  const v = run.verification?.verdict ?? run.verdict;
  const base = verdictFromStatus(run.outcome?.status) ?? (run.endedAt ? "Finished" : undefined);
  if (v && base) return `${base} · ${String(v).toUpperCase()}`;
  if (v) return String(v).toUpperCase();
  if (base && run.outcome?.error) return `${base} — ${run.outcome.error.slice(0, 160)}`;
  return base;
}

/** "3m 12s" style elapsed from a start time. */
export function elapsed(startedAt: number | undefined, now: number): string {
  if (!startedAt || startedAt > now) return "—";
  const s = Math.floor((now - startedAt) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Fold a gateway-confirmed run end (subagents.detail) into the state. */
export function markRunEnded(prev: ModalSubjectState, verdict: string | undefined): ModalSubjectState {
  if (prev.presence === "finished" && (prev.verdict || !verdict)) return prev;
  return { ...prev, presence: "finished", verdict: prev.verdict ?? verdict };
}
