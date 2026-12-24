/**
 * mesh-run-store — live state for the inline agent-mesh cards (mobile twin of
 * ui/src/ui/chat/agent-mesh-store.ts). One shared store serves every card:
 * cards track their run ids, one subagents.list call (+ a verification.get
 * per run for the verdict) refreshes them all, and polling only runs while a
 * tracked run is still live, so finished cards cost nothing.
 */
import { useEffect, useSyncExternalStore } from 'react';

import { isLiveTone, isTerminalRun, meshTone, mergeRun, runFromSubagentRow, runFromVerification } from '../../lib/chat/web-chat.generated';

const POLL_MS = 4000;

let sendReq = null;
let runs = new Map();
const tracked = new Map(); // runId → card refcount
const fetchedRecord = new Set();
const fetchedFinal = new Set();
const listeners = new Set();
let snapshot = { runs, now: Date.now() };
let timer = null;
let inflight = false;

function emit() {
  snapshot = { runs, now: Date.now() };
  for (const fn of listeners) fn();
}

function apply(run) {
  if (!run || !tracked.has(run.runId)) return;
  const next = new Map(runs);
  next.set(run.runId, mergeRun(runs.get(run.runId), run));
  runs = next;
}

function anyLive() {
  for (const id of tracked.keys()) {
    const r = runs.get(id);
    if (!r || !isTerminalRun(r)) return true;
  }
  return false;
}

async function fetchRecord(id) {
  const r = runs.get(id);
  if (fetchedRecord.has(id) && (r?.endedAt || r?.status)) fetchedFinal.add(id);
  fetchedRecord.add(id);
  try {
    const res = await sendReq('verification.get', { runId: id });
    const run = res?.record ? runFromVerification(res.record) : null;
    if (run) apply(run);
  } catch {
    /* no verification record (native sub-agent / verification off) */
  }
}

export async function refreshMeshRuns() {
  if (typeof sendReq !== 'function' || inflight || tracked.size === 0) return;
  inflight = true;
  try {
    const res = await sendReq('subagents.list', { includeCompleted: true, compact: true, limit: 100 });
    for (const raw of res?.subagents || []) {
      const run = raw && typeof raw === 'object' ? runFromSubagentRow(raw) : null;
      if (run) apply(run);
    }
    const need = [...tracked.keys()].filter((id) => {
      const r = runs.get(id);
      if (!fetchedRecord.has(id)) return true;
      const ended = Boolean(r?.endedAt || (r?.status && /complete|error|timeout/.test(r.status)));
      if (!ended || fetchedFinal.has(id)) return false;
      const v = r?.verification;
      return !v || v === 'running' || v === 'reviewing' || v === 'continuing';
    });
    await Promise.all(need.slice(0, 12).map(fetchRecord));
  } catch {
    /* gateway busy: the next tick retries */
  } finally {
    inflight = false;
    emit();
    schedule();
  }
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (tracked.size && anyLive()) timer = setTimeout(refreshMeshRuns, POLL_MS);
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getSnapshot() {
  return snapshot;
}

/** Track `runIds` while the calling card is mounted; returns { runs, now }. */
export function useMeshRuns(runIds, request) {
  const key = runIds.join('|');
  useEffect(() => {
    if (typeof request === 'function') sendReq = request;
    if (!runIds.length) return undefined;
    let added = false;
    for (const id of runIds) {
      if (!tracked.has(id)) added = true;
      tracked.set(id, (tracked.get(id) || 0) + 1);
    }
    if (added) refreshMeshRuns();
    return () => {
      for (const id of runIds) {
        const n = (tracked.get(id) || 1) - 1;
        if (n <= 0) tracked.delete(id);
        else tracked.set(id, n);
      }
      if (!tracked.size && timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }, [key, request]); // eslint-disable-line react-hooks/exhaustive-deps
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Test hook. */
export function __resetMeshRunsForTests() {
  runs = new Map();
  tracked.clear();
  fetchedRecord.clear();
  fetchedFinal.clear();
  if (timer) clearTimeout(timer);
  timer = null;
  sendReq = null;
  snapshot = { runs, now: Date.now() };
}

export { isLiveTone, meshTone };
