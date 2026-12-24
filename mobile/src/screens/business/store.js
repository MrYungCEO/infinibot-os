/**
 * Business HQ data store (no React): the task board, the business records, the
 * progress log and a keyed cache for the hub RPCs, plus every write.
 *
 * Writes are optimistic and honest: the row changes at once, and goes back to
 * what it was when the gateway refuses, with the reason shown. Nothing here
 * runs on its own except reads and the daily metric snapshot the web also takes.
 */
import { GOAL_TAG, appendNote, buildCoderSpawn, buildGoalPayload, dayKey, planAction, planBulk, taskItem } from './hq-model';
import { extractText } from '../../chat/session-sync';

export const errorText = (e) => (e && e.message ? e.message : String(e));
const list = (r, key) => (Array.isArray(r) ? r : Array.isArray(r?.[key]) ? r[key] : []);
const OBJECT_METHOD = /^(decision|risk|commitment|opportunity|clients)\./;
const OBJECT_KEYS = {
  decision: ['decisions', 'ceoDecisions'], risk: ['risks'], commitment: ['commitments'], opportunity: ['opportunities'], client: ['clients'],
};
const OBJECT_READS = [
  ['opportunities', 'opportunity.list', {}], ['products', 'product.list', {}], ['decisions', 'decision.list', {}, 'decisions'],
  ['ceoDecisions', 'decision.ceoQueue', {}, 'decisions'], ['risks', 'risk.list', {}], ['commitments', 'commitment.list', {}],
  ['people', 'person.list', {}], ['clients', 'clients.list', { pageSize: 500 }],
];
/** Kept after a save: the board can still answer from before the write. */
const SETTLE_MS = 8000;

export function withTimeout(promise, ms, what = 'The gateway') {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} seconds`)), ms); }),
  ]);
}

export class BizStore {
  constructor() {
    this.send = null;
    this.state = {
      projects: [], tasks: [], boardAt: 0, boardLoading: false, boardError: null,
      objects: { queueAnswered: false }, objectsAt: 0, objectErrors: {},
      progress: null, progressError: null,
      agents: [], goals: null, goalsError: null, runs: null, runsError: null, approvals: null, approvalsError: null,
      busy: {}, toast: null, cache: {}, productsOn: true,
    };
    this.listeners = new Set();
    this.pending = new Map();
    this.writes = 0;
    this.toastSeq = 0;
    this.lastSnapshot = { sig: '', at: 0 };
  }

  subscribe = (fn) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  get = () => this.state;
  set(patch) {
    this.state = { ...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch) };
    this.listeners.forEach((fn) => fn());
  }
  req(method, params = {}, ms = 30_000) {
    if (!this.send) return Promise.reject(new Error('Not connected to the gateway'));
    return withTimeout(this.send(method, params), ms);
  }
  toast(msg, tone = 'ok', undo) { this.set({ toast: { id: ++this.toastSeq, msg, tone, undo } }); }
  dismissToast() { this.set({ toast: null }); }
  setBusy(id, on) {
    this.set((s) => { const busy = { ...s.busy }; if (on) busy[id] = true; else delete busy[id]; return { busy }; });
  }

  // ── Reads ───────────────────────────────────────────────────────
  async loadBoard() {
    if (this.boardInFlight) return this.boardInFlight;
    this.set({ boardLoading: true });
    this.boardInFlight = Promise.all([this.req('kanban.projects.list', {}, 45_000), this.req('kanban.tasks.list', {}, 45_000)])
      .then(([p, t]) => {
        const now = Date.now();
        const tasks = list(t, 'tasks').map((row) => {
          const w = this.pending.get(row.id);
          if (!w) return row;
          if (w.until && w.until < now) { this.pending.delete(row.id); return row; }
          return { ...row, ...w.patch };
        });
        this.set({ projects: list(p, 'projects'), tasks, boardAt: now, boardError: null });
      })
      .catch((e) => this.set({ boardError: errorText(e) }))
      .finally(() => { this.boardInFlight = null; this.set({ boardLoading: false }); });
    return this.boardInFlight;
  }

  async loadObjects(attempt = 0) {
    const at = this.writes;
    const errors = {};
    const rows = await Promise.all(OBJECT_READS.map(async ([key, method, params, field]) => {
      if (key === 'products' && !this.state.productsOn) return [key, []];
      try { return [key, list(await this.req(method, params), field || key)]; } catch (e) {
        errors[method] = errorText(e);
        return [key, this.state.objects[key] || []]; // keep the last good rows
      }
    }));
    // A list that started before a write may carry the old row: read it again.
    if (at !== this.writes && attempt < 3) return this.loadObjects(attempt + 1);
    this.set({
      objects: { ...Object.fromEntries(rows), queueAnswered: !errors['decision.ceoQueue'] },
      objectErrors: errors, objectsAt: Date.now(),
    });
    return undefined;
  }

  async loadProgress() {
    try { this.set({ progress: await this.req('hq.progress.get'), progressError: null }); } catch (e) { this.set({ progressError: errorText(e) }); }
  }
  async loadTeam() {
    const one = async (method, params, done, field) => {
      try { done(await this.req(method, params)); if (field) this.set({ [field]: null }); } catch (e) { if (field) this.set({ [field]: errorText(e) }); }
    };
    await Promise.all([
      one('agents.list', {}, (r) => this.set({
        agents: list(r, 'agents').map((a) => ({ id: String(a.id ?? a.agentId ?? ''), name: String(a.identity?.name ?? a.name ?? a.id ?? ''), emoji: a.identity?.emoji })).filter((a) => a.id),
      })),
      this.loadGoals(),
      one('subagents.list', { includeCompleted: true, limit: 60 }, (r) => this.set({ runs: list(r, r?.subagents ? 'subagents' : 'runs') }), 'runsError'),
      one('approvals.list', { status: 'pending', limit: 100 }, (r) => this.set({ approvals: list(r, 'approvals') }), 'approvalsError'),
    ]);
  }
  async loadGoals() {
    try { this.set({ goals: list(await this.req('goals.list', { limit: 200 }), 'goals'), goalsError: null }); } catch (e) { this.set({ goalsError: errorText(e) }); }
  }
  loadAll() { return Promise.all([this.loadBoard(), this.loadObjects(), this.loadProgress(), this.loadTeam()]); }

  /** First call of the day becomes the "this morning" baseline (same as the web). */
  async snapshot(metrics, now = Date.now()) {
    const sig = JSON.stringify(metrics);
    if (!this.state.progress || (sig === this.lastSnapshot.sig && now - this.lastSnapshot.at < 600_000)) return;
    this.lastSnapshot = { sig, at: now };
    try {
      const pair = await this.req('hq.progress.snapshot', { day: dayKey(now), metrics });
      if (pair) this.set((s) => ({ progress: { ...s.progress, snapshots: { ...s.progress.snapshots, [dayKey(now)]: pair } } }));
    } catch { /* deltas stay hidden */ }
  }

  // ── Hub cache ───────────────────────────────────────────────────
  query(key, method, params = {}, { maxAge = 30_000, force = false, timeout = 45_000 } = {}) {
    const c = this.state.cache[key];
    if (!force && c && (c.loading || Date.now() - c.at < maxAge)) return;
    const seq = (c?.seq || 0) + 1;
    const put = (v) => this.set((s) => ((s.cache[key]?.seq || 0) > seq ? {} : { cache: { ...s.cache, [key]: { seq, ...v } } }));
    put({ at: c?.at ?? 0, data: c?.data, loading: true });
    this.req(method, params, timeout)
      .then((data) => put({ at: Date.now(), data }))
      .catch((e) => put({ at: Date.now(), data: c?.data, error: errorText(e) }));
  }
  invalidate(prefixes) {
    const all = [].concat(prefixes);
    this.set((s) => ({ cache: Object.fromEntries(Object.entries(s.cache).map(([k, v]) => [k, all.some((p) => k.startsWith(p)) ? { ...v, at: 0, stale: (v.stale || 0) + 1 } : v])) }));
  }
  patchCache(key, fn) {
    const c = this.state.cache[key];
    if (c?.data) this.set((s) => ({ cache: { ...s.cache, [key]: { ...s.cache[key], data: fn(s.cache[key].data) } } }));
  }
  /** One hub write. Resolves to the result, or null after showing what went wrong. */
  async act(method, params, done, invalidate = []) {
    const key = `act:${method}`;
    if (this.state.busy[key]) return null;
    this.setBusy(key, true);
    try {
      const r = await this.req(method, params, 60_000);
      const msg = typeof done === 'function' ? done(r) : done;
      if (msg) this.toast(msg);
      this.invalidate(invalidate);
      return r ?? {};
    } catch (e) {
      this.toast(`That didn’t go through: ${errorText(e)}`, 'err');
      return null;
    } finally { this.setBusy(key, false); }
  }

  // ── HQ writes ───────────────────────────────────────────────────
  applyOptimistic(o) {
    if (!o || o.kind === 'project') return () => {};
    if (o.kind === 'task') {
      const before = this.state.tasks.find((t) => t.id === o.id);
      const prior = this.pending.get(o.id);
      this.pending.set(o.id, { patch: { ...prior?.patch, ...o.patch } });
      this.set((s) => ({ tasks: s.tasks.map((t) => (t.id === o.id ? { ...t, ...o.patch } : t)) }));
      return () => {
        if (prior) this.pending.set(o.id, prior); else this.pending.delete(o.id);
        if (before) this.set((s) => ({ tasks: s.tasks.map((t) => (t.id === o.id ? before : t)) }));
      };
    }
    const before = {};
    this.set((s) => {
      const objects = { ...s.objects };
      for (const key of OBJECT_KEYS[o.kind]) {
        before[key] = (objects[key] || []).find((x) => x.id === o.id);
        objects[key] = (objects[key] || []).map((x) => (x.id === o.id ? { ...x, ...o.patch } : x));
      }
      return { objects };
    });
    return () => this.set((s) => {
      const objects = { ...s.objects };
      for (const [key, row] of Object.entries(before)) if (row) objects[key] = objects[key].map((x) => (x.id === o.id ? row : x));
      return { objects };
    });
  }

  async runPlan(plan) {
    const rollback = this.applyOptimistic(plan.optimistic);
    const objectWrite = plan.steps.some((s) => OBJECT_METHOD.test(s.method));
    if (objectWrite) this.writes += 1;
    const results = [];
    let prev = null;
    try {
      for (const step of plan.steps) {
        prev = await this.req(step.method, typeof step.params === 'function' ? step.params(prev) : step.params, 45_000);
        if (prev?.notionSyncFailed === true) throw new Error("Notion didn't save the change, try again");
        results.push(prev);
      }
      if (objectWrite) this.writes += 1;
      if (plan.optimistic?.kind === 'task') {
        const w = this.pending.get(plan.optimistic.id);
        if (w) this.pending.set(plan.optimistic.id, { ...w, until: Date.now() + SETTLE_MS });
      }
      return { ok: true, results };
    } catch (e) {
      rollback();
      return { ok: false, error: errorText(e), results };
    }
  }

  /** Run one HQ action on an item. Returns true when it saved. */
  async perform(action, item, args = {}, { edit } = {}) {
    if (this.state.busy[item.id]) return false;
    let plan;
    try { plan = planAction(action, item, args); if (edit) plan = edit(plan); } catch (e) { this.toast(errorText(e), 'err'); return false; }
    this.setBusy(item.id, true);
    const r = await this.runPlan(plan);
    this.setBusy(item.id, false);
    if (!r.ok) {
      const partial = r.results.length ? `The first ${r.results.length === 1 ? 'step was' : `${r.results.length} steps were`} saved, the rest was not.` : 'Nothing was changed.';
      this.toast(`Couldn't save: ${r.error}. ${partial}`, 'err');
      return false;
    }
    const undo = action === 'task.done' ? () => this.perform('task.reopen', taskItem({ ...item.raw, status: 'done', done: true }), { status: item.raw.status }) : undefined;
    this.toast(plan.success, 'ok', undo);
    this.loadProgress();
    if (plan.steps.some((s) => OBJECT_METHOD.test(s.method))) this.loadObjects();
    if (plan.steps.some((s) => s.method === 'kanban.tasks.create')) this.loadBoard();
    return true;
  }

  async bulk(action, tasks, args = {}) {
    let plans;
    try { plans = planBulk(action, tasks, args); } catch (e) { this.toast(errorText(e), 'err'); return 0; }
    let ok = 0;
    let why = '';
    for (let i = 0; i < plans.length; i += 1) {
      this.setBusy(tasks[i].id, true);
      const r = await this.runPlan(plans[i]);
      this.setBusy(tasks[i].id, false);
      if (r.ok) ok += 1; else why = r.error;
    }
    const all = ok === plans.length;
    this.toast(all ? `${ok} task${ok === 1 ? '' : 's'} updated` : `${ok} of ${plans.length} updated, the rest were put back (${why})`, all ? 'ok' : 'err');
    this.loadProgress();
    return ok;
  }

  /** Start verified goal runs or coder sessions. Only called from a confirm button. */
  async handOff(tasks, { mode, agentId, context, projectName }) {
    const results = [];
    for (const t of tasks) {
      this.setBusy(t.id, true);
      try {
        const opts = { mode, agentId, context };
        const build = mode === 'goal' ? buildGoalPayload : buildCoderSpawn;
        const res = await this.req(mode === 'goal' ? 'goals.create' : 'sessions.spawn', build(t, opts, projectName(t.projectId)), 60_000);
        const ref = (mode === 'goal' ? `goal run ${res?.id ?? ''}` : `coder run ${res?.runId ?? ''}`).trim();
        const run = await this.runPlan({
          steps: [{ method: 'kanban.tasks.update', params: { id: t.id, patch: { assignedAgent: agentId, autonomousStatus: 'in_progress', description: appendNote(t.description, `Handed to ${agentId} from Business HQ — ${ref}`) } } }],
          optimistic: { kind: 'task', id: t.id, patch: { assignedAgent: agentId, autonomousStatus: 'in_progress' } },
        });
        if (!run.ok) throw new Error(`Agent started (${ref}) but the task wasn't updated: ${run.error}`);
        results.push({ id: t.id, ok: true, msg: ref });
      } catch (e) { results.push({ id: t.id, ok: false, msg: errorText(e) }); } finally { this.setBusy(t.id, false); }
    }
    this.loadGoals();
    return results;
  }
  runsFor(taskId) { return (this.state.goals || []).filter((g) => (g.title || '').includes(GOAL_TAG(taskId))); }

  async saveSettings(patch) {
    try {
      const r = await this.req('hq.settings.set', patch);
      this.set((s) => ({ progress: { events: [], snapshots: {}, ...s.progress, settings: r.settings } }));
      this.toast('Dashboard settings saved');
      return true;
    } catch (e) { this.toast(`Couldn't save settings: ${errorText(e)}`, 'err'); return false; }
  }

  /** One question to an agent on its own session, so it never lands in the main chat. */
  async ask(prompt, { sessionKey = 'agent:main:hq-advisor', timeoutMs = 90_000 } = {}) {
    const idem = `hq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const sent = await this.req('chat.send', { sessionKey, message: prompt, deliver: false, idempotencyKey: idem });
    if (sent?.reply ?? sent?.text) return sent.reply ?? sent.text;
    const waited = await this.req('agent.wait', { runId: sent?.runId ?? idem, timeoutMs }, timeoutMs + 10_000);
    if (waited?.status === 'timeout') throw new Error("The agent didn't answer in time, try again.");
    if (waited?.status === 'error') throw new Error(waited.error || 'The agent run failed.');
    const messages = (await this.req('chat.history', { sessionKey, limit: 6 }))?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const text = messages[i]?.role === 'assistant' ? extractText(messages[i])?.trim() : '';
      if (text) return text;
    }
    throw new Error('The agent returned an empty answer.');
  }

  // ── Pipeline ────────────────────────────────────────────────────
  /** Move a deal; returns the fields the stage still needs, or null. */
  async moveDeal(deal, stage, patch) {
    const flip = (stageId) => Object.keys(this.state.cache).filter((k) => k.startsWith('deals:')).forEach((k) =>
      this.patchCache(k, (d) => ({ ...d, deals: d.deals.map((x) => (x.id === deal.id ? { ...x, stageId } : x)) })));
    flip(stage.id);
    const r = await this.act('hub.deals.move', { id: deal.id, stageId: stage.id, ...(patch ? { patch } : {}) }, (x) => (x?.needs?.length
      ? null : stage.kind === 'won' ? `${deal.title} won. They are now a client.` : `${deal.title} → ${stage.name}`), []);
    if (!r || r.needs?.length) flip(deal.stageId);
    else this.invalidate(['deals', 'deal:', 'pipeline', 'overview', 'contact', 'clients', 'client:']);
    return r?.needs?.length ? r.needs : null;
  }
}
