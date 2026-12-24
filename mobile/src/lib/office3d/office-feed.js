/**
 * OfficeFeed — live data for the native office, outside React: the mesh's
 * snapshot RPCs + push events (MeshStore), the same MeshWorldModel the web
 * office reads, agents.list, the pinned contacts and the office events. It
 * feeds the scene through OfficeLive; nothing here re-renders a component.
 *
 * Reads only. Runs between start() and stop().
 */
import { MESH_EVENTS, MESH_SNAPSHOT_RPCS, MeshStore, buildMeshState } from '../mesh/mesh-data';

const SNAPSHOT_MS = 10_000;
const ROSTER_MS = 60_000;
const FLUSH_MS = 250;

export function withTimeout(promise, ms, what) {
  if (!ms) return promise;
  let t;
  return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t));
}

export class OfficeFeed {
  /**
   * office: the office3d bundle, world: MeshWorldModel class,
   * gateway: () => ({ status, sendReq, subscribeEvent }).
   */
  constructor({ office, World, gateway, onError, onLoaded }) {
    this.gateway = gateway;
    this.onError = onError || (() => {});
    this.onLoaded = onLoaded || (() => {});
    this.events = office.OFFICE_EVENTS;
    this.store = new MeshStore();
    this.model = new World();
    this.live = new office.OfficeLive((m, p, ms) => this.request(m, p, ms));
    this.live.setModel(this.model);
    this.timers = [];
    this.offs = [];
    this.flushTimer = null;
    this.running = false;
  }

  request(method, params, ms) {
    const gw = this.gateway();
    if (gw?.status !== 'connected') return Promise.reject(new Error('Not connected'));
    return withTimeout(gw.sendReq(method, params || {}), ms || 15_000, method);
  }

  start() {
    if (this.running) return;
    this.running = true;
    const gw = this.gateway();
    const sub = (ev, fn) => { const off = gw.subscribeEvent?.(ev, fn); if (off) this.offs.push(off); };
    for (const ev of MESH_EVENTS) sub(ev, (p) => { if (this.store.applyEvent(ev, p)) this.flushSoon(); });
    for (const ev of this.events) sub(ev, (p) => this.live.onFrame({ event: ev, payload: p }));
    sub('agentContacts.changed', () => this.loadPinned());
    this.timers = [setInterval(() => this.snapshot(), SNAPSHOT_MS), setInterval(() => this.loadRoster(), ROSTER_MS)];
    this.live.start();
    void this.snapshot();
    void this.loadRoster();
    void this.loadPinned();
  }

  stop() {
    this.running = false;
    this.live.stop();
    this.timers.forEach(clearInterval);
    this.timers = [];
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    for (const off of this.offs) { try { off(); } catch { /* socket already gone */ } }
    this.offs = [];
  }

  async snapshot() {
    const got = await Promise.allSettled(MESH_SNAPSHOT_RPCS.map(([m, p]) => this.request(m, p)));
    if (!this.running) return;
    if (got.every((r) => r.status === 'rejected')) return this.onError(got[0].reason);
    this.store.applySnapshot(buildMeshState(...got.map((r) => r.value || {})));
    this.flush();
    this.onLoaded();
  }

  async loadRoster() {
    try {
      const r = await this.request('agents.list', {});
      if (this.running) this.live.setRoster(r);
    } catch (e) { if (this.running) this.onError(e); }
  }

  async loadPinned() {
    try {
      const r = await this.request('agentContacts.list', {});
      if (this.running) this.live.setPinned((r?.contacts || []).map((c) => c.agentId).filter(Boolean));
    } catch { /* an older gateway has no pinned contacts: running agents still show */ }
  }

  flushSoon() {
    if (!this.flushTimer) this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(); }, FLUSH_MS);
  }

  /** Store → world model → office. */
  flush() {
    const events = this.store.drainWorldEvents();
    if (events.length) this.model.apply(events);
    const tools = new Map();
    for (const b of this.store.toolBeats) tools.set(b.sessionKey, { kind: b.kind, label: b.label, at: b.at });
    this.model.loadSnapshot({ agents: this.store.listAgents(), nodes: this.store.listNodes(), plugins: [], tools });
    this.live.rebind();
  }
}
