// node --test extensions/kinglyvault-relay/kv-flows.test.mjs
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.INFINIBOT_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kvr-flows-'));
process.env.KV_RELAY_SKIP_CLAUDE_MCP = '1';
const flows = await import('./kv-flows.mjs');
const relay = await import('./relay-client.mjs');

const KV_FLOW = '11111111-2222-3333-4444-555555555555';
const flowDoc = { id: 'flow-a', name: 'A', kvFlowId: KV_FLOW, graph: { nodes: [{ id: 'w', type: 'trigger.webhook', config: { triggerId: 'wft_abc123' } }] } };

function fakeGw(handlers) {
  const calls = [];
  return {
    calls,
    request: async (method, params) => {
      calls.push({ method, params });
      const h = handlers[method];
      if (!h) throw new Error(`unexpected ${method}`);
      return h(params);
    },
  };
}

test('flows actions are allowlisted with the new workflows scopes', async () => {
  assert.deepEqual(flows.FLOW_SCOPES, ['workflows.read', 'workflows.run']);
  assert.deepEqual(flows.FLOW_ACTIONS['flows.run'], ['workflows.run']);
  assert.ok(flows.FLOW_ACTIONS['flows.list'].includes('workflows.read'));
  assert.ok(relay.RELAY_FEATURES.includes('flows'));
});

test('KV only sees flows linked to KinglyVault, and only the matching one', async () => {
  const gw = fakeGw({ 'flows.get': () => ({ flow: { ...flowDoc, kvFlowId: null } }) });
  await assert.rejects(flows.runFlowAction('flows.get', { id: 'flow-a' }, { gw }), /not linked/);
  const gw2 = fakeGw({ 'flows.get': () => ({ flow: flowDoc }) });
  await assert.rejects(flows.runFlowAction('flows.get', { id: 'flow-a', kvFlowId: '99999999-2222-3333-4444-555555555555' }, { gw: gw2 }), /different/);
  const ok = await flows.runFlowAction('flows.get', { id: 'flow-a', kvFlowId: KV_FLOW }, { gw: gw2 });
  assert.equal(ok.flow.id, 'flow-a');
  const gw3 = fakeGw({ 'flows.list': (p) => (assert.equal(p.kvOnly, true), { flows: [] }) });
  await flows.runFlowAction('flows.list', {}, { gw: gw3 });
});

test('hook secrets are encrypted to the browser key; plaintext never in the relay result', async () => {
  const SECRET = 'plain-signing-secret-xyz';
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const gw = fakeGw({ 'flows.get': () => ({ flow: flowDoc }), 'flows.hook.secret': () => ({ secret: SECRET, hookUrl: 'https://kinglyvault.com/hooks/abc' }) });
  const res = await flows.runFlowAction('flows.hook.secret', { id: 'flow-a', kvFlowId: KV_FLOW, nodeId: 'w', pubKeyJwk: jwk }, { gw });
  assert.ok(!JSON.stringify(res).includes(SECRET));
  const plain = JSON.parse(privateDecrypt({ key: privateKey, oaepHash: 'sha256', padding: constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(res.ciphertextB64, 'base64')).toString());
  assert.equal(plain.secret, SECRET);
  await assert.rejects(flows.runFlowAction('flows.hook.secret', { id: 'flow-a', kvFlowId: KV_FLOW, nodeId: 'w' }, { gw }), /browser key/);
});

test('webhook delivery resolves the trigger from the node and lets the gateway verify', async () => {
  const gw = fakeGw({
    'flows.get': () => ({ flow: flowDoc }),
    'flows.hook.deliver': (p) => {
      assert.equal(p.triggerId, 'wft_abc123');
      assert.equal(p.headers['x-kv-nonce'], 'n');
      return { status: 401, accepted: false, reason: 'bad_signature' };
    },
  });
  const r = await flows.runFlowAction('flows.hook.deliver', { flowId: 'flow-a', kvFlowId: KV_FLOW, nodeId: 'w', headers: { 'X-KV-Nonce': 'n' }, bodyB64: '' }, { gw });
  assert.deepEqual(r, { status: 401, accepted: false, reason: 'bad_signature' });
  const miss = await flows.runFlowAction('flows.hook.deliver', { flowId: 'flow-a', kvFlowId: KV_FLOW, nodeId: 'zzz' }, { gw });
  assert.equal(miss.status, 404);
});

test('reporter reports a finished run and uploads its output file to KV once', async () => {
  const fileBytes = Buffer.from('name,score\nAda,91\n');
  const run = { id: 'wfr_1', flowId: 'flow-a', status: 'completed', trigger: 'schedule', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), kvFlowId: KV_FLOW, kvRunId: null, detail: { nodes: [], outputs: [{ nodeId: 'o', name: 'out.csv', mime: 'text/csv', size: fileBytes.length, sha256: 'abc' }] }, outputs: [{ id: 'wfr_1/out.csv', name: 'out.csv' }] };
  const gw = fakeGw({
    'flows.runs': () => ({ runs: [run] }),
    'flows.run.get': () => ({ run }),
    'flows.output.read': () => ({ dataB64: fileBytes.toString('base64'), size: fileBytes.length, done: true }),
  });
  const posts = [];
  const post = async (op, body) => {
    posts.push({ op, body });
    if (op === 'device.flow.run.report') return { status: 200, data: { kvRunId: 'kvrun-1' } };
    if (op === 'device.flow.upload') return { status: 200, data: { uploadUrl: 'https://x.supabase.co/storage/v1/object/upload/sign/kv-flow-files/u/runs/kvrun-1/out.csv?token=t', path: 'u/runs/kvrun-1/out.csv' } };
    if (op === 'device.flow.file.commit') return { status: 200, data: { kvFileId: 'file-1' } };
    return { status: 500, data: {} };
  };
  const puts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (puts.push({ url, body: Buffer.from(init.body).toString() }), new Response('{}', { status: 200 }));
  try {
    const rep = new flows.FlowRunReporter({ gw, post, stateFile: path.join(process.env.INFINIBOT_STATE_DIR, 'fr.json'), log: { warn() {} } });
    await rep.tick();
    await rep.tick(); // second tick: already final, nothing again
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body, fileBytes.toString());
  assert.deepEqual(posts.map((p) => p.op), ['device.flow.run.report', 'device.flow.upload', 'device.flow.file.commit', 'device.flow.run.report']);
  assert.equal(posts[3].body.kvRunId, 'kvrun-1');
  assert.equal(posts[3].body.detail.outputs[0].kvFileId, 'file-1');
});
