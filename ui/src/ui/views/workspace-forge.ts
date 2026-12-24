/**
 * Workspace › UI Forge mode: the App Builder | UI Forge switch, the project
 * gallery with the new-site box, and one build with its report. Plus the
 * Live / Replay glue for the App Builder shell (views/workspace.ts):
 * the Preview · Live · Replay stage switch, the "UI Forge" picker group and
 * the canvas that replaces chat + preview while a Live / Replay stage is open.
 */
import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

import type { AppViewState } from "../app-view-state.js";
import {
  activeForgeRun,
  consumeForgeLink,
  forgeSrc,
  getForgeState,
  groupForgeRuns,
  loadForgeRuns,
  nextLiveRun,
  openForgeProject,
  phaseLabel,
  projectOfRun,
  searchForgeProjects,
  selectForgeRun,
  setForgeMode,
  setForgeStage,
  startForgeBuild,
  toggleForgeReport,
  type ForgeProject,
  type ForgeRunSummary,
  type ForgeStage,
} from "../controllers/workspace-forge.js";
import { getWorkspaceState, loadWorkspaces, selectWorkspace, setPickerOpen, setPreviewDevice } from "../controllers/workspace.js";
import type { GatewayBrowserClient } from "../gateway.js";
import { icons } from "../icons.js";
import { toSanitizedMarkdownHtml } from "../markdown.js";
import "./workspace-forge-live.js";
import "./workspace-forge-replay.js";

export const FORGE_SHELL_STYLES = html`
  <style>
    .ws-stage-toggle { display:inline-flex; gap:2px; padding:2px; border-radius:10px; border:1px solid var(--ws-stroke); background:rgba(0,0,0,.16); }
    .ws-stage-toggle button { height:30px; display:inline-flex; align-items:center; gap:6px; padding:0 11px; border:0; border-radius:8px; background:transparent; color:color-mix(in srgb,var(--g-fg,#eee) 55%,transparent); font:700 10.5px/1 inherit; letter-spacing:.02em; cursor:pointer; position:relative; }
    .ws-stage-toggle button svg { width:14px; height:14px; }
    .ws-stage-toggle button:hover { color:var(--g-fg,#eee); }
    .ws-stage-toggle button.on { color:var(--g-primary); background:color-mix(in srgb,var(--g-primary) 15%,transparent); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--g-primary) 26%,transparent); }
    .ws-stage-toggle .ws-live-dot { width:6px; height:6px; border-radius:50%; background:#5ee0a1; box-shadow:0 0 0 0 rgba(94,224,161,.6); animation:ws-live-pulse 1.6s ease-out infinite; }
    @keyframes ws-live-pulse { 0% { box-shadow:0 0 0 0 rgba(94,224,161,.55); } 100% { box-shadow:0 0 0 8px rgba(94,224,161,0); } }
    .ws-forge-body { flex:1 1 0; min-height:0; display:flex; flex-direction:column; }
    .ws-forge-body > * { flex:1 1 0; min-height:0; }
    .ws-forge-build { flex:1; min-height:0; display:flex; flex-direction:column; border-radius:15px; overflow:hidden; border:1px solid var(--ws-stroke); background:var(--ws-glass-1); box-shadow:var(--ws-elev-2); }
    .ws-forge-build iframe { flex:1; width:100%; border:0; background:#fff; }
    .ws-forge-empty { flex:1; display:flex; align-items:center; justify-content:center; border-radius:15px; border:1px solid var(--ws-stroke); background:var(--ws-glass-1); box-shadow:var(--ws-elev-2); }
    .ws-forge-empty-card { max-width:520px; padding:30px 22px; display:flex; flex-direction:column; align-items:center; gap:11px; text-align:center; }
    .ws-forge-empty-card strong { font-size:15px; color:var(--g-fg,#eee); }
    .ws-forge-empty-card > span { font-size:12px; line-height:1.55; color:color-mix(in srgb,var(--g-fg,#eee) 55%,transparent); }
    .ws-forge-runlist { width:100%; display:grid; gap:6px; margin-top:6px; }
    .ws-forge-runlist button { display:flex; align-items:center; gap:9px; width:100%; padding:9px 11px; border-radius:11px; border:1px solid var(--ws-stroke); background:rgba(255,255,255,.02); color:var(--g-fg,#eee); font:inherit; font-size:12px; text-align:left; cursor:pointer; }
    .ws-forge-runlist button:hover { border-color:var(--ws-stroke-strong); background:color-mix(in srgb,var(--g-primary) 7%,transparent); }
    .ws-forge-runlist button span:first-of-type { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ws-pickrow--forge .ws-forge-thumb { width:46px; height:46px; flex:none; display:grid; place-items:center; border-radius:11px; border:1px solid color-mix(in srgb,var(--g-primary) 30%,transparent); background:radial-gradient(circle at 30% 20%,color-mix(in srgb,var(--g-primary) 22%,transparent),transparent 70%),rgba(0,0,0,.35); color:var(--g-primary); position:relative; }
    .ws-pickrow--forge .ws-forge-thumb svg { width:19px; height:19px; }
    .ws-pickrow--forge .ws-forge-thumb .ws-live-dot { position:absolute; top:-2px; right:-2px; width:9px; height:9px; border-radius:50%; background:#5ee0a1; border:2px solid #0b0b0b; animation:ws-live-pulse 1.6s ease-out infinite; }
    .ws-forge-badge { display:inline-flex; align-items:center; gap:4px; height:17px; padding:0 7px; margin-left:6px; border-radius:999px; font-size:9px; font-weight:800; letter-spacing:.05em; border:1px solid color-mix(in srgb,var(--g-primary) 34%,transparent); color:color-mix(in srgb,var(--g-primary) 90%,#fff); background:color-mix(in srgb,var(--g-primary) 8%,transparent); white-space:nowrap; }
    .ws-forge-badge--live { color:#b9ffd9; border-color:rgba(94,224,161,.45); background:rgba(94,224,161,.08); }
    .ws-forge-badge--score { color:#1a1305; border-color:transparent; background:linear-gradient(135deg,#f7dd8a,var(--g-primary)); }
    .ws-forge-body > .ws-forge-now { flex:none; width:100%; min-height:44px; margin-bottom:8px; display:flex; align-items:center; gap:10px; padding:0 14px; border-radius:11px; border:1px solid color-mix(in srgb,var(--g-primary,#d4af37) 40%,transparent); background:color-mix(in srgb,var(--g-primary,#d4af37) 9%,transparent); color:inherit; font:inherit; font-size:12.5px; text-align:left; cursor:pointer; }
    .ws-forge-now b { margin-left:auto; color:var(--g-primary,#d4af37); }
    .ws-forge-now .ws-live-dot { width:8px; height:8px; border-radius:50%; background:#5ee0a1; flex:none; }
    .ws-mode-toggle { display:inline-flex; gap:2px; padding:3px; border-radius:11px; border:1px solid var(--ws-stroke-strong,var(--ws-stroke)); background:rgba(0,0,0,.2); flex:none; }
    .ws-mode-toggle button { height:30px; display:inline-flex; align-items:center; justify-content:center; gap:7px; padding:0 13px; border:0; border-radius:8px; background:transparent; color:color-mix(in srgb,var(--g-fg,#eee) 72%,transparent); font-family:inherit; font-size:12px; font-weight:700; white-space:nowrap; cursor:pointer; }
    .ws-mode-toggle button svg { width:14px; height:14px; flex:none; }
    .ws-mode-toggle button:hover { color:var(--g-fg,#eee); }
    .ws-mode-toggle button.on { color:var(--g-primary); background:color-mix(in srgb,var(--g-primary) 16%,transparent); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--g-primary) 34%,transparent); }
    .ws-live-dot { width:8px; height:8px; border-radius:50%; background:#5ee0a1; flex:none; animation:ws-live-pulse 1.6s ease-out infinite; }
    .ws-mode-toggle button:focus-visible,.ws-stage-toggle button:focus-visible,.wf-card:focus-visible,.wf-btn:focus-visible,.wf-link:focus-visible { outline:2px solid var(--g-primary); outline-offset:2px; }
    .wf-link { border:0; background:none; padding:0 4px; margin-left:auto; color:var(--g-primary); font:inherit; font-weight:700; letter-spacing:0; text-transform:none; font-size:11px; cursor:pointer; min-height:24px; }
    .ws-pickpop-group--forge { display:flex; align-items:center; opacity:1; }
    .ws-pickbtn .ws-pickrow--forge .ws-forge-thumb { width:24px; height:24px; border-radius:7px; }
    .ws-pickbtn .ws-pickrow--forge .ws-forge-thumb svg { width:13px; height:13px; }
    .ws-pickrow--forge img.ws-forge-thumb { width:64px; height:40px; border-radius:6px; object-fit:cover; object-position:top; background:rgba(0,0,0,.35); }
    .wf-btn { min-height:34px; display:inline-flex; align-items:center; justify-content:center; gap:7px; padding:0 13px; border-radius:9px; border:1px solid var(--ws-stroke); background:rgba(255,255,255,.03); color:var(--g-fg,#eee); font-family:inherit; font-size:12px; font-weight:600; white-space:nowrap; cursor:pointer; text-decoration:none; }
    .wf-btn svg { width:14px; height:14px; flex:none; }
    .wf-btn:hover { border-color:var(--ws-stroke-strong,var(--g-primary)); }
    .wf-btn.on { color:var(--g-primary); border-color:color-mix(in srgb,var(--g-primary) 45%,transparent); }
    .wf-btn--main { color:#1a1305; border-color:transparent; background:var(--g-primary); }
    .wf-btn[disabled] { opacity:.45; cursor:default; }
    .ws-forge-body > .wf-gallery { overflow-y:auto; display:block; padding:4px 2px 28px; }
    .wf-new { border:1px solid var(--ws-stroke); border-radius:15px; background:var(--ws-glass-1); padding:14px; display:grid; gap:10px; }
    .wf-new textarea,.wf-new input,.wf-search { width:100%; box-sizing:border-box; border-radius:10px; border:1px solid var(--ws-stroke); background:rgba(0,0,0,.22); color:var(--g-fg,#eee); font-family:inherit; font-size:14px; line-height:1.5; padding:10px 12px; }
    .wf-new textarea { min-height:68px; resize:vertical; }
    .wf-new textarea:focus,.wf-new input:focus,.wf-search:focus { outline:none; border-color:var(--g-primary); }
    .wf-new ::placeholder,.wf-search::placeholder { color:color-mix(in srgb,var(--g-fg,#eee) 55%,transparent); }
    .wf-new-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
    .wf-new-row input { flex:1 1 240px; height:38px; padding:0 12px; width:auto; }
    .wf-note { font-size:12.5px; line-height:1.5; color:color-mix(in srgb,var(--g-fg,#eee) 70%,transparent); display:flex; align-items:center; gap:8px; }
    .wf-err { font-size:12.5px; line-height:1.5; color:#ff9aa6; }
    :root[data-theme="light"] .wf-err { color:#a3142a; }
    .wf-head { display:flex; align-items:center; gap:12px; margin:22px 2px 12px; }
    .wf-head h2 { margin:0; font-size:17px; font-weight:700; color:var(--g-fg,#eee); white-space:nowrap; }
    .wf-head .wf-search { max-width:280px; height:36px; padding:0 12px; margin-left:auto; font-size:13px; }
    .wf-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(270px,1fr)); gap:16px; }
    .wf-card { display:flex; flex-direction:column; padding:0; border-radius:13px; overflow:hidden; border:1px solid var(--ws-stroke); background:var(--ws-glass-1); color:var(--g-fg,#eee); font-family:inherit; text-align:left; cursor:pointer; transition:border-color .15s; }
    .wf-card:hover { border-color:color-mix(in srgb,var(--g-primary) 55%,transparent); }
    .wf-shot { width:100%; aspect-ratio:16/10; display:grid; place-items:center; background:rgba(0,0,0,.3); color:color-mix(in srgb,var(--g-fg,#eee) 60%,transparent); font-size:12px; border-bottom:1px solid var(--ws-stroke); }
    img.wf-shot { object-fit:cover; object-position:top; }
    .wf-card-text { padding:11px 13px 13px; display:grid; gap:7px; }
    .wf-card-title { display:flex; align-items:center; gap:8px; font-size:14px; font-weight:650; }
    .wf-card-title span:first-of-type { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .wf-card-meta { display:flex; align-items:center; gap:8px; font-size:12px; color:color-mix(in srgb,var(--g-fg,#eee) 68%,transparent); }
    .wf-score { margin-left:auto; font-variant-numeric:tabular-nums; font-weight:700; color:var(--g-primary); }
    .ws-forge-body > .wf-bar { flex:none; min-height:0; display:flex; align-items:center; gap:8px; margin-bottom:8px; flex-wrap:wrap; }
    .wf-bar strong { font-size:14.5px; color:var(--g-fg,#eee); min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .wf-bar select { height:34px; border-radius:9px; border:1px solid var(--ws-stroke); background:var(--ws-glass-1,#111); color:var(--g-fg,#eee); font-family:inherit; font-size:12px; padding:0 8px; }
    .wf-bar select option { background:#111; color:#eee; }
    .wf-split { display:flex; gap:10px; min-height:0; }
    .wf-split > :first-child { flex:1 1 0; min-width:0; }
    .wf-report { flex:0 0 min(400px,42%); overflow-y:auto; border:1px solid var(--ws-stroke); border-radius:15px; background:var(--ws-glass-1); padding:16px; font-size:13px; line-height:1.55; color:var(--g-fg,#eee); overflow-wrap:anywhere; }
    .wf-report h3 { margin:0 0 8px; font-size:14px; }
    .wf-report table { width:100%; border-collapse:collapse; margin:0 0 16px; font-variant-numeric:tabular-nums; }
    .wf-report th,.wf-report td { text-align:left; padding:6px 8px 6px 0; border-bottom:1px solid var(--ws-stroke); font-size:12.5px; vertical-align:top; }
    .wf-report-md h1 { display:none; }
    .wf-report-md h2 { font-size:13.5px; margin:18px 0 6px; }
    .wf-report-md table { display:block; overflow-x:auto; }
    .wf-report-md ul { padding-left:18px; margin:0 0 10px; }
    .wf-frame { flex:1; min-height:0; display:flex; justify-content:center; background:rgba(0,0,0,.25); }
    .ws-forge-build .wf-frame iframe { flex:none; height:100%; max-width:100%; }
    .ws-pickpop-note { padding:6px 12px 8px; font-size:10px; color:color-mix(in srgb,var(--g-fg,#eee) 42%,transparent); }
    @media (max-width: 600px) {
      .ws-stage-toggle { order:9; }
      .ws-stage-toggle button { padding:0 9px; }
      .ws-forge-body { overflow:auto; }
      .ws-forge-body > * { flex:none; min-height:calc(100vh - 170px); }
      .ws-mode-toggle { order:8; flex:0 0 100%; }
      .ws-mode-toggle button { flex:1; height:40px; font-size:13px; }
      .ws-shell--forge .ws-stage-toggle { flex:0 0 100%; }
      .ws-shell--forge .ws-stage-toggle button { flex:1; justify-content:center; height:40px; font-size:13px; }
      .wf-btn,.wf-bar select { min-height:40px; font-size:13px; }
      .wf-new-row input { flex-basis:100%; height:44px; font-size:16px; }
      .wf-new textarea { font-size:16px; }
      .wf-new .wf-btn--main { flex:1; min-height:44px; }
      .wf-head { flex-wrap:wrap; }
      .wf-head .wf-search { max-width:none; height:44px; font-size:16px; margin:0; }
      .wf-grid { grid-template-columns:1fr; }
      .wf-bar strong { display:none; }
      .wf-bar .wf-btn--main { flex:1; justify-content:center; }
      .wf-split { flex-direction:column-reverse; }
      .wf-split > :first-child { flex:none; height:calc(100vh - 240px); }
      .wf-report { flex:none; }
      .wf-device { display:none !important; }
    }
  </style>
`;

/** Header switch: App Builder | UI Forge. Hidden where UI Forge isn't installed. */
export function renderForgeModeToggle(state: AppViewState, client: GatewayBrowserClient): TemplateResult | typeof nothing {
  const f = getForgeState(state);
  if (f.available === null && !f.loading) queueMicrotask(() => void loadForgeRuns(state, client));
  if (!f.available && f.mode === "builder") return nothing;
  const go = (mode: "builder" | "forge") => (e: Event) => {
    e.stopPropagation();
    setPickerOpen(state, false);
    setForgeMode(state, mode);
    if (mode === "forge") void loadForgeRuns(state, client, { force: true });
  };
  return html`
    <div class="ws-mode-toggle" role="group" aria-label="App Builder mode" data-testid="workspace-mode-toggle">
      <button class=${f.mode === "builder" ? "on" : ""} aria-pressed=${String(f.mode === "builder")} data-testid="workspace-mode-builder" title="Your apps, with the coding agent" @click=${go("builder")}>App Builder</button>
      <button class=${f.mode === "forge" ? "on" : ""} aria-pressed=${String(f.mode === "forge")} data-testid="workspace-mode-forge" title="Sites built by UI Forge" @click=${go("forge")}>
        ${f.projects.some((p) => p.live) ? html`<span class="ws-live-dot"></span>` : icons.sparkles}UI Forge
      </button>
    </div>
  `;
}

/** Header switch: Preview · Live · Replay of the open build (or of the app, once its timeline is on screen). */
export function renderForgeStageToggle(state: AppViewState, client: GatewayBrowserClient): TemplateResult | typeof nothing {
  const f = getForgeState(state);
  if (!f.runId && (f.mode === "forge" || f.stage === "app")) return nothing;
  const run = activeForgeRun(state);
  const anyLive = f.runs.some((r) => r.live);
  const go = (stage: ForgeStage) => (e: Event) => {
    e.stopPropagation();
    setForgeStage(state, stage);
    if (stage !== "app") void loadForgeRuns(state, client);
  };
  return html`
    <div class="ws-stage-toggle" role="tablist" aria-label="App Builder view" data-testid="workspace-stage-toggle">
      <button class=${f.stage === "app" ? "on" : ""} data-testid="workspace-stage-preview" title=${run ? "The run's live build" : "App preview and agent chat"} @click=${go("app")}>${icons.monitor}Preview</button>
      <button class=${f.stage === "live" ? "on" : ""} data-testid="workspace-stage-live" title="Follow a UI Forge run live" @click=${go("live")}>
        ${run?.live || (!run && anyLive) ? html`<span class="ws-live-dot"></span>` : icons.activity}Live
      </button>
      <button class=${f.stage === "replay" ? "on" : ""} data-testid="workspace-stage-replay" title="Replay video of a run" @click=${go("replay")}>${icons.filmStrip}Replay</button>
    </div>
  `;
}

function runBadges(r: ForgeRunSummary): TemplateResult {
  return html`
    ${r.live ? html`<span class="ws-forge-badge ws-forge-badge--live">LIVE</span>` : nothing}
    <span class="ws-forge-badge">${phaseLabel(r)}</span>
    ${r.best?.overall != null ? html`<span class="ws-forge-badge ws-forge-badge--score">${r.best.overall}</span>` : nothing}
  `;
}

function shortDate(iso?: string): string {
  const d = new Date(iso ?? "");
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function renderPickerThumb(state: AppViewState, run: ForgeRunSummary | undefined, icon: TemplateResult): TemplateResult {
  const src = forgeSrc(run?.thumbUrl, getWorkspaceState(state).previewTicket);
  return src ? html`<img class="ws-forge-thumb" src=${src} alt="" loading="lazy" />` : html`<span class="ws-forge-thumb">${icon}</span>`;
}

function renderProjectRow(state: AppViewState, p: ForgeProject): TemplateResult {
  const f = getForgeState(state);
  const run = f.runs.find((r) => r.id === p.coverRunId);
  const active = p.versions.some((v) => v.runId === f.runId);
  return html`
    <div
      class="ws-pickrow ws-pickrow--forge ${active ? "ws-pickrow--active" : ""}"
      data-testid="workspace-forge-project"
      data-run-id=${p.coverRunId}
      @click=${() => {
        setPickerOpen(state, false);
        openForgeProject(state, p);
      }}
    >
      ${renderPickerThumb(state, run, icons.sparkles)}
      <div class="ws-pickrow-text">
        <div class="ws-pickrow-title"><span>${p.title}</span>${run ? runBadges(run) : nothing}</div>
        <div class="ws-pickrow-path">${p.versions.length > 1 ? `${p.versions.length} versions · ` : ""}${shortDate(p.created)}</div>
      </div>
    </div>
  `;
}

function renderTimelineRow(state: AppViewState, r: ForgeRunSummary): TemplateResult {
  const active = r.id === getForgeState(state).runId;
  return html`
    <div
      class="ws-pickrow ws-pickrow--forge ${active ? "ws-pickrow--active" : ""}"
      data-testid="workspace-forge-run"
      data-run-id=${r.id}
      @click=${() => {
        setPickerOpen(state, false);
        selectForgeRun(state, r.id, "live");
      }}
    >
      ${renderPickerThumb(state, r, icons.clockRotate)}
      <div class="ws-pickrow-text">
        <div class="ws-pickrow-title"><span>${r.title}</span>${runBadges(r)}</div>
        <div class="ws-pickrow-path">${shortDate(r.updated)}</div>
      </div>
    </div>
  `;
}

const PICKER_SHORTLIST = 3;

/** Picker: every UI Forge project in UI Forge mode, the newest few above the apps otherwise. */
export function renderForgePickerGroups(state: AppViewState, client: GatewayBrowserClient, filter: string): TemplateResult {
  const f = getForgeState(state);
  if (f.available === null) queueMicrotask(() => void loadForgeRuns(state, client));
  if (!f.available) return html``;
  const { imported } = groupForgeRuns(f.runs, filter);
  const projects = searchForgeProjects(f.projects, f.runs, filter);
  const all = f.mode === "forge" || Boolean(filter.trim());
  const shown = all ? projects : projects.slice(0, PICKER_SHORTLIST);
  return html`
    ${shown.length
      ? html`<div class="ws-pickpop-group ws-pickpop-group--forge" data-testid="workspace-forge-group">UI Forge
            ${f.mode === "builder"
              ? html`<button class="wf-link" data-testid="workspace-forge-see-all" @click=${() => { setPickerOpen(state, false); setForgeMode(state, "forge"); }}>See all ${f.projects.length}</button>`
              : nothing}
          </div>
          ${shown.map((p) => renderProjectRow(state, p))}`
      : nothing}
    ${all && imported.length
      ? html`<div class="ws-pickpop-group">Imported timelines</div>
          ${imported.slice(0, 20).map((r) => renderTimelineRow(state, r))}`
      : nothing}
  `;
}

/** True when the picker has something from UI Forge to show, so it can skip its "no matches" line. */
export function forgePickerHasMatches(state: AppViewState, filter: string): boolean {
  const f = getForgeState(state);
  return searchForgeProjects(f.projects, f.runs, filter).length > 0;
}

/** Picker button label while a run is open. */
export function forgePickerLabel(state: AppViewState): { title: string; sub: string; live: boolean } | null {
  const f = getForgeState(state);
  if (f.mode === "forge" && !f.runId) return { title: "UI Forge projects", sub: "", live: false };
  if (!f.runId) return null;
  const run = activeForgeRun(state);
  const project = projectOfRun(f, f.runId);
  return {
    title: project?.title ?? run?.title ?? f.runId,
    sub: run ? `${run.source === "workspace" ? "App timeline" : "UI Forge"} · ${phaseLabel(run)}` : f.runId,
    live: Boolean(run?.live),
  };
}

export function forgeRunThumb(state: AppViewState): TemplateResult {
  const run = activeForgeRun(state);
  return html`<span class="ws-pickrow--forge" style="display:contents"><span class="ws-forge-thumb">${run?.source === "workspace" ? icons.clockRotate : icons.sparkles}${run?.live ? html`<span class="ws-live-dot"></span>` : nothing}</span></span>`;
}

/**
 * The canvas while Live / Replay is open, or while a run is selected (its
 * Preview is the run's live build). null = render the normal App Builder.
 */
export function renderForgeStage(state: AppViewState, client: GatewayBrowserClient): TemplateResult | null {
  consumeForgeLink(state);
  const f = getForgeState(state);
  if (!f.runId && f.stage === "app" && f.mode === "builder") return null;
  if (f.available === null && !f.loading) queueMicrotask(() => void loadForgeRuns(state, client));
  const gallery = f.mode === "forge" && !f.runId;
  // Live always offers what is being built right now: open it when nothing is picked, offer it next to a finished run.
  if (f.stage === "live" && !gallery && f.available && !f.loading && Date.now() - f.loadedAt > 30_000) queueMicrotask(() => void loadForgeRuns(state, client));
  const building = f.stage === "live" && !gallery ? nextLiveRun(f.runs, f.runId ?? "") : null;
  if (building && !f.runId) queueMicrotask(() => { if (!f.runId && f.stage === "live") selectForgeRun(state, building, "live"); });
  const ws = getWorkspaceState(state);
  const ticket = ws.previewTicket;
  const run = activeForgeRun(state);
  const selected = ws.workspaces.find((w) => w.id === ws.selectedId) ?? null;

  const onOpenRun = (e: CustomEvent<{ runId: string; stage?: ForgeStage }>) => {
    void loadForgeRuns(state, client, { force: true }).then(() => selectForgeRun(state, e.detail.runId, e.detail.stage ?? "live"));
  };
  const onImported = (e: CustomEvent<{ runId: string }>) => {
    void loadForgeRuns(state, client, { force: true }).then(() => selectForgeRun(state, e.detail.runId, "live"));
  };

  let body: TemplateResult;
  if (f.available === false) {
    body = html`<div class="ws-forge-empty"><div class="ws-forge-empty-card">
      <span class="ws-empty-icon" aria-hidden="true">${icons.sparkles}</span>
      <strong>UI Forge isn't on this machine</strong>
      <span>Live and Replay follow UI Forge runs. Set <code>UI_FORGE_ROOT</code> for the gateway (default ~/ui-forge).${f.error ? html`<br /><small>${f.error}</small>` : nothing}</span>
    </div></div>`;
  } else if (gallery) {
    body = renderForgeGallery(state, client);
  } else if (f.stage === "app" && f.runId) {
    const src = siteSrc(run, ticket);
    const width = ws.previewDevice === "mobile" ? "390px" : ws.previewDevice === "tablet" ? "834px" : "100%";
    body = src
      ? html`<section class="ws-forge-build" aria-label="Built site">
          <div class="wf-frame"><iframe title="UI Forge site preview" style="width:${width}" src=${src}></iframe></div>
        </section>`
      : f.available === null
        ? html`<div class="ws-forge-empty"><div class="ws-forge-empty-card"><span>Loading the site…</span></div></div>`
        : html`<div class="ws-forge-empty"><div class="ws-forge-empty-card"><strong>${run?.live ? "The site isn't ready to show yet" : "This build stopped before it made a site"}</strong><span>${run?.live ? "Watch it being built in Live." : "Live shows how far it got."}</span>
            <button class="wf-btn" @click=${() => setForgeStage(state, "live")}>Open Live</button></div></div>`;
  } else if (f.stage === "live") {
    body = f.runId
      ? html`<ib-ws-forge-live .client=${client} .runId=${f.runId} .ticket=${ticket} @forge-snapshot=${(e: CustomEvent<{ phase: string }>) => followNextRun(state, client, e.detail.phase)}></ib-ws-forge-live>`
      : renderPickRun(state, "live");
  } else {
    body = f.runId
      ? html`<ib-ws-forge-replay .client=${client} .runId=${f.runId} .runTitle=${run?.title ?? ""} .ticket=${ticket}></ib-ws-forge-replay>`
      : html`<ib-ws-forge-replay .client=${client} .directoryId=${selected?.id ?? ""} .directoryName=${selected?.name ?? ""} .ticket=${ticket}
          @forge-imported=${onImported} @forge-open-run=${onOpenRun}></ib-ws-forge-replay>`;
  }
  const other = building && f.runId && run && !run.live ? f.runs.find((r) => r.id === building) : null;
  return html`<main class="ws-forge-body" data-testid="workspace-forge-stage" data-stage=${f.stage}>
    ${other ? html`<button class="ws-forge-now" data-testid="workspace-forge-now" @click=${() => selectForgeRun(state, other.id, "live")}><span class="ws-live-dot"></span><span>${other.title} is being built now</span><b>Watch</b></button>` : nothing}
    ${run && f.mode === "forge" ? renderProjectBar(state, client, run) : nothing}
    ${run && f.reportOpen ? html`<div class="wf-split">${body}${renderForgeReport(state, run)}</div>` : body}</main>`;
}

function siteSrc(run: ForgeRunSummary | null, ticket: string | null): string | null {
  // siteUrl is absent on a gateway from before the site route
  return forgeSrc(run?.siteUrl ?? (run?.hasBuild ? `/api/workspace/forge/${encodeURIComponent(run.id)}/file/app/dist/index.html` : null), ticket);
}

// ── Gallery ─────────────────────────────────────────────────────────

let galleryTimer: ReturnType<typeof setTimeout> | null = null;

function renderForgeGallery(state: AppViewState, client: GatewayBrowserClient): TemplateResult {
  const f = getForgeState(state);
  // Covers and badges move while something is being built.
  if (!galleryTimer && f.projects.some((p) => p.live)) {
    galleryTimer = setTimeout(() => {
      galleryTimer = null;
      if (f.mode === "forge" && !f.runId && (state as unknown as { tab?: string }).tab === "workspace") void loadForgeRuns(state, client, { force: true });
    }, 12_000);
  }
  const projects = searchForgeProjects(f.projects, f.runs, f.filter);
  return html`<div class="wf-gallery" data-testid="workspace-forge-gallery">
    ${renderNewSite(state, client)}
    <div class="wf-head">
      <h2>Your sites</h2>
      ${f.projects.length > 4
        ? html`<input class="wf-search" type="search" aria-label="Search sites" placeholder="Search sites" .value=${f.filter} @input=${(e: Event) => { f.filter = (e.target as HTMLInputElement).value; state.requestUpdate?.(); }} />`
        : nothing}
    </div>
    ${projects.length
      ? html`<div class="wf-grid">${projects.map((p) => renderProjectCard(state, p))}</div>`
      : html`<p class="wf-note">${f.available === null ? "Loading your sites…" : f.projects.length ? `No site matches “${f.filter.trim()}”.` : "No sites yet. Describe one above and UI Forge builds it on this computer."}</p>`}
  </div>`;
}

function renderProjectCard(state: AppViewState, p: ForgeProject): TemplateResult {
  const f = getForgeState(state);
  const run = f.runs.find((r) => r.id === p.coverRunId);
  const src = forgeSrc(run?.thumbUrl, getWorkspaceState(state).previewTicket);
  return html`<button class="wf-card" data-testid="workspace-forge-card" data-run-id=${p.coverRunId} @click=${() => openForgeProject(state, p)}>
    ${src ? html`<img class="wf-shot" src=${src} alt="" loading="lazy" />` : html`<span class="wf-shot">No screenshot yet</span>`}
    <span class="wf-card-text">
      <span class="wf-card-title"><span>${p.title}</span>${p.live ? html`<span class="ws-forge-badge ws-forge-badge--live"><span class="ws-live-dot"></span>LIVE</span>` : nothing}</span>
      <span class="wf-card-meta">
        <span>${run ? phaseLabel(run) : ""}</span>
        ${p.versions.length > 1 ? html`<span>${p.versions.length} versions</span>` : nothing}
        <span>${shortDate(p.created)}</span>
        ${run?.best?.overall != null ? html`<span class="wf-score" title="Judge's score out of 100">${Math.round(run.best.overall)}/100</span>` : nothing}
      </span>
    </span>
  </button>`;
}

function renderNewSite(state: AppViewState, client: GatewayBrowserClient): TemplateResult {
  const f = getForgeState(state);
  const busy = f.starting || f.job?.state === "preparing";
  const building = f.projects.find((p) => p.live);
  return html`<form class="wf-new" data-testid="workspace-forge-new" @submit=${(e: Event) => { e.preventDefault(); void startForgeBuild(state, client); }}>
    <textarea aria-label="Describe the site" placeholder="Describe the site: what the business does, the pages and the look" .value=${f.draft.brief}
      @input=${(e: Event) => { f.draft.brief = (e.target as HTMLTextAreaElement).value; state.requestUpdate?.(); }}></textarea>
    <div class="wf-new-row">
      <input type="url" aria-label="Reference link" placeholder="Reference link (optional)" .value=${f.draft.ref}
        @input=${(e: Event) => { f.draft.ref = (e.target as HTMLInputElement).value; }} />
      <div class="ws-stage-toggle" role="group" aria-label="Kind of site">
        ${(["website", "dashboard"] as const).map((t) => html`<button type="button" class=${f.draft.type === t ? "on" : ""} aria-pressed=${String(f.draft.type === t)} @click=${() => { f.draft.type = t; state.requestUpdate?.(); }}>${t === "website" ? "Website" : "Dashboard"}</button>`)}
      </div>
      <button class="wf-btn wf-btn--main" type="submit" data-testid="workspace-forge-start" ?disabled=${busy || Boolean(building) || !f.draft.brief.trim()}>${f.starting ? "Starting…" : "Build site"}</button>
    </div>
    ${f.startError ? html`<div class="wf-err" role="alert">${f.startError}</div>` : nothing}
    ${f.job?.state === "preparing"
      ? html`<div class="wf-note" role="status"><span class="ws-live-dot"></span>Studying the reference. Live opens when the build starts.</div>`
      : building
        ? html`<div class="wf-note"><span class="ws-live-dot"></span>${building.title} is being built. You can start the next one when it finishes.<button type="button" class="wf-link" @click=${() => openForgeProject(state, building)}>Watch</button></div>`
        : nothing}
  </form>`;
}

// ── One build ───────────────────────────────────────────────────────

function renderProjectBar(state: AppViewState, client: GatewayBrowserClient, run: ForgeRunSummary): TemplateResult {
  const f = getForgeState(state);
  const ws = getWorkspaceState(state);
  const project = projectOfRun(f, run.id);
  const src = siteSrc(run, ws.previewTicket);
  return html`<div class="wf-bar" data-testid="workspace-forge-bar">
    <button class="wf-btn" data-testid="workspace-forge-back" @click=${() => { setForgeMode(state, "forge"); void loadForgeRuns(state, client); }}>${icons.arrowLeft}All sites</button>
    <strong>${project?.title ?? run.title}</strong>
    ${project && project.versions.length > 1
      ? html`<select aria-label="Version" data-testid="workspace-forge-version" @change=${(e: Event) => selectForgeRun(state, (e.target as HTMLSelectElement).value)}>
          ${project.versions.map((v) => {
            const r = f.runs.find((x) => x.id === v.runId);
            return html`<option value=${v.runId} ?selected=${v.runId === run.id}>${v.label}${r ? ` · ${phaseLabel(r)}` : ""}${r?.best?.overall != null ? ` · ${Math.round(r.best.overall)}` : ""}</option>`;
          })}
        </select>`
      : nothing}
    ${run.best?.overall != null ? html`<span class="wf-score" style="margin:0" title="Judge's score out of 100">${Math.round(run.best.overall)}/100</span>` : nothing}
    <span style="flex:1"></span>
    ${f.openError ? html`<span class="wf-err" role="alert">${f.openError}</span>` : nothing}
    ${f.stage === "app" && src
      ? html`<div class="ws-device-toggle wf-device" aria-label="Preview width">
            <button class=${ws.previewDevice === "desktop" ? "on" : ""} title="Desktop" aria-label="Desktop" @click=${() => setPreviewDevice(state, "desktop")}>${icons.monitor}</button>
            <button class=${ws.previewDevice === "tablet" ? "on" : ""} title="Tablet" aria-label="Tablet" @click=${() => setPreviewDevice(state, "tablet")}>${icons.layout}</button>
            <button class=${ws.previewDevice === "mobile" ? "on" : ""} title="Phone" aria-label="Phone" @click=${() => setPreviewDevice(state, "mobile")}>${icons.smartphone}</button>
          </div>
          <a class="wf-btn" href=${src} target="_blank" rel="noopener" title="Open the site in a new tab">${icons.externalLink}Open</a>`
      : nothing}
    ${run.source === "workspace" || run.source === "external"
      ? nothing
      : html`<button class="wf-btn ${f.reportOpen ? "on" : ""}" aria-pressed=${String(f.reportOpen)} data-testid="workspace-forge-report" @click=${() => void toggleForgeReport(state, client)}>${icons.fileText}Report</button>
          <button class="wf-btn wf-btn--main" data-testid="workspace-forge-open-app" title="Keep editing this site with the coding agent" ?disabled=${f.opening || run.live || !run.hasBuild} @click=${() => void openRunInBuilder(state, client, run)}>${f.opening ? "Opening…" : "Open in App Builder"}</button>`}
  </div>`;
}

function renderForgeReport(state: AppViewState, run: ForgeRunSummary): TemplateResult {
  const f = getForgeState(state);
  const md = f.report?.runId === run.id ? f.report.markdown : undefined;
  const score = (n: number | null | undefined) => (n == null ? "–" : n.toFixed(1));
  return html`<aside class="wf-report" aria-label="Build report" data-testid="workspace-forge-report-panel">
    <h3>Scores</h3>
    ${run.rounds?.length
      ? html`<table>
          <thead><tr><th>Round</th><th>Local judge</th><th>Independent</th></tr></thead>
          <tbody>${run.rounds.map((r) => html`<tr><td>${r.round}${r.round === run.best?.round ? " (best)" : ""}</td><td>${score(r.overall)}</td><td>${score(r.independent)}</td></tr>`)}</tbody>
        </table>`
      : html`<p class="wf-note">This build has not been scored.</p>`}
    ${md === undefined
      ? html`<p class="wf-note">Loading the report…</p>`
      : md === null
        ? html`<p class="wf-note">The full report is written when a build finishes.</p>`
        : html`<div class="wf-report-md">${unsafeHTML(toSanitizedMarkdownHtml(md))}</div>`}
  </aside>`;
}

/** Register the build's app folder as a normal app (the "+ Add app" RPC) and switch to it. */
async function openRunInBuilder(state: AppViewState, client: GatewayBrowserClient, run: ForgeRunSummary): Promise<void> {
  const f = getForgeState(state);
  if (f.opening) return;
  f.opening = true;
  f.openError = null;
  state.requestUpdate?.();
  try {
    const app = await client.request<{ path: string; name: string }>("workspace.forge.openApp", { runId: run.id });
    const ws = getWorkspaceState(state);
    // Another device may have added this app since the list was read; a folder can only be added once.
    await loadWorkspaces(state, client);
    let id = ws.workspaces.find((w) => w.path === app.path && !w.peerId)?.id;
    if (!id) {
      id = (await client.request<{ id: string }>("directories.create", { path: app.path, name: app.name, tags: ["ui-forge"], active: true })).id;
      await loadWorkspaces(state, client);
    }
    setForgeMode(state, "builder");
    await selectWorkspace(state, client, id, { explicit: true });
  } catch (err) {
    f.openError = err instanceof Error ? err.message : String(err);
  } finally {
    f.opening = false;
    state.requestUpdate?.();
  }
}

/** When the run on screen is finished, look for the next site being built and move to it. */
let followTimer: ReturnType<typeof setInterval> | null = null;
function followNextRun(state: AppViewState, client: GatewayBrowserClient, phase: string): void {
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  const f = getForgeState(state);
  // only continue from a run that was watched while it was building; opening an old run stays on that run
  if (phase !== "done") {
    watchedRun = f.runId;
    return;
  }
  if (!f.runId || watchedRun !== f.runId) return;
  const from = f.runId;
  followTimer = setInterval(() => {
    const stop = () => {
      if (followTimer) clearInterval(followTimer);
      followTimer = null;
    };
    if (f.runId !== from || f.stage !== "live") return stop();
    void loadForgeRuns(state, client, { force: true }).then(() => {
      const next = nextLiveRun(f.runs, from);
      if (!next || f.runId !== from || f.stage !== "live") return;
      stop();
      selectForgeRun(state, next, "live");
    });
  }, 12_000);
}
let watchedRun: string | null = null;

function renderPickRun(state: AppViewState, stage: ForgeStage): TemplateResult {
  const f = getForgeState(state);
  const runs = [...f.runs].sort((a, b) => Number(b.live) - Number(a.live)).slice(0, 6);
  return html`<div class="ws-forge-empty"><div class="ws-forge-empty-card">
    <span class="ws-empty-icon" aria-hidden="true">${icons.activity}</span>
    <strong>Pick a run to follow</strong>
    <span>Live streams a UI Forge run as it builds: every agent action, the judge's scores per round, screenshots with slot boxes and the live build. Runs are also in the app picker under <em>UI Forge</em>.</span>
    <div class="ws-forge-runlist">
      ${runs.map(
        (r) => html`<button data-testid="workspace-forge-pick" @click=${() => selectForgeRun(state, r.id, stage)}>
          ${r.live ? html`<span class="ws-live-dot" style="width:7px;height:7px;border-radius:50%;background:#5ee0a1;flex:none"></span>` : icons.sparkles}
          <span>${r.title}</span>${runBadges(r)}
        </button>`,
      )}
      ${f.runs.length === 0 ? html`<span style="font-size:11px;opacity:.6">${f.loading ? "Loading runs…" : "No UI Forge runs yet."}</span>` : nothing}
    </div>
  </div></div>`;
}
