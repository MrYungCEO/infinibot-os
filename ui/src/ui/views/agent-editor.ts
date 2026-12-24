/**
 * Full agent editor for the Agents page (agents-premium.ts).
 *
 *   ┌ header: avatar · name · dirty · Discard · Save ───────────────────────┐
 *   │ section nav │ section form (Identity, Prompt, Brain, Tools, …) │ live  │
 *   │             │                                                  │ "what │
 *   │             │                                                  │ it can│
 *   │             │                                                  │ do"   │
 *   └─────────────┴──────────────────────────────────────────────────┴───────┘
 *
 * Also owns the page-level editor surfaces: the "New agent" templates
 * gallery, Import / Export, delete + archive confirmations, the grid's
 * Select mode with its bulk-edit bar, and the post-save toast with Undo.
 *
 * Backend: agents.editor.* via controllers/agent-editor.ts. When the gateway
 * predates those RPCs the editor shows "Editor needs the latest gateway"
 * instead of failing.
 */
import "./voice-persona-panel.js";
import { html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";
import type { AppViewState } from "../app-view-state";
import type { GatewayBrowserClient } from "../gateway";
import { deleteAgentEntry, loadAgentsList } from "../controllers/agents-management";
import {
  AGENT_ID_RE,
  applyPreset,
  avatarFileProblem,
  bindingsChanged,
  buildPatch,
  categoryLabel,
  categoryOf,
  CODER_BACKEND_CLI,
  CODER_BACKENDS,
  detectPreset,
  diffStats,
  downloadJson,
  editorRpc,
  groupToolsByCategory,
  HEX_RE,
  isUnknownMethodError,
  issuesAt,
  issuesBySection,
  issuesFromError,
  lineDiff,
  moveItem,
  ORCHESTRATION_GROUP,
  orchestrationOn,
  readFileAsDataUri,
  readModel,
  readTools,
  setOrchestration,
  setSharedRoomsOrchestration,
  setToolMark,
  toggleIn,
  toolMark,
  uniqueAgentId,
  writeModel,
  type AgentEntry,
  type AgentTemplate,
  type Binding,
  type BulkOp,
  type BulkResult,
  type EditorCatalog,
  type EditorGetResult,
  type EditorSection,
  type EffectivePreview,
  type Issue,
  type ToolMark,
  type ToolsConfig,
} from "../controllers/agent-editor";

// ─── Context passed in by the Agents page ────────────────────────────────

export interface AgentEditorCtx {
  state: AppViewState;
  client: GatewayBrowserClient;
  rerender: () => void;
  /** Select (open the drawer of) an agent, or null to close it. */
  select: (id: string | null) => void;
}

// ─── Icons ───────────────────────────────────────────────────────────────

const ic = (d: SVGTemplateResult, size = 16) =>
  html`<svg viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** Built-in agent icons (identity.icon). Names match the gateway templates. */
export const AGENT_ICONS: Record<string, SVGTemplateResult> = {
  spark: svg`<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z"/><path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>`,
  search: svg`<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>`,
  code: svg`<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>`,
  chat: svg`<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>`,
  chart: svg`<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>`,
  pen: svg`<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>`,
  pulse: svg`<path d="M3 12h4l3-8 4 16 3-8h4"/>`,
  bot: svg`<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 17h6"/>`,
  shield: svg`<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>`,
  globe: svg`<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>`,
  bolt: svg`<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>`,
  brain: svg`<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h0a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3z"/><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h0a3 3 0 0 1-3-3"/>`,
  briefcase: svg`<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>`,
  book: svg`<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>`,
  megaphone: svg`<path d="M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M17 8a5 5 0 0 1 0 8"/>`,
  wrench: svg`<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>`,
};

const I = {
  close: ic(svg`<path d="M18 6L6 18M6 6l12 12"/>`),
  plus: ic(svg`<path d="M12 5v14M5 12h14"/>`, 14),
  up: ic(svg`<path d="M12 19V5M6 11l6-6 6 6"/>`, 13),
  down: ic(svg`<path d="M12 5v14M6 13l6 6 6-6"/>`, 13),
  trash: ic(svg`<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>`, 14),
  upload: ic(svg`<path d="M12 16V4M6 10l6-6 6 6M4 20h16"/>`, 14),
  download: ic(svg`<path d="M12 4v12M6 10l6 6 6-6M4 20h16"/>`, 14),
  copy: ic(svg`<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>`, 14),
  archive: ic(svg`<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>`, 14),
  undo: ic(svg`<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>`, 14),
  check: ic(svg`<path d="M5 12l5 5L20 7"/>`, 14),
  warn: ic(svg`<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17h.01"/>`, 14),
  select: ic(svg`<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 12l3 3 5-6"/>`, 14),
  edit: ic(svg`<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>`, 14),
  arrow: ic(svg`<path d="M5 12h14M13 6l6 6-6 6"/>`, 13),
};

const SECTIONS: Array<{ id: EditorSection; label: string; icon: SVGTemplateResult }> = [
  { id: "identity", label: "Identity", icon: svg`<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>` },
  { id: "prompt", label: "Prompt", icon: svg`<path d="M4 6h16M4 12h10M4 18h7"/>` },
  { id: "brain", label: "Brain", icon: AGENT_ICONS.brain },
  { id: "tools", label: "Tools", icon: AGENT_ICONS.wrench },
  { id: "skills", label: "Skills", icon: AGENT_ICONS.spark },
  { id: "mcp", label: "MCP servers", icon: svg`<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><path d="M7 7h.01M7 17h.01"/>` },
  { id: "channels", label: "Channels", icon: AGENT_ICONS.chat },
  { id: "memory", label: "Memory", icon: AGENT_ICONS.book },
  { id: "delegation", label: "Delegation", icon: svg`<circle cx="12" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="M12 7v4M12 11l-6 6M12 11l6 6"/>` },
  { id: "schedules", label: "Schedules", icon: svg`<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>` },
  { id: "limits", label: "Limits", icon: svg`<path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 12l6-6"/>` },
  { id: "voice", label: "Voice", icon: svg`<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>` },
  { id: "workspace", label: "Workspace", icon: svg`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>` },
  { id: "approvals", label: "Approvals", icon: AGENT_ICONS.shield },
  { id: "history", label: "History", icon: svg`<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>` },
];

const SWATCHES = ["#d4af37", "#f59e0b", "#ef4444", "#ec4899", "#a855f7", "#5b8def", "#06b6d4", "#22c55e", "#94a3b8"];

// ─── Module state ────────────────────────────────────────────────────────

type Toast = { kind: "ok" | "err"; text: string; undo?: { id: string; auditId: string } };

const ed = {
  open: false,
  id: "",
  loading: false,
  unsupported: false,
  loadError: "",
  catalog: null as EditorCatalog | null,
  got: null as EditorGetResult | null,
  original: null as AgentEntry | null,
  draft: null as AgentEntry | null,
  bindings: [] as Binding[],
  originalBindings: [] as Binding[],
  section: "identity" as EditorSection,
  errors: [] as Issue[],
  warnings: [] as Issue[],
  preview: null as EffectivePreview | null,
  validating: false,
  validateSeq: 0,
  saving: false,
  saveIssues: [] as Issue[],
  toolQuery: "",
  skillQuery: "",
  cronJobs: null as null | Array<{ id: string; name: string; enabled: boolean; agentId?: string; schedule?: Record<string, unknown>; state?: { nextRunAtMs?: number } }>,
  cronError: "",
  diffFor: null as string | null,
  newBinding: { channel: "", accountId: "", guildId: "", peerKind: "", peerId: "" },
  newFallback: "",
  avatarError: "",
  previewOpen: false,
  /** Raw-config-key → section, for jumping to the first error. */
};

const page = {
  unsupported: false,
  gallery: false,
  galleryName: "",
  galleryId: "",
  galleryIdTouched: false,
  galleryTemplate: "blank",
  galleryBusy: false,
  galleryError: "",
  importResults: null as null | { title: string; results: BulkResult["results"] },
  confirm: null as null | { title: string; body: string; action: string; danger?: boolean; run: () => Promise<void> },
  confirmBusy: false,
  selectMode: false,
  selected: new Set<string>(),
  bulkOp: "preset" as "preset" | "addGroup" | "deny" | "model" | "department" | "archive" | "restore",
  bulkValue: "",
  bulkBusy: false,
  toast: null as Toast | null,
};

let ctx: AgentEditorCtx | null = null;
let validateTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

const rr = () => ctx?.rerender();

function toast(t: Toast, ms = 7_000) {
  page.toast = t;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    page.toast = null;
    rr();
  }, ms);
  rr();
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let catalogInflight: Promise<EditorCatalog | null> | null = null;
let catalogFailedAt = 0;

async function ensureCatalog(client: GatewayBrowserClient): Promise<EditorCatalog | null> {
  if (ed.catalog) return ed.catalog;
  if (catalogInflight) return catalogInflight;
  // Don't hammer an old gateway (or a failing one) on every render.
  if (page.unsupported || Date.now() - catalogFailedAt < 15_000) return null;
  catalogInflight = loadCatalog(client).finally(() => { catalogInflight = null; });
  return catalogInflight;
}

async function loadCatalog(client: GatewayBrowserClient): Promise<EditorCatalog | null> {
  try {
    ed.catalog = await editorRpc.catalog(client);
    page.unsupported = false;
  } catch (e) {
    if (isUnknownMethodError(e)) page.unsupported = true;
    catalogFailedAt = Date.now();
    ed.catalog = null;
  }
  return ed.catalog;
}

async function reloadRoster() {
  if (!ctx) return;
  await loadAgentsList(ctx.state, ctx.client);
  // Agent ids / departments changed: refresh the catalog, keeping the old one
  // on screen until the new one arrives (never leave the editor without it).
  const prev = ed.catalog;
  const next = await loadCatalog(ctx.client);
  if (!next && prev) ed.catalog = prev;
  rr();
}

// ─── Public API used by agents-premium.ts ────────────────────────────────

export function bindAgentEditor(c: AgentEditorCtx) {
  ctx = c;
}

export function agentEditorPageState() {
  return page;
}

export function isEditorOpen() {
  return ed.open;
}

export function isSelectMode() {
  return page.selectMode;
}

export function isBulkSelected(id: string) {
  return page.selected.has(id);
}

export function toggleBulkSelected(id: string) {
  if (page.selected.has(id)) page.selected.delete(id);
  else page.selected.add(id);
  rr();
}

export function setSelectMode(on: boolean) {
  page.selectMode = on;
  if (!on) page.selected.clear();
  rr();
}

/** Open the full editor for one agent. */
export async function openAgentEditor(id: string, section: EditorSection = "identity") {
  if (!ctx) return;
  const client = ctx.client;
  Object.assign(ed, {
    open: true,
    id,
    loading: true,
    unsupported: false,
    loadError: "",
    got: null,
    original: null,
    draft: null,
    bindings: [],
    originalBindings: [],
    section,
    errors: [],
    warnings: [],
    preview: null,
    saveIssues: [],
    toolQuery: "",
    skillQuery: "",
    cronJobs: null,
    cronError: "",
    diffFor: null,
    newFallback: "",
    avatarError: "",
  });
  rr();
  try {
    const [got] = await Promise.all([editorRpc.get(client, id), ensureCatalog(client)]);
    if (ed.id !== id) return;
    adopt(got);
  } catch (e) {
    if (ed.id !== id) return;
    if (isUnknownMethodError(e)) {
      ed.unsupported = true;
      page.unsupported = true;
    } else ed.loadError = errText(e);
  } finally {
    if (ed.id === id) ed.loading = false;
    rr();
  }
  void loadCron(client, id);
}

function adopt(got: EditorGetResult) {
  ed.got = got;
  ed.original = structuredClone(got.agent);
  ed.draft = structuredClone(got.agent);
  ed.originalBindings = structuredClone(got.bindings ?? []);
  ed.bindings = structuredClone(got.bindings ?? []);
  ed.preview = got.preview ?? null;
  ed.errors = [];
  ed.warnings = [];
  ed.saveIssues = [];
}

async function loadCron(client: GatewayBrowserClient, id: string) {
  try {
    const res = (await client.request("cron.list", { includeDisabled: true })) as { jobs?: typeof ed.cronJobs };
    if (ed.id !== id) return;
    ed.cronJobs = (res?.jobs ?? []).filter((j) => (j.agentId ?? "main") === id || j.agentId === id);
  } catch (e) {
    ed.cronError = errText(e);
    ed.cronJobs = [];
  }
  rr();
}

function isDirty(): boolean {
  if (!ed.original || !ed.draft) return false;
  return Object.keys(buildPatch(ed.original, ed.draft)).length > 0 || bindingsChanged(ed.originalBindings, ed.bindings);
}

function closeEditor(force = false) {
  if (!force && isDirty() && !confirm("Discard your unsaved changes to this agent?")) return;
  ed.open = false;
  ed.id = "";
  if (validateTimer) clearTimeout(validateTimer);
  rr();
}

// ─── Draft edits + live validation ───────────────────────────────────────

function set(key: string, value: unknown) {
  if (!ed.draft) return;
  if (value === undefined || value === null || value === "") delete ed.draft[key];
  else ed.draft[key] = value;
  scheduleValidate();
  rr();
}

function obj(key: string): Record<string, unknown> {
  const v = ed.draft?.[key];
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function setIn(key: string, sub: string, value: unknown) {
  const next = { ...obj(key) };
  if (value === undefined || value === null || value === "") delete next[sub];
  else next[sub] = value;
  set(key, Object.keys(next).length ? next : undefined);
}

function scheduleValidate() {
  if (validateTimer) clearTimeout(validateTimer);
  ed.validating = true;
  validateTimer = setTimeout(() => void runValidate(), 400);
}

async function runValidate() {
  if (!ctx || !ed.original || !ed.draft) return;
  const seq = ++ed.validateSeq;
  const id = ed.id;
  const patch = buildPatch(ed.original, ed.draft);
  const bindings = bindingsChanged(ed.originalBindings, ed.bindings) ? ed.bindings : undefined;
  try {
    const r = await editorRpc.validate(ctx.client, id, patch, bindings);
    if (seq !== ed.validateSeq || id !== ed.id) return;
    ed.errors = r.errors ?? [];
    ed.warnings = r.warnings ?? [];
    if (r.preview) ed.preview = r.preview;
    ed.saveIssues = [];
  } catch (e) {
    if (seq !== ed.validateSeq) return;
    ed.errors = [{ path: "", message: `Couldn't check the changes: ${errText(e)}` }];
  } finally {
    if (seq === ed.validateSeq) ed.validating = false;
    rr();
  }
}

async function save() {
  if (!ctx || !ed.original || !ed.draft || !ed.got || ed.saving) return;
  const patch = buildPatch(ed.original, ed.draft);
  const bindings = bindingsChanged(ed.originalBindings, ed.bindings) ? ed.bindings : undefined;
  if (!Object.keys(patch).length && !bindings) return;
  ed.saving = true;
  rr();
  try {
    const res = await editorRpc.save(ctx.client, ed.id, patch, ed.got.hash, bindings);
    ed.got = { ...ed.got, agent: res.agent, hash: res.hash, bindings: bindings ?? ed.originalBindings };
    ed.original = structuredClone(res.agent);
    ed.draft = structuredClone(res.agent);
    ed.originalBindings = structuredClone(ed.bindings);
    if (res.preview) ed.preview = res.preview;
    ed.warnings = res.warnings ?? [];
    ed.errors = [];
    ed.saveIssues = [];
    toast({ kind: "ok", text: "Saved — live on the next message (no restart)", undo: res.auditId ? { id: ed.id, auditId: res.auditId } : undefined });
    void refreshGet();
    void reloadRoster();
  } catch (e) {
    ed.saveIssues = issuesFromError(e);
    const general = ed.saveIssues.find((i) => !i.path);
    toast({ kind: "err", text: general?.message ?? "Couldn't save — fix the highlighted fields." });
  } finally {
    ed.saving = false;
    rr();
  }
}

/** Refresh history / prompt versions without touching the draft. */
async function refreshGet() {
  if (!ctx || !ed.id) return;
  try {
    const got = await editorRpc.get(ctx.client, ed.id);
    if (!ed.got || got.agent.id !== ed.id) return;
    ed.got = { ...ed.got, promptVersions: got.promptVersions, audit: got.audit, hash: isDirty() ? ed.got.hash : got.hash };
    rr();
  } catch {
    /* history refresh is best-effort */
  }
}

async function reloadFromServer() {
  if (!ctx || !ed.id) return;
  try {
    adopt(await editorRpc.get(ctx.client, ed.id));
  } catch (e) {
    toast({ kind: "err", text: errText(e) });
  }
  rr();
}

async function undo(id: string, auditId?: string) {
  if (!ctx) return;
  try {
    await editorRpc.undo(ctx.client, id, auditId);
    toast({ kind: "ok", text: "Undone — the previous version is live again." });
    if (ed.open && ed.id === id) await reloadFromServer();
    await reloadRoster();
  } catch (e) {
    toast({ kind: "err", text: errText(e) });
  }
}

// ─── Field helpers ───────────────────────────────────────────────────────

function allIssues(): Issue[] {
  return [...ed.errors, ...ed.saveIssues];
}

function fieldErr(path: string) {
  const msgs = issuesAt(allIssues(), path);
  const warns = issuesAt(ed.warnings, path);
  if (!msgs.length && !warns.length) return nothing;
  return html`${msgs.map((m) => html`<div class="age-err" role="alert">${I.warn}<span>${m}</span></div>`)}${warns.map((m) => html`<div class="age-warnline">${m}</div>`)}`;
}

function textField(label: string, path: string, value: string, onInput: (v: string) => void, opts: { placeholder?: string; hint?: string; mono?: boolean; type?: string } = {}) {
  const bad = issuesAt(allIssues(), path).length > 0;
  return html`<label class="age-field ${bad ? "is-bad" : ""}">
    <span class="age-label">${label}</span>
    <input class="age-input ${opts.mono ? "is-mono" : ""}" type=${opts.type ?? "text"} .value=${value} placeholder=${opts.placeholder ?? ""}
      aria-invalid=${bad ? "true" : "false"} @input=${(e: Event) => onInput((e.target as HTMLInputElement).value)} />
    ${opts.hint ? html`<span class="age-hint">${opts.hint}</span>` : nothing}
    ${fieldErr(path)}
  </label>`;
}

function seg<T extends string>(value: T, options: Array<{ v: T; label: string; title?: string }>, onPick: (v: T) => void, label: string) {
  return html`<div class="age-seg" role="radiogroup" aria-label=${label}>
    ${options.map((o) => html`<button type="button" role="radio" aria-checked=${value === o.v} class=${value === o.v ? "on" : ""} title=${o.title ?? ""}
      @click=${() => onPick(o.v)}>${o.label}</button>`)}
  </div>`;
}

function toggle(on: boolean, label: string, sub: string, onChange: (v: boolean) => void) {
  return html`<label class="age-toggle">
    <input type="checkbox" .checked=${on} @change=${(e: Event) => onChange((e.target as HTMLInputElement).checked)} />
    <span class="age-switch" aria-hidden="true"></span>
    <span class="age-toggle-text"><b>${label}</b>${sub ? html`<small>${sub}</small>` : nothing}</span>
  </label>`;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function fmtTs(ts: number) {
  try {
    return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return String(ts);
  }
}

// ─── Editor shell ────────────────────────────────────────────────────────

export function renderAgentEditorLayer(): TemplateResult {
  return html`
    <style>${AGE_CSS}</style>
    ${ed.open ? renderEditor() : nothing}
    ${page.gallery ? renderGallery() : nothing}
    ${page.importResults ? renderImportResults() : nothing}
    ${page.confirm ? renderConfirm() : nothing}
    ${page.selectMode ? renderBulkBar() : nothing}
    ${page.toast ? renderToast() : nothing}
  `;
}

function avatarPreview(draft: AgentEntry | null, size = 56) {
  const identity = (draft?.identity ?? {}) as Record<string, unknown>;
  const color = HEX_RE.test(str(identity.color)) ? str(identity.color) : "";
  const avatar = str(identity.avatar);
  const iconName = str(identity.icon);
  const name = str(draft?.name) || str(draft?.id) || ed.id || "?";
  const style = color ? `--age-c:${color}` : "";
  return html`<span class="age-av" style="width:${size}px;height:${size}px;${style}" aria-hidden="true">
    ${avatar && (avatar.startsWith("data:") || /^https?:/.test(avatar))
      ? html`<img src=${avatar} alt="" />`
      : AGENT_ICONS[iconName]
        ? ic(AGENT_ICONS[iconName], Math.round(size * 0.46))
        : html`<span class="age-mono">${name.slice(0, 1).toUpperCase()}</span>`}
  </span>`;
}

function renderEditor() {
  const draft = ed.draft;
  const dirty = isDirty();
  const issues = allIssues();
  const bySection = issuesBySection(issues);
  const hasErrors = issues.length > 0;
  const name = str(draft?.name) || ed.id;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeEditor();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (dirty && !hasErrors && !ed.validating) void save();
    }
  };
  return html`
    <div class="age-scrim" @click=${() => closeEditor()}></div>
    <section class="age-modal" role="dialog" aria-modal="true" aria-label="Customize ${name}" data-agent-editor=${ed.id} @keydown=${onKey}>
      <header class="age-head">
        ${avatarPreview(draft, 44)}
        <div class="age-head-id">
          <div class="age-eyebrow">Customize agent</div>
          <h2>${name}${dirty ? html`<span class="age-dirty" title="Unsaved changes">Unsaved</span>` : nothing}</h2>
          <div class="age-head-sub"><code>${ed.id}</code>${ed.got?.plugin ? html` · from the ${ed.got.plugin} plugin` : nothing}${ed.got?.seedManaged ? html` · roster-managed (editing makes it yours)` : nothing}</div>
        </div>
        <div class="age-head-actions">
          ${ed.validating && dirty ? html`<span class="age-checking">Checking…</span>` : nothing}
          <button class="agp-btn" ?disabled=${!dirty || ed.saving} @click=${() => {
            if (!ed.original) return;
            ed.draft = structuredClone(ed.original);
            ed.bindings = structuredClone(ed.originalBindings);
            ed.errors = [];
            ed.saveIssues = [];
            scheduleValidate();
            rr();
          }}>Discard</button>
          <button class="agp-btn agp-primary" data-agent-editor-save ?disabled=${!dirty || hasErrors || ed.saving || ed.validating}
            title=${hasErrors ? "Fix the highlighted fields first" : dirty ? "Save (Ctrl+S)" : "No changes yet"} @click=${() => void save()}>
            ${ed.saving ? "Saving…" : "Save"}</button>
          <button class="agp-btn agp-icon" aria-label="Close editor" @click=${() => closeEditor()}>${I.close}</button>
        </div>
      </header>
      ${ed.loading
        ? html`<div class="age-state"><div class="agp-spinner"></div><p>Loading ${ed.id}…</p></div>`
        : ed.unsupported
          ? renderUnsupported()
          : ed.loadError || !draft
            ? html`<div class="age-state"><p class="age-bad">Couldn't open this agent: ${ed.loadError || "not found"}</p><button class="agp-btn" @click=${() => void openAgentEditor(ed.id, ed.section)}>Try again</button></div>`
            : html`
              <div class="age-body">
                <nav class="age-nav" aria-label="Editor sections">
                  ${SECTIONS.map((s) => {
                    const n = bySection.get(s.id) ?? 0;
                    return html`<button class=${ed.section === s.id ? "on" : ""} aria-current=${ed.section === s.id ? "page" : "false"}
                      @click=${() => { ed.section = s.id; rr(); }}>${ic(s.icon, 15)}<span>${s.label}</span>${n ? html`<b class="age-nav-err" title="${n} problem${n === 1 ? "" : "s"}">${n}</b>` : nothing}</button>`;
                  })}
                </nav>
                <div class="age-main">
                  ${bySection.get("general") ? html`<div class="age-banner age-banner--bad" role="alert">${issues.filter((i) => !i.path || !SECTIONS.some((s) => s.id === sectionOf(i.path))).map((i) => html`<div>${i.path ? html`<code>${i.path}</code> ` : nothing}${i.message}</div>`)}
                    ${issues.some((i) => /changed somewhere else|stale/i.test(i.message)) ? html`<button class="agp-btn" @click=${() => void reloadFromServer()}>Reload latest</button>` : nothing}</div>` : nothing}
                  ${renderSection(ed.section)}
                </div>
                ${renderPreviewPanel()}
              </div>`}
    </section>
  `;
}

function sectionOf(path: string): EditorSection | null {
  const map = issuesBySection([{ path, message: "" }]);
  const k = [...map.keys()][0];
  return k === "general" ? null : (k as EditorSection);
}

function renderUnsupported() {
  return html`<div class="age-state" data-editor-unsupported>
    <div class="age-banner age-banner--warn">
      <b>Editor needs the latest gateway</b>
      <p>This gateway doesn't have the agent editor yet (agents.editor.*). Update or restart InfiniBot onto the latest build, then open Customize again. The Settings tab in the agent drawer still works meanwhile.</p>
    </div>
  </div>`;
}

function renderSection(s: EditorSection) {
  switch (s) {
    case "identity": return renderIdentity();
    case "prompt": return renderPrompt();
    case "brain": return renderBrain();
    case "tools": return renderTools();
    case "skills": return renderSkills();
    case "mcp": return renderMcp();
    case "channels": return renderChannels();
    case "memory": return renderMemory();
    case "delegation": return renderDelegation();
    case "schedules": return renderSchedules();
    case "limits": return renderLimits();
    case "voice": return renderVoice();
    case "workspace": return renderWorkspace();
    case "approvals": return renderApprovals();
    case "history": return renderHistory();
  }
}

function secHead(title: string, sub: string) {
  return html`<div class="age-sec-head"><h3>${title}</h3><p>${sub}</p></div>`;
}

// ─── Identity ────────────────────────────────────────────────────────────

function renderIdentity() {
  const d = ed.draft!;
  const identity = obj("identity");
  const color = str(identity.color);
  const onFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const problem = avatarFileProblem(file);
    ed.avatarError = problem ?? "";
    if (problem) return rr();
    try {
      setIn("identity", "avatar", await readFileAsDataUri(file));
    } catch (err) {
      ed.avatarError = errText(err);
      rr();
    }
  };
  return html`
    ${secHead("Identity", "How this agent looks and introduces itself across InfiniBot.")}
    <div class="age-identity">
      <div class="age-photo">
        ${avatarPreview(d, 88)}
        <div class="age-photo-actions">
          <label class="agp-btn">${I.upload}<span>Upload photo</span><input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden @change=${onFile} /></label>
          ${identity.avatar ? html`<button class="agp-btn" @click=${() => setIn("identity", "avatar", undefined)}>Remove photo</button>` : nothing}
          <span class="age-hint">PNG, JPEG, WebP, GIF or SVG, up to 500 KB.</span>
          ${ed.avatarError ? html`<div class="age-err">${I.warn}<span>${ed.avatarError}</span></div>` : nothing}
          ${fieldErr("identity.avatar")}
        </div>
      </div>
      <div class="age-grid2">
        ${textField("Name", "name", str(d.name), (v) => set("name", v), { placeholder: "e.g. Research analyst" })}
        ${textField("Role", "role", str(d.role), (v) => set("role", v), { placeholder: "What it does, in a few words" })}
        ${textField("Department", "department", str(d.department), (v) => set("department", v), { placeholder: "e.g. Engineering" })}
        ${textField("Display name in chats", "identity.name", str(identity.name), (v) => setIn("identity", "name", v), { placeholder: "Defaults to the name" })}
      </div>
      <label class="age-field">
        <span class="age-label">Description</span>
        <textarea class="age-input" rows="3" .value=${str(identity.description)} placeholder="One or two sentences shown on its card"
          @input=${(e: Event) => setIn("identity", "description", (e.target as HTMLTextAreaElement).value)}></textarea>
        ${fieldErr("identity.description")}
      </label>
      <div class="age-field">
        <span class="age-label">Icon <small>(shown when there's no photo)</small></span>
        <div class="age-icons" role="radiogroup" aria-label="Icon">
          <button type="button" role="radio" aria-checked=${!identity.icon} class="age-icon-btn ${!identity.icon ? "on" : ""}" title="Initial" @click=${() => setIn("identity", "icon", undefined)}><span class="age-mono">${(str(d.name) || d.id).slice(0, 1).toUpperCase()}</span></button>
          ${Object.entries(AGENT_ICONS).map(([k, p]) => html`<button type="button" role="radio" aria-checked=${identity.icon === k} title=${k}
            class="age-icon-btn ${identity.icon === k ? "on" : ""}" @click=${() => setIn("identity", "icon", k)}>${ic(p, 18)}</button>`)}
        </div>
      </div>
      <div class="age-field">
        <span class="age-label">Colour</span>
        <div class="age-swatches" role="radiogroup" aria-label="Colour">
          ${SWATCHES.map((c) => html`<button type="button" role="radio" aria-checked=${color.toLowerCase() === c} aria-label=${c} title=${c}
            class="age-swatch ${color.toLowerCase() === c ? "on" : ""}" style="--sw:${c}" @click=${() => setIn("identity", "color", c)}></button>`)}
          <input class="age-input age-hex ${color && !HEX_RE.test(color) ? "is-badinput" : ""}" .value=${color} placeholder="#rrggbb" maxlength="7" aria-label="Custom colour hex"
            @input=${(e: Event) => setIn("identity", "color", (e.target as HTMLInputElement).value.trim())} />
          <input type="color" class="age-colorpick" .value=${HEX_RE.test(color) ? color : "#d4af37"} aria-label="Pick a colour"
            @input=${(e: Event) => setIn("identity", "color", (e.target as HTMLInputElement).value)} />
          ${color ? html`<button class="agp-link" @click=${() => setIn("identity", "color", undefined)}>Clear</button>` : nothing}
        </div>
        ${color && !HEX_RE.test(color) ? html`<div class="age-err">${I.warn}<span>Use a 6-digit hex colour like #d4af37.</span></div>` : nothing}
        ${fieldErr("identity.color")}
      </div>
    </div>`;
}

// ─── Prompt ──────────────────────────────────────────────────────────────

function renderPrompt() {
  const d = ed.draft!;
  const prompt = str(d.systemPrompt);
  const templates = ed.catalog?.templates?.filter((t) => t.systemPrompt) ?? [];
  const versions = ed.got?.promptVersions ?? [];
  const restore = async (auditId: string, which?: "previous") => {
    if (!ctx) return;
    if (isDirty() && !confirm("Restoring saves this prompt now and drops your other unsaved edits. Continue?")) return;
    try {
      await editorRpc.restorePrompt(ctx.client, ed.id, auditId, which);
      toast({ kind: "ok", text: "Prompt restored — live on the next message." });
      await reloadFromServer();
      void reloadRoster();
    } catch (e) {
      toast({ kind: "err", text: errText(e) });
    }
  };
  return html`
    ${secHead("System prompt", "The standing instructions this agent follows on every turn. Empty = the default prompt.")}
    <div class="age-row">
      <select class="age-input age-select" aria-label="Start from a template" @change=${(e: Event) => {
        const sel = e.target as HTMLSelectElement;
        const t = templates.find((x) => x.id === sel.value);
        sel.value = "";
        if (!t) return;
        if (prompt.trim() && !confirm(`Replace the current prompt with the "${t.name}" template?`)) return;
        set("systemPrompt", t.systemPrompt);
      }}>
        <option value="">Insert a template…</option>
        ${templates.map((t) => html`<option value=${t.id}>${t.name} — ${t.role}</option>`)}
      </select>
      <span class="age-hint">${prompt.length.toLocaleString()} characters · ${prompt ? prompt.split("\n").length : 0} lines</span>
    </div>
    <textarea class="age-input age-prompt ${issuesAt(allIssues(), "systemPrompt").length ? "is-bad" : ""}" spellcheck="false" .value=${prompt}
      placeholder="You are …" aria-label="System prompt" @input=${(e: Event) => set("systemPrompt", (e.target as HTMLTextAreaElement).value)}></textarea>
    ${fieldErr("systemPrompt")}
    <div class="age-sub-h">Versions</div>
    ${versions.length === 0
      ? html`<p class="age-muted">No saved versions yet. Each prompt save is kept here so you can compare and restore.</p>`
      : html`<div class="age-versions">${versions.map((v, i) => {
          const diff = ed.diffFor === v.auditId ? lineDiff(v.prompt, prompt) : null;
          const st = diffStats(lineDiff(v.prompt, prompt));
          return html`<div class="age-version ${diff ? "open" : ""}">
            <div class="age-version-row">
              <div><b>${i === 0 ? "Latest save" : `Version ${versions.length - i}`}</b><span class="age-muted"> · ${fmtTs(v.ts)}</span>
                <span class="age-diffstat">${st.added || st.removed ? html`<i class="add">+${st.added}</i> <i class="del">−${st.removed}</i> vs editor` : "same as editor"}</span></div>
              <div class="age-version-actions">
                <button class="agp-link" @click=${() => { ed.diffFor = diff ? null : v.auditId; rr(); }}>${diff ? "Hide diff" : "Compare"}</button>
                <button class="agp-link" @click=${() => void restore(v.auditId)}>Restore</button>
                ${v.previous !== v.prompt ? html`<button class="agp-link" title="Restore the prompt from before this save" @click=${() => void restore(v.auditId, "previous")}>Restore the one before</button>` : nothing}
              </div>
            </div>
            ${diff ? html`<pre class="age-diff" aria-label="Changes from this version to the editor">${diff.map((l) => html`<span class="age-dl age-dl--${l.op}">${l.op === "add" ? "+ " : l.op === "del" ? "− " : "  "}${l.text}\n</span>`)}</pre>` : nothing}
          </div>`;
        })}</div>`}`;
}

// ─── Brain ───────────────────────────────────────────────────────────────

function modelOptions(): string[] {
  const avail = ctx?.state.agentsManagementState?.availableModels ?? {};
  const out: string[] = [];
  for (const [p, ids] of Object.entries(avail)) for (const id of ids) out.push(id.includes("/") ? id : `${p}/${id}`);
  return [...new Set(out)].sort();
}

function renderBrain() {
  const d = ed.draft!;
  const type = d.type === "cli" ? "cli" : "native";
  const { primary, fallbacks } = readModel(d.model);
  const options = modelOptions();
  const defModel = ctx?.state.agentsManagementState?.defaultModel ?? "";
  const coders = ed.catalog?.cliCoders ?? [];
  const setModel = (p: string, f: string[]) => set("model", writeModel(p, f));
  const coderBadge = (backend: string) => {
    const c = coders.find((x) => x.backend === backend);
    if (!c) return html`<span class="age-badge">unknown</span>`;
    return c.ready
      ? html`<span class="age-badge age-badge--ok">${I.check}Ready</span>`
      : html`<span class="age-badge age-badge--warn" title=${c.reason ?? ""}>${c.installed ? "Not signed in" : "Not installed"}</span>`;
  };
  const datalist = html`<datalist id="age-models">${options.map((m) => html`<option value=${m}></option>`)}</datalist>`;
  return html`
    ${secHead("Brain", "Which model thinks for this agent, what it falls back to, and whether it runs on the API or a CLI coder.")}
    ${datalist}
    <div class="age-field">
      <span class="age-label">Runs on</span>
      ${seg(type, [{ v: "native", label: "Native API", title: "Calls the model API directly with InfiniBot's tools" }, { v: "cli", label: "CLI coder", title: "Runs a coding CLI (Claude Code, Codex, …) as a subprocess" }], (v) => set("type", v === "native" ? undefined : v), "Runs on")}
    </div>
    ${type === "native"
      ? html`
        <label class="age-field ${issuesAt(allIssues(), "model").length ? "is-bad" : ""}">
          <span class="age-label">Primary model</span>
          <input class="age-input is-mono" list="age-models" .value=${primary} placeholder=${defModel ? `Default: ${defModel}` : "provider/model"}
            @input=${(e: Event) => setModel((e.target as HTMLInputElement).value, fallbacks)} />
          <span class="age-hint">Empty = the gateway default${defModel ? ` (${defModel})` : ""}. Format provider/model.</span>
          ${issuesAt(allIssues(), "model").length && !issuesAt(allIssues(), "model.fallbacks").length ? fieldErr("model") : nothing}
        </label>
        <div class="age-field">
          <span class="age-label">Fallback chain <small>(tried in order when the primary fails)</small></span>
          ${fallbacks.length === 0 ? html`<p class="age-muted">No fallbacks.</p>` : nothing}
          <ol class="age-chain">
            ${fallbacks.map((f, i) => html`<li>
              <span class="age-chain-n">${i + 1}</span>
              <input class="age-input is-mono" list="age-models" .value=${f} aria-label="Fallback ${i + 1}"
                @input=${(e: Event) => { const next = [...fallbacks]; next[i] = (e.target as HTMLInputElement).value; setModel(primary, next); }} />
              <button class="agp-btn agp-icon" aria-label="Move up" ?disabled=${i === 0} @click=${() => setModel(primary, moveItem(fallbacks, i, i - 1))}>${I.up}</button>
              <button class="agp-btn agp-icon" aria-label="Move down" ?disabled=${i === fallbacks.length - 1} @click=${() => setModel(primary, moveItem(fallbacks, i, i + 1))}>${I.down}</button>
              <button class="agp-btn agp-icon" aria-label="Remove fallback" @click=${() => setModel(primary, fallbacks.filter((_, j) => j !== i))}>${I.trash}</button>
              ${fieldErr(`model.fallbacks.${i}`)}
            </li>`)}
          </ol>
          <div class="age-row">
            <input class="age-input is-mono" list="age-models" .value=${ed.newFallback} placeholder="provider/model" aria-label="Add fallback model"
              @input=${(e: Event) => { ed.newFallback = (e.target as HTMLInputElement).value; rr(); }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" && ed.newFallback.trim()) { setModel(primary, [...fallbacks, ed.newFallback.trim()]); ed.newFallback = ""; } }} />
            <button class="agp-btn" ?disabled=${!ed.newFallback.trim()} @click=${() => { setModel(primary, [...fallbacks, ed.newFallback.trim()]); ed.newFallback = ""; }}>${I.plus}<span>Add fallback</span></button>
          </div>
        </div>`
      : html`
        <div class="age-field">
          <span class="age-label">CLI</span>
          <div class="age-coders">
            ${CODER_BACKENDS.map((b) => {
              const c = coders.find((x) => x.backend === b);
              const cmd = CODER_BACKEND_CLI[b];
              const on = str(d.cliCommand) === cmd;
              return html`<div class="age-coder ${on ? "on" : ""}">
                <button class="age-coder-pick" aria-pressed=${on} @click=${() => { set("cliCommand", cmd); if (!d.defaultCoderBackend) set("defaultCoderBackend", b); }}>
                  <b>${c?.name ?? b}</b><code>${cmd}</code></button>
                ${coderBadge(b)}
                ${c && !c.ready ? html`<div class="age-coder-why">${c.reason ?? "Can't run here yet."}<button class="agp-link" @click=${() => goConnectCoders()}>Connect ${I.arrow}</button></div>` : nothing}
              </div>`;
            })}
          </div>
          ${textField("Custom CLI command", "cliCommand", str(d.cliCommand), (v) => set("cliCommand", v), { mono: true, placeholder: "claude", hint: "Or pick one above." })}
        </div>
        ${toggle(d.autoApprove === true, "Auto-approve CLI actions", "Runs without asking before edits and commands (--dangerously-skip-permissions).", (v) => set("autoApprove", v || undefined))}`}
    <div class="age-sub-h">Coder hand-off</div>
    <p class="age-muted">Which CLI coder this agent uses when it hands work to a coder (spawning claude_coder, codex_coder, …).</p>
    <div class="age-grid2">
      ${coderSelect("Default coder", "defaultCoderBackend", str(d.defaultCoderBackend), coderBadge)}
      ${coderSelect("Fallback coder", "fallbackCoderBackend", str(d.fallbackCoderBackend), coderBadge)}
    </div>
    ${coders.some((c) => !c.ready) ? html`<div class="age-banner">Some CLI coders aren't ready: ${coders.filter((c) => !c.ready).map((c) => c.name).join(", ")}. <button class="agp-link" @click=${() => goConnectCoders()}>Connect coders ${I.arrow}</button></div>` : nothing}
    ${toggle(d.cliRouting === true, "Route chat turns through the CLI", "When on, this agent's chat turns run on its CLI coder instead of the API.", (v) => set("cliRouting", v || undefined))}`;
}

function coderSelect(label: string, key: string, value: string, badge: (b: string) => unknown) {
  return html`<label class="age-field">
    <span class="age-label">${label} ${value ? badge(value) : nothing}</span>
    <select class="age-input age-select" .value=${value} @change=${(e: Event) => set(key, (e.target as HTMLSelectElement).value || undefined)}>
      <option value="" ?selected=${!value}>Gateway default</option>
      ${CODER_BACKENDS.map((b) => html`<option value=${b} ?selected=${value === b}>${ed.catalog?.cliCoders.find((c) => c.backend === b)?.name ?? b}</option>`)}
    </select>
    ${fieldErr(key)}
  </label>`;
}

function goConnectCoders() {
  if (isDirty() && !confirm("Leave the editor? Unsaved changes will be lost.")) return;
  ed.open = false;
  window.history.pushState({}, "", "/setup?view=coders");
  window.dispatchEvent(new PopStateEvent("popstate"));
  rr();
}

// ─── Tools ───────────────────────────────────────────────────────────────

function renderTools() {
  const tools = readTools(ed.draft!.tools) as ToolsConfig;
  const presets = ed.catalog?.presets ?? {};
  const current = detectPreset(tools, presets);
  const catalog = ed.catalog?.tools ?? [];
  const groups = groupToolsByCategory(catalog, ed.toolQuery);
  const effective = new Set(ed.preview?.tools ?? []);
  const groupNames = Object.keys(ed.catalog?.groups ?? {}).filter((g) => g !== ORCHESTRATION_GROUP);
  const setTools = (t: ToolsConfig) => set("tools", Object.keys(t).length ? t : undefined);
  const orchOn = orchestrationOn(tools);
  const markSeg = (name: string) => {
    const m = toolMark(tools, name);
    return seg<ToolMark>(m, [
      { v: "inherit", label: "Default", title: "Follow the preset / profile" },
      { v: "allow", label: "Allow" },
      { v: "deny", label: "Deny" },
    ], (v) => setTools(setToolMark(tools, name, v)), `Access for ${name}`);
  };
  return html`
    ${secHead("Tools", "What this agent may call. Presets set the baseline; per-tool Allow / Deny overrides it. Deny always wins.")}
    <div class="age-presets" role="radiogroup" aria-label="Tool preset">
      ${Object.entries(presets).map(([id, p]) => html`<button type="button" role="radio" aria-checked=${current === id} class="age-preset ${current === id ? "on" : ""}"
        @click=${() => setTools(applyPreset(tools, p))}><b>${p.label}</b><small>${p.description}</small></button>`)}
      <button type="button" role="radio" aria-checked=${current === "custom" || current === "inherit"} class="age-preset ${current === "custom" || current === "inherit" ? "on" : ""}"
        @click=${() => { ed.toolQuery = ""; rr(); }}><b>${current === "inherit" ? "Gateway default" : "Custom"}</b><small>${current === "inherit" ? "No policy of its own: the gateway's tool profile applies. Change any tool below to customise." : "Your own mix of allows and denies (below)."}</small></button>
    </div>
    ${fieldErr("tools")}
    <div class="age-orch">
      ${toggle(orchOn, "Orchestration — spawn agents + CLI coders", "On by default for every agent: sessions_spawn, subagents_*, claude_coder, codex_coder, … ", (v) => setTools(setOrchestration(tools, v)))}
      ${toggle(tools.orchestration?.sharedRooms === true, "Also in shared rooms", "Allow orchestration in Discord / group chats (off by default, so strangers can't start agents).", (v) => setTools(setSharedRoomsOrchestration(tools, v)))}
    </div>
    <div class="age-sub-h">Tool groups</div>
    <div class="age-groups">
      ${groupNames.map((g) => {
        const m = toolMark(tools, g);
        return html`<div class="age-group-row"><div><b>${categoryLabel(g.slice(6))}</b><code>${g}</code><small>${(ed.catalog?.groups[g] ?? []).slice(0, 8).join(", ")}${(ed.catalog?.groups[g] ?? []).length > 8 ? "…" : ""}</small></div>
          ${seg<ToolMark>(m, [{ v: "inherit", label: "Default" }, { v: "allow", label: "Allow" }, { v: "deny", label: "Deny" }], (v) => setTools(setToolMark(tools, g, v)), `Access for ${g}`)}</div>`;
      })}
    </div>
    <div class="age-sub-h">Individual tools <small>${catalog.length} installed</small></div>
    <div class="age-search"><input class="age-input" type="search" placeholder="Search tools…" .value=${ed.toolQuery} aria-label="Search tools"
      @input=${(e: Event) => { ed.toolQuery = (e.target as HTMLInputElement).value; rr(); }} /></div>
    ${fieldErr("tools.allow")}${fieldErr("tools.deny")}
    ${catalog.length === 0 ? html`<p class="age-muted">The tool catalog is unavailable.</p>` : nothing}
    ${groups.map((g) => html`<details class="age-cat" ?open=${!!ed.toolQuery || g.category === "orchestration"}>
      <summary><b>${categoryLabel(g.category)}</b><span class="age-muted">${g.tools.filter((t) => effective.has(t.name)).length}/${g.tools.length} available</span></summary>
      <div class="age-tool-list">
        ${g.tools.map((t) => html`<div class="age-tool ${toolMark(tools, t.name) !== "inherit" ? "is-set" : ""}">
          <span class="age-tool-dot ${effective.has(t.name) ? "on" : ""}" title=${effective.has(t.name) ? "Available to this agent" : "Not available"}></span>
          <div class="age-tool-id"><code>${t.name}</code><small>${t.description}</small></div>
          ${markSeg(t.name)}
        </div>`)}
      </div>
    </details>`)}`;
}

// ─── Skills + MCP ────────────────────────────────────────────────────────

function checklist(all: string[], selected: string[], onChange: (next: string[]) => void, emptyAll: string, query?: { value: string; set: (v: string) => void }) {
  const shown = query?.value ? all.filter((n) => n.toLowerCase().includes(query.value.toLowerCase())) : all;
  return html`
    <div class="age-row">
      ${seg(selected.length ? "some" : "all", [{ v: "all", label: emptyAll }, { v: "some", label: "Only these" }], (v) => onChange(v === "all" ? [] : selected.length ? selected : all.slice(0, 1)), "Scope")}
      ${query ? html`<input class="age-input age-grow" type="search" placeholder="Search…" .value=${query.value} @input=${(e: Event) => query.set((e.target as HTMLInputElement).value)} />` : nothing}
      ${selected.length ? html`<span class="age-hint">${selected.length} selected</span>` : nothing}
    </div>
    ${all.length === 0 ? html`<p class="age-muted">Nothing installed yet.</p>` : html`<div class="age-checks">
      ${shown.map((n) => html`<label class="age-check"><input type="checkbox" .checked=${selected.includes(n)}
        @change=${(e: Event) => onChange(toggleIn(selected, n, (e.target as HTMLInputElement).checked))} /><span>${n}</span></label>`)}
    </div>`}`;
}

function renderSkills() {
  const skills = Array.isArray(ed.draft!.skills) ? (ed.draft!.skills as string[]) : [];
  const all = [...new Set([...(ctx?.state.agentsManagementState?.availableSkills ?? []), ...skills])].sort();
  return html`${secHead("Skills", "Skills this agent loads. \"All skills\" = every installed skill.")}
    ${checklist(all, skills, (next) => set("skills", next.length ? next : undefined), "All skills", { value: ed.skillQuery, set: (v) => { ed.skillQuery = v; rr(); } })}
    ${fieldErr("skills")}`;
}

function renderMcp() {
  const mcps = Array.isArray(ed.draft!.enabledMCPs) ? (ed.draft!.enabledMCPs as string[]) : [];
  const all = [...new Set([...(ctx?.state.agentsManagementState?.availableMcps ?? []), ...mcps])].sort();
  return html`${secHead("MCP servers", "Which MCP servers this agent can use. \"All servers\" = every connected server.")}
    ${checklist(all, mcps, (next) => set("enabledMCPs", next.length ? next : undefined), "All servers")}
    ${fieldErr("enabledMCPs")}`;
}

// ─── Channels ────────────────────────────────────────────────────────────

function renderChannels() {
  const nb = ed.newBinding;
  const channels = ed.catalog?.channels ?? [];
  const setB = (next: Binding[]) => {
    ed.bindings = next;
    scheduleValidate();
    rr();
  };
  const add = () => {
    if (!nb.channel) return;
    const match: Binding["match"] = { channel: nb.channel };
    if (nb.accountId.trim()) match.accountId = nb.accountId.trim();
    if (nb.guildId.trim()) match.guildId = nb.guildId.trim();
    if (nb.peerKind && nb.peerId.trim()) match.peer = { kind: nb.peerKind, id: nb.peerId.trim() };
    setB([...ed.bindings, { agentId: ed.id, match }]);
    ed.newBinding = { channel: "", accountId: "", guildId: "", peerKind: "", peerId: "" };
  };
  const describe = (b: Binding) => {
    const m = b.match ?? ({} as Binding["match"]);
    const peer = m.peer as { kind?: string; id?: string } | undefined;
    return [m.accountId ? `account ${m.accountId}` : "", m.guildId ? `server ${m.guildId}` : "", peer?.id ? `${peer.kind} ${peer.id}` : ""].filter(Boolean).join(" · ") || "every message on this channel";
  };
  return html`
    ${secHead("Channels", "Messages that match a binding are answered by this agent instead of the default agent.")}
    ${fieldErr("bindings")}
    ${ed.bindings.length === 0 ? html`<p class="age-muted">No channel bindings — this agent answers where you chat with it directly.</p>` : html`<ul class="age-bindings">
      ${ed.bindings.map((b, i) => html`<li><span class="age-badge">${b.match?.channel}</span><span>${describe(b)}</span>
        <button class="agp-btn agp-icon" aria-label="Remove binding" @click=${() => setB(ed.bindings.filter((_, j) => j !== i))}>${I.trash}</button></li>`)}
    </ul>`}
    <div class="age-sub-h">Add a binding</div>
    <div class="age-grid2">
      <label class="age-field"><span class="age-label">Channel</span>
        <select class="age-input age-select" .value=${nb.channel} @change=${(e: Event) => { nb.channel = (e.target as HTMLSelectElement).value; rr(); }}>
          <option value="">Pick a channel…</option>${channels.map((c) => html`<option value=${c} ?selected=${nb.channel === c}>${c}</option>`)}
        </select>
        ${channels.length === 0 ? html`<span class="age-hint">No channels configured yet (Setup › Channels).</span>` : nothing}</label>
      ${textField("Account id (optional)", "", nb.accountId, (v) => { nb.accountId = v; rr(); }, { mono: true })}
      ${textField("Server / guild id (optional)", "", nb.guildId, (v) => { nb.guildId = v; rr(); }, { mono: true })}
      <label class="age-field"><span class="age-label">Chat (optional)</span>
        <div class="age-row">
          <select class="age-input age-select" .value=${nb.peerKind} @change=${(e: Event) => { nb.peerKind = (e.target as HTMLSelectElement).value; rr(); }}>
            <option value="">Any chat</option><option value="dm">DM</option><option value="group">Group</option><option value="channel">Channel</option>
          </select>
          <input class="age-input is-mono age-grow" .value=${nb.peerId} placeholder="chat id" ?disabled=${!nb.peerKind} @input=${(e: Event) => { nb.peerId = (e.target as HTMLInputElement).value; rr(); }} />
        </div></label>
    </div>
    <button class="agp-btn" ?disabled=${!nb.channel || (!!nb.peerKind && !nb.peerId.trim())} @click=${add}>${I.plus}<span>Add binding</span></button>`;
}

// ─── Memory, Delegation, Schedules, Limits, Voice, Workspace, Approvals ──

function renderMemory() {
  const v = ed.draft!.memoryScope === "off" ? "off" : "shared";
  return html`${secHead("Memory", "Whether this agent reads and writes the shared InfiniBot memory.")}
    ${seg(v, [{ v: "shared", label: "Shared memory" }, { v: "off", label: "Off" }], (x) => set("memoryScope", x === "shared" ? undefined : x), "Memory scope")}
    <p class="age-muted">${v === "shared" ? "Uses memory_search / memory_get across all prior sessions, like every other agent." : "No access to the shared memory. Useful for sandboxed or customer-facing agents."}</p>
    ${fieldErr("memoryScope")}`;
}

function renderDelegation() {
  const sub = obj("subagents");
  const allow = Array.isArray(sub.allowAgents) ? (sub.allowAgents as string[]) : null;
  const anyAgent = !allow || allow.includes("*");
  const agents = (ed.catalog?.agents ?? []).filter((a) => a.id !== ed.id && !a.archived);
  const defs = ed.catalog?.defaults?.limits;
  const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
  return html`${secHead("Delegation", "Which agents this one may start (spawn) and how deep delegation may go.")}
    ${seg(anyAgent ? "any" : "only", [{ v: "any", label: "Any agent" }, { v: "only", label: "Only these" }], (x) => setIn("subagents", "allowAgents", x === "any" ? undefined : allow && !allow.includes("*") ? allow : []), "Spawn targets")}
    ${!anyAgent ? html`<div class="age-checks">${agents.map((a) => html`<label class="age-check"><input type="checkbox" .checked=${allow!.includes(a.id)}
      @change=${(e: Event) => setIn("subagents", "allowAgents", toggleIn(allow!, a.id, (e.target as HTMLInputElement).checked))} /><span>${a.name} <code>${a.id}</code></span></label>`)}</div>
      ${allow!.length === 0 ? html`<p class="age-muted">No agents picked: this agent can't spawn other agents (CLI coders still follow the Orchestration toggle).</p>` : nothing}` : nothing}
    ${fieldErr("subagents.allowAgents")}
    <div class="age-grid2">
      ${textField("Max depth", "subagents.maxDepth", sub.maxDepth === undefined ? "" : String(sub.maxDepth), (v) => setIn("subagents", "maxDepth", num(v)), { type: "number", placeholder: defs ? `Default ${defs.maxDepth}` : "", hint: "How many levels of agents-spawning-agents." })}
      ${textField("Max children", "subagents.maxChildren", sub.maxChildren === undefined ? "" : String(sub.maxChildren), (v) => setIn("subagents", "maxChildren", num(v)), { type: "number", placeholder: defs ? `Default ${defs.maxChildren}` : "", hint: "Sub-agents running at once." })}
    </div>
    <label class="age-field"><span class="age-label">Sub-agent model (optional)</span>
      <input class="age-input is-mono" list="age-models" .value=${str(sub.model)} placeholder="Same as the sub-agent's own" @input=${(e: Event) => setIn("subagents", "model", (e.target as HTMLInputElement).value)} />
      <datalist id="age-models">${modelOptions().map((m) => html`<option value=${m}></option>`)}</datalist>
      ${fieldErr("subagents.model")}</label>`;
}

function describeSchedule(s: Record<string, unknown> | undefined): string {
  if (!s) return "—";
  if (s.kind === "cron") return `cron ${str(s.expr)}${s.tz ? ` (${str(s.tz)})` : ""}`;
  if (s.kind === "every") {
    const ms = Number(s.everyMs) || 0;
    return ms >= 86_400_000 ? `every ${Math.round(ms / 86_400_000)} d` : ms >= 3_600_000 ? `every ${Math.round(ms / 3_600_000)} h` : `every ${Math.round(ms / 60_000)} min`;
  }
  if (s.kind === "at") return `once at ${fmtTs(Number(s.atMs))}`;
  return "—";
}

function renderSchedules() {
  const jobs = ed.cronJobs;
  return html`${secHead("Schedules", "Scheduled jobs that run as this agent. Edit them on the Schedules page.")}
    ${jobs === null ? html`<p class="age-muted">Loading schedules…</p>`
      : jobs.length === 0 ? html`<p class="age-muted">${ed.cronError ? `Couldn't load schedules: ${ed.cronError}` : "No schedules run as this agent."}</p>`
      : html`<ul class="age-jobs">${jobs.map((j) => html`<li><span class="age-tool-dot ${j.enabled ? "on" : ""}"></span><div><b>${j.name || j.id}</b><small>${describeSchedule(j.schedule)}${j.state?.nextRunAtMs ? ` · next ${fmtTs(j.state.nextRunAtMs)}` : ""}${j.enabled ? "" : " · paused"}</small></div></li>`)}</ul>`}
    <button class="agp-btn" @click=${() => {
      if (isDirty() && !confirm("Leave the editor? Unsaved changes will be lost.")) return;
      ed.open = false;
      window.history.pushState({}, "", "/schedules");
      window.dispatchEvent(new PopStateEvent("popstate"));
      rr();
    }}>Open Schedules ${I.arrow}</button>`;
}

function renderLimits() {
  const lim = obj("limits");
  const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
  return html`${secHead("Limits", "Guard rails for long or costly runs.")}
    <div class="age-grid2">
      ${textField("Run timeout (minutes)", "limits.timeoutMinutes", lim.timeoutMinutes === undefined ? "" : String(lim.timeoutMinutes), (v) => setIn("limits", "timeoutMinutes", num(v)), { type: "number", placeholder: "Gateway default", hint: "1–240 minutes." })}
      ${textField("Daily budget (USD) — advisory", "limits.dailyBudgetUsd", lim.dailyBudgetUsd === undefined ? "" : String(lim.dailyBudgetUsd), (v) => setIn("limits", "dailyBudgetUsd", num(v)), { type: "number", placeholder: "No budget", hint: "Advisory: shown in usage and warnings, it doesn't stop runs." })}
    </div>`;
}

function renderVoice() {
  const v = obj("voice");
  return html`${secHead("Voice", "The voice this agent speaks with on calls and voice chat.")}
    <div class="age-grid2">
      ${textField("Voice provider", "voice.provider", str(v.provider), (x) => setIn("voice", "provider", x), { placeholder: "e.g. kokoro, elevenlabs, openai" })}
      ${textField("Voice id", "voice.voiceId", str(v.voiceId), (x) => setIn("voice", "voiceId", x), { mono: true, placeholder: "e.g. af_heart" })}
    </div>
    ${ctx?.client && ed.id
      ? html`<div style="margin-top:14px"><voice-persona-panel .client=${ctx.client} .agentId=${ed.id}></voice-persona-panel></div>`
      : html`<p class="age-muted">The Voice tab in the agent drawer has the voice personas, voice picker and previews.</p>`}`;
}

function renderWorkspace() {
  const def = ctx?.state.agentsManagementState?.defaultWorkspace ?? "";
  return html`${secHead("Workspace", "The folder this agent reads and writes files in.")}
    ${textField("Workspace path", "workspace", str(ed.draft!.workspace), (v) => set("workspace", v), { mono: true, placeholder: def || "~/infinibot-workspace", hint: def ? `Empty = the default workspace (${def}).` : "Empty = the default workspace." })}`;
}

function renderApprovals() {
  const mode = str(obj("approvals").mode) === "ask-risky" ? "ask-risky" : "default";
  return html`${secHead("Approvals", "When this agent must ask you before acting.")}
    <div class="age-presets age-presets--2">
      <button type="button" class="age-preset ${mode === "default" ? "on" : ""}" aria-pressed=${mode === "default"} @click=${() => set("approvals", undefined)}>
        <b>Default</b><small>The gateway's approval rules apply (risky gateway actions ask the owner).</small></button>
      <button type="button" class="age-preset ${mode === "ask-risky" ? "on" : ""}" aria-pressed=${mode === "ask-risky"} @click=${() => set("approvals", { mode: "ask-risky" })}>
        <b>Ask me before risky actions</b><small>Shell commands, file writes, sends and config changes wait for your OK in the Approvals inbox.</small></button>
    </div>
    ${fieldErr("approvals")}
    ${toggle(ed.draft!.secureOnly === true, "Secure Mode only", "Always runs in the secure lane (local model, encrypted, no network tools).", (v) => set("secureOnly", v || undefined))}`;
}

function renderHistory() {
  const rows = ed.got?.audit ?? [];
  const label: Record<string, string> = { create: "Created", update: "Edited", delete: "Deleted", archive: "Archived", restore: "Restored", undo: "Undo", bulk: "Bulk edit", import: "Imported" };
  return html`${secHead("History", "Every change made through the editor, newest first. Undo restores the agent to before that change.")}
    ${rows.length === 0 ? html`<p class="age-muted">No changes recorded yet.</p>` : html`<ul class="age-history">
      ${rows.map((r, i) => html`<li>
        <div><b>${label[r.action] ?? r.action}</b><span class="age-muted"> · ${fmtTs(r.ts)}</span><small>${r.fields.length ? r.fields.join(", ") : "—"}</small></div>
        ${r.action !== "delete" ? html`<button class="agp-btn" @click=${() => {
          if (isDirty() && !confirm("Undo discards your unsaved edits. Continue?")) return;
          void undo(ed.id, r.id);
        }}>${I.undo}<span>${i === 0 ? "Undo" : "Revert to before"}</span></button>` : nothing}
      </li>`)}
    </ul>`}`;
}

// ─── Live preview panel ──────────────────────────────────────────────────

function renderPreviewPanel() {
  const p = ed.preview;
  const catalog = ed.catalog?.tools;
  const byCat = new Map<string, string[]>();
  for (const t of p?.tools ?? []) {
    const c = categoryOf(t, catalog);
    byCat.set(c, [...(byCat.get(c) ?? []), t]);
  }
  const lostInShared = p ? p.tools.filter((t) => !p.shared.tools.includes(t)) : [];
  return html`<aside class="age-preview ${ed.previewOpen ? "open" : ""}" aria-label="What this agent can actually do" aria-live="polite">
    <button class="age-preview-toggle" aria-expanded=${ed.previewOpen} @click=${() => { ed.previewOpen = !ed.previewOpen; rr(); }}>
      <span>What this agent can actually do</span><b>${p ? `${p.count} tools` : "—"}</b></button>
    <div class="age-preview-body">
      <div class="age-preview-h">What this agent can actually do ${ed.validating ? html`<span class="age-checking">updating…</span>` : nothing}</div>
      ${!p ? html`<p class="age-muted">No preview yet.</p>` : html`
        <div class="age-kpi"><b>${p.count}</b><span>tools in its own chats</span></div>
        <div class="age-pv-sec"><div class="age-pv-h">Orchestration</div>
          ${p.orchestration.granted.length
            ? html`<p class="age-ok">Can spawn agents and CLI coders (${p.orchestration.granted.length} tools).</p><div class="age-chips">${p.orchestration.granted.map((t) => html`<span class="age-chip age-chip--gold">${t}</span>`)}</div>`
            : html`<p class="age-muted">Can't spawn other agents or coders${p.orchestration.reason ? ` — ${p.orchestration.reason}` : ""}.</p>`}
        </div>
        <div class="age-pv-sec"><div class="age-pv-h">Spawn targets</div>
          <p class="age-muted">${p.spawnTargets.length ? p.spawnTargets.slice(0, 12).join(", ") + (p.spawnTargets.length > 12 ? ` +${p.spawnTargets.length - 12}` : "") : "None"}</p>
          <p class="age-muted">Depth ${p.limits.maxDepth} · up to ${p.limits.maxChildren} at once</p>
        </div>
        <div class="age-pv-sec"><div class="age-pv-h">In shared rooms (Discord, groups)</div>
          <p class="age-muted">${p.shared.count} tools${lostInShared.length ? ` — ${lostInShared.length} switched off there` : " — same as its own chats"}.</p>
          ${lostInShared.length ? html`<div class="age-chips">${lostInShared.slice(0, 18).map((t) => html`<span class="age-chip age-chip--off">${t}</span>`)}${lostInShared.length > 18 ? html`<span class="age-chip">+${lostInShared.length - 18}</span>` : nothing}</div>` : nothing}
        </div>
        <div class="age-pv-sec"><div class="age-pv-h">Tools by category</div>
          ${[...byCat.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([c, list]) => html`<details class="age-pv-cat"><summary>${categoryLabel(c)} <b>${list.length}</b></summary>
            <div class="age-chips">${list.map((t) => html`<span class="age-chip">${t}</span>`)}</div></details>`)}
        </div>`}
      ${ed.warnings.length ? html`<div class="age-pv-sec"><div class="age-pv-h">Notes</div>${ed.warnings.map((w) => html`<p class="age-warnline">${w.path ? html`<code>${w.path}</code> ` : nothing}${w.message}</p>`)}</div>` : nothing}
    </div>
  </aside>`;
}

// ─── Page toolbar actions ────────────────────────────────────────────────

/** Toolbar buttons for the page header (New agent lives in agents-premium). */
export function renderEditorToolbar() {
  return html`
    <button class="agp-btn ${page.selectMode ? "on" : ""}" aria-pressed=${page.selectMode} title="Select agents for bulk edit" data-agents-select
      @click=${() => setSelectMode(!page.selectMode)}>${I.select}<span>Select</span></button>
    <label class="agp-btn" title="Import agents from a JSON export">${I.upload}<span>Import</span>
      <input type="file" accept="application/json,.json" hidden @change=${(e: Event) => void importFile(e)} /></label>
    <button class="agp-btn" title=${page.selectMode && page.selected.size ? `Export ${page.selected.size} selected` : "Export all agents as JSON"}
      @click=${() => void exportAgents(page.selectMode && page.selected.size ? [...page.selected] : undefined)}>${I.download}<span>Export</span></button>
  `;
}

async function exportAgents(ids?: string[]) {
  if (!ctx) return;
  try {
    const doc = await editorRpc.exportAgents(ctx.client, ids);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson(ids?.length === 1 ? `agent-${ids[0]}-${stamp}.json` : `agents-${stamp}.json`, doc);
    toast({ kind: "ok", text: `Exported ${doc.agents.length} agent${doc.agents.length === 1 ? "" : "s"}.` });
  } catch (e) {
    toast({ kind: "err", text: isUnknownMethodError(e) ? "Export needs the latest gateway." : errText(e) });
  }
}

async function importFile(e: Event) {
  if (!ctx) return;
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  let doc: unknown;
  try {
    doc = JSON.parse(await file.text());
  } catch {
    toast({ kind: "err", text: "That file isn't valid JSON." });
    return;
  }
  // Accept a single agent entry too.
  const d = doc as { agents?: unknown[]; id?: unknown };
  if (!Array.isArray(d?.agents) && typeof d?.id === "string") doc = { format: "infinibot.agents/v1", agents: [doc] };
  const count = Array.isArray((doc as { agents?: unknown[] }).agents) ? (doc as { agents: unknown[] }).agents.length : 0;
  const overwrite = count > 0 && confirm(`Import ${count} agent${count === 1 ? "" : "s"} from ${file.name}.\n\nOK = overwrite agents that already exist.\nCancel = skip existing ones (only add new).`);
  try {
    const res = await editorRpc.importAgents(ctx.client, doc, overwrite);
    page.importResults = { title: `Imported from ${file.name}`, results: res.results };
    await reloadRoster();
  } catch (err) {
    toast({ kind: "err", text: isUnknownMethodError(err) ? "Import needs the latest gateway." : errText(err) });
  }
}

/** Duplicate an agent (create {from}) and open the copy in the editor. */
export async function duplicateAgent(id: string) {
  if (!ctx) return;
  const taken = (ctx.state.agentsManagementState?.agents ?? []).map((a) => a.id);
  const newId = uniqueAgentId(`${id}-copy`, taken);
  try {
    await editorRpc.create(ctx.client, { id: newId, from: id });
    toast({ kind: "ok", text: `Duplicated as ${newId}.` });
    await reloadRoster();
    ctx.select(newId);
    void openAgentEditor(newId);
  } catch (e) {
    toast({ kind: "err", text: isUnknownMethodError(e) ? "Duplicate needs the latest gateway." : errText(e) });
  }
}

export function confirmArchive(id: string, name: string, archived: boolean) {
  page.confirm = {
    title: archived ? `Restore ${name}?` : `Archive ${name}?`,
    body: archived
      ? "It comes back on the roster and can be spawned again."
      : "Archived agents are hidden from the roster and can't be spawned. Nothing is deleted — restore it any time from Status › Archived.",
    action: archived ? "Restore" : "Archive",
    run: async () => {
      if (!ctx) return;
      const got = await editorRpc.get(ctx.client, id);
      const res = await editorRpc.save(ctx.client, id, { archived: archived ? null : true }, got.hash);
      toast({ kind: "ok", text: archived ? `${name} restored.` : `${name} archived.`, undo: res.auditId ? { id, auditId: res.auditId } : undefined });
      if (!archived) ctx.select(null);
      await reloadRoster();
    },
  };
  rr();
}

export function confirmDelete(id: string, name: string, isDefault: boolean) {
  if (isDefault) {
    toast({ kind: "err", text: "This is your default agent. Make another agent the default first." });
    return;
  }
  page.confirm = {
    title: `Delete ${name}?`,
    body: "This removes the agent and its channel bindings from the config (workspace files stay). You can undo it from the toast right after.",
    action: "Delete",
    danger: true,
    run: async () => {
      if (!ctx) return;
      let res: { auditId?: string } = {};
      try {
        res = await editorRpc.remove(ctx.client, id);
      } catch (e) {
        if (!isUnknownMethodError(e)) throw e;
        // Older gateway: the legacy config.patch delete.
        if (!(await deleteAgentEntry(ctx.state, ctx.client, id))) throw new Error(ctx.state.agentsManagementState?.error ?? "Delete failed");
      }
      ctx.select(null);
      if (ed.id === id) closeEditor(true);
      toast({ kind: "ok", text: `${name} deleted.`, undo: res.auditId ? { id, auditId: res.auditId } : undefined }, 12_000);
      await reloadRoster();
    },
  };
  rr();
}

// ─── New agent gallery ───────────────────────────────────────────────────

export async function openNewAgentGallery() {
  if (!ctx) return;
  Object.assign(page, { gallery: true, galleryName: "", galleryId: "", galleryIdTouched: false, galleryTemplate: "blank", galleryError: "", galleryBusy: false });
  rr();
  await ensureCatalog(ctx.client);
  rr();
}

function renderGallery() {
  const templates: AgentTemplate[] = ed.catalog?.templates ?? [];
  const taken = new Set((ctx?.state.agentsManagementState?.agents ?? []).map((a) => a.id));
  const tpl = templates.find((t) => t.id === page.galleryTemplate);
  const name = page.galleryName || (tpl && tpl.id !== "blank" ? tpl.name : "");
  const id = page.galleryIdTouched ? page.galleryId : name ? uniqueAgentId(name, taken) : "";
  const idProblem = !id ? "Give it a name or an id." : !AGENT_ID_RE.test(id) ? "Use lowercase letters, digits, - or _ (max 48)." : taken.has(id) ? "An agent with this id already exists." : "";
  const create = async () => {
    if (!ctx || idProblem || page.galleryBusy) return;
    page.galleryBusy = true;
    page.galleryError = "";
    rr();
    try {
      await editorRpc.create(ctx.client, { id, name: name || undefined, template: page.galleryTemplate });
      page.gallery = false;
      toast({ kind: "ok", text: `${name || id} created — live now.` });
      await reloadRoster();
      ctx.select(id);
      void openAgentEditor(id);
    } catch (e) {
      page.galleryError = errText(e);
    } finally {
      page.galleryBusy = false;
      rr();
    }
  };
  return html`<div class="age-scrim" @click=${() => { page.gallery = false; rr(); }}></div>
    <section class="age-modal age-modal--sm" role="dialog" aria-modal="true" aria-label="New agent" data-agents-gallery
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") { page.gallery = false; rr(); } }}>
      <header class="age-head"><div class="age-head-id"><div class="age-eyebrow">New agent</div><h2>Start from a template</h2></div>
        <div class="age-head-actions"><button class="agp-btn agp-icon" aria-label="Close" @click=${() => { page.gallery = false; rr(); }}>${I.close}</button></div></header>
      <div class="age-gallery-body">
        ${page.unsupported ? renderUnsupported() : templates.length === 0 ? html`<div class="age-state"><div class="agp-spinner"></div><p>Loading templates…</p></div>` : html`
          <div class="age-templates" role="radiogroup" aria-label="Template">
            ${templates.map((t) => html`<button type="button" role="radio" aria-checked=${page.galleryTemplate === t.id} class="age-tpl ${page.galleryTemplate === t.id ? "on" : ""}" style="--age-c:${t.color}"
              @click=${() => { page.galleryTemplate = t.id; rr(); }}>
              <span class="age-av" style="width:40px;height:40px">${AGENT_ICONS[t.icon] ? ic(AGENT_ICONS[t.icon], 18) : html`<span class="age-mono">${t.name[0]}</span>`}</span>
              <b>${t.name}</b><small class="age-tpl-role">${t.role} · ${t.department}</small><small>${t.description}</small>
              <span class="age-badge">${ed.catalog?.presets[t.preset]?.label ?? t.preset}</span>
            </button>`)}
          </div>
          <div class="age-grid2">
            <label class="age-field"><span class="age-label">Name</span>
              <input class="age-input" .value=${name} placeholder=${tpl?.name ?? "New agent"} @input=${(e: Event) => { page.galleryName = (e.target as HTMLInputElement).value; rr(); }} /></label>
            <label class="age-field ${idProblem && (page.galleryIdTouched || name) ? "is-bad" : ""}"><span class="age-label">Agent id</span>
              <input class="age-input is-mono" .value=${id} placeholder="research-analyst" @input=${(e: Event) => { page.galleryIdTouched = true; page.galleryId = (e.target as HTMLInputElement).value.trim().toLowerCase(); rr(); }} />
              <span class="age-hint">Used in session keys (agent:${id || "id"}:main). Can't be changed later.</span>
              ${idProblem && (page.galleryIdTouched || name) ? html`<div class="age-err">${I.warn}<span>${idProblem}</span></div>` : nothing}</label>
          </div>
          ${page.galleryError ? html`<div class="age-banner age-banner--bad" role="alert">${page.galleryError}</div>` : nothing}
          <div class="age-foot"><button class="agp-btn" @click=${() => { page.gallery = false; rr(); }}>Cancel</button>
            <button class="agp-btn agp-primary" ?disabled=${!!idProblem || page.galleryBusy} @click=${() => void create()}>${page.galleryBusy ? "Creating…" : "Create agent"}</button></div>`}
      </div>
    </section>`;
}

// ─── Import results, confirm, toast ──────────────────────────────────────

function renderImportResults() {
  const r = page.importResults!;
  const close = () => { page.importResults = null; rr(); };
  return html`<div class="age-scrim" @click=${close}></div>
    <section class="age-modal age-modal--xs" role="dialog" aria-modal="true" aria-label=${r.title}>
      <header class="age-head"><div class="age-head-id"><div class="age-eyebrow">Results</div><h2>${r.title}</h2></div>
        <div class="age-head-actions"><button class="agp-btn agp-icon" aria-label="Close" @click=${close}>${I.close}</button></div></header>
      <ul class="age-results">${r.results.map((x) => html`<li class=${x.ok ? "ok" : "bad"}>${x.ok ? I.check : I.warn}<code>${x.id}</code><span>${x.ok ? (x.action ?? "done") : x.error}</span></li>`)}</ul>
      <div class="age-foot"><span class="age-muted">${r.results.filter((x) => x.ok).length} of ${r.results.length} succeeded</span><button class="agp-btn agp-primary" @click=${close}>Done</button></div>
    </section>`;
}

function renderConfirm() {
  const c = page.confirm!;
  const close = () => { if (!page.confirmBusy) { page.confirm = null; rr(); } };
  const go = async () => {
    page.confirmBusy = true;
    rr();
    try {
      await c.run();
      page.confirm = null;
    } catch (e) {
      toast({ kind: "err", text: isUnknownMethodError(e) ? "This needs the latest gateway." : errText(e) });
      page.confirm = null;
    } finally {
      page.confirmBusy = false;
      rr();
    }
  };
  return html`<div class="age-scrim" @click=${close}></div>
    <section class="age-modal age-modal--xs" role="alertdialog" aria-modal="true" aria-label=${c.title} @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") close(); }}>
      <header class="age-head"><div class="age-head-id"><h2>${c.title}</h2></div></header>
      <p class="age-confirm-body">${c.body}</p>
      <div class="age-foot"><button class="agp-btn" @click=${close}>Cancel</button>
        <button class="agp-btn ${c.danger ? "agp-btn--danger" : "agp-primary"}" ?disabled=${page.confirmBusy} @click=${() => void go()}>${page.confirmBusy ? "Working…" : c.action}</button></div>
    </section>`;
}

function renderToast() {
  const t = page.toast!;
  return html`<div class="age-toast age-toast--${t.kind}" role="status" aria-live="polite">
    ${t.kind === "ok" ? I.check : I.warn}<span>${t.text}</span>
    ${t.undo ? html`<button class="agp-link" @click=${() => { const u = t.undo!; page.toast = null; void undo(u.id, u.auditId); }}>Undo</button>` : nothing}
    <button class="age-toast-x" aria-label="Dismiss" @click=${() => { page.toast = null; rr(); }}>${I.close}</button>
  </div>`;
}

// ─── Bulk bar ────────────────────────────────────────────────────────────

const BULK_OPS: Array<{ v: typeof page.bulkOp; label: string }> = [
  { v: "preset", label: "Apply tool preset" },
  { v: "addGroup", label: "Allow tool group" },
  { v: "deny", label: "Deny tool / group" },
  { v: "model", label: "Set brain (model)" },
  { v: "department", label: "Set department" },
  { v: "archive", label: "Archive" },
  { v: "restore", label: "Restore" },
];

export function bulkOpFor(kind: typeof page.bulkOp, value: string): BulkOp | null {
  const v = value.trim();
  switch (kind) {
    case "preset": return v ? { preset: v } : null;
    case "addGroup": return v ? { addTools: [v] } : null;
    case "deny": return v ? { denyTools: [v] } : null;
    case "model": return { model: v || null };
    case "department": return { department: v || null };
    case "archive": return { archived: true };
    case "restore": return { archived: false };
  }
}

function renderBulkBar() {
  const n = page.selected.size;
  const presets = ed.catalog?.presets ?? {};
  const groups = Object.keys(ed.catalog?.groups ?? {});
  const op = bulkOpFor(page.bulkOp, page.bulkValue);
  if (ctx && !ed.catalog && !page.unsupported && !catalogInflight) void ensureCatalog(ctx.client).then((c) => { if (c) rr(); });
  const run = async () => {
    if (!ctx || !op || !n) return;
    page.bulkBusy = true;
    rr();
    try {
      const res = await editorRpc.bulk(ctx.client, [...page.selected], op);
      page.importResults = { title: `Bulk edit · ${BULK_OPS.find((o) => o.v === page.bulkOp)?.label}`, results: res.results };
      await reloadRoster();
    } catch (e) {
      toast({ kind: "err", text: isUnknownMethodError(e) ? "Bulk edit needs the latest gateway." : errText(e) });
    } finally {
      page.bulkBusy = false;
      rr();
    }
  };
  const valueInput = () => {
    switch (page.bulkOp) {
      case "preset": return html`<select class="age-input age-select" aria-label="Preset" .value=${page.bulkValue} @change=${(e: Event) => { page.bulkValue = (e.target as HTMLSelectElement).value; rr(); }}>
        <option value="">Pick a preset…</option>${Object.entries(presets).map(([id, p]) => html`<option value=${id} ?selected=${page.bulkValue === id}>${p.label}</option>`)}</select>`;
      case "addGroup":
      case "deny": return html`<input class="age-input is-mono" list="age-bulk-groups" aria-label="Tool or group" .value=${page.bulkValue} placeholder=${page.bulkOp === "addGroup" ? ORCHESTRATION_GROUP : "exec"}
        @input=${(e: Event) => { page.bulkValue = (e.target as HTMLInputElement).value; rr(); }} /><datalist id="age-bulk-groups">${groups.map((g) => html`<option value=${g}></option>`)}${(ed.catalog?.tools ?? []).map((t) => html`<option value=${t.name}></option>`)}</datalist>`;
      case "model": return html`<input class="age-input is-mono" list="age-bulk-models" aria-label="Model" .value=${page.bulkValue} placeholder="provider/model (empty = default)"
        @input=${(e: Event) => { page.bulkValue = (e.target as HTMLInputElement).value; rr(); }} /><datalist id="age-bulk-models">${modelOptions().map((m) => html`<option value=${m}></option>`)}</datalist>`;
      case "department": return html`<input class="age-input" aria-label="Department" .value=${page.bulkValue} placeholder="e.g. Engineering (empty = none)"
        @input=${(e: Event) => { page.bulkValue = (e.target as HTMLInputElement).value; rr(); }} />`;
      default: return nothing;
    }
  };
  return html`<div class="age-bulk" role="region" aria-label="Bulk edit" data-agents-bulkbar>
    <b>${n} selected</b>
    <select class="age-input age-select" aria-label="Bulk action" .value=${page.bulkOp} @change=${(e: Event) => { page.bulkOp = (e.target as HTMLSelectElement).value as typeof page.bulkOp; page.bulkValue = ""; rr(); }}>
      ${BULK_OPS.map((o) => html`<option value=${o.v} ?selected=${page.bulkOp === o.v}>${o.label}</option>`)}
    </select>
    ${valueInput()}
    <button class="agp-btn agp-primary" ?disabled=${!op || !n || page.bulkBusy || page.unsupported} title=${page.unsupported ? "Bulk edit needs the latest gateway" : ""} @click=${() => void run()}>${page.bulkBusy ? "Applying…" : `Apply to ${n}`}</button>
    <button class="agp-btn" ?disabled=${!n} @click=${() => { page.selected.clear(); rr(); }}>Clear</button>
    <button class="agp-btn agp-icon" aria-label="Leave select mode" @click=${() => setSelectMode(false)}>${I.close}</button>
  </div>`;
}

// ─── Styles ──────────────────────────────────────────────────────────────

const AGE_CSS = `
.age-scrim { position: fixed; inset: 0; z-index: var(--z-modal, 10000); background: color-mix(in srgb, var(--g-bg, #000) 62%, transparent); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
.age-modal { position: fixed; z-index: calc(var(--z-modal, 10000) + 1); inset: 3.5vh 3vw; margin: auto; max-width: 1380px; display: flex; flex-direction: column; min-height: 0;
  border-radius: 18px; border: 1px solid var(--agp-border-2, rgba(212,175,55,.3)); color: var(--agp-fg);
  background: linear-gradient(180deg, color-mix(in srgb, var(--agp-gold) 6%, transparent), transparent 140px), color-mix(in srgb, var(--g-bg, #0b0b0d) 98%, transparent);
  box-shadow: 0 30px 80px rgba(0,0,0,.55), inset 0 1px 0 color-mix(in srgb, var(--agp-gold) 22%, transparent); overflow: hidden; }
.age-modal--sm { inset: 6vh 0 auto; left: 0; right: 0; width: min(960px, 94vw); max-height: 88vh; }
.age-modal--xs { inset: 16vh 0 auto; left: 0; right: 0; width: min(520px, 92vw); max-height: 70vh; }
.age-head { display: flex; align-items: center; gap: 14px; padding: 14px 18px; border-bottom: 1px solid var(--agp-border); flex: none; }
.age-head-id { flex: 1; min-width: 0; }
.age-head-id h2 { margin: 1px 0; font-size: 18px; font-weight: 700; display: flex; align-items: center; gap: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.age-eyebrow { font-size: 10px; letter-spacing: .2em; text-transform: uppercase; color: var(--agp-gold-text); font-weight: 700; }
.age-head-sub { font-size: 11.5px; color: var(--agp-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.age-head-sub code, .age-modal code { font-family: var(--g-font-mono, ui-monospace, monospace); font-size: 11px; color: var(--agp-dim); }
.age-head-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.age-dirty { font-size: 10px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; padding: 2px 8px; border-radius: 99px; color: var(--agp-warn); border: 1px solid color-mix(in srgb, var(--agp-warn) 45%, transparent); }
.age-checking { font-size: 11px; color: var(--agp-faint); }
.age-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 200px minmax(0, 1fr) 300px; }
.age-nav { border-right: 1px solid var(--agp-border); padding: 10px 8px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.age-nav button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 8px 10px; border-radius: 9px; border: 0; background: transparent; color: var(--agp-dim); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-align: left; }
.age-nav button:hover { background: var(--agp-hover); color: var(--agp-fg); }
.age-nav button.on { background: color-mix(in srgb, var(--agp-gold) 13%, transparent); color: var(--agp-gold-text); box-shadow: inset 2px 0 0 var(--agp-gold); }
.age-nav button span { flex: 1; }
.age-nav-err { min-width: 18px; height: 18px; border-radius: 99px; background: var(--agp-bad); color: #fff; font-size: 10.5px; display: grid; place-items: center; padding: 0 5px; }
.age-main { overflow-y: auto; padding: 18px 22px 40px; min-width: 0; }
.age-sec-head h3 { margin: 0; font-size: 16px; font-weight: 700; }
.age-sec-head p { margin: 4px 0 16px; font-size: 12.5px; color: var(--agp-dim); }
.age-sub-h { margin: 20px 0 8px; font-size: 11px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--agp-gold-text); display: flex; gap: 8px; align-items: baseline; }
.age-sub-h small { font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--agp-faint); }
.age-field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 14px; min-width: 0; }
.age-label { font-size: 11.5px; font-weight: 700; color: var(--agp-dim); display: flex; align-items: center; gap: 8px; }
.age-label small { font-weight: 500; color: var(--agp-faint); }
.age-hint { font-size: 11px; color: var(--agp-faint); }
.age-input { height: 36px; padding: 0 11px; border-radius: 10px; border: 1px solid var(--agp-border); background: color-mix(in srgb, var(--agp-surface) 70%, transparent); color: var(--agp-fg); font: inherit; font-size: 13px; min-width: 0; box-sizing: border-box; }
textarea.age-input { height: auto; padding: 9px 11px; resize: vertical; line-height: 1.45; }
.age-input:focus { outline: none; border-color: var(--agp-gold); box-shadow: 0 0 0 3px color-mix(in srgb, var(--agp-gold) 18%, transparent); }
.age-input.is-mono { font-family: var(--g-font-mono, ui-monospace, monospace); font-size: 12.5px; }
.age-field.is-bad .age-input, .age-input.is-bad, .age-input.is-badinput { border-color: var(--agp-bad); }
.age-select { padding-right: 28px; }
.age-grow { flex: 1; }
.age-err { display: flex; gap: 6px; align-items: flex-start; font-size: 12px; color: var(--agp-bad); }
.age-err svg { flex: none; margin-top: 1px; }
.age-warnline { font-size: 11.5px; color: var(--agp-warn); margin: 2px 0; }
.age-muted { color: var(--agp-dim); font-size: 12.5px; }
.age-ok { color: var(--agp-ok); font-size: 12.5px; margin: 0 0 6px; }
.age-bad { color: var(--agp-bad); }
.age-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.age-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 14px; }
.age-seg { display: inline-flex; padding: 3px; border-radius: 10px; border: 1px solid var(--agp-border); background: var(--agp-surface); flex: none; }
.age-seg button { height: 26px; padding: 0 10px; border: 0; border-radius: 7px; background: transparent; color: var(--agp-dim); font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.age-seg button.on { background: color-mix(in srgb, var(--agp-gold) 16%, transparent); color: var(--agp-gold-text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--agp-gold) 35%, transparent); }
.age-toggle { display: flex; align-items: flex-start; gap: 11px; padding: 10px 0; cursor: pointer; }
.age-toggle input { position: absolute; opacity: 0; pointer-events: none; }
.age-switch { flex: none; width: 34px; height: 20px; border-radius: 99px; background: var(--agp-surface-2); border: 1px solid var(--agp-border-2); position: relative; transition: background .15s; margin-top: 1px; }
.age-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--agp-dim); transition: transform .15s, background .15s; }
.age-toggle input:checked + .age-switch { background: color-mix(in srgb, var(--agp-gold) 35%, transparent); border-color: var(--agp-gold); }
.age-toggle input:checked + .age-switch::after { transform: translateX(14px); background: var(--agp-gold); }
.age-toggle input:focus-visible + .age-switch { outline: 2px solid var(--agp-gold); outline-offset: 2px; }
.age-toggle-text { display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
.age-toggle-text small { font-size: 11.5px; color: var(--agp-dim); }
.age-av { flex: none; display: grid; place-items: center; border-radius: 30%; overflow: hidden; --age-c: var(--agp-gold);
  background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--age-c) 40%, transparent), color-mix(in srgb, var(--age-c) 12%, var(--g-bg, #000)));
  border: 1px solid color-mix(in srgb, var(--age-c) 55%, transparent); color: color-mix(in srgb, var(--age-c) 75%, white); }
.age-av img { width: 100%; height: 100%; object-fit: cover; }
.age-mono { font-weight: 700; font-size: 1.05em; }
.age-identity .age-photo { display: flex; gap: 16px; align-items: center; margin-bottom: 16px; }
.age-photo-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.age-photo-actions .age-hint, .age-photo-actions .age-err { flex-basis: 100%; }
.age-icons { display: flex; flex-wrap: wrap; gap: 6px; }
.age-icon-btn { width: 38px; height: 38px; display: grid; place-items: center; border-radius: 10px; border: 1px solid var(--agp-border); background: var(--agp-surface); color: var(--agp-dim); cursor: pointer; }
.age-icon-btn:hover { color: var(--agp-fg); border-color: var(--agp-border-2); }
.age-icon-btn.on { color: var(--agp-gold-text); border-color: var(--agp-gold); background: color-mix(in srgb, var(--agp-gold) 12%, transparent); }
.age-swatches { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.age-swatch { width: 26px; height: 26px; border-radius: 50%; border: 2px solid transparent; background: var(--sw); cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255,255,255,.18); }
.age-swatch.on { border-color: var(--agp-fg); }
.age-hex { width: 104px; font-family: var(--g-font-mono, monospace); }
.age-colorpick { width: 36px; height: 32px; padding: 0; border: 1px solid var(--agp-border); border-radius: 8px; background: none; cursor: pointer; }
.age-prompt { width: 100%; min-height: 340px; font-family: var(--g-font-mono, ui-monospace, monospace); font-size: 12.5px; line-height: 1.55; tab-size: 2; }
.age-versions { display: flex; flex-direction: column; gap: 6px; }
.age-version { border: 1px solid var(--agp-border); border-radius: 10px; padding: 9px 12px; background: var(--agp-surface); }
.age-version-row { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12.5px; }
.age-version-actions { display: flex; gap: 12px; }
.age-diffstat { margin-left: 8px; font-size: 11px; color: var(--agp-faint); }
.age-diffstat i { font-style: normal; }
.age-diffstat .add, .age-dl--add { color: var(--agp-ok); }
.age-diffstat .del, .age-dl--del { color: var(--agp-bad); }
.age-diff { margin: 8px 0 0; max-height: 300px; overflow: auto; font-size: 11.5px; line-height: 1.5; font-family: var(--g-font-mono, monospace); white-space: pre-wrap; word-break: break-word; }
.age-dl--add { background: color-mix(in srgb, var(--agp-ok) 10%, transparent); display: block; }
.age-dl--del { background: color-mix(in srgb, var(--agp-bad) 10%, transparent); display: block; text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--agp-bad) 50%, transparent); }
.age-dl--same { color: var(--agp-faint); display: block; }
.age-chain { list-style: none; padding: 0; margin: 0 0 8px; display: flex; flex-direction: column; gap: 6px; }
.age-chain li { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.age-chain li .age-input { flex: 1; min-width: 160px; }
.age-chain li .age-err { flex-basis: 100%; }
.age-chain-n { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: var(--agp-surface-2); color: var(--agp-dim); }
.age-badge { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 8px; border-radius: 99px; font-size: 10.5px; font-weight: 700; border: 1px solid var(--agp-border-2); color: var(--agp-dim); white-space: nowrap; }
.age-badge--ok { color: var(--agp-ok); border-color: color-mix(in srgb, var(--agp-ok) 45%, transparent); }
.age-badge--warn { color: var(--agp-warn); border-color: color-mix(in srgb, var(--agp-warn) 45%, transparent); }
.age-coders { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; margin-bottom: 12px; }
.age-coder { border: 1px solid var(--agp-border); border-radius: 12px; padding: 10px; background: var(--agp-surface); display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.age-coder.on { border-color: var(--agp-gold); box-shadow: 0 0 0 1px color-mix(in srgb, var(--agp-gold) 40%, transparent); }
.age-coder-pick { background: none; border: 0; padding: 0; color: inherit; font: inherit; cursor: pointer; text-align: left; display: flex; flex-direction: column; gap: 2px; }
.age-coder-why { font-size: 11px; color: var(--agp-dim); display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.age-banner { border: 1px solid var(--agp-border-2); background: var(--agp-surface); padding: 10px 12px; border-radius: 10px; font-size: 12.5px; margin: 8px 0 12px; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.age-banner p { margin: 0; color: var(--agp-dim); }
.age-banner--bad { border-color: color-mix(in srgb, var(--agp-bad) 50%, transparent); background: color-mix(in srgb, var(--agp-bad) 8%, transparent); color: var(--agp-fg); }
.age-banner--warn { border-color: color-mix(in srgb, var(--agp-warn) 50%, transparent); background: color-mix(in srgb, var(--agp-warn) 8%, transparent); max-width: 560px; }
.age-presets { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; margin-bottom: 8px; }
.age-presets--2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.age-preset { text-align: left; border: 1px solid var(--agp-border); border-radius: 12px; padding: 11px 12px; background: var(--agp-surface); color: var(--agp-fg); font: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 4px; }
.age-preset small { font-size: 11.5px; color: var(--agp-dim); line-height: 1.4; }
.age-preset:hover { border-color: var(--agp-border-2); }
.age-preset.on { border-color: var(--agp-gold); background: color-mix(in srgb, var(--agp-gold) 9%, transparent); }
.age-preset.on b { color: var(--agp-gold-text); }
.age-orch { border: 1px solid color-mix(in srgb, var(--agp-gold) 30%, transparent); border-radius: 12px; padding: 4px 14px; margin: 12px 0; background: color-mix(in srgb, var(--agp-gold) 5%, transparent); }
.age-groups { display: flex; flex-direction: column; gap: 6px; }
.age-group-row, .age-tool { display: flex; align-items: center; gap: 10px; justify-content: space-between; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--agp-border); background: var(--agp-surface); }
.age-group-row > div { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; min-width: 0; }
.age-group-row small { flex-basis: 100%; font-size: 11px; color: var(--agp-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.age-search { margin-bottom: 8px; }
.age-search .age-input { width: 100%; }
.age-cat { border: 1px solid var(--agp-border); border-radius: 12px; margin-bottom: 8px; background: color-mix(in srgb, var(--agp-surface) 50%, transparent); }
.age-cat > summary { cursor: pointer; padding: 10px 12px; display: flex; justify-content: space-between; gap: 8px; font-size: 13px; list-style: none; }
.age-cat > summary::-webkit-details-marker { display: none; }
.age-tool-list { display: flex; flex-direction: column; gap: 4px; padding: 0 8px 8px; }
.age-tool { border-color: transparent; background: transparent; }
.age-tool.is-set { border-color: color-mix(in srgb, var(--agp-gold) 30%, transparent); }
.age-tool-id { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.age-tool-id small { font-size: 11px; color: var(--agp-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.age-tool-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--agp-surface-2); border: 1px solid var(--agp-border-2); flex: none; }
.age-tool-dot.on { background: var(--agp-ok); border-color: var(--agp-ok); box-shadow: 0 0 6px color-mix(in srgb, var(--agp-ok) 60%, transparent); }
.age-checks { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 4px 12px; max-height: 420px; overflow-y: auto; padding: 4px 2px; margin-bottom: 12px; }
.age-check { display: flex; gap: 8px; align-items: center; font-size: 12.5px; padding: 5px 4px; border-radius: 8px; cursor: pointer; min-width: 0; }
.age-check span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.age-check:hover { background: var(--agp-hover); }
.age-check input { accent-color: var(--agp-gold); }
.age-bindings, .age-jobs, .age-history, .age-results { list-style: none; padding: 0; margin: 0 0 12px; display: flex; flex-direction: column; gap: 6px; }
.age-bindings li, .age-jobs li, .age-history li { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--agp-border); background: var(--agp-surface); font-size: 12.5px; }
.age-bindings li > span:nth-child(2) { flex: 1; color: var(--agp-dim); }
.age-jobs li > div, .age-history li > div { flex: 1; display: flex; flex-wrap: wrap; gap: 2px 6px; align-items: baseline; min-width: 0; }
.age-jobs small, .age-history small { flex-basis: 100%; font-size: 11px; color: var(--agp-faint); }
.age-results { padding: 12px 18px; overflow-y: auto; }
.age-results li { display: flex; gap: 8px; align-items: center; font-size: 12.5px; }
.age-results li.ok svg { color: var(--agp-ok); }
.age-results li.bad svg, .age-results li.bad span { color: var(--agp-bad); }
.age-preview { border-left: 1px solid var(--agp-border); overflow-y: auto; background: color-mix(in srgb, var(--agp-surface) 45%, transparent); }
.age-preview-toggle { display: none; }
.age-preview-body { padding: 16px; }
.age-preview-h { font-size: 11px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--agp-gold-text); margin-bottom: 10px; display: flex; gap: 8px; align-items: baseline; }
.age-kpi { display: flex; align-items: baseline; gap: 8px; margin-bottom: 12px; }
.age-kpi b { font-size: 34px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--agp-fg); line-height: 1; }
.age-kpi span { font-size: 12px; color: var(--agp-dim); }
.age-pv-sec { border-top: 1px solid var(--agp-border); padding: 10px 0; }
.age-pv-sec p { margin: 0 0 6px; }
.age-pv-h { font-size: 12px; font-weight: 700; margin-bottom: 6px; }
.age-pv-cat > summary { cursor: pointer; font-size: 12.5px; padding: 4px 0; color: var(--agp-dim); }
.age-pv-cat > summary b { color: var(--agp-fg); margin-left: 4px; }
.age-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
.age-chip { font-family: var(--g-font-mono, monospace); font-size: 10.5px; padding: 2px 7px; border-radius: 6px; border: 1px solid var(--agp-border); background: var(--agp-surface); color: var(--agp-dim); }
.age-chip--gold { color: var(--agp-gold-text); border-color: color-mix(in srgb, var(--agp-gold) 40%, transparent); }
.age-chip--off { text-decoration: line-through; opacity: .75; }
.age-state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 40px 20px; text-align: center; }
.age-gallery-body { overflow-y: auto; padding: 16px 18px; }
.age-templates { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; margin-bottom: 16px; }
.age-tpl { --age-c: var(--agp-gold); text-align: left; border: 1px solid var(--agp-border); border-radius: 14px; padding: 12px; background: var(--agp-surface); color: var(--agp-fg); font: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.age-tpl small { font-size: 11.5px; color: var(--agp-dim); line-height: 1.4; }
.age-tpl .age-tpl-role { color: var(--agp-faint); }
.age-tpl .age-av { margin-bottom: 4px; }
.age-tpl.on { border-color: var(--age-c); box-shadow: 0 0 0 1px color-mix(in srgb, var(--age-c) 50%, transparent), 0 8px 24px color-mix(in srgb, var(--age-c) 15%, transparent); }
.age-foot { display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding: 12px 18px; border-top: 1px solid var(--agp-border); }
.age-foot .age-muted { margin-right: auto; }
.age-gallery-body .age-foot { padding: 12px 0 0; }
.age-confirm-body { padding: 14px 18px; margin: 0; font-size: 13px; color: var(--agp-dim); line-height: 1.5; }
.age-toast { position: fixed; z-index: calc(var(--z-modal, 10000) + 5); left: 50%; bottom: 24px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; padding: 10px 12px 10px 14px; border-radius: 12px; font-size: 13px; max-width: min(640px, 92vw);
  background: color-mix(in srgb, var(--g-bg, #0b0b0d) 92%, transparent); border: 1px solid var(--agp-border-2); box-shadow: 0 16px 40px rgba(0,0,0,.45); color: var(--agp-fg); }
.age-toast--ok svg:first-child { color: var(--agp-ok); }
.age-toast--err { border-color: color-mix(in srgb, var(--agp-bad) 50%, transparent); }
.age-toast--err svg:first-child { color: var(--agp-bad); }
.age-toast-x { background: none; border: 0; color: var(--agp-faint); cursor: pointer; padding: 2px; display: grid; }
.age-bulk { position: fixed; z-index: calc(var(--z-floating, 900) + 2); left: 50%; bottom: 20px; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 12px; border-radius: 14px; max-width: 94vw;
  background: color-mix(in srgb, var(--g-bg, #0b0b0d) 92%, transparent); border: 1px solid color-mix(in srgb, var(--agp-gold) 45%, transparent); box-shadow: 0 16px 40px rgba(0,0,0,.45); backdrop-filter: blur(10px); }
.age-bulk b { font-size: 13px; color: var(--agp-gold-text); padding: 0 4px; }
.age-bulk .age-input { height: 34px; }
.age-bulk:has(~ .age-toast) { bottom: 76px; }
@media (max-width: 1100px) {
  .age-body { grid-template-columns: 180px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto; }
  .age-preview { grid-column: 1 / -1; border-left: 0; border-top: 1px solid var(--agp-border); max-height: 42vh; }
  .age-preview:not(.open) .age-preview-body { display: none; }
  .age-preview-toggle { display: flex; width: 100%; justify-content: space-between; align-items: center; padding: 11px 16px; background: none; border: 0; color: var(--agp-gold-text); font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; }
}
@media (max-width: 760px) {
  .age-modal { inset: 0; border-radius: 0; border: 0; padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px); }
  .age-modal--sm, .age-modal--xs { inset: auto 0 0 0; width: 100%; max-height: 92vh; border-radius: 18px 18px 0 0; }
  .age-head { padding: 10px 12px; gap: 10px; flex-wrap: wrap; }
  .age-head .age-av { width: 36px !important; height: 36px !important; }
  .age-head-id h2 { font-size: 16px; }
  .age-head-actions { gap: 6px; }
  .age-body { display: flex; flex-direction: column; }
  .age-nav { flex-direction: row; overflow-x: auto; overflow-y: hidden; border-right: 0; border-bottom: 1px solid var(--agp-border); padding: 6px 8px; flex: none; scrollbar-width: none; }
  .age-nav::-webkit-scrollbar { display: none; }
  .age-nav button { width: auto; flex: none; padding: 7px 10px; font-size: 12.5px; }
  .age-nav button.on { box-shadow: inset 0 -2px 0 var(--agp-gold); }
  .age-main { flex: 1; padding: 14px 14px 24px; }
  .age-grid2, .age-presets--2 { grid-template-columns: minmax(0, 1fr); }
  .age-preview { flex: none; max-height: 46vh; }
  .age-tool, .age-group-row { flex-wrap: wrap; }
  .age-bulk { left: 8px; right: 8px; transform: none; z-index: 950; bottom: calc(var(--mnav-tabs-h, 58px) + env(safe-area-inset-bottom, 0px) + 8px); }
  .age-bulk > .age-input { flex: 1 1 100%; min-width: 0; }
  .age-bulk > .agp-primary { flex: 1 1 auto; justify-content: center; }
  .age-toast { bottom: 12px; }
}
`;
