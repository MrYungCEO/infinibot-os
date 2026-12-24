/**
 * forge-model — pure logic for App Builder's "UI Forge" mode on mobile.
 *
 * Works against two gateway generations:
 *   · current live gateways: workspace.forge.runs → { available, root, runs[] }
 *   · updated gateways additionally send projects[], thumbUrl / siteUrl / rounds
 *     per run, and know workspace.forge.{start,report,openApp}.
 * Everything missing is derived here (grouping, cover, site URL, app folder), so
 * only starting a build and the written report need the update.
 *
 * groupForgeProjects mirrors src/workspace/forge/projects.ts.
 */

export const FORGE_UPDATE_EVENT = 'workspace.forge.update';
export const FORGE_HTTP_PREFIX = '/api/workspace/forge/';
export const MIN_BRIEF = 12;

const isTimeline = (r) => r.source === 'workspace' || r.source === 'external';

/** "builder" | "forge" from a route/deep link/stored value; null when it says nothing. */
export function parseMode(value) {
  return value === 'forge' || value === 'builder' ? value : null;
}

// ── Projects ────────────────────────────────────────────────────────

const slugOf = (id) => id.replace(/^\d{8,14}-/, '');
const versionOf = (slug) => {
  const m = /-v(\d+)$/.exec(slug);
  return m ? Number(m[1]) : null;
};
const baseSlug = (id) => slugOf(id).replace(/-v\d+$/, '') || id;
const isPlanned = (r) => Boolean(r.title) && r.title !== r.id && r.title !== slugOf(r.id);
const createdOf = (r) => r.created || r.id;

/** Drop the tagline a planner adds ("Halcyon – Boutique AI Agency" → "Halcyon"). */
export function forgeProjectTitle(run) {
  if (!isPlanned(run)) {
    return baseSlug(run.id).split(/[-_]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || run.id;
  }
  const t = run.title.trim();
  return t.split(/\s+[–—|-]\s+|:\s+/)[0].trim() || t;
}

/** Builds of one site (same slug minus -vN, or same planned title), newest first. */
export function groupForgeProjects(runs) {
  const groups = [];
  const index = new Map();
  for (const r of runs) {
    const keys = [`s:${baseSlug(r.id)}`];
    if (isPlanned(r)) keys.push(`t:${r.title.trim().toLowerCase()}`);
    const hits = [...new Set(keys.map((k) => index.get(k)).filter(Boolean))];
    let group = hits[0];
    if (!group) {
      group = [];
      groups.push(group);
    }
    for (const other of hits.slice(1)) {
      group.push(...other);
      groups.splice(groups.indexOf(other), 1);
      for (const [k, g] of index) if (g === other) index.set(k, group);
    }
    group.push(r);
    for (const k of keys) index.set(k, group);
  }
  return groups
    .map((g) => {
      const oldest = [...g].sort((a, b) => createdOf(a).localeCompare(createdOf(b)) || a.id.localeCompare(b.id));
      const newest = [...oldest].reverse();
      const named = oldest.some((r) => versionOf(slugOf(r.id)) !== null);
      const seen = new Map();
      const labels = new Map();
      oldest.forEach((r, i) => {
        const label = `v${named ? (versionOf(slugOf(r.id)) ?? 1) : i + 1}`;
        const n = (seen.get(label) || 0) + 1;
        seen.set(label, n);
        labels.set(r.id, n > 1 ? `${label} (${n})` : label);
      });
      const cover = newest.find((r) => r.live)
        || newest.find((r) => r.hasBuild && r.phase === 'done')
        || newest.find((r) => r.hasBuild)
        || newest[0];
      return {
        key: baseSlug(oldest[0].id),
        title: forgeProjectTitle(newest.find(isPlanned) || cover),
        coverRunId: cover.id,
        live: g.some((r) => r.live),
        created: createdOf(newest[0]),
        updated: g.reduce((m, r) => ((r.updated || '') > m ? r.updated : m), ''),
        versions: newest.map((r) => ({ runId: r.id, label: labels.get(r.id) })),
      };
    })
    .sort((a, b) => Number(b.live) - Number(a.live) || b.created.localeCompare(a.created));
}

/** workspace.forge.runs → what the screen needs, whichever gateway answered. */
export function normalizeForgeRuns(res) {
  const runs = (Array.isArray(res?.runs) ? res.runs : []).filter((r) => r && typeof r.id === 'string');
  const updated = Array.isArray(res?.projects);
  return {
    available: res?.available === true,
    error: typeof res?.error === 'string' ? res.error : null,
    root: typeof res?.root === 'string' ? res.root : null,
    runs,
    projects: updated ? res.projects : groupForgeProjects(runs.filter((r) => !isTimeline(r))),
    job: res?.job || null,
    /** The gateway has workspace.forge.start / report / openApp. */
    updated,
  };
}

export function searchForgeProjects(projects, runs, filter) {
  const q = String(filter || '').trim().toLowerCase();
  if (!q) return projects;
  const text = new Map(runs.map((r) => [r.id, `${r.id} ${r.title || ''} ${r.type || ''}`.toLowerCase()]));
  return projects.filter((p) => p.title.toLowerCase().includes(q) || p.key.includes(q) || p.versions.some((v) => text.get(v.runId)?.includes(q)));
}

export const GALLERY_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'live', label: 'Building' },
  { key: 'website', label: 'Websites' },
  { key: 'dashboard', label: 'Dashboards' },
  { key: 'timeline', label: 'App timelines' },
];

/** The gallery: kind filter + search + order. Imported app timelines are one-build projects of their own. */
export function galleryProjects(data, { kind = 'all', query = '', sort = 'new' } = {}) {
  const runs = new Map(data.runs.map((r) => [r.id, r]));
  const timelines = data.runs.filter(isTimeline).map((r) => ({ key: r.id, title: r.title, coverRunId: r.id, live: r.live, created: r.created || '', updated: r.updated || '', versions: [{ runId: r.id, label: 'v1' }], timeline: true }));
  const of = { all: () => data.projects, live: () => data.projects.filter((p) => p.live), timeline: () => timelines };
  const pick = (k) => (of[k] ? of[k]() : data.projects.filter((p) => runs.get(p.coverRunId)?.type === k));
  const counts = Object.fromEntries(GALLERY_FILTERS.map((f) => [f.key, pick(f.key).length]));
  const list = searchForgeProjects(pick(kind), data.runs, query);
  const best = (p) => runs.get(p.coverRunId)?.best?.overall ?? -1;
  return { counts, list: sort === 'best' ? [...list].sort((a, b) => best(b) - best(a)) : list };
}

export function projectOfRun(projects, runId) {
  return projects.find((p) => p.versions.some((v) => v.runId === runId)) || null;
}

export function phaseLabel(r) {
  if (!r) return '';
  if (!r.live && r.phase !== 'done') return 'Stopped';
  if (r.phase === 'round') return `Round ${r.round}`;
  if (r.phase === 'done') return 'Done';
  if (r.phase === 'slots') return 'Building';
  return r.phase ? r.phase.charAt(0).toUpperCase() + r.phase.slice(1) : '';
}

export function scoreLabel(n) {
  return typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n)}/100` : null;
}

export function shortDate(iso) {
  const d = new Date(iso || '');
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function clock(iso) {
  const d = new Date(iso || '');
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ── Files of a run ──────────────────────────────────────────────────

/** Gateway path of the built site; null while there is none. `version` busts the cache after a rebuild. */
export function sitePath(run, version) {
  if (!run) return null;
  const base = run.siteUrl || (run.hasBuild ? `${FORGE_HTTP_PREFIX}${encodeURIComponent(run.id)}/file/app/dist/index.html` : null);
  return base && version ? `${base}?v=${Math.round(version)}` : base;
}

/**
 * UI Forge sites link their pictures as /kit/…, which only resolves at a domain
 * root. The updated gateway rewrites those links (siteUrl); for older ones this
 * script does it inside the page. Null when it is not needed.
 */
export function assetFixJs(run) {
  if (!run || run.siteUrl) return null;
  const base = `${FORGE_HTTP_PREFIX}${encodeURIComponent(run.id)}/file/app/dist`;
  return `(function(){if(window.__forgeFix)return;window.__forgeFix=1;
var B=${JSON.stringify(base)},R=/(^|[\\s,("'])\\/kit\\//g;
var fix=function(v){return typeof v==='string'?v.replace(R,function(m,a){return a+B+'/kit/'}):v};
var N=['src','srcset','poster','href','style'],E=Element.prototype,set=E.setAttribute;
E.setAttribute=function(n,v){return set.call(this,n,N.indexOf(n)<0?v:fix(v))};
var d=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');
if(d&&d.set)Object.defineProperty(HTMLImageElement.prototype,'src',{configurable:true,enumerable:true,get:d.get,set:function(v){d.set.call(this,fix(v))}});
var one=function(el){if(!el.getAttribute)return;N.forEach(function(n){var v=el.getAttribute(n);if(v&&v.indexOf('/kit/')>=0){var w=fix(v);if(w!==v)set.call(el,n,w)}})};
var all=function(r){one(r);if(r.querySelectorAll)r.querySelectorAll('[src],[srcset],[poster],[href],[style]').forEach(one)};
new MutationObserver(function(ms){ms.forEach(function(m){m.type==='attributes'?one(m.target):m.addedNodes.forEach(all)})}).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:N});
all(document.documentElement||document)})();true;`;
}

/** The run's app folder on the gateway machine (what "+ Add app" registers). */
export function runAppPath(root, runId) {
  return root && runId ? `${root.replace(/[\\/]+$/, '')}/runs/${runId}/app` : null;
}

/** Screenshot of one round: { url, round } for the page/width, newest round first. */
export function shotOf(snap, { page, width = '1440', round, full = false } = {}) {
  const id = page || snap?.pages?.[0]?.id;
  const rounds = [...(snap?.rounds || [])].sort((a, b) => b.round - a.round).filter((r) => round == null || r.round === round);
  for (const r of rounds) {
    const set = r.shots?.[id] || (page ? null : Object.values(r.shots || {})[0]);
    const shot = set?.[width];
    const url = full ? shot?.full || shot?.viewport : shot?.viewport || shot?.full;
    if (url) return { url, round: r.round };
  }
  return null;
}

/** Rounds that have a screenshot of this page at this width, oldest first. */
export function shotRounds(snap, page, width) {
  return (snap?.rounds || []).filter((r) => r.shots?.[page]?.[width]?.viewport || r.shots?.[page]?.[width]?.full);
}

/** Cover of a project card: the best round's desktop screenshot, else the newest one. */
export function coverOf(snap) {
  const best = snap?.best?.round;
  return ((best != null && shotOf(snap, { round: best })) || shotOf(snap))?.url || null;
}

/** Rounds newest first, for the report: both judges, the decision and per-area scores. */
export function scoreRows(snap) {
  const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
  return [...(snap?.rounds || [])]
    .sort((a, b) => b.round - a.round)
    .map((r) => ({
      round: r.round,
      best: snap.best?.round === r.round,
      local: num(r.overall),
      independent: num(r.independent?.overall),
      decision: r.decision || '',
      areas: Object.entries(r.independent?.areas || r.areas || {}).filter(([, v]) => num(v) !== null),
      pages: r.pages || [],
      tasks: (r.tasks || []).map((t) => ({ op: t.op, name: String(t.slot || '').replace(/^[a-z0-9_-]+?__/i, '').replace(/_/g, ' '), component: t.component || null })),
    }));
}

// ── Live ────────────────────────────────────────────────────────────

/** Apply a pushed update. Null = the client fell behind and must refetch. */
export function applyForgeUpdate(snap, upd) {
  if (!snap || upd?.runId !== snap.id) return snap;
  if (snap.lines.length < upd.base) return null;
  return { ...snap, ...upd.head, lines: [...snap.lines.slice(0, upd.base), ...upd.lines] };
}

/** Sections written so far while a run is building; null otherwise. */
export function buildProgress(snap) {
  if (snap?.phase !== 'slots' || !snap.slotStatus) return null;
  const all = (snap.pages || []).flatMap((p) => p.sections || []);
  if (!all.length) return null;
  const ready = (x) => snap.slotStatus[x.stem] === 'ok' || snap.slotStatus[x.stem] === 'fallback';
  const done = all.filter(ready);
  const next = all.find((x) => !ready(x));
  return { done: done.length, total: all.length, next: next ? next.component || next.id : null, lastStem: done.at(-1)?.stem || null };
}

/** Raw JSON, temp paths, and score/decision records the Judge line already puts in words. */
export function readableLines(lines) {
  return (lines || []).filter((l) => !(l.kind === 'info' && /\[?\{"|\bdir \/|^(score|decision) — round/.test(l.text || '')));
}

const ROLES = { planner: 'Planner', coder: 'Coder', fixer: 'Fixer', judge: 'Judge', repair: 'Repair' };

/** The log repeats the role in front of the text ("Coder: writing navbar"); show it once. */
export function splitLine(line) {
  const role = ROLES[line?.role] || 'System';
  const text = String(line?.text || '');
  const cut = /^([A-Z][a-z]+): /.exec(text);
  return { role, text: cut && cut[1] === role ? text.slice(cut[0].length).replace(/^./, (c) => c.toUpperCase()) : text };
}

export function lineTone(line) {
  const k = line?.kind;
  if (k === 'reject' || k === 'error' || k === 'rollback') return 'danger';
  if (k === 'warn') return 'warning';
  if (k === 'best' || k === 'done') return 'success';
  if (k === 'score') return 'primary';
  return 'neutral';
}

// ── Replay ──────────────────────────────────────────────────────────

export const REPLAY_LEVELS = ['sections', 'components', 'elements'];
/** File key of a rendered video; the full-detail one has no suffix. */
export const replayKey = (shape, level) => (level === 'elements' ? shape : `${shape}.${level}`);

/** URL of a rendered video. `files` is workspace.replay.status; falls back to the run list. */
export function replayUrl(run, files, shape, level) {
  const key = replayKey(shape, level);
  return files?.[key] || run?.replays?.[key]?.url || null;
}

/** The video to open first: what exists, most detailed and wide first. */
export function firstReplay(run, files) {
  for (const shape of ['16x9', '9x16']) {
    for (const level of [...REPLAY_LEVELS].reverse()) if (replayUrl(run, files, shape, level)) return { shape, level };
  }
  return { shape: '16x9', level: 'elements' };
}

// ── New build ───────────────────────────────────────────────────────

/** Why "Build site" can't be pressed right now; null = go. */
export function startBlocker({ updated, projects, job, brief, starting }) {
  if (!updated) return 'update';
  if (starting || job?.state === 'preparing') return 'starting';
  if (projects.some((p) => p.live)) return 'busy';
  if (String(brief || '').trim().length < MIN_BRIEF) return 'brief';
  return null;
}
