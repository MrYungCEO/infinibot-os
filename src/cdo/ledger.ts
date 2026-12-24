/**
 * Completion ledger operations: the store plus the kanban mirror and the
 * "done means proven" rule — a request only closes as done when every
 * acceptance criterion has passing evidence attached.
 */

import { cdoKanban } from "./bridges.js";
import {
  addEvidence,
  createRequest,
  getRequest,
  isRequestStatus,
  unmetCriteria,
  updateRequest,
} from "./store.js";
import type { CdoEvidence, CdoEvidenceKind, CdoRequest, CdoRequestStatus } from "./types.js";

export async function acceptRequest(init: {
  title: string;
  ask?: string;
  clientId?: string;
  priority?: string;
  criteria?: Array<string | { text: string; check?: string }>;
}): Promise<CdoRequest> {
  const req = createRequest(init);
  // The kanban mirror can be slow (a Notion-backed board): never hold the
  // request up for it. It runs in the background; the watchdog retries it.
  void mirrorRequestToKanban(req.id);
  return req;
}

const MIRROR_TIMEOUT_MS = 120_000;
const mirroring = new Set<string>();

/** Create the kanban task for a request that has none yet (idempotent, one at a time). */
export async function mirrorRequestToKanban(id: string): Promise<string | null> {
  const r = getRequest(id);
  if (!r || r.kanbanTaskId || mirroring.has(id)) return r?.kanbanTaskId ?? null;
  mirroring.add(id);
  updateRequest(id, (x) => {
    x.kanbanMirrorAttempts = (x.kanbanMirrorAttempts ?? 0) + 1;
    x.kanbanMirrorAt = Date.now();
  });
  try {
    const taskId = await Promise.race([
      cdoKanban().createTask(r),
      new Promise<null>((_, rej) =>
        setTimeout(
          () => rej(new Error(`timed out after ${MIRROR_TIMEOUT_MS / 1000}s`)),
          MIRROR_TIMEOUT_MS,
        ).unref?.(),
      ),
    ]);
    if (!taskId) {
      updateRequest(id, () => {}, {
        logText: "kanban mirror: board returned no task id (will retry)",
      });
      return null;
    }
    const latest = getRequest(id);
    updateRequest(id, (x) => (x.kanbanTaskId = taskId), { logText: `kanban task ${taskId}` });
    // Status may have moved on while the task was being created.
    if (latest && latest.status !== "accepted") {
      await cdoKanban()
        .setStatus(taskId, latest.status)
        .catch(() => false);
    }
    return taskId;
  } catch (err) {
    updateRequest(id, () => {}, {
      logText: `kanban mirror failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  } finally {
    mirroring.delete(id);
  }
}

export class CdoRuleError extends Error {}

export async function setRequestStatus(
  id: string,
  status: CdoRequestStatus,
  opts: { note?: string; force?: boolean } = {},
): Promise<CdoRequest> {
  if (!isRequestStatus(status)) throw new CdoRuleError(`unknown status ${String(status)}`);
  const current = getRequest(id);
  if (!current) throw new CdoRuleError(`unknown request ${id}`);
  if (status === "done" || status === "monitoring") {
    if (current.criteria.length === 0) {
      throw new CdoRuleError(
        "a request needs at least one acceptance criterion before it can close — add criteria first",
      );
    }
    const unmet = unmetCriteria(current);
    if (unmet.length > 0 && !opts.force) {
      throw new CdoRuleError(
        `not proven yet — ${unmet.length} criteria have no passing evidence: ${unmet
          .map((c) => `${c.id} "${c.text}"`)
          .join("; ")}. Attach evidence (action request.evidence with criteria ids) first.`,
      );
    }
    if (status === "monitoring" && current.monitorIds.length === 0) {
      throw new CdoRuleError(
        "status monitoring needs a monitor linked (action monitor.add with requestId)",
      );
    }
  }
  const now = Date.now();
  const updated = updateRequest(
    id,
    (r) => {
      r.status = status;
      if (status === "done" || status === "failed" || status === "cancelled") r.closedAt = now;
      else r.closedAt = undefined;
    },
    {
      progress: true,
      logText: `status → ${status}${opts.note ? `: ${opts.note}` : ""}${opts.force ? " (forced)" : ""}`,
    },
  );
  if (updated.kanbanTaskId) {
    const k = cdoKanban();
    await k.setStatus(updated.kanbanTaskId, status).catch(() => false);
    if (opts.note)
      await k
        .appendNote(updated.kanbanTaskId, `Status → ${status}: ${opts.note}`)
        .catch(() => false);
  }
  return updated;
}

export async function recordEvidence(
  id: string,
  ev: { kind: CdoEvidenceKind; summary: string; ref?: string; criteria?: string[]; ok?: boolean },
): Promise<{ request: CdoRequest; evidence: CdoEvidence }> {
  const current = getRequest(id);
  if (!current) throw new CdoRuleError(`unknown request ${id}`);
  const known = new Set(current.criteria.map((c) => c.id));
  const bad = (ev.criteria ?? []).filter((c) => !known.has(c));
  if (bad.length) throw new CdoRuleError(`unknown criteria ids: ${bad.join(", ")}`);
  const out = addEvidence(id, { ...ev, ok: ev.ok !== false });
  if (out.request.kanbanTaskId) {
    await cdoKanban()
      .appendNote(
        out.request.kanbanTaskId,
        `Evidence (${ev.kind}, ${ev.ok === false ? "FAIL" : "ok"}): ${ev.summary}${ev.ref ? ` — ${ev.ref}` : ""}`,
      )
      .catch(() => false);
  }
  return out;
}

export function requestSummaryLine(r: CdoRequest): string {
  const met = r.criteria.filter((c) => c.met && c.evidenceIds.length > 0).length;
  return `${r.title} — ${r.status} (${met}/${r.criteria.length} criteria proven)`;
}
