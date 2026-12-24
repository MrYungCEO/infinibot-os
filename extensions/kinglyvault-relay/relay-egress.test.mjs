// node --test extensions/kinglyvault-relay/relay-egress.test.mjs
// Egress fix (2026-11-24): KinglyVault's free Supabase project was restricted for
// egress. The link must long-poll with longPoll + a long wait, send capabilities
// only when they change, coalesce streaming events, and never spin on a server
// that answers empty pulls instantly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';
import { pairedState, silentLog, startRelayStub, waitFor, writeState } from './relay-link.test.helpers.mjs';

process.env.INFINIBOT_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kvr-egress-'));
process.env.KV_RELAY_SKIP_CLAUDE_MCP = '1';
const m = await import('./relay-client.mjs');

const caps = { 'agents.list': { agents: [{ id: 'main', name: 'Main' }], defaultId: 'main' }, 'coder.backends.list': { backends: [{ id: 'claude-code', displayName: 'Claude' }] } };
const gateway = () => {
  const gw = { resets: 0, stops: 0, uiUrl: null, listeners: [] };
  gw.request = (method) => Promise.resolve(caps[method] ?? {});
  gw.reset = () => gw.resets++;
  gw.stop = () => gw.stops++;
  gw.on = (fn) => (gw.listeners.push(fn), () => {});
  return gw;
};

let relay;
let link;
let running;
beforeEach(async () => {
  relay = await startRelayStub();
  writeState(pairedState(relay.url));
});
afterEach(async () => {
  link?.stop();
  await running;
  link = null;
  await relay.close();
  process.env.KV_RELAY_NO_FAST_EMPTY_BACKOFF = '1';
});

test('pulls ask for a 50 s long-poll and flag longPoll', async () => {
  // A KV that holds each pull ~150 ms (like a wake arriving quickly).
  relay.handlers['device.pull'] = async () => (await new Promise((r) => setTimeout(r, 150)), { body: { requests: [] } });
  link = new m.RelayLink({ gateway: gateway(), log: silentLog(), capsFirstWaitMs: 5 });
  running = link.run();
  await waitFor(() => relay.pulls().length >= 2, { label: 'pulls' });
  for (const p of relay.pulls()) {
    assert.equal(p.body.waitMs, 50_000);
    assert.equal(p.body.longPoll, 1);
    assert.match(p.body.version, /^kv-relay 0\.3\./);
  }
});

test('capabilities ride on a pull only when they change', async () => {
  link = new m.RelayLink({ gateway: gateway(), log: silentLog(), pullWaitMs: 0, capsFirstWaitMs: 50, capsRefreshMs: 20 });
  running = link.run();
  await waitFor(() => relay.pulls().filter((p) => p.body.capabilities).length >= 1, { label: 'first caps' });
  await waitFor(() => relay.pulls().length >= 30, { label: '30 pulls' });
  const withCaps = relay.pulls().filter((p) => p.body.capabilities);
  assert.equal(withCaps.length, 1, `caps sent ${withCaps.length}× for unchanged capabilities`);
  // A real change (new coder backend) is sent once on the next pull.
  caps['coder.backends.list'] = { backends: [{ id: 'claude-code', displayName: 'Claude' }, { id: 'codex', displayName: 'Codex' }] };
  await waitFor(() => relay.pulls().filter((p) => p.body.capabilities).length >= 2, { label: 'changed caps', timeoutMs: 3000 });
  const last = relay.pulls().filter((p) => p.body.capabilities).at(-1);
  assert.deepEqual(last.body.capabilities.coderBackends.map((b) => b.id), ['claude-code', 'codex']);
});

test('an empty pull that did not wait backs off instead of spinning', async () => {
  process.env.KV_RELAY_NO_FAST_EMPTY_BACKOFF = '0';
  link = new m.RelayLink({ gateway: gateway(), log: silentLog(), capsFirstWaitMs: 5 }); // default 50 s wait, stub answers at once
  running = link.run();
  await new Promise((r) => setTimeout(r, 3_500));
  const n = relay.pulls().length;
  // 0 s, +1 s, +2 s → at most 3-4 pulls in 3.5 s (the pre-fix loop would make hundreds).
  assert.ok(n >= 2 && n <= 4, `${n} pulls in 3.5 s`);
});

test('streaming events are coalesced into one POST per burst, in order, latest partial wins', async () => {
  const posts = [];
  const c = m.createEventCoalescer(async (events, partial) => (posts.push({ events, partial }), 200), { windowMs: 30, perPost: 50 });
  const statuses = [];
  for (let i = 0; i < 120; i++) statuses.push(c.emit([{ type: 'delta', text: String(i) }], `partial ${i}`));
  assert.deepEqual(await Promise.all(statuses), Array(120).fill(200));
  // 120 deltas → 3 POSTs (50 + 50 + 20), not 120; only the last carries the partial.
  assert.equal(posts.length, 3);
  assert.deepEqual(posts.map((p) => p.events.length), [50, 50, 20]);
  assert.deepEqual(posts.flatMap((p) => p.events.map((e) => e.text)), Array.from({ length: 120 }, (_, i) => String(i)));
  assert.deepEqual(posts.map((p) => p.partial), [undefined, undefined, 'partial 119']);
  // A later burst is a new POST, sent after the first finished.
  await c.emit([{ type: 'tool' }]);
  assert.equal(posts.length, 4);
});

test('flush() sends a pending burst at once (before device.result)', async () => {
  const posts = [];
  const c = m.createEventCoalescer(async (events) => (posts.push(events), 200), { windowMs: 60_000 });
  void c.emit([{ type: 'progress', text: 'a' }]);
  c.flush();
  await c.drained();
  assert.equal(posts.length, 1);
});
