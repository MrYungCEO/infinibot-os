/**
 * Everything the HQ tab shows, derived from the raw lists (web
 * business-hq.ts#renderBusinessHq + business-hq-objects.ts selectors).
 * Pure: no React, no network.
 */
import {
  addDaysKey, computeProgress, dayKey, delegationCandidates, detectParentProject, isTaskBlocked, isTaskDone,
  isTaskOverdue, metricDeltas, rankNextActions, resolveObjectProject, startOfDay, taskPrio, DAY_MS,
} from './hq-model';

const CRITICAL = new Set(['P0', 'P1']);
const up = (s) => String(s || '').toUpperCase();

export function isCriticalRisk(r) {
  const open = !/closed|mitigated|accepted|resolved/i.test(r.status || '');
  return open && (CRITICAL.has(up(r.priority)) || /critical|high/i.test(r.riskLevel || ''));
}
export function isOverdueCommitment(c, now = Date.now()) {
  if (c.overdue) return true;
  if (/paid|settled|closed|cancelled/i.test(c.status || '') || !c.dueDate) return false;
  const due = Date.parse(c.dueDate);
  return !Number.isNaN(due) && due < now && (c.remainingBalance ?? 0) > 0;
}
export const isOpenDecision = (d) => !/decided|deferred|cancel|closed|final/i.test(d.status || '');

/** The server queue wins whenever it answered: an empty queue means nothing waits. */
export function ceoDecisions({ decisions = [], ceoDecisions: queue = [], queueAnswered }) {
  return (queueAnswered ? queue : decisions).filter(
    (d) => isOpenDecision(d) && (queueAnswered || d.ceoRequired || CRITICAL.has(up(d.priority))),
  );
}
export function hqPriorityRank(p) {
  const i = ['P0', 'P1', 'P2', 'P3'].indexOf(up(p));
  return i < 0 ? 4 : i;
}

export const dueMs = (t) => {
  const ms = t?.dueDate ? Date.parse(t.dueDate) : NaN;
  return Number.isNaN(ms) ? null : ms;
};
const dueOr = (t) => dueMs(t) ?? Infinity;
export const isTaskActive = (t) => t.status === 'in_progress' || t.autonomousStatus === 'in_progress';
const isNext = (t) => (t.status === 'todo' || t.status === 'backlog') && !isTaskDone(t);

export function needsCeo(t, ceoProjectIds, now = Date.now()) {
  if (isTaskDone(t)) return false;
  if (ceoProjectIds.has(t.projectId)) return true;
  if (t.autonomousStatus === 'pending_approval' || isTaskBlocked(t)) return true;
  if (/\bceo\b|sign[- ]?off|\bapprov/i.test(t.title || '')) return true;
  const due = dueMs(t);
  const soon = due !== null && due >= startOfDay(now) && due <= startOfDay(now) + 7 * DAY_MS;
  return taskPrio(t) >= 2 && (isTaskOverdue(t, now) || soon);
}

const ACTIVE_PROJECT_STATUSES = new Set(['In progress', 'Updating', 'Reviewing', 'Awaiting Client']);
export const projectIsActive = (p) => ACTIVE_PROJECT_STATUSES.has(p.status || '');

export function fmtDue(t, now = Date.now()) {
  const due = dueMs(t);
  if (due === null) return 'no date';
  const days = Math.round((startOfDay(due) - startOfDay(now)) / DAY_MS);
  if (days < 0) return `${-days}d overdue`;
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days <= 14) return `in ${days}d`;
  return new Date(due).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Why a task sits in "Needs you" (web focusCard wording). */
export function ceoReason(t, now = Date.now()) {
  if (isTaskBlocked(t)) return 'Blocked';
  if (t.autonomousStatus === 'pending_approval') return 'Awaiting approval';
  if (isTaskOverdue(t, now)) return 'Overdue';
  return taskPrio(t) >= 3 ? 'Critical priority' : 'Escalated for review';
}

export function deriveHq({ projects = [], tasks = [], objects = {}, progressData = null, boardReady = true, now = Date.now() }) {
  const O = { opportunities: [], products: [], decisions: [], ceoDecisions: [], risks: [], commitments: [], people: [], clients: [], ...objects };
  const settings = progressData?.settings;
  const detectedParentId = detectParentProject(projects);
  const parentId = settings?.parentProjectId ?? detectedParentId;
  const oid = (k) => resolveObjectProject(projects, parentId, k);
  const ids = Object.fromEntries(['clients', 'opportunities', 'products', 'risks', 'decisions', 'commitments', 'ceoQueue', 'ceoDashboard'].map((k) => [k, oid(k)]));
  const ceoProjectIds = new Set([ids.ceoQueue, ids.ceoDashboard].filter(Boolean));
  const objectBoardIds = new Set(Object.values(ids).filter(Boolean));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const projectName = (id) => projectById.get(id)?.name || 'Unassigned';

  const open = tasks.filter((t) => !isTaskDone(t));
  const overdue = open.filter((t) => isTaskOverdue(t, now));
  const blocked = open.filter(isTaskBlocked);
  const active = open.filter((t) => isTaskActive(t) && !isTaskBlocked(t));
  const important = open.filter((t) => taskPrio(t) >= 2 && !isTaskBlocked(t)).sort((a, b) => taskPrio(b) - taskPrio(a) || dueOr(a) - dueOr(b) || 0);
  const next = open.filter((t) => isNext(t) && !isTaskOverdue(t, now)).sort((a, b) => (dueOr(a) === dueOr(b) ? 0 : dueOr(a) - dueOr(b)));
  const late = new Set(overdue.map((t) => t.id));
  const ceoItems = open.filter((t) => needsCeo(t, ceoProjectIds, now)).sort((a, b) =>
    Number(late.has(b.id)) - Number(late.has(a.id)) || taskPrio(b) - taskPrio(a) || (dueOr(a) === dueOr(b) ? 0 : dueOr(a) - dueOr(b)));

  const byProject = new Map();
  for (const t of tasks) {
    const row = byProject.get(t.projectId) || { total: 0, open: 0, blockers: 0 };
    row.total += 1;
    if (!isTaskDone(t)) {
      row.open += 1;
      if (isTaskBlocked(t) || late.has(t.id)) row.blockers += 1;
    }
    byProject.set(t.projectId, row);
  }
  const projectStats = (id) => byProject.get(id) || { total: 0, open: 0, blockers: 0 };
  const activeProjects = projects.filter(projectIsActive).map((p) => ({ p, ...projectStats(p.id) }))
    .sort((a, b) => b.blockers - a.blockers || b.open - a.open || (b.p.updatedAt || 0) - (a.p.updatedAt || 0));
  const openIn = (pid) => (pid ? open.filter((t) => t.projectId === pid) : []);

  const ceoDecs = ceoDecisions({ ...O, queueAnswered: O.queueAnswered });
  const openRisks = O.risks.filter((r) => !/closed|mitigated|resolved|accepted/i.test(r.status || ''));
  const byScore = (a, b) => (b.riskScore || 0) - (a.riskScore || 0);
  const criticalRisks = openRisks.filter(isCriticalRisk).sort(byScore);
  const overdueCommits = O.commitments.filter((c) => isOverdueCommitment(c, now));
  const needsYou = ceoItems.length + ceoDecs.length + criticalRisks.length + overdueCommits.length;

  const taskProjects = [
    ...(ids.ceoQueue ? [{ id: ids.ceoQueue, name: projectName(ids.ceoQueue) }] : []),
    ...projects.filter((p) => p.id !== ids.ceoQueue && (projectIsActive(p) || objectBoardIds.has(p.id))).map((p) => ({ id: p.id, name: p.name })),
  ];
  if (!taskProjects.length) projects.slice(0, 30).forEach((p) => taskProjects.push({ id: p.id, name: p.name }));

  const nextActions = rankNextActions({
    tasks, decisions: ceoDecs, risks: openRisks, commitments: O.commitments, opportunities: O.opportunities,
    snoozes: settings?.snoozes, isCriticalRisk, isOverdueCommitment: (c) => isOverdueCommitment(c, now), now,
  });
  const focusIds = new Set(nextActions.map((a) => a.item.id));
  const delegation = delegationCandidates(tasks.filter((t) => !focusIds.has(t.id) || isTaskOverdue(t, now) || isTaskBlocked(t)), now);

  const metrics = {
    overdue: overdue.length, blocked: blocked.length, needsCeo: needsYou, criticalRisks: criticalRisks.length,
    overdueCommitments: overdueCommits.length, openTasks: open.length,
  };
  return {
    now, ids, detectedParentId, parentId: settings?.parentProjectId ?? null, projectName, projectStats, taskProjects,
    open, overdue, blocked, active, important, next, ceoItems, ceoDecs, openRisks: [...openRisks].sort(byScore), criticalRisks,
    overdueCommits, needsYou, activeProjects,
    clientTasks: openIn(ids.clients), opportunityTasks: openIn(ids.opportunities),
    riskTasks: openIn(ids.risks), commitmentTasks: openIn(ids.commitments),
    decisionTasks: ids.decisions ? tasks.filter((t) => t.projectId === ids.decisions) : [],
    opportunities: [...O.opportunities].sort((a, b) => hqPriorityRank(a.priority) - hqPriorityRank(b.priority) || (b.estimatedValue || 0) - (a.estimatedValue || 0)),
    pipelineValue: O.opportunities.reduce((s, o) => s + (Number(o.estimatedValue) || 0), 0),
    nextActions, delegation, metrics,
    deltas: boardReady ? metricDeltas(progressData?.snapshots?.[dayKey(now)]?.first?.metrics, metrics) : [],
    progress: computeProgress(progressData?.events ?? [], settings?.dailyTarget ?? 5, now),
    /** Counted completions per day, oldest first, for the 14-day trend. */
    doneByDay: doneTrend(progressData?.events ?? [], now),
  };
}

export function doneTrend(events, now = Date.now(), days = 14) {
  const counts = new Map();
  for (const e of events) if (e.bulk !== true) counts.set(dayKey(e.at), (counts.get(dayKey(e.at)) ?? 0) + 1);
  return Array.from({ length: days }, (_, i) => {
    const key = addDaysKey(now, i - days + 1);
    return { label: key, value: counts.get(key) ?? 0 };
  });
}

export const openWorkFor = (open, person) => open.filter((t) => (t.assignee || '').toLowerCase() === (person.name || '').toLowerCase());

export const METRIC_LABEL = {
  overdue: 'Overdue', blocked: 'Blocked', needsCeo: 'Needs you', criticalRisks: 'Critical risks',
  overdueCommitments: 'Overdue commitments', openTasks: 'Open tasks',
};
export const EVENT_LABEL = { 'task.done': 'Task done', 'decision.decided': 'Decision made', 'risk.resolved': 'Risk resolved', 'commitment.settled': 'Commitment settled' };

export function recapText(hq) {
  const p = hq.progress;
  return [
    `Business HQ recap — ${new Date(hq.now).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}`,
    `Completed today: ${p.today}/${p.target}${p.hitToday ? ' (target hit)' : ''} · streak ${p.streak} day${p.streak === 1 ? '' : 's'} · ${p.week} this week`,
    ...hq.deltas.map((d) => `${METRIC_LABEL[d.key]}: ${d.from} → ${d.to}`),
    '', 'Done:',
    ...(p.todayEvents.length ? p.todayEvents.map((e) => `- ${EVENT_LABEL[e.kind] ?? e.kind}: ${e.title}`) : ['- nothing yet']),
    '', 'Still open (top):',
    ...(hq.nextActions.length ? hq.nextActions.slice(0, 3).map((a) => `- ${a.item.title} — ${a.reason}`) : ['- nothing urgent']),
  ].join('\n');
}

/** Options written as lines, "a; b" or "a | b" in a decision record (web parseOptions). */
export function parseOptions(raw) {
  if (!raw) return [];
  return raw.split(/\n|;|\s\|\s/)
    .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)]|[A-Z][.)])\s*/, '').trim())
    .filter((s) => s.length > 0 && s.length < 140)
    .slice(0, 6);
}

/** The two task backends name priorities differently. */
export function normPrio(p) {
  const v = (p || 'medium').toLowerCase();
  if (v === 'immediate' || v === 'urgent') return 'critical';
  return v === 'normal' ? 'medium' : v;
}
