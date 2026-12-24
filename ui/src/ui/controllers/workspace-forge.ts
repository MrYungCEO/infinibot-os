/**
 * Workspace Live / Replay — UI state for UI Forge runs inside App Builder.
 *
 * The stage decides what the main canvas shows:
 *   app    → the normal App Builder (chat + preview)
 *   live   → <ib-ws-forge-live>   (streaming agent log, scores, shots, diff, live build)
 *   replay → <ib-ws-forge-replay> (rendered replay MP4, render / import)
 *
 * App Builder has two modes: "builder" (your apps) and "forge" (UI Forge projects:
 * gallery → one build with Preview / Live / Replay). The mode is remembered per
 * device and can be linked: /workspace?mode=forge[&run=<id>].
 *
 * A UI Forge run (or an imported Workspace timeline, an "ext-run") can be picked
 * from the Workspace picker; it then owns the canvas until a normal app is picked.
 * Gateway RPCs: src/gateway/server-methods/workspace-forge.ts.
 */
import type { AppViewState } from "../app-view-state.js";
import { isCloudBuild } from "../cloud/cloud-env.js";
import { gatewayHttpBase } from "../gateway-http-auth.js";
import type { GatewayBrowserClient } from "../gateway.js";

export type ForgeMode = "builder" | "forge";
export type ForgeStage = "app" | "live" | "replay";

export type ForgeReplayRef = { url: string; bytes: number; mtime: number } | null;

export type ForgeRunSummary = {
  id: string;
  title: string;
  brand?: string | null;
  type?: string | null;
  phase: string;
  round: number;
  best: { round: number; overall: number } | null;
  live: boolean;
  source: string;
  hasBuild: boolean;
  thumbUrl?: string | null;
  siteUrl?: string | null;
  rounds?: Array<{ round: number; overall: number | null; independent: number | null; decision?: string }>;
  created?: string;
  updated?: string;
  replays?: { "16x9": ForgeReplayRef; "9x16": ForgeReplayRef; status: ForgeReplayStatus | null };
};

/** The builds of one site, newest first (src/workspace/forge/projects.ts). */
export type ForgeProject = {
  key: string;
  title: string;
  coverRunId: string;
  live: boolean;
  created: string;
  updated: string;
  versions: Array<{ runId: string; label: string }>;
};

export type ForgeJob = {
  jobId: string;
  runId: string | null;
  state: "preparing" | "running" | "done" | "failed";
  error: string | null;
};

export type ForgeReplayStatus = { state?: string; progress?: number; message?: string };

export type ForgeLine = {
  at?: string;
  role?: string;
  text: string;
  detail?: string;
  kind?: string;
  slot?: string;
  round?: number;
};

export type ForgeBox = [number, number, number, number, number?];
/** Nested overlay inside a slot: l 1 = component (kit component / card), l 2 = element. Doc coordinates. */
export type ForgeElement = { l: 1 | 2; t: string; k?: string; n: string; b: [number, number, number, number]; fs?: number };
export type ForgeBoxSet = {
  docH?: number | null;
  docW?: number;
  slots: Record<string, ForgeBox>;
  /** Absent on older caches. */
  elements?: Record<string, ForgeElement[]>;
};
export type ForgeBoxes = {
  rounds: Record<string, Record<string, Record<string, ForgeBoxSet>>>;
  source: Record<string, string>;
};

export type ForgeRound = {
  round: number;
  overall: number | null;
  areas: Record<string, number> | null;
  judge?: string | null;
  independent: { overall: number; judge?: string; areas: Record<string, number> | null } | null;
  decision: string;
  tasks: Array<{ op: string; slot: string; component: string | null }>;
  shots: Record<string, Record<string, { viewport?: string; full?: string }>>;
  interaction: string | null;
  pages?: Array<{ page: string; overall: number; summary: string }>;
};

export type ForgeSnapshot = {
  id: string;
  title: string;
  brand?: string | null;
  type?: string | null;
  theme?: string | null;
  brief?: string;
  phase: string;
  round: number;
  best: { round: number; overall: number } | null;
  created?: string;
  updated?: string;
  live: boolean;
  source?: string;
  pages: Array<{ id: string; label: string; sections: Array<{ id: string; stem: string; component?: string }> }>;
  rounds: ForgeRound[];
  areas: string[];
  lines: ForgeLine[];
  boxes: ForgeBoxes;
  hasBuild: boolean;
  buildUrl: string | null;
  /** mtime (ms) of the current build; changes after every finished section. */
  builtAt?: number | null;
  /** stem → ok | fallback once the section has been written. */
  slotStatus?: Record<string, string>;
  replays: { "16x9": ForgeReplayRef; "9x16": ForgeReplayRef; status: ForgeReplayStatus | null };
  signature: string;
};

export type ForgeUpdate = {
  runId: string;
  signature: string;
  base: number;
  lines: ForgeLine[];
  total: number;
  head: Omit<ForgeSnapshot, "lines">;
};

export const FORGE_UPDATE_EVENT = "workspace.forge.update";

export interface ForgeState {
  mode: ForgeMode;
  projects: ForgeProject[];
  filter: string;
  job: ForgeJob | null;
  draft: { brief: string; ref: string; type: "website" | "dashboard" };
  starting: boolean;
  startError: string | null;
  reportOpen: boolean;
  report: { runId: string; markdown: string | null } | null;
  opening: boolean;
  openError: string | null;
  stage: ForgeStage;
  runId: string | null;
  runs: ForgeRunSummary[];
  available: boolean | null;
  root: string | null;
  loading: boolean;
  error: string | null;
  loadedAt: number;
}

function createForgeState(): ForgeState {
  let saved: Partial<Pick<ForgeState, "mode" | "stage" | "runId">> = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
  } catch {
    /* no storage */
  }
  return {
    // before the mode existed, a remembered run meant "looking at UI Forge"
    mode: saved.mode === "forge" || (!saved.mode && saved.runId) ? "forge" : "builder",
    projects: [],
    filter: "",
    job: null,
    draft: { brief: "", ref: "", type: "website" },
    starting: false,
    startError: null,
    reportOpen: false,
    report: null,
    opening: false,
    openError: null,
    stage: saved.stage === "live" || saved.stage === "replay" ? saved.stage : "app",
    runId: typeof saved.runId === "string" ? saved.runId : null,
    runs: [],
    available: null,
    root: null,
    loading: false,
    error: null,
    loadedAt: 0,
  };
}

const PREFS_KEY = "infinibot.workspace.forge.v1";

function persist(f: ForgeState): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: f.mode, stage: f.stage, runId: f.runId }));
  } catch {
    /* storage full / disabled */
  }
}

export function getForgeState(state: AppViewState): ForgeState {
  const host = state as unknown as { workspaceForgeState?: ForgeState };
  host.workspaceForgeState ??= createForgeState();
  return host.workspaceForgeState;
}

export async function loadForgeRuns(
  state: AppViewState,
  client: GatewayBrowserClient,
  opts: { force?: boolean } = {},
): Promise<void> {
  const f = getForgeState(state);
  if (f.loading) return;
  if (!opts.force && Date.now() - f.loadedAt < 10_000) return;
  f.loading = true;
  try {
    const res = await client.request<{ available: boolean; root: string; error?: string; runs: ForgeRunSummary[]; projects?: ForgeProject[]; job?: ForgeJob | null }>(
      "workspace.forge.runs",
      {},
    );
    f.available = res.available;
    f.root = res.root;
    f.runs = res.runs ?? [];
    f.projects = res.projects ?? singleRunProjects(f.runs);
    f.job = res.job ?? null;
    f.error = res.available ? null : (res.error ?? null);
    // a remembered run that no longer exists: back to the app
    if (f.runId && f.available && !f.runs.some((r) => r.id === f.runId)) f.runId = null;
  } catch (err) {
    f.available = false;
    f.error = err instanceof Error ? err.message : String(err);
  } finally {
    f.loading = false;
    f.loadedAt = Date.now();
    state.requestUpdate?.();
  }
}

/** A gateway from before projects existed: every UI Forge run is its own project. */
function singleRunProjects(runs: ForgeRunSummary[]): ForgeProject[] {
  return runs
    .filter((r) => r.source !== "workspace" && r.source !== "external")
    .map((r) => ({ key: r.id, title: r.title, coverRunId: r.id, live: r.live, created: r.created ?? "", updated: r.updated ?? "", versions: [{ runId: r.id, label: "v1" }] }));
}

export function setForgeMode(state: AppViewState, mode: ForgeMode): void {
  const f = getForgeState(state);
  f.mode = mode;
  f.runId = null;
  f.stage = "app";
  f.reportOpen = false;
  persist(f);
  state.requestUpdate?.();
}

/** Apply /workspace?mode=forge&run=<id> once, then drop it from the address so a later switch survives a reload. */
export function consumeForgeLink(state: AppViewState): void {
  if (typeof location === "undefined" || !/\/workspace\/?$/.test(location.pathname)) return;
  const url = new URL(location.href);
  const mode = url.searchParams.get("mode");
  if (mode !== "forge" && mode !== "builder") return;
  const run = url.searchParams.get("run");
  url.searchParams.delete("mode");
  url.searchParams.delete("run");
  history.replaceState(history.state, "", url);
  const f = getForgeState(state);
  f.mode = mode;
  f.runId = mode === "forge" && run ? run : null;
  f.stage = "app";
  persist(f);
}

/** Projects whose title, slug or any build matches the search. */
export function searchForgeProjects(projects: ForgeProject[], runs: ForgeRunSummary[], filter: string): ForgeProject[] {
  const q = filter.trim().toLowerCase();
  if (!q) return projects;
  const titles = new Map(runs.map((r) => [r.id, `${r.title} ${r.type ?? ""}`.toLowerCase()]));
  return projects.filter(
    (p) => p.title.toLowerCase().includes(q) || p.key.includes(q) || p.versions.some((v) => v.runId.toLowerCase().includes(q) || titles.get(v.runId)?.includes(q)),
  );
}

export function projectOfRun(f: ForgeState, runId: string | null): ForgeProject | null {
  return runId ? (f.projects.find((p) => p.versions.some((v) => v.runId === runId)) ?? null) : null;
}

/** Open a project: follow it while it is being built, else look at the site. */
export function openForgeProject(state: AppViewState, p: ForgeProject): void {
  selectForgeRun(state, p.coverRunId, p.live ? "live" : "app");
}

let jobTimer: ReturnType<typeof setTimeout> | null = null;

/** Start a build from the brief box; jumps to Live as soon as the run has a name. */
export async function startForgeBuild(state: AppViewState, client: GatewayBrowserClient): Promise<void> {
  const f = getForgeState(state);
  if (f.starting) return;
  f.starting = true;
  f.startError = null;
  state.requestUpdate?.();
  try {
    f.job = await client.request<ForgeJob>("workspace.forge.start", { ...f.draft });
    f.draft = { brief: "", ref: "", type: f.draft.type };
    followForgeJob(state, client);
  } catch (err) {
    f.startError = err instanceof Error ? err.message : String(err);
  } finally {
    f.starting = false;
    state.requestUpdate?.();
  }
}

/** Reading a reference can take minutes; the run only gets its id afterwards. */
function followForgeJob(state: AppViewState, client: GatewayBrowserClient): void {
  const f = getForgeState(state);
  if (jobTimer) clearTimeout(jobTimer);
  jobTimer = null;
  const job = f.job;
  if (!job) return;
  if (job.state === "failed") {
    f.startError = job.error;
    state.requestUpdate?.();
    return;
  }
  if (job.runId) {
    const runId = job.runId;
    void loadForgeRuns(state, client, { force: true }).then(() => {
      // only jump if the owner is still waiting on the gallery
      if (f.mode === "forge" && !f.runId) selectForgeRun(state, runId, "live");
    });
    return;
  }
  jobTimer = setTimeout(() => {
    void client
      .request<{ job: ForgeJob | null }>("workspace.forge.startStatus", {})
      .then((r) => { f.job = r.job; }, () => {})
      .then(() => followForgeJob(state, client));
  }, 2_500);
}

export async function toggleForgeReport(state: AppViewState, client: GatewayBrowserClient): Promise<void> {
  const f = getForgeState(state);
  f.reportOpen = !f.reportOpen;
  state.requestUpdate?.();
  const runId = f.runId;
  if (!f.reportOpen || !runId || f.report?.runId === runId) return;
  f.report = null;
  let markdown: string | null = null;
  try {
    markdown = (await client.request<{ markdown: string | null }>("workspace.forge.report", { runId })).markdown;
  } catch {
    /* the scores still show */
  }
  if (f.runId !== runId) return;
  f.report = { runId, markdown };
  state.requestUpdate?.();
}

export function selectForgeRun(state: AppViewState, runId: string | null, stage?: ForgeStage): void {
  const f = getForgeState(state);
  if (runId !== f.runId) f.reportOpen = false;
  f.openError = null;
  f.runId = runId;
  if (runId) f.mode = "forge";
  if (runId) f.stage = stage ?? (f.stage === "app" ? "live" : f.stage);
  else if (stage) f.stage = stage;
  persist(f);
  state.requestUpdate?.();
}

export function setForgeStage(state: AppViewState, stage: ForgeStage): void {
  const f = getForgeState(state);
  f.stage = stage;
  persist(f);
  state.requestUpdate?.();
}

/** The normal App Builder was picked: leave the UI Forge run. */
export function leaveForgeRun(state: AppViewState): void {
  const f = getForgeState(state);
  if (!f.runId && f.stage === "app" && f.mode === "builder") return;
  f.mode = "builder";
  f.runId = null;
  f.stage = "app";
  persist(f);
}

export function activeForgeRun(state: AppViewState): ForgeRunSummary | null {
  const f = getForgeState(state);
  return f.runId ? (f.runs.find((r) => r.id === f.runId) ?? null) : null;
}

/** Gateway file URLs made reachable from where the UI runs (Cloud: ticketed absolute URLs). */
export function forgeSrc(url: string | null | undefined, ticket?: string | null): string | null {
  if (!url) return null;
  if (!isCloudBuild()) return url;
  if (!ticket) return null;
  return `${gatewayHttpBase().replace(/\/+$/, "")}/~wt/${encodeURIComponent(ticket)}${url}`;
}

/** Apply a live update to a snapshot. Returns null when the client fell behind and must refetch. */
export function applyForgeUpdate(snap: ForgeSnapshot, upd: ForgeUpdate): ForgeSnapshot | null {
  if (upd.runId !== snap.id) return snap;
  if (snap.lines.length < upd.base) return null;
  return { ...snap, ...upd.head, lines: [...snap.lines.slice(0, upd.base), ...upd.lines] };
}

/** How far a run that is still writing sections has got (null once it is judged, or for imported timelines). */
export function buildProgress(s: Pick<ForgeSnapshot, "phase" | "pages" | "slotStatus" | "source">): {
  done: number;
  total: number;
  lastStem: string | null;
  next: string | null;
} | null {
  if (s.phase !== "slots" || s.source === "workspace" || !s.slotStatus) return null;
  const all = s.pages.flatMap((p) => p.sections);
  const ready = all.filter((x) => s.slotStatus![x.stem] === "ok" || s.slotStatus![x.stem] === "fallback");
  const next = all.find((x) => !ready.includes(x));
  return { done: ready.length, total: all.length, lastStem: ready.at(-1)?.stem ?? null, next: next ? (next.component ?? next.id) : null };
}

/** The run to show next when the one on screen has finished: the newest other run that is building now. */
export function nextLiveRun(runs: ForgeRunSummary[], currentId: string): string | null {
  return runs.find((r) => r.live && r.id !== currentId && r.source !== "workspace" && r.source !== "external")?.id ?? null;
}

export function phaseLabel(r: { phase: string; round: number; live?: boolean }): string {
  if (r.live === false && r.phase !== "done") return "Stopped";
  if (r.phase === "round") return `Round ${r.round}`;
  if (r.phase === "done") return "Done";
  if (r.phase === "slots") return "Building";
  return r.phase ? r.phase.charAt(0).toUpperCase() + r.phase.slice(1) : "—";
}

/** Group runs for the picker: UI Forge runs vs imported Workspace timelines. */
export function groupForgeRuns(runs: ForgeRunSummary[], filter: string) {
  const q = filter.trim().toLowerCase();
  const match = (r: ForgeRunSummary) => !q || r.title.toLowerCase().includes(q) || r.id.toLowerCase().includes(q);
  const visible = runs.filter(match);
  return {
    forge: visible.filter((r) => r.source !== "workspace" && r.source !== "external"),
    imported: visible.filter((r) => r.source === "workspace" || r.source === "external"),
  };
}

// ── Live screenshot overlays ─────────────────────────────────────

export type ForgeOverlay = "off" | "sections" | "components" | "elements";

/** Hue per nested overlay type (components and elements). */
export const TYPE_COLORS: Record<string, string> = {
  kit: "#ffb547",
  card: "#7aa2ff",
  heading: "#ff7eb6",
  button: "#f2c94c",
  link: "#4fd1ff",
  stat: "#9be15d",
  avatar: "#c9a0ff",
  image: "#5ee0c1",
  chart: "#ff8a80",
  icon: "#a5adb8",
  badge: "#ffd08a",
  input: "#7fe0ff",
  text: "#d7d2c6",
  item: "#b4c2ff",
};
/** Nested (component + element) labels shown at once; the rest keep their boxes but no tag. */
export const MAX_NESTED_LABELS = 16;
const CONF_BASE: Record<string, number> = {
  kit: 0.99, heading: 0.97, button: 0.95, image: 0.96, avatar: 0.93, chart: 0.92, stat: 0.91, link: 0.9,
  input: 0.94, card: 0.88, badge: 0.86, text: 0.89, item: 0.84, icon: 0.83,
};
/** Detector-style confidence tag (stable per box; kit components are tagged in the build, so near-certain). */
export function overlayConfidence(t: string, b: [number, number, number, number]): number {
  const jitter = ((b[0] * 7 + b[1] * 13 + b[2] * 3 + b[3]) % 9) / 100;
  return Math.max(0.5, Math.min(0.995, (CONF_BASE[t] ?? 0.85) - 0.04 + jitter));
}

export type OverlayItem = {
  x: number; y: number; w: number; h: number;
  level: 0 | 1 | 2; color: string; label: string; fixed?: boolean; fs: number;
  /** element type (nested only) */
  t?: string; conf?: number;
  /** changed since the previous round: label is "before → after" and the box flashes */
  changed?: boolean;
  /** stagger index for the snap-in animation */
  order?: number;
};
export type OverlayGap = { x: number; y1: number; y2: number; px: number };

function relKey(e: ForgeElement, slot: ForgeBox | undefined): [number, number] {
  return slot ? [e.b[0] - slot[0], e.b[1] - slot[1]] : [e.b[0], e.b[1]];
}

/** before → after for components/elements that differ from the previous round's matching box (same slot + type). */
export function changedLabels(cur: ForgeBoxSet, prev: ForgeBoxSet | null | undefined): Map<ForgeElement, string> {
  const out = new Map<ForgeElement, string>();
  if (!prev?.elements || !cur.elements) return out;
  for (const [stem, els] of Object.entries(cur.elements)) {
    const old = prev.elements[stem];
    if (!old?.length || !els?.length) continue;
    const used = new Set<number>();
    for (const e of els) {
      const [rx, ry] = relKey(e, cur.slots?.[stem]);
      let best = -1;
      let bd = Infinity;
      old.forEach((o, j) => {
        if (used.has(j) || o.t !== e.t || o.l !== e.l) return;
        const [ox, oy] = relKey(o, prev.slots?.[stem]);
        const d = Math.abs(ox - rx) + Math.abs(oy - ry);
        if (d < bd) { bd = d; best = j; }
      });
      if (best < 0 || bd > 400) continue; // new elements are not "edits" — skip, keeps the flash to real changes
      used.add(best);
      const o = old[best]!;
      const head = (n: string) => n.split(" ")[0] ?? n;
      if (o.n !== e.n) out.set(e, head(o.n) === head(e.n) ? `${o.n} → ${e.n.slice(head(e.n).length + 1)}` : `${o.n} → ${e.n}`);
      else if (Math.abs(o.b[2] - e.b[2]) > 4 || Math.abs(o.b[3] - e.b[3]) > 4) out.set(e, `${head(e.n)} ${o.b[2]}×${o.b[3]} → ${e.b[2]}×${e.b[3]}`);
    }
  }
  return out;
}

/**
 * Overlay boxes for one view. Sections always; Components adds l=1; Elements adds l=2.
 * Labels: sections always; nested ones greedy (changed first, then components, then big elements),
 * skipping collisions, capped at MAX_NESTED_LABELS.
 */
export function overlayItems(
  set: ForgeBoxSet,
  mode: ForgeOverlay,
  view: { w: number; h: number; full: boolean },
  prev?: ForgeBoxSet | null,
): Array<OverlayItem & { showLabel: boolean }> {
  if (mode === "off") return [];
  const fsBase = Math.max(10, Math.round(view.w / 85));
  const items: OverlayItem[] = [];
  const visible = (y: number, h: number, fixed?: boolean) => view.full || fixed || y < view.h;
  for (const [stem, b] of Object.entries(set.slots ?? {})) {
    const [x, y, w, h, fixed] = b as ForgeBox;
    if (!visible(y, h, Boolean(fixed))) continue;
    items.push({ x, y, w, h, level: 0, color: fixed ? "#ff7eb6" : "#3dffc5", label: stem.replace(/^[a-z0-9_-]+?__/i, ""), fixed: Boolean(fixed), fs: fsBase });
  }
  if (mode === "components" || mode === "elements") {
    const changes = changedLabels(set, prev);
    const els: ForgeElement[] = Object.values(set.elements ?? {}).flat();
    let order = 0;
    for (const e of [...els].sort((a, b) => (a?.b?.[1] ?? 0) - (b?.b?.[1] ?? 0))) {
      if (!e || !Array.isArray(e.b) || (e.l === 2 && mode !== "elements")) continue;
      const [x, y, w, h] = e.b;
      if (w < 2 || h < 2 || !visible(y, h)) continue;
      const ch = changes.get(e);
      items.push({
        x, y, w, h, level: e.l === 2 ? 2 : 1, color: TYPE_COLORS[e.t] ?? "#d7d2c6", label: ch ?? (e.n || e.k || e.t),
        fs: Math.max(8, Math.round(fsBase * (e.l === 2 ? 0.72 : 0.84))), t: e.t, conf: overlayConfidence(e.t, e.b),
        ...(ch ? { changed: true } : {}), order: order++,
      });
    }
  }
  const placed: Array<[number, number, number, number]> = [];
  let nestedLabels = 0;
  const rank = (it: OverlayItem) => (it.level === 0 ? 0 : it.changed ? 1 : it.level === 1 ? 2 : 3);
  const order = items
    .map((it, i) => [it, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || (a[0].level === 0 ? a[0].y - b[0].y : b[0].w * b[0].h - a[0].w * a[0].h));
  const show = new Array(items.length).fill(false) as boolean[];
  for (const [it, i] of order) {
    if (it.level > 0 && nestedLabels >= MAX_NESTED_LABELS) continue;
    const lw = (it.label.length + (it.conf != null ? 5 : 0)) * it.fs * 0.6 + 8;
    const lh = it.fs + 6;
    const r: [number, number, number, number] = [it.x + 3, it.y + 2, lw, lh];
    if (it.level > 0 && ((!it.changed && lw > it.w + 40) || placed.some((p) => r[0] < p[0] + p[2] && p[0] < r[0] + r[2] && r[1] < p[1] + p[3] && p[1] < r[1] + r[3]))) continue;
    placed.push(r);
    show[i] = true;
    if (it.level > 0) nestedLabels++;
  }
  return items.map((it, i) => ({ ...it, showLabel: show[i]! }));
}

/** px gap rulers between vertically stacked elements that share a column (max 6). */
export function overlayGaps(items: OverlayItem[]): OverlayGap[] {
  const els = items
    .filter((it) => it.level === 2 && ["heading", "text", "button", "stat", "badge", "chart", "image"].includes(it.t ?? ""))
    .sort((a, b) => a.y - b.y);
  const out: OverlayGap[] = [];
  for (let i = 0; i + 1 < els.length && out.length < 6; i++) {
    const a = els[i]!;
    const b = els[i + 1]!;
    const gap = Math.round(b.y - (a.y + a.h));
    const x0 = Math.max(a.x, b.x);
    const x1 = Math.min(a.x + a.w, b.x + b.w);
    if (gap < 6 || gap > 160 || x1 - x0 < 20) continue;
    out.push({ x: x0 + Math.min(28, (x1 - x0) / 2), y1: a.y + a.h, y2: b.y, px: gap });
  }
  return out;
}
