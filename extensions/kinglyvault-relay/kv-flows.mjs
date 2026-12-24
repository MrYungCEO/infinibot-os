// KinglyVault ↔ InfiniBot flows (node-based workflows) over the relay.
//
// KV stores the definition + run metadata + files; THIS InfiniBot executes.
// - Only flows linked to KinglyVault (kvFlowId) are visible to KV.
// - Webhook signing secrets never leave this machine in plaintext: they are
//   encrypted to a one-time browser key (RSA-OAEP-256) before the relay sees them.
// - KV-proxied webhooks are verified HERE (HMAC + ±300 s + nonce) by the gateway.
// - Every finished run of a KV-linked flow (any trigger) is reported to KV and
//   its output files are uploaded to the member's private KV storage.
import { constants as cryptoConstants, createPublicKey, publicEncrypt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'timeout']);
const REPORT_EVERY_MS = 10_000;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const CHUNK = 256 * 1024;

export const FLOW_ACTIONS = {
  'flows.list': ['workflows.read', 'workflows.run'],
  'flows.get': ['workflows.read', 'workflows.run'],
  'flows.runs': ['workflows.read', 'workflows.run'],
  'flows.run.get': ['workflows.read', 'workflows.run'],
  'flows.save': ['workflows.run'],
  'flows.delete': ['workflows.run'],
  'flows.run': ['workflows.run'],
  'flows.trigger.set': ['workflows.run'],
  'flows.hook.secret': ['workflows.run'],
  'flows.hook.deliver': ['workflows.run'],
  'flows.event': ['workflows.run'],
};
export const FLOW_SCOPES = ['workflows.read', 'workflows.run'];
export const FLOW_SCOPE_TEXT = {
  'workflows.read': 'See your KinglyVault workflows and their runs on this InfiniBot',
  'workflows.run': 'Save and run KinglyVault workflows on this InfiniBot (risky steps still ask you first)',
};

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

async function getKvFlow(gw, id, kvFlowId) {
  const out = await gw.request('flows.get', { id: str(id, 120) });
  const flow = out?.flow;
  if (!flow) throw new Error('That workflow is not on this InfiniBot.');
  const linked = flow.kvFlowId;
  if (!linked) throw new Error('This workflow is not linked to KinglyVault.');
  if (kvFlowId && linked !== kvFlowId) throw new Error('This workflow belongs to a different KinglyVault workflow.');
  return { flow, kvFlowId: linked };
}

/** Encrypt a secret bundle to the browser's one-time RSA-OAEP-256 public key (JWK). */
export function sealForBrowser(pubKeyJwk, payload) {
  if (!pubKeyJwk || typeof pubKeyJwk !== 'object' || pubKeyJwk.kty !== 'RSA' || typeof pubKeyJwk.n !== 'string' || typeof pubKeyJwk.e !== 'string') {
    throw new Error('A one-time browser key is needed to show the secret.');
  }
  const key = createPublicKey({ key: { kty: 'RSA', n: pubKeyJwk.n, e: pubKeyJwk.e }, format: 'jwk' });
  if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('Browser key is too small.');
  const ct = publicEncrypt({ key, oaepHash: 'sha256', padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(JSON.stringify(payload)));
  return ct.toString('base64');
}

export async function runFlowAction(action, params, { gw, emit, reporter }) {
  switch (action) {
    case 'flows.list': {
      const out = await gw.request('flows.list', { kvOnly: true });
      return { flows: out?.flows ?? [] };
    }
    case 'flows.get': {
      const { flow } = await getKvFlow(gw, params.id, params.kvFlowId);
      return { flow };
    }
    case 'flows.save': {
      const kvFlowId = str(params.kvFlowId, 64);
      if (!/^[0-9a-f-]{36}$/i.test(kvFlowId)) throw new Error('kvFlowId is required.');
      if (params.id) await getKvFlow(gw, params.id, kvFlowId);
      const kvHooks = {};
      for (const [nodeId, h] of Object.entries(params.hooks && typeof params.hooks === 'object' ? params.hooks : {})) {
        if (h && typeof h.hookUrl === 'string' && /^https:\/\//.test(h.hookUrl)) kvHooks[String(nodeId).slice(0, 64)] = h.hookUrl.slice(0, 300);
      }
      return gw.request('flows.save', {
        id: params.id ? str(params.id, 120) : undefined,
        name: str(params.name, 120),
        description: str(params.description, 2000) || undefined,
        graph: params.graph,
        kvFlowId,
        kvHooks,
      });
    }
    case 'flows.delete': {
      const { flow } = await getKvFlow(gw, params.id, params.kvFlowId);
      await gw.request('flows.delete', { id: flow.id });
      return { ok: true };
    }
    case 'flows.run': {
      const { flow } = await getKvFlow(gw, params.id, params.kvFlowId);
      const inputFiles = Array.isArray(params.inputFiles) ? params.inputFiles.slice(0, 10).map((f) => ({ kvFileId: str(f.kvFileId, 64), name: str(f.name, 120), mime: str(f.mime, 80), size: Number(f.size) || 0, url: str(f.url, 2000) })) : [];
      const started = await gw.request('flows.run', { id: flow.id, payload: params.payload && typeof params.payload === 'object' ? params.payload : {}, inputFiles, kvRunId: str(params.kvRunId, 64) || undefined });
      let run = started.run;
      const seen = new Map();
      const deadline = Date.now() + 10 * 60_000;
      while (!TERMINAL.has(run.status) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 700));
        run = (await gw.request('flows.run.get', { runId: run.id })).run;
        const events = [];
        for (const n of run.detail?.nodes ?? []) {
          const key = `${n.status}:${n.itemsOut}`;
          if (seen.get(n.nodeId) === key) continue;
          seen.set(n.nodeId, key);
          events.push({ type: 'flow.node', text: JSON.stringify({ nodeId: n.nodeId, status: n.status, itemsIn: n.itemsIn, itemsOut: n.itemsOut, error: n.error ?? null }) });
        }
        if (events.length) await emit(events);
      }
      if (reporter) run = (await reporter.syncRun(run)) ?? run;
      return { run };
    }
    case 'flows.runs': {
      const out = await gw.request('flows.runs', { id: params.id ? str(params.id, 120) : undefined, limit: Math.min(50, Number(params.limit) || 20), kvOnly: true });
      return { runs: out?.runs ?? [] };
    }
    case 'flows.run.get': {
      const out = await gw.request('flows.run.get', { runId: str(params.runId, 80) });
      return { run: out.run };
    }
    case 'flows.trigger.set': {
      const { flow } = await getKvFlow(gw, params.id, params.kvFlowId);
      return gw.request('flows.trigger.set', { id: flow.id, nodeId: str(params.nodeId, 64), enabled: params.enabled === true });
    }
    case 'flows.hook.secret': {
      const { flow } = await getKvFlow(gw, params.id, params.kvFlowId);
      const res = await gw.request('flows.hook.secret', { id: flow.id, nodeId: str(params.nodeId, 64), rotate: params.rotate === true });
      // Plaintext never goes back through the relay.
      return { ciphertextB64: sealForBrowser(params.pubKeyJwk, { secret: res.secret, token: res.token ?? null }), alg: 'RSA-OAEP-256', hookUrl: res.hookUrl, rotated: params.rotate === true };
    }
    case 'flows.hook.deliver': {
      const { flow } = await getKvFlow(gw, params.flowId, params.kvFlowId);
      const node = (flow.graph?.nodes ?? []).find((n) => n.id === params.nodeId && n.type === 'trigger.webhook');
      const triggerId = node?.config?.triggerId;
      if (!triggerId) return { accepted: false, status: 404, reason: 'not_found' };
      const headers = {};
      for (const [k, v] of Object.entries(params.headers && typeof params.headers === 'object' ? params.headers : {})) headers[String(k).toLowerCase().slice(0, 64)] = String(v).slice(0, 1024);
      return gw.request('flows.hook.deliver', { triggerId, method: str(params.method, 8) || 'POST', headers, bodyB64: str(params.bodyB64, 400_000), query: params.query && typeof params.query === 'object' ? params.query : {}, ip: str(params.ip, 64) || undefined });
    }
    case 'flows.event':
      return gw.request('flows.event', { event: str(params.event, 64), payload: params.payload && typeof params.payload === 'object' ? params.payload : {} });
    default:
      throw new Error(`Unsupported action ${action}`);
  }
}

/**
 * Reports finished runs of KV-linked flows to KV and uploads their output
 * files. Single-flight per run; remembers what it already reported.
 */
export class FlowRunReporter {
  constructor({ gw, post, stateFile, log = console, enabled = () => true }) {
    this.enabled = enabled;
    this.gw = gw;
    this.post = post; // (op, body) => relay response { status, data }
    this.stateFile = stateFile;
    this.log = log;
    this.inflight = new Map();
    this.timer = null;
    this.mem = this.load();
  }

  load() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return { runs: {} };
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const runs = Object.entries(this.mem.runs).slice(-500);
      this.mem.runs = Object.fromEntries(runs);
      fs.writeFileSync(this.stateFile, JSON.stringify(this.mem), { mode: 0o600 });
    } catch {
      /* best effort */
    }
  }

  start() {
    if (this.timer) return;
    const tick = () => void this.tick().catch((e) => this.log.warn?.(`[kv-relay] flow report: ${e?.message ?? e}`));
    this.timer = setInterval(tick, REPORT_EVERY_MS);
    this.timer.unref?.();
    tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (!this.enabled()) return;
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const out = await this.gw.request('flows.runs', { kvOnly: true, limit: 50, since }).catch(() => null);
    for (const run of out?.runs ?? []) {
      const rec = this.mem.runs[run.id];
      if (rec?.final) continue;
      if (rec && rec.status === run.status && !TERMINAL.has(run.status)) continue;
      await this.syncRun(run);
    }
  }

  syncRun(run) {
    if (this.inflight.has(run.id)) return this.inflight.get(run.id);
    const p = this.doSync(run).finally(() => this.inflight.delete(run.id));
    this.inflight.set(run.id, p);
    return p;
  }

  async doSync(run) {
    const full = await this.gw.request('flows.run.get', { runId: run.id }).then((r) => r.run, () => run);
    const kvFlowId = full.kvFlowId;
    if (!kvFlowId) return run;
    const rec = this.mem.runs[run.id] ?? { uploaded: {} };
    const kvRunHint = rec.kvRunId ?? full.kvRunId ?? undefined;
    const report = async (extra = {}) => {
      const r = await this.post('device.flow.run.report', {
        kvFlowId,
        kvRunId: rec.kvRunId ?? kvRunHint,
        ibRunId: run.id,
        status: full.status,
        trigger: full.trigger,
        startedAt: full.startedAt,
        finishedAt: full.finishedAt ?? null,
        error: full.error ?? null,
        detail: full.detail ?? null,
        ...extra,
      });
      if (r.status !== 200) throw new Error(r.data?.message || r.data?.error || `report failed (HTTP ${r.status})`);
      rec.kvRunId = r.data.kvRunId;
      return r.data;
    };
    await report();
    if (full.status === 'completed') {
      for (const o of full.detail?.outputs ?? []) {
        if (rec.uploaded[o.name]) continue;
        if (o.size > MAX_UPLOAD_BYTES) continue;
        const chunks = [];
        let offset = 0;
        for (;;) {
          const c = await this.gw.request('flows.output.read', { runId: run.id, name: o.name, offset, length: CHUNK });
          const buf = Buffer.from(c.dataB64, 'base64');
          chunks.push(buf);
          offset += buf.length;
          if (c.done || buf.length === 0) break;
        }
        const data = Buffer.concat(chunks);
        const up = await this.post('device.flow.upload', { kvRunId: rec.kvRunId, nodeId: o.nodeId, name: o.name, mime: o.mime, size: data.length, sha256: o.sha256 });
        if (up.status !== 200 || !up.data?.uploadUrl) throw new Error(up.data?.message || up.data?.error || 'upload refused');
        const put = await fetch(up.data.uploadUrl, { method: 'PUT', headers: { 'content-type': o.mime, 'x-upsert': 'false' }, body: data });
        if (!put.ok) throw new Error(`upload failed (HTTP ${put.status})`);
        const commit = await this.post('device.flow.file.commit', { kvRunId: rec.kvRunId, nodeId: o.nodeId, path: up.data.path, sha256: o.sha256, size: data.length, mime: o.mime, name: o.name });
        if (commit.status !== 200) throw new Error(commit.data?.message || commit.data?.error || 'commit refused');
        rec.uploaded[o.name] = commit.data.kvFileId;
        o.kvFileId = commit.data.kvFileId;
        o.kvPath = up.data.path;
      }
      if (Object.keys(rec.uploaded).length) await report({ detail: full.detail });
    }
    rec.status = full.status;
    rec.final = TERMINAL.has(full.status);
    this.mem.runs[run.id] = rec;
    this.save();
    for (const o of full.detail?.outputs ?? []) if (rec.uploaded[o.name]) o.kvFileId = rec.uploaded[o.name];
    return { ...full, kvRunId: rec.kvRunId, outputs: (full.outputs ?? []).map((o) => ({ ...o, id: rec.uploaded[o.name] ?? o.id })) };
  }
}
