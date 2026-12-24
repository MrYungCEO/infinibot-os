/**
 * Offline decision queue: a decision taken while the phone has no gateway
 * connection (push action button, tap during a reconnect) is kept in
 * AsyncStorage and sent on the next connect. The gateway decides whether it
 * still counts — a decision that arrives after the request expired is
 * rejected server-side with a clear message, never applied.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { enqueueDecision, isRetryable, pruneQueue, resolveOutcome } from './approvals-model';

const KEY = 'infinibot.approvals.queue.v1';
let chain = Promise.resolve();

/** Serialise read-modify-write so a double tap can't lose an entry. */
function locked(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

async function read() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

async function write(q) {
  try { await AsyncStorage.setItem(KEY, JSON.stringify(q)); } catch { /* best effort */ }
}

export function queueDecision(d) {
  return locked(async () => {
    const q = enqueueDecision(await read(), d);
    await write(q);
    return q;
  });
}

export function readQueue() {
  return locked(read);
}

/**
 * Send every queued decision. Returns [{id, action, outcome}] for the ones
 * the gateway answered (applied, lost, expired…); transport failures stay
 * queued for the next connect.
 */
export function flushQueue(resolve) {
  return locked(async () => {
    const q = pruneQueue(await read());
    const keep = [];
    const results = [];
    for (const d of q) {
      let outcome;
      try {
        outcome = resolveOutcome(await resolve(d), d.action);
      } catch (e) {
        outcome = { kind: 'error', text: e?.message || String(e) };
      }
      if (isRetryable(outcome)) keep.push({ ...d, tries: (d.tries || 0) + 1 });
      else results.push({ id: d.id, action: d.action, outcome });
    }
    await write(keep);
    return results;
  });
}
