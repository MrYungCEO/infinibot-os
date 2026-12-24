/**
 * Agent editor controller — state, RPC wrappers and pure helpers for the
 * full agent editor on the Agents page (views/agent-editor.ts).
 *
 * Backend: agents.editor.* (src/gateway/server-methods/agents-editor.ts).
 * Every write goes through agents.editor.save with the entry hash the editor
 * was opened with, so a change made elsewhere is never silently overwritten,
 * and `agents.*` edits hot-reload (live on the agent's next message).
 *
 * Patches are TOP-LEVEL REPLACE per key (null deletes): the editor keeps a
 * full draft copy of the raw config entry and sends only the keys that differ.
 */
import type { GatewayBrowserClient } from "../gateway";

// ─── Contract types ──────────────────────────────────────────────────────

export type AgentEntry = Record<string, unknown> & { id: string };
export type Issue = { path: string; message: string };

export type CatalogTool = { name: string; description: string; category: string; pluginId?: string };
export type ToolPreset = { label: string; description: string; tools: Record<string, unknown> };
export type AgentTemplate = {
  id: string;
  name: string;
  role: string;
  department: string;
  icon: string;
  color: string;
  preset: string;
  description: string;
  systemPrompt: string;
};
export type CliCoder = {
  backend: string;
  tool: string;
  name: string;
  ready: boolean;
  installed: boolean;
  reason?: string;
  connect?: string;
};
export type EditorCatalog = {
  tools: CatalogTool[];
  groups: Record<string, string[]>;
  presets: Record<string, ToolPreset>;
  templates: AgentTemplate[];
  cliCoders: CliCoder[];
  channels: string[];
  agents: Array<{ id: string; name: string; archived: boolean; department?: string }>;
  defaults: { limits: { maxDepth: number; maxChildren: number }; orchestrationGroup?: string };
};
export type EffectivePreview = {
  sessionKey: string;
  tools: string[];
  count: number;
  orchestration: { granted: string[]; reason?: string };
  shared: { sessionKey?: string; tools: string[]; count: number };
  spawnTargets: string[];
  limits: { maxDepth: number; maxChildren: number };
};
export type Binding = {
  agentId?: string;
  match: { channel: string; accountId?: string; peer?: unknown; guildId?: string };
} & Record<string, unknown>;
export type PromptVersion = { auditId: string; ts: number; prompt: string; previous: string };
export type AuditRow = { id: string; ts: number; action: string; fields: string[] };
export type EditorGetResult = {
  agent: AgentEntry;
  hash: string;
  bindings: Binding[];
  preview: EffectivePreview;
  promptVersions: PromptVersion[];
  audit: AuditRow[];
  seedManaged: boolean;
  plugin: string | null;
};
export type SaveResult = {
  agent: AgentEntry;
  hash: string;
  preview?: EffectivePreview;
  warnings: Issue[];
  auditId?: string;
  hotReloaded?: boolean;
};
export type BulkOp = {
  addTools?: string[];
  removeTools?: string[];
  denyTools?: string[];
  undenyTools?: string[];
  preset?: string;
  model?: string | null;
  department?: string | null;
  archived?: boolean;
};
export type BulkResult = { ok: boolean; results: Array<{ id: string; ok: boolean; error?: string; action?: string }> };

/** Keys agents.editor.save accepts (mirror of EDITABLE_KEYS on the gateway). */
export const EDITABLE_KEYS = [
  "name",
  "identity",
  "department",
  "role",
  "systemPrompt",
  "model",
  "type",
  "cliCommand",
  "cliRouting",
  "autoApprove",
  "defaultCoderBackend",
  "fallbackCoderBackend",
  "tools",
  "skills",
  "enabledMCPs",
  "subagents",
  "memoryScope",
  "approvals",
  "limits",
  "voice",
  "workspace",
  "archived",
  "secureOnly",
  "thinking",
  "execution",
  "groupChat",
] as const;

export const ORCHESTRATION_GROUP = "group:orchestration";
export const CODER_BACKENDS = ["claude-code", "codex", "opencode", "gemini", "grok"] as const;
export const CODER_BACKEND_CLI: Record<string, string> = {
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
  gemini: "gemini",
  grok: "grok",
};

// ─── Errors ──────────────────────────────────────────────────────────────

/** True when the gateway predates agents.editor.* (unknown method). */
export function isUnknownMethodError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /unknown method|method not found|no handler/i.test(msg);
}

/**
 * Field issues from a failed save. The gateway joins them into the message
 * ("path: message; path: message") and may also attach them as details.
 */
export function issuesFromError(err: unknown): Issue[] {
  const details = (err as { details?: { errors?: unknown } } | null)?.details;
  if (details && Array.isArray(details.errors)) {
    return (details.errors as Issue[]).filter((e) => e && typeof e.message === "string");
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/changed somewhere else/i.test(msg)) return [{ path: "", message: msg }];
  const parts = msg.split(/;\s+/).map((p) => p.trim()).filter(Boolean);
  const out: Issue[] = [];
  for (const p of parts) {
    const m = /^([A-Za-z0-9_.[\]-]+):\s+(.+)$/.exec(p);
    if (m) out.push({ path: m[1] === "agent" ? "" : m[1], message: m[2] });
    else out.push({ path: "", message: p });
  }
  return out.length ? out : [{ path: "", message: msg || "Save failed" }];
}

// ─── Pure helpers ────────────────────────────────────────────────────────

/** Stable JSON (sorted keys) for structural equality. */
export function stableJson(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>)
    .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

/** Drop empty strings, empty arrays and empty objects (recursively) so "cleared" equals "absent". */
export function pruneEmpty(v: unknown): unknown {
  if (typeof v === "string") return v.trim() === "" ? undefined : v;
  if (Array.isArray(v)) return v.length ? v : undefined;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const p = pruneEmpty(val);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
}

/**
 * The agents.editor.save patch for a draft: every editable key whose value
 * differs from the original — the whole value (replace semantics), or null
 * when the draft cleared it.
 */
export function buildPatch(original: Record<string, unknown>, draft: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of EDITABLE_KEYS) {
    const before = pruneEmpty(original[key]);
    const after = pruneEmpty(draft[key]);
    if (stableJson(before) === stableJson(after)) continue;
    patch[key] = after === undefined ? null : after;
  }
  return patch;
}

export function bindingsChanged(a: Binding[], b: Binding[]): boolean {
  const norm = (list: Binding[]) =>
    stableJson(list.map(({ agentId: _a, ...rest }) => pruneEmpty(rest) ?? {}));
  return norm(a) !== norm(b);
}

/** Agent id from a display name: lowercase, a-z0-9_-, ≤48 chars, starts alphanumeric. */
export function slugifyAgentId(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+/, "")
    .slice(0, 48)
    .replace(/[-_]+$/, "");
  return s || "agent";
}

/** A slug not in `taken` (adds -2, -3, … within the 48-char limit). */
export function uniqueAgentId(base: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  const root = slugifyAgentId(base);
  if (!set.has(root)) return root;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const id = `${root.slice(0, 48 - suffix.length).replace(/[-_]+$/, "")}${suffix}`;
    if (!set.has(id)) return id;
  }
  return `${root.slice(0, 40)}-${Date.now().toString(36).slice(-6)}`;
}

export const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export type DiffLine = { op: "same" | "add" | "del"; text: string };

/** Line diff (LCS). Falls back to delete-all/add-all for very large inputs. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (before === after) return a.map((text) => ({ op: "same", text }));
  if (a.length * b.length > 2_000_000) {
    return [...a.map((text) => ({ op: "del" as const, text })), ...b.map((text) => ({ op: "add" as const, text }))];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: "del", text: a[i++] });
    else out.push({ op: "add", text: b[j++] });
  }
  while (i < n) out.push({ op: "del", text: a[i++] });
  while (j < m) out.push({ op: "add", text: b[j++] });
  return out;
}

export function diffStats(d: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of d) {
    if (l.op === "add") added++;
    else if (l.op === "del") removed++;
  }
  return { added, removed };
}

// Editor sections (also the targets validation errors map to).
export type EditorSection =
  | "identity"
  | "prompt"
  | "brain"
  | "tools"
  | "skills"
  | "mcp"
  | "channels"
  | "memory"
  | "delegation"
  | "schedules"
  | "limits"
  | "voice"
  | "workspace"
  | "approvals"
  | "history";

const PATH_SECTION: Record<string, EditorSection> = {
  id: "identity",
  name: "identity",
  identity: "identity",
  department: "identity",
  role: "identity",
  systemPrompt: "prompt",
  model: "brain",
  type: "brain",
  cliCommand: "brain",
  cliRouting: "brain",
  autoApprove: "brain",
  defaultCoderBackend: "brain",
  fallbackCoderBackend: "brain",
  thinking: "brain",
  execution: "brain",
  tools: "tools",
  skills: "skills",
  enabledMCPs: "mcp",
  bindings: "channels",
  memoryScope: "memory",
  subagents: "delegation",
  limits: "limits",
  voice: "voice",
  workspace: "workspace",
  approvals: "approvals",
};

/** Section a validation path belongs to ("model.fallbacks.0" → brain). */
export function sectionForPath(path: string): EditorSection | null {
  const head = path.split(/[.[]/)[0] ?? "";
  return PATH_SECTION[head] ?? null;
}

/** Messages for one field: exact path or anything under it. */
export function issuesAt(issues: Issue[], prefix: string): string[] {
  return issues
    .filter((e) => e.path === prefix || e.path.startsWith(`${prefix}.`) || e.path.startsWith(`${prefix}[`))
    .map((e) => e.message);
}

/** Issue count per section (errors without a known section count as "identity"-less "general"). */
export function issuesBySection(issues: Issue[]): Map<EditorSection | "general", number> {
  const out = new Map<EditorSection | "general", number>();
  for (const e of issues) {
    const s = sectionForPath(e.path) ?? "general";
    out.set(s, (out.get(s) ?? 0) + 1);
  }
  return out;
}

// Model ------------------------------------------------------------------

export function readModel(model: unknown): { primary: string; fallbacks: string[] } {
  if (typeof model === "string") return { primary: model, fallbacks: [] };
  const m = (model ?? {}) as { primary?: unknown; fallbacks?: unknown };
  return {
    primary: typeof m.primary === "string" ? m.primary : "",
    fallbacks: Array.isArray(m.fallbacks) ? m.fallbacks.filter((f): f is string => typeof f === "string") : [],
  };
}

/** Config value for a model choice: a string when there are no fallbacks. */
export function writeModel(primary: string, fallbacks: string[]): unknown {
  const p = primary.trim();
  const f = fallbacks.map((x) => x.trim()).filter(Boolean);
  if (!f.length) return p || undefined;
  return p ? { primary: p, fallbacks: f } : { fallbacks: f };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it);
  return next;
}

// Tools ------------------------------------------------------------------

export type ToolsConfig = {
  profile?: string;
  allow?: string[];
  alsoAllow?: string[];
  deny?: string[];
  orchestration?: { enabled?: boolean; sharedRooms?: boolean };
} & Record<string, unknown>;
export type ToolMark = "inherit" | "allow" | "deny";

export function readTools(tools: unknown): ToolsConfig {
  return tools && typeof tools === "object" ? structuredClone(tools as ToolsConfig) : {};
}

/** Which list "allow" writes to: the allow-list when one is in use, else alsoAllow. */
function allowKey(t: ToolsConfig): "allow" | "alsoAllow" {
  return Array.isArray(t.allow) && t.allow.length > 0 ? "allow" : "alsoAllow";
}

export function toolMark(t: ToolsConfig, name: string): ToolMark {
  if (t.deny?.includes(name)) return "deny";
  if (t.allow?.includes(name) || t.alsoAllow?.includes(name)) return "allow";
  return "inherit";
}

function tidyTools(t: ToolsConfig): ToolsConfig {
  for (const k of ["allow", "alsoAllow", "deny"] as const) {
    if (Array.isArray(t[k]) && t[k]!.length === 0) delete t[k];
  }
  if (t.orchestration) {
    if (t.orchestration.enabled === undefined) delete t.orchestration.enabled;
    if (t.orchestration.sharedRooms === undefined) delete t.orchestration.sharedRooms;
    if (!Object.keys(t.orchestration).length) delete t.orchestration;
  }
  return t;
}

/** Set one tool (or group) to allow / deny / inherit; returns a new tools object. */
export function setToolMark(tools: ToolsConfig, name: string, mark: ToolMark): ToolsConfig {
  const t = readTools(tools);
  const key = allowKey(t);
  t.allow = (t.allow ?? []).filter((x) => x !== name);
  t.alsoAllow = (t.alsoAllow ?? []).filter((x) => x !== name);
  t.deny = (t.deny ?? []).filter((x) => x !== name);
  // Removing the last allow-list entry would flip allow-list mode off; keep
  // the list it came from instead.
  if (mark === "allow") (key === "allow" ? (t.allow ??= []) : (t.alsoAllow ??= [])).push(name);
  if (mark === "deny") t.deny.push(name);
  // Taking the last entry off an allow-list must not turn it into "every
  // tool" (an empty/missing allow-list means no restriction): keep the
  // agent restricted to the bare minimum instead.
  if (key === "allow" && t.allow.length === 0) t.allow = ["session_status"];
  return tidyTools(t);
}

/** Orchestration is on unless denied or explicitly disabled. */
export function orchestrationOn(tools: ToolsConfig): boolean {
  if (tools.deny?.includes(ORCHESTRATION_GROUP)) return false;
  if (tools.orchestration?.enabled === false) return false;
  return true;
}

export function setOrchestration(tools: ToolsConfig, on: boolean): ToolsConfig {
  let t = readTools(tools);
  if (on) {
    t.deny = (t.deny ?? []).filter((x) => x !== ORCHESTRATION_GROUP);
    if (t.orchestration) delete t.orchestration.enabled;
  } else {
    t = setToolMark(t, ORCHESTRATION_GROUP, "deny");
  }
  return tidyTools(t);
}

export function setSharedRoomsOrchestration(tools: ToolsConfig, on: boolean): ToolsConfig {
  const t = readTools(tools);
  t.orchestration = { ...(t.orchestration ?? {}), sharedRooms: on ? true : undefined };
  return tidyTools(t);
}

/** Replace the tool policy with a preset, keeping the orchestration sub-settings. */
export function applyPreset(tools: ToolsConfig, preset: ToolPreset): ToolsConfig {
  const t = structuredClone(preset.tools) as ToolsConfig;
  const orch = readTools(tools).orchestration;
  if (orch && !(t.deny ?? []).includes(ORCHESTRATION_GROUP)) t.orchestration = { ...orch };
  return tidyTools(t);
}

/** Preset id the policy matches exactly (ignoring orchestration sub-settings), else "custom". */
export function detectPreset(tools: ToolsConfig, presets: Record<string, ToolPreset>): string {
  const strip = (x: ToolsConfig) => {
    const { orchestration: _o, ...rest } = readTools(x);
    return stableJson(pruneEmpty(rest) ?? {});
  };
  const mine = strip(tools);
  if (mine === "{}") return "inherit";
  for (const [id, p] of Object.entries(presets)) if (strip(p.tools as ToolsConfig) === mine) return id;
  return "custom";
}

/** Catalog tools grouped by category, filtered by a search query. */
export function groupToolsByCategory(tools: CatalogTool[], query = ""): Array<{ category: string; tools: CatalogTool[] }> {
  const q = query.trim().toLowerCase();
  const map = new Map<string, CatalogTool[]>();
  for (const t of tools) {
    if (q && !`${t.name} ${t.description} ${t.category}`.toLowerCase().includes(q)) continue;
    const list = map.get(t.category) ?? [];
    list.push(t);
    map.set(t.category, list);
  }
  const rank = (c: string) => (c === "orchestration" ? 0 : c.startsWith("plugin:") ? 2 : c === "other" ? 3 : 1);
  return [...map.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([category, list]) => ({ category, tools: list }));
}

export function categoryLabel(c: string): string {
  if (c.startsWith("plugin:")) return `Plugin · ${c.slice(7)}`;
  const named: Record<string, string> = {
    orchestration: "Orchestration",
    fs: "Files",
    runtime: "Shell & runtime",
    web: "Web",
    memory: "Memory",
    ui: "Interface",
    messaging: "Messaging",
    automation: "Automation",
    nodes: "Devices",
    desktop: "Desktop",
    approvals: "Approvals & completion",
    other: "Other",
  };
  return named[c] ?? c.charAt(0).toUpperCase() + c.slice(1);
}

/** Category of a tool name in the catalog (unknown → "other"). */
export function categoryOf(name: string, catalog: CatalogTool[] | undefined): string {
  return catalog?.find((t) => t.name === name)?.category ?? "other";
}

/** Toggle membership of a string in a list (returns a new list). */
export function toggleIn(list: string[] | undefined, value: string, on: boolean): string[] {
  const set = new Set(list ?? []);
  if (on) set.add(value);
  else set.delete(value);
  return [...set];
}

// Avatar -----------------------------------------------------------------

export const MAX_AVATAR_BYTES = 500 * 1024;

export function avatarFileProblem(file: { type: string; size: number }): string | null {
  if (!/^image\/(png|jpe?g|webp|gif|svg\+xml)$/.test(file.type)) return "Use a PNG, JPEG, WebP, GIF or SVG image.";
  if (file.size > MAX_AVATAR_BYTES) return `That image is ${Math.round(file.size / 1024)} KB; keep it under 500 KB.`;
  return null;
}

export function readFileAsDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error ?? new Error("Could not read the file"));
    r.onload = () => (typeof r.result === "string" ? resolve(r.result) : reject(new Error("Could not read the file")));
    r.readAsDataURL(file);
  });
}

export const HEX_RE = /^#[0-9a-f]{6}$/i;

// ─── RPC wrappers ────────────────────────────────────────────────────────

type Req = Pick<GatewayBrowserClient, "request">;

export const editorRpc = {
  catalog: (c: Req) => c.request("agents.editor.catalog", {}) as Promise<EditorCatalog>,
  get: (c: Req, id: string) => c.request("agents.editor.get", { id }) as Promise<EditorGetResult>,
  validate: (c: Req, id: string, patch: Record<string, unknown>, bindings?: Binding[]) =>
    c.request("agents.editor.validate", { id, patch, ...(bindings ? { bindings } : {}) }) as Promise<{
      ok: boolean;
      errors: Issue[];
      warnings: Issue[];
      preview?: EffectivePreview;
    }>,
  save: (c: Req, id: string, patch: Record<string, unknown>, expectedHash: string, bindings?: Binding[]) =>
    c.request("agents.editor.save", { id, patch, expectedHash, ...(bindings ? { bindings } : {}) }) as Promise<SaveResult>,
  create: (c: Req, params: { id: string; name?: string; template?: string; from?: string; entry?: Record<string, unknown> }) =>
    c.request("agents.editor.create", params) as Promise<SaveResult>,
  remove: (c: Req, id: string) => c.request("agents.editor.delete", { id }) as Promise<SaveResult>,
  bulk: (c: Req, ids: string[], op: BulkOp) => c.request("agents.editor.bulk", { ids, op }) as Promise<BulkResult>,
  exportAgents: (c: Req, ids?: string[]) =>
    c.request("agents.editor.export", ids?.length ? { ids } : {}) as Promise<{ format: string; agents: unknown[] }>,
  importAgents: (c: Req, doc: unknown, overwrite = false) =>
    c.request("agents.editor.import", { doc, overwrite }) as Promise<BulkResult>,
  history: (c: Req, id?: string) => c.request("agents.editor.history", id ? { id } : {}) as Promise<{ entries: AuditRow[] }>,
  undo: (c: Req, id: string, auditId?: string) =>
    c.request("agents.editor.undo", { id, ...(auditId ? { auditId } : {}) }) as Promise<SaveResult>,
  restorePrompt: (c: Req, id: string, auditId: string, which?: "previous") =>
    c.request("agents.editor.restorePrompt", { id, auditId, ...(which ? { which } : {}) }) as Promise<SaveResult>,
};

/**
 * Save a small change to one agent through agents.editor.save (keeps every
 * other field, incl. tools.deny/profile). `build` receives the current raw
 * entry and returns the patch. Returns false when the gateway has no
 * agents.editor.* yet, so legacy callers can fall back to config.patch.
 */
export async function editorPatchAgent(
  client: Req,
  id: string,
  build: (entry: AgentEntry) => Record<string, unknown>,
): Promise<boolean> {
  let got: EditorGetResult;
  try {
    got = await editorRpc.get(client, id);
  } catch (err) {
    if (isUnknownMethodError(err)) return false;
    throw err;
  }
  await editorRpc.save(client, id, build(got.agent), got.hash);
  return true;
}

/** Download a JSON document as a file. */
export function downloadJson(filename: string, doc: unknown) {
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}
