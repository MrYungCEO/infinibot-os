/**
 * Live sessions on the phone: pure model (no React). The gateway's live sync
 * pushes the list and the output; this keeps the phone's copy. Same wire
 * contract as ui/src/ui/controllers/live-sessions.ts:
 *   terminal.live.list / watch / raw / leave, terminal.live.changed / output
 */

export const STATE_LABEL = {
  working: 'Working', waiting: 'Waiting for you', stalled: 'Stalled', reviewing: 'Reviewing',
  verified: 'Verified', unverified: 'Not verified', finished: 'Finished', failed: 'Failed',
  stopped: 'Stopped', open: 'Open',
};
export const CLI_NAME = {
  'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', gemini: 'Gemini CLI', grok: 'Grok Build',
};

/** Colour role in the live palette (useUIKit().colors). */
export function stateTone(state) {
  if (state === 'waiting' || state === 'unverified' || state === 'stalled') return 'warning';
  if (state === 'failed') return 'error';
  if (state === 'reviewing') return 'info';
  if (state === 'finished' || state === 'stopped') return 'textSecondary';
  return 'success';
}

export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function formatAgo(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

export function formatModel(model) {
  if (!model) return '';
  const id = String(model).split('/').pop().replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
}

/** Changed items carry the number they had; new ones go to the end. */
export function mergeOutput(prev, d, max = 160) {
  const base = d.reset ? undefined : prev;
  let items = base?.items || [];
  if (d.items?.length) {
    const changed = new Map(d.items.map((i) => [i.n, i]));
    items = items.map((i) => {
      const next = changed.get(i.n);
      if (next) changed.delete(i.n);
      return next || i;
    });
    const last = items.length ? items[items.length - 1].n : 0;
    items = [...items, ...[...changed.values()].filter((i) => i.n > last)].slice(-max);
  }
  return { cursor: d.cursor, items, screen: d.screen ?? base?.screen, model: d.model ?? base?.model };
}

/** Runs that need the owner first, then oldest first so nothing jumps around. */
export function sortSessions(list) {
  const need = (e) => (e.state === 'waiting' ? 0 : 1);
  return [...list].sort((a, b) => {
    if (a.finished && b.finished) return (b.endedAt || 0) - (a.endedAt || 0);
    return need(a) - need(b) || (a.startedAt || 0) - (b.startedAt || 0) || a.id.localeCompare(b.id);
  });
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()*+][0-9A-Za-z]|\x1b[@-Z\\-_0-9=<>]/g;
/** A captured screen as plain text, without the empty space below it. */
export function screenText(screen) {
  return String(screen || '').replace(ESCAPES, '').replace(/[ \t]+$/gm, '').trimEnd();
}

const KEEPALIVE_MS = 25000;

export class LiveStore {
  constructor() {
    this.entries = new Map();
    this.outputs = new Map();
    this.status = 'loading'; // loading | ready | offline | unsupported
    this.clockOffset = 0;
    this.rev = 0;
    this.version = 0;
    this.watched = new Map();
    this.listeners = new Set();
    this.outputListeners = new Map();
    this.gateway = null;
    this.connected = false;
    this.active = false;
    this.watchTimer = null;
    this.tick = null;
    this.lastCall = 0;
  }

  now() { return Date.now() + this.clockOffset; }

  /** gateway: { sendReq, subscribeEvent }. Returns a stop function. */
  start(gateway) {
    this.gateway = gateway;
    this.active = true;
    const offs = [
      gateway.subscribeEvent('terminal.live.changed', (p) => this.onChanged(p)),
      gateway.subscribeEvent('terminal.live.output', (p) => {
        if (p && this.watched.has(p.session)) this.applyOutput(p.session, p);
      }),
    ];
    this.tick = setInterval(() => {
      if (this.connected && Date.now() - this.lastCall > KEEPALIVE_MS) this.sendWatch();
    }, 5000);
    return () => {
      offs.forEach((off) => off?.());
      clearInterval(this.tick);
      clearTimeout(this.watchTimer);
      this.active = false;
      if (this.connected) gateway.sendReq('terminal.live.leave', {}).catch(() => {});
      this.connected = false;
    };
  }

  setConnected(on) {
    if (on === this.connected) return;
    this.connected = on;
    if (on) this.load();
    else this.setStatus(this.status === 'unsupported' ? 'loading' : 'offline');
  }

  async load() {
    this.lastCall = Date.now();
    try {
      const res = await this.gateway.sendReq('terminal.live.list', {});
      if (!this.active) return;
      this.rev = res.rev;
      this.entries = new Map(res.entries.map((e) => [e.id, e]));
      this.clockOffset = res.serverTime - Date.now();
      this.setStatus('ready');
      this.queueWatch(0);
    } catch (err) {
      const old = /unknown method|not found|no handler/i.test(String(err?.message || err));
      this.setStatus(old ? 'unsupported' : 'offline');
      if (!old && this.active) setTimeout(() => { if (this.connected && this.status === 'offline') this.load(); }, 3000);
    }
  }

  onChanged(p) {
    if (!p || p.rev <= this.rev) return;
    if (this.rev && p.rev > this.rev + 1) this.load(); // missed one: take the whole list again
    this.rev = p.rev;
    this.clockOffset = p.serverTime - Date.now();
    p.upsert.forEach((e) => this.entries.set(e.id, e));
    p.remove.forEach((id) => { this.entries.delete(id); this.outputs.delete(id); });
    this.emit();
  }

  setStatus(s) { this.status = s; this.emit(); }
  emit() { this.version += 1; [...this.listeners].forEach((fn) => fn()); }
  subscribe = (fn) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };

  /** Stream output while a tile is on screen. */
  watch(id, fn) {
    this.watched.set(id, (this.watched.get(id) || 0) + 1);
    const set = this.outputListeners.get(id) || new Set();
    set.add(fn);
    this.outputListeners.set(id, set);
    this.queueWatch();
    return () => {
      set.delete(fn);
      const left = (this.watched.get(id) || 1) - 1;
      if (left > 0) this.watched.set(id, left);
      else this.watched.delete(id);
      this.queueWatch();
    };
  }

  queueWatch(ms = 80) {
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => this.sendWatch(), ms);
  }

  async sendWatch() {
    if (!this.connected || !this.active || this.status === 'unsupported') return;
    const ids = [...this.watched.keys()];
    const cursors = {};
    ids.forEach((id) => { const c = this.outputs.get(id)?.cursor; if (c) cursors[id] = c; });
    this.lastCall = Date.now();
    try {
      const res = await this.gateway.sendReq('terminal.live.watch', { ids, cursors });
      Object.entries(res.outputs || {}).forEach(([id, d]) => this.applyOutput(id, d));
    } catch { /* repeated by the keep-alive or the next connect */ }
  }

  applyOutput(id, d) {
    const prev = this.outputs.get(id);
    if (!d.reset && prev && d.cursor <= prev.cursor) return;
    this.outputs.set(id, mergeOutput(prev, d));
    (this.outputListeners.get(id) || []).forEach((fn) => fn());
  }

  list(group, { finished, nodeId } = {}) {
    return sortSessions([...this.entries.values()].filter((e) =>
      e.group === group
      && (finished === undefined || e.finished === finished)
      && (!nodeId || (e.nodeId || 'local') === nodeId)));
  }

  // ── Actions ──
  async call(e, method, params) {
    if (!e.nodeId) return this.gateway.sendReq(method, params);
    const res = await this.gateway.sendReq('federation.node.invoke', { nodeId: e.nodeId, method, params });
    if (res?.status !== 'ok') throw new Error(res?.error || `${e.nodeName || 'That device'} did not answer`);
    return res.payload;
  }

  /** Goes to the run's inbox, never typed into its pane. */
  async message(e, message) {
    const r = await this.call(e, 'subagents.message', { runId: e.runId, message, waitMs: 1500 });
    if (r.status === 'delivered' || r.status === 'acknowledged') return 'Delivered';
    if (r.status === 'queued') return 'Queued. It reads this at its next step.';
    if (r.status === 'not_running') throw new Error('This run has already ended.');
    if (r.status === 'unsupported_backend') throw new Error("This CLI can't take messages while it runs.");
    throw new Error(r.error || 'The message could not be sent.');
  }

  async stop(e) {
    const r = await this.call(e, 'subagents.stop', { runId: e.runId });
    if (!r?.ok) throw new Error(r?.error || 'The run could not be stopped.');
  }

  async raw(e) {
    const session = e.nodeId ? e.id.slice(`node:${e.nodeId}:`.length) : e.id;
    return (await this.call(e, 'terminal.live.raw', { session })).text;
  }
}
