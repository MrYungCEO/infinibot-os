/**
 * Context compaction during a live chat run (a long conversation that hit the
 * model's window and is being compacted before the retry). Chat surfaces show
 * it as a quiet "Compacting context…" status instead of an error.
 *
 * Returns the run id when compaction starts, null when it ends, and undefined
 * when the event is not a compaction event for `activeRunId`.
 */
export function parseCompactionStatus(
  payload: unknown,
  activeRunId: string | null | undefined,
): string | null | undefined {
  if (!payload || typeof payload !== "object" || !activeRunId) return undefined;
  const p = payload as { stream?: unknown; runId?: unknown; data?: { phase?: unknown } };
  if (p.stream !== "compaction" || p.runId !== activeRunId) return undefined;
  if (p.data?.phase === "start") return activeRunId;
  if (p.data?.phase === "end") return null;
  return undefined;
}
