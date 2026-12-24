/** Business page logic: parity with the web model, HQ numbers, hub payloads, and every store write. */
const fs = require('fs');
const path = require('path');

const M = require('../screens/business/hq-model');
const D = require('../screens/business/hq-derive');
const H = require('../screens/business/hub-model');
const { BizStore } = require('../screens/business/store');

const NOW = new Date(2026, 11, 19, 12).getTime();
const day = (n) => M.addDaysKey(NOW, n);
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('parity with the web', () => {
  const web = path.join(__dirname, '../../../ui/src/ui');
  const haveWeb = fs.existsSync(path.join(web, 'controllers/hq-model.ts'));
  (haveWeb ? test : test.skip)('hq-model.js is the web hq-model.ts without its types', () => {
    const ts = require('typescript');
    const squash = (code) => {
      const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText;
      return js.replace(/\s+/g, ' ').trim();
    };
    const read = (p) => fs.readFileSync(p, 'utf8');
    expect(squash(read(path.join(__dirname, '../screens/business/hq-model.js')))).toBe(squash(read(path.join(web, 'controllers/hq-model.ts'))));
  });
  (haveWeb ? test : test.skip)('every confirmation the web asks is asked here in the same words', () => {
    const dir = path.join(web, 'views/business-hub/sections');
    const src = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n') + fs.readFileSync(path.join(web, 'views/business.ts'), 'utf8');
    const mine = [H.CONFIRM.deleteDeal(), H.CONFIRM.deleteContact('${c.name}'), H.CONFIRM.deleteContacts('${selected.size}'), H.CONFIRM.backfill(), H.CONFIRM.disconnect('${a.label}')];
    for (const c of mine) expect(src).toContain(c.title);
  });
});

describe('HQ numbers', () => {
  const projects = [{ id: 'p', name: 'Site', status: 'In progress' }, { id: 'q', name: 'Old', status: 'Done' }];
  const tasks = [
    { id: 'late', title: 'Late', projectId: 'p', status: 'todo', priority: 'high', dueDate: day(-2) },
    { id: 'blocked', title: 'Blocked', projectId: 'p', status: 'in_progress', autonomousStatus: 'blocked' },
    { id: 'live', title: 'Live', projectId: 'p', status: 'in_progress' },
    { id: 'done', title: 'Done', projectId: 'p', status: 'done', dueDate: day(-9) },
  ];
  const objects = {
    queueAnswered: true, ceoDecisions: [{ id: 'd1', title: 'Pick', status: 'Preparing' }], decisions: [{ id: 'd1', title: 'Pick' }, { id: 'd2', title: 'Other', ceoRequired: true }],
    risks: [{ id: 'r1', title: 'Big', priority: 'P0', riskScore: 9 }, { id: 'r2', title: 'Gone', priority: 'P0', status: 'Closed' }],
    commitments: [{ id: 'c1', name: 'Rent', dueDate: day(-1), remainingBalance: 50 }, { id: 'c2', name: 'Paid', status: 'Paid', dueDate: day(-1), remainingBalance: 50 }],
    opportunities: [{ id: 'o1', name: 'Deal', estimatedValue: 1000 }, { id: 'o2', name: 'Two', estimatedValue: 500 }],
  };
  const hq = D.deriveHq({ projects, tasks, objects, now: NOW });
  test('counts match the lists they open', () => {
    expect(hq.metrics).toMatchObject({ overdue: 1, blocked: 1, openTasks: 3, criticalRisks: 1, overdueCommitments: 1 });
    expect(hq.metrics.needsCeo).toBe(hq.ceoItems.length + hq.ceoDecs.length + hq.criticalRisks.length + hq.overdueCommits.length);
    expect(hq.active.map((t) => t.id)).toEqual(['live']);
    expect(hq.pipelineValue).toBe(1500);
    expect(hq.activeProjects).toMatchObject([{ p: { id: 'p' }, total: 4, open: 3, blockers: 2 }]);
  });
  test('an empty decision queue means none wait; a failed one falls back to the decision list', () => {
    expect(D.ceoDecisions({ ...objects, ceoDecisions: [] })).toEqual([]);
    expect(D.ceoDecisions({ ...objects, ceoDecisions: [], queueAnswered: false }).map((d) => d.id)).toEqual(['d2']);
  });
  test('no morning comparison until the board has loaded', () => {
    const progressData = { events: [], snapshots: { [M.dayKey(NOW)]: { first: { metrics: { overdue: 5 } } } } };
    expect(D.deriveHq({ projects, tasks, objects, progressData, boardReady: false, now: NOW }).deltas).toEqual([]);
    expect(D.deriveHq({ projects, tasks, objects, progressData, now: NOW }).deltas).toContainEqual(expect.objectContaining({ key: 'overdue', from: 5, to: 1 }));
  });
});

describe('money and hub payloads', () => {
  afterEach(() => H.setMoneyHidden(false));
  test('amounts', () => {
    expect([H.money(123456), H.money(2778), H.money(-500), H.money(1_234_500_00, 'USD', { compact: true }), H.dollars(1031000)]).toEqual(['$1,235', '$27.78', '-$5', '$1.2M', '$1,031,000']);
    H.setMoneyHidden(true);
    expect([H.money(123456), H.dollars(5)]).toEqual(['••••', '••••']);
  });
  test('a typed amount is never guessed', () => {
    expect(H.parseMoney('1,250.50')).toBe(125050);
    expect(() => H.dealParams({ title: 'A', value: 'lots' })).toThrow('number');
  });
  test('only charges add money in the ledger', () => {
    expect(H.ledgerNet({ type: 'charge', netCents: 90, grossCents: 100 })).toBe(90);
    expect(H.ledgerNet({ type: 'refund', netCents: 0, grossCents: 100 })).toBe(-100);
  });
  test('stage needs: people must be linked on the deal, the rest is asked for', () => {
    expect(H.splitNeeds(['contactId', 'valueCents'])).toEqual({ blockers: ['contactId'], fields: ['valueCents'] });
    expect(() => H.needsPatch(['lostReason'], {})).toThrow('required');
    expect(H.needsPatch(['valueCents'], { valueCents: '10' })).toEqual({ valueCents: 1000 });
  });
  test('removing a stage names where its deals go', () => {
    const payload = { pipeline: { id: 'pl', stages: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', kind: 'won' }, { id: 'c', name: 'C' }] } };
    const plan = H.stagesPlan(payload, payload.pipeline.stages.slice(1), [{ id: '', event: 'x', toStageId: 'c' }, { id: 'r', event: 'y', toStageId: '' }]);
    expect(plan.removed.map((s) => s.id)).toEqual(['a']);
    expect(plan.stages.moveDealsTo).toBe('c');
    expect(plan.rules.rules).toEqual([{ event: 'x', toStageId: 'c' }]);
  });
  test('periods', () => {
    expect(H.periodRange('7d', null, NOW)).toEqual({ from: NOW - 7 * M.DAY_MS, to: NOW });
    expect(H.periodRange('all', null, NOW).from).toBe(0);
    expect(H.periodRange('custom', { from: 5, to: 9 }, NOW)).toEqual({ from: 5, to: 9 });
  });
});

describe('store', () => {
  const make = (answers = {}) => {
    const s = new BizStore();
    s.calls = [];
    s.send = (method, params) => {
      s.calls.push([method, params]);
      const a = answers[method];
      return Promise.resolve().then(() => (typeof a === 'function' ? a(params) : a ?? {}));
    };
    return s;
  };
  const fail = () => { throw new Error('disk full'); };
  const task = { id: 't1', title: 'One', projectId: 'p', status: 'todo', description: '' };

  test('finishing a task shows at once, saves, and can be undone', async () => {
    const s = make({ 'kanban.tasks.list': [] });
    s.set({ tasks: [task] });
    const run = s.perform('task.done', M.taskItem(task));
    expect(s.state.tasks[0].status).toBe('done');
    expect(await run).toBe(true);
    expect(s.calls[0]).toEqual(['kanban.tasks.update', { id: 't1', patch: { status: 'done', done: true } }]);
    await s.state.toast.undo();
    expect(s.calls.filter((c) => c[0] === 'kanban.tasks.update')[1][1].patch).toEqual({ status: 'todo', done: false });
  });
  test('a failed save is put back and says why', async () => {
    const s = make({ 'kanban.tasks.update': fail });
    s.set({ tasks: [task] });
    expect(await s.perform('task.done', M.taskItem(task))).toBe(false);
    expect(s.state.tasks[0].status).toBe('todo');
    expect(s.state.toast).toMatchObject({ tone: 'err', msg: expect.stringContaining('disk full. Nothing was changed') });
  });
  test('a slow board read does not undo a change just made', async () => {
    const s = make({ 'kanban.tasks.list': [task], 'kanban.projects.list': [] });
    s.set({ tasks: [task] });
    await s.perform('task.done', M.taskItem(task));
    await s.loadBoard();
    expect(s.state.tasks[0].status).toBe('done');
  });
  test('bulk: the ones that failed go back, and the count is honest', async () => {
    const s = make({ 'kanban.tasks.update': (p) => (p.id === 't2' ? fail() : {}) });
    const two = { ...task, id: 't2' };
    s.set({ tasks: [task, two] });
    expect(await s.bulk('task.done', [task, two])).toBe(1);
    expect(s.state.tasks.map((t) => t.status)).toEqual(['done', 'todo']);
    expect(s.state.toast.msg).toContain('1 of 2');
  });
  test('moving a deal that needs more goes back and returns what is missing', async () => {
    const s = make({ 'hub.deals.move': { needs: ['valueCents'] } });
    s.set({ cache: { 'deals:': { at: Date.now(), data: { deals: [{ id: 'd', stageId: 'a' }] } } } });
    const run = s.moveDeal({ id: 'd', stageId: 'a', title: 'D' }, { id: 'b', name: 'B' });
    expect(s.state.cache['deals:'].data.deals[0].stageId).toBe('b');
    expect(await run).toEqual(['valueCents']);
    expect(s.state.cache['deals:'].data.deals[0].stageId).toBe('a');
  });
  test('moving a deal sends only the move, and refreshes what it changes', async () => {
    const s = make({ 'hub.deals.move': { deal: {} } });
    s.set({ cache: { 'deals:': { at: Date.now(), data: { deals: [{ id: 'd', stageId: 'a' }] } } } });
    expect(await s.moveDeal({ id: 'd', stageId: 'a', title: 'D' }, { id: 'w', name: 'Won', kind: 'won' }, { valueCents: 5 })).toBe(null);
    expect(s.calls).toEqual([['hub.deals.move', { id: 'd', stageId: 'w', patch: { valueCents: 5 } }]]);
    expect(s.state.cache['deals:'].stale).toBe(1);
  });
  test('a second tap while a write runs is ignored', async () => {
    const s = make();
    const [a, b] = await Promise.all([s.act('hub.deals.delete', { id: 1 }), s.act('hub.deals.delete', { id: 1 })]);
    expect([a, b]).toEqual([{}, null]);
    expect(s.calls).toHaveLength(1);
  });
  test('handing work to agents reports each result', async () => {
    const s = make({ 'goals.create': (p) => (/Two/.test(JSON.stringify(p)) ? fail() : { id: 'g1' }), 'goals.list': { goals: [] } });
    const two = { ...task, id: 't2', title: 'Two' };
    s.set({ tasks: [task, two] });
    const r = await s.handOff([task, two], { mode: 'goal', agentId: 'main', context: '', projectName: () => 'P' });
    expect(r.map((x) => x.ok)).toEqual([true, false]);
    expect(s.state.tasks.map((t) => t.autonomousStatus)).toEqual(['in_progress', undefined]);
  });
  test('a failed read keeps the last good data and names the error', async () => {
    let ok = true;
    const s = make({ 'hub.x': () => (ok ? { n: 1 } : fail()) });
    s.query('x', 'hub.x'); await flush(); await flush();
    ok = false;
    s.query('x', 'hub.x', {}, { force: true }); await flush(); await flush();
    expect(s.state.cache.x).toMatchObject({ data: { n: 1 }, error: 'disk full' });
  });
  test('the day snapshot is written once per change, never before progress loads', async () => {
    const s = make({ 'hq.progress.snapshot': { first: {} } });
    await s.snapshot({ overdue: 1 });
    expect(s.calls).toHaveLength(0);
    s.set({ progress: { snapshots: {}, events: [] } });
    await s.snapshot({ overdue: 1 }); await s.snapshot({ overdue: 1 });
    expect(s.calls).toHaveLength(1);
  });
});
