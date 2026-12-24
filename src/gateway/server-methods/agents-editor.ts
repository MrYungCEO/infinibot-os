/**
 * agents.editor.* — the Agents page editor backend.
 *
 * One place that reads, validates and writes an agent's whole config entry
 * (`agents.list[]`) plus the channel bindings that route to it, with:
 * - field-level validation (clear errors, path + message) on top of the config schema;
 * - a live preview of the effective tool list ("what this agent can actually
 *   do") computed with the same policy pipeline the runtime uses, for a draft
 *   that isn't saved yet;
 * - an audit log (before/after per change) with undo and prompt versions;
 * - create from template / duplicate / import, export, archive, delete, bulk edit.
 *
 * Writes go through writeConfigFile; `agents.*` changes hot-reload (the
 * config reloader treats them as "none" = no restart), so a save takes effect
 * on the agent's next turn. Works the same on local installs, desktop and
 * cloud tenants (each tenant edits its own workspace config).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  ORCHESTRATION_GROUP,
  resolveOrchestrationGrant,
} from "../../agents/orchestration-access.js";
import { resolveSpawnLimits } from "../../agents/spawn-limits.js";
import { TOOL_GROUPS, normalizeToolName } from "../../agents/tool-policy.js";
import { listCliCoders } from "../../agents/tools/agents-list-tool.js";
import { createInfiniBotTools } from "../../agents/infinibot-tools.js";
import {
  loadConfig,
  parseConfigJson5,
  readConfigFileSnapshot,
  validateConfigObjectWithPlugins,
  writeConfigFile,
} from "../../config/config.js";
import { resolveStateDir } from "../../config/paths.js";
import type { InfinibotConfig } from "../../config/types.infinibot.js";
import { proxyMethodsToMaster } from "../../federation/satellite-context.js";
import { dropEmptyToolSlots } from "../../plugins/core-tool-slots.js";
import { getPluginToolMeta } from "../../plugins/tools.js";
import {
  APPROVAL_TOOLS,
  GUIDE_TOOLS,
  VERIFIED_COMPLETION_TOOLS,
} from "../../verification/tool-names.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import { resolveAgentToolsForSession } from "./agent-tools.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";

type AgentEntry = Record<string, unknown> & { id: string };
type Issue = { path: string; message: string };

// ── Field whitelist ───────────────────────────────────────────────────────

/** Top-level agent keys the editor may write (replace semantics; null deletes). */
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
const EDITABLE = new Set<string>(EDITABLE_KEYS);
/** Fields a roster re-seed would overwrite: editing one marks the agent customised. */
const SEED_OWNED = new Set(["name", "systemPrompt", "model", "tools", "skills", "subagents"]);

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const MAX_AVATAR_CHARS = 700_000; // ~512 KB image as a data URI
const MAX_PROMPT_CHARS = 200_000;

// ── Tool presets + templates ──────────────────────────────────────────────

const BASE_ALWAYS = [...VERIFIED_COMPLETION_TOOLS, ...APPROVAL_TOOLS, ...GUIDE_TOOLS];

export const TOOL_PRESETS: Record<
  string,
  { label: string; description: string; tools: Record<string, unknown> }
> = {
  owner: {
    label: "Owner full access",
    description:
      "Every tool, including plugins installed later, in your own chats. Risky actions ask you first. Shared rooms keep the standard list.",
    tools: { profile: "owner" },
  },
  standard: {
    label: "Standard",
    description:
      "Web, memory, notes, kanban, research and orchestration (spawn agents + CLI coders). No shell or file writes.",
    tools: {
      allow: [
        "group:web",
        "group:memory",
        ORCHESTRATION_GROUP,
        "notes",
        "kanban",
        "research",
        "file_context",
        ...BASE_ALWAYS,
      ],
    },
  },
  "read-only": {
    label: "Read-only",
    description:
      "Looks things up and reports back. Can't write files, run commands or start other agents.",
    tools: {
      allow: [
        "group:web",
        "group:memory",
        "notes",
        "kanban",
        "research",
        "file_context",
        ...BASE_ALWAYS,
      ],
      deny: [
        "write",
        "edit",
        "apply_patch",
        "exec",
        "process",
        "gateway",
        "cron",
        ORCHESTRATION_GROUP,
      ],
    },
  },
  coding: {
    label: "Coding",
    description: "Files, shell, sessions and memory (the coding profile) plus orchestration.",
    tools: { profile: "coding" },
  },
};

export const AGENT_TEMPLATES: Array<{
  id: string;
  name: string;
  role: string;
  department: string;
  icon: string;
  color: string;
  preset: string;
  description: string;
  systemPrompt: string;
}> = [
  {
    id: "blank",
    name: "New agent",
    role: "Assistant",
    department: "General",
    icon: "spark",
    color: "#d4af37",
    preset: "standard",
    description: "Start from scratch.",
    systemPrompt: "",
  },
  {
    id: "researcher",
    name: "Researcher",
    role: "Research analyst",
    department: "Research",
    icon: "search",
    color: "#5b8def",
    preset: "standard",
    description: "Finds, reads and summarises sources; cites everything.",
    systemPrompt:
      "You are a research analyst. Search the web and the shared memory, read the primary sources, and answer with a short summary followed by the evidence and links. Say what you could not verify. Hand coding work to a CLI coder (claude_coder) and wait for it with subagents_wait.",
  },
  {
    id: "dev-lead",
    name: "Dev lead",
    role: "Engineering lead",
    department: "Engineering",
    icon: "code",
    color: "#22c55e",
    preset: "coding",
    description: "Plans engineering work and delegates it to CLI coders, then verifies.",
    systemPrompt:
      "You lead engineering work. Break the request into clear tasks, start each one with claude_coder / codex_coder (pick the CLI that is ready; agents_list shows which), wait with subagents_wait and only report work as done when the run is VERIFIED.",
  },
  {
    id: "support",
    name: "Support",
    role: "Customer support",
    department: "Support",
    icon: "chat",
    color: "#f59e0b",
    preset: "read-only",
    description: "Answers customers politely in shared rooms; escalates to you.",
    systemPrompt:
      "You answer customer questions politely and briefly. Never share private information about the owner or other customers. When you can't help, say you'll pass it on and use request_approval to escalate to the owner.",
  },
  {
    id: "analyst",
    name: "Analyst",
    role: "Data analyst",
    department: "Finance",
    icon: "chart",
    color: "#a855f7",
    preset: "standard",
    description: "Turns numbers into decisions: KPIs, trends and short reports.",
    systemPrompt:
      "You are a data analyst. Pull the numbers you need, show the calculation, and end with a one-line recommendation. Spawn another agent with sessions_spawn when a specialist is better placed.",
  },
  {
    id: "writer",
    name: "Writer",
    role: "Content writer",
    department: "Marketing",
    icon: "pen",
    color: "#ec4899",
    preset: "standard",
    description: "Drafts posts, emails and scripts in the brand voice.",
    systemPrompt:
      "You write clear, punchy copy in the owner's brand voice. Offer two options when the brief is open. Never publish or send without the owner's OK.",
  },
  {
    id: "ops",
    name: "Ops monitor",
    role: "Operations",
    department: "Operations",
    icon: "pulse",
    color: "#14b8a6",
    preset: "standard",
    description: "Watches schedules, health and queues; reports problems early.",
    systemPrompt:
      "You keep operations healthy. Check the schedules, kanban and running agents, report anything stuck or failing with the evidence, and propose the smallest fix.",
  },
];

// ── Config IO ──────────────────────────────────────────────────────────────

async function readRawConfig(): Promise<InfinibotConfig> {
  const snapshot = await readConfigFileSnapshot();
  const parsed = parseConfigJson5(snapshot.raw ?? "{}");
  return parsed.ok && parsed.parsed && typeof parsed.parsed === "object"
    ? (parsed.parsed as InfinibotConfig)
    : ({} as InfinibotConfig);
}

function listOf(cfg: InfinibotConfig): AgentEntry[] {
  if (!cfg.agents) cfg.agents = {};
  if (!Array.isArray(cfg.agents.list)) cfg.agents.list = [];
  return cfg.agents.list as unknown as AgentEntry[];
}

function findAgent(cfg: InfinibotConfig, id: string): AgentEntry | undefined {
  return listOf(cfg).find((a) => a?.id === id);
}

export function entryHash(entry: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(entry ?? null))
    .digest("hex")
    .slice(0, 16);
}

let writeChain: Promise<unknown> = Promise.resolve();
/** Serialise config writes from this module (read-modify-write). */
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => undefined);
  return next;
}

// ── Audit log ──────────────────────────────────────────────────────────────

export type AuditEntry = {
  id: string;
  ts: number;
  agentId: string;
  action: "create" | "update" | "delete" | "archive" | "restore" | "undo" | "bulk" | "import";
  /** Changed top-level keys. */
  fields: string[];
  before: AgentEntry | null;
  after: AgentEntry | null;
  bindingsBefore?: unknown[];
  bindingsAfter?: unknown[];
  actor?: string;
};

let auditDirOverride: string | undefined;
/** Test hook. */
export function _setAgentsAuditDirForTests(dir: string | undefined) {
  auditDirOverride = dir;
}
function auditFile(): string {
  const dir = auditDirOverride ?? path.join(resolveStateDir(), "agents-editor");
  return path.join(dir, "audit.jsonl");
}

function appendAudit(entry: Omit<AuditEntry, "id" | "ts">): AuditEntry {
  const full: AuditEntry = { id: crypto.randomUUID().slice(0, 12), ts: Date.now(), ...entry };
  try {
    const file = auditFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify(full)}\n`, { mode: 0o600 });
  } catch {
    /* audit is best-effort; the config write already happened */
  }
  return full;
}

export function readAudit(agentId?: string, limit = 50): AuditEntry[] {
  let raw = "";
  try {
    raw = fs.readFileSync(auditFile(), "utf8");
  } catch {
    return [];
  }
  const out: AuditEntry[] = [];
  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      const e = JSON.parse(line) as AuditEntry;
      if (!agentId || e.agentId === agentId) out.push(e);
    } catch {
      /* skip */
    }
  }
  return out;
}

function changedKeys(before: AgentEntry | null, after: AgentEntry | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter(
    (k) =>
      JSON.stringify((before as Record<string, unknown> | null)?.[k]) !==
      JSON.stringify((after as Record<string, unknown> | null)?.[k]),
  );
}

// ── Validation ─────────────────────────────────────────────────────────────

function knownToolNames(cfg: InfinibotConfig): Set<string> {
  const names = new Set<string>();
  for (const t of catalogTools(cfg)) names.add(t.name);
  for (const g of Object.keys(TOOL_GROUPS)) names.add(g);
  return names;
}

/** Field-level checks beyond the schema; warnings never block a save. */
export function validateAgentEntry(
  entry: AgentEntry,
  cfg: InfinibotConfig,
  opts: { known?: Set<string> } = {},
): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  if (!ID_RE.test(entry.id)) {
    errors.push({
      path: "id",
      message: "Use 1-48 lowercase letters, digits, - or _ (start with a letter or digit).",
    });
  }
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (!name) errors.push({ path: "name", message: "Give the agent a name." });
  else if (name.length > 60)
    errors.push({ path: "name", message: "Keep the name under 60 characters." });
  const identity = (entry.identity ?? {}) as Record<string, unknown>;
  if (typeof identity.avatar === "string" && identity.avatar.length > MAX_AVATAR_CHARS) {
    errors.push({
      path: "identity.avatar",
      message: "The photo is too large; use one under 500 KB.",
    });
  }
  if (typeof identity.avatar === "string" && identity.avatar.startsWith("data:")) {
    if (!/^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/.test(identity.avatar)) {
      errors.push({
        path: "identity.avatar",
        message: "The photo must be a PNG, JPEG, WebP, GIF or SVG image.",
      });
    }
  }
  if (typeof entry.systemPrompt === "string" && entry.systemPrompt.length > MAX_PROMPT_CHARS) {
    errors.push({
      path: "systemPrompt",
      message: "The system prompt is too long (max 200,000 characters).",
    });
  }
  const model = entry.model;
  const primary = typeof model === "string" ? model : (model as { primary?: unknown })?.primary;
  if (typeof primary === "string" && primary.trim() && !primary.includes("/")) {
    errors.push({
      path: "model",
      message: 'Pick a model as "provider/model" (e.g. anthropic/claude-opus-5-5).',
    });
  }
  const fallbacks = (model as { fallbacks?: unknown })?.fallbacks;
  if (Array.isArray(fallbacks)) {
    fallbacks.forEach((f, i) => {
      if (typeof f !== "string" || !f.includes("/")) {
        errors.push({
          path: `model.fallbacks.${i}`,
          message: 'Fallback models use "provider/model".',
        });
      }
    });
  }
  const tools = (entry.tools ?? {}) as { allow?: unknown; alsoAllow?: unknown; deny?: unknown };
  if (
    Array.isArray(tools.allow) &&
    tools.allow.length > 0 &&
    Array.isArray(tools.alsoAllow) &&
    tools.alsoAllow.length > 0
  ) {
    errors.push({
      path: "tools",
      message: "Use either an allow list or extra tools (alsoAllow), not both.",
    });
  }
  const known = opts.known;
  if (known) {
    for (const key of ["allow", "deny"] as const) {
      const list = tools[key];
      if (!Array.isArray(list)) continue;
      const unknown = list
        .filter((t): t is string => typeof t === "string")
        .filter((t) => !t.includes("*") && !known.has(normalizeToolName(t)));
      if (unknown.length) {
        warnings.push({
          path: `tools.${key}`,
          message: `Not installed here (kept, ignored until available): ${unknown.slice(0, 8).join(", ")}`,
        });
      }
    }
  }
  const ids = new Set(listOf(cfg).map((a) => a.id));
  const allowAgents = (entry.subagents as { allowAgents?: unknown } | undefined)?.allowAgents;
  if (Array.isArray(allowAgents)) {
    const missing = allowAgents.filter(
      (a): a is string => typeof a === "string" && a !== "*" && !ids.has(a),
    );
    if (missing.length) {
      warnings.push({
        path: "subagents.allowAgents",
        message: `No such agent: ${missing.join(", ")}`,
      });
    }
  }
  const limits = (entry.limits ?? {}) as Record<string, unknown>;
  if (
    limits.timeoutMinutes !== undefined &&
    !(Number(limits.timeoutMinutes) >= 1 && Number(limits.timeoutMinutes) <= 240)
  ) {
    errors.push({ path: "limits.timeoutMinutes", message: "Timeout must be 1-240 minutes." });
  }
  if (entry.type === "cli" && !entry.cliCommand && !(entry.execution as { cli?: unknown })?.cli) {
    warnings.push({
      path: "cliCommand",
      message: "A CLI agent needs a CLI (claude, codex, opencode, grok).",
    });
  }
  return { errors, warnings };
}

function schemaIssues(cfg: InfinibotConfig, agentIndex: number): Issue[] {
  const validation = validateConfigObjectWithPlugins(cfg);
  if (validation.ok) return [];
  const prefix = `agents.list.${agentIndex}.`;
  // Only this agent's entry (and the bindings it edits) can block its save;
  // a problem elsewhere in the config is not the editor's to fix.
  return validation.issues
    .filter(
      (i) =>
        i.path.startsWith(prefix) ||
        i.path === `agents.list.${agentIndex}` ||
        i.path.startsWith("bindings"),
    )
    .map((i) => ({
      path: i.path.startsWith(prefix) ? i.path.slice(prefix.length) : i.path,
      message: i.message,
    }));
}

// ── Patch application ──────────────────────────────────────────────────────

export function applyPatch(entry: AgentEntry, patch: Record<string, unknown>): AgentEntry {
  const next: AgentEntry = { ...entry };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!EDITABLE.has(key)) continue;
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  // Customising a seed-managed agent: roster refreshes leave it alone from now on.
  const touchedSeedField = Object.keys(patch ?? {}).some((k) => SEED_OWNED.has(k));
  if (touchedSeedField && typeof next._seedVersion === "string") {
    const before = JSON.stringify(Object.fromEntries([...SEED_OWNED].map((k) => [k, entry[k]])));
    const after = JSON.stringify(Object.fromEntries([...SEED_OWNED].map((k) => [k, next[k]])));
    if (before !== after) delete next._seedVersion;
  }
  return next;
}

function bindingsFor(cfg: InfinibotConfig, agentId: string): unknown[] {
  return (Array.isArray(cfg.bindings) ? cfg.bindings : []).filter(
    (b) => (b as { agentId?: string })?.agentId === agentId,
  );
}

function setBindings(cfg: InfinibotConfig, agentId: string, bindings: unknown[]) {
  const others = (Array.isArray(cfg.bindings) ? cfg.bindings : []).filter(
    (b) => (b as { agentId?: string })?.agentId !== agentId,
  );
  const mine = bindings
    .filter((b) => b && typeof b === "object")
    .map((b) => ({ ...(b as Record<string, unknown>), agentId }));
  (cfg as { bindings?: unknown[] }).bindings = [...others, ...mine] as never;
  if ((cfg.bindings ?? []).length === 0) delete (cfg as { bindings?: unknown }).bindings;
}

// ── Tool catalog + effective preview ───────────────────────────────────────

type CatalogTool = { name: string; description: string; category: string; pluginId?: string };

const CATEGORY_ORDER = [
  "group:orchestration",
  "group:fs",
  "group:runtime",
  "group:web",
  "group:memory",
  "group:ui",
  "group:messaging",
  "group:automation",
  "group:nodes",
  "group:desktop",
];

function categorize(name: string, pluginId?: string): string {
  for (const g of CATEGORY_ORDER)
    if (TOOL_GROUPS[g]?.includes(name)) return g.slice("group:".length);
  if (VERIFIED_COMPLETION_TOOLS.includes(name as never) || APPROVAL_TOOLS.includes(name as never)) {
    return "approvals";
  }
  if (GUIDE_TOOLS.includes(name as never)) return "ui";
  if (pluginId) return `plugin:${pluginId}`;
  return "other";
}

let catalogCache: { at: number; tools: CatalogTool[] } | null = null;

const CORE_CODING_TOOLS = [
  { name: "read", description: "Read files in the agent's workspace." },
  { name: "write", description: "Create or overwrite files." },
  { name: "edit", description: "Edit files in place." },
  { name: "apply_patch", description: "Apply a multi-file patch (OpenAI models)." },
  { name: "exec", description: "Run shell commands (approval rules apply)." },
  { name: "process", description: "Manage background processes started with exec." },
];

export function catalogTools(cfg: InfinibotConfig): CatalogTool[] {
  if (catalogCache && Date.now() - catalogCache.at < 30_000) return catalogCache.tools;
  let tools: Array<{ name: string; description?: string; label?: string }> = [];
  try {
    tools = dropEmptyToolSlots(
      createInfiniBotTools({ agentSessionKey: "agent:main:main", config: cfg }),
    ) as never;
  } catch {
    tools = [];
  }
  // Core coding tools come from pi-tools (not createInfiniBotTools).
  const core = CORE_CODING_TOOLS.filter(
    (c) => !tools.some((t) => normalizeToolName(t.name) === c.name),
  );
  const out = [
    ...core.map((c) => ({
      name: c.name,
      description: c.description,
      label: undefined as string | undefined,
    })),
    ...tools,
  ]
    .map((t) => {
      const meta = getPluginToolMeta(t as never);
      const name = normalizeToolName(t.name);
      return {
        name,
        description: String(t.description ?? t.label ?? "").slice(0, 200),
        category: categorize(name, meta?.pluginId),
        ...(meta?.pluginId ? { pluginId: meta.pluginId } : {}),
      };
    })
    .filter((t, i, a) => t.name && a.findIndex((x) => x.name === t.name) === i)
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  if (tools.length > 0) catalogCache = { at: Date.now(), tools: out };
  return out;
}

export type EffectivePreview = {
  sessionKey: string;
  tools: string[];
  count: number;
  orchestration: { granted: string[]; reason?: string };
  shared: { sessionKey: string; tools: string[]; count: number };
  spawnTargets: string[];
  limits: { maxDepth: number; maxChildren: number };
};

/** What this agent can actually call, for the given (possibly unsaved) config. */
export function previewEffectiveTools(cfg: InfinibotConfig, agentId: string): EffectivePreview {
  const sessionKey = `agent:${agentId}:main`;
  const sharedKey = `agent:${agentId}:discord:channel:preview`;
  const own = resolveAgentToolsForSession({ sessionKeyRaw: sessionKey, config: cfg });
  const shared = resolveAgentToolsForSession({ sessionKeyRaw: sharedKey, config: cfg });
  const entry = findAgent(cfg, agentId);
  const grant = resolveOrchestrationGrant({
    agent: entry ? { id: agentId, tools: entry.tools as never } : undefined,
    sessionKey,
    globalDeny: cfg.tools?.deny,
  });
  const allow = (entry?.subagents as { allowAgents?: string[] } | undefined)?.allowAgents;
  const ids = listOf(cfg)
    .filter((a) => !a.archived)
    .map((a) => a.id);
  const spawnTargets = !Array.isArray(allow) || allow.includes("*") ? ids : allow;
  const names = (list: Array<{ name: string }>) => [...new Set(list.map((t) => t.name))].sort();
  const ownNames = names(own.tools);
  const sharedNames = names(shared.tools);
  return {
    sessionKey,
    tools: ownNames,
    count: ownNames.length,
    orchestration: {
      granted: grant.names.filter((n) => ownNames.includes(n)),
      reason: grant.reason,
    },
    shared: { sessionKey: sharedKey, tools: sharedNames, count: sharedNames.length },
    spawnTargets,
    limits: resolveSpawnLimits(cfg, agentId),
  };
}

// ── Handlers ───────────────────────────────────────────────────────────────

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function fail(respond: RespondFn, message: string, details?: unknown) {
  respond(
    false,
    undefined,
    errorShape(
      ErrorCodes.INVALID_REQUEST,
      message,
      details === undefined ? undefined : { details },
    ),
  );
}

function promptVersions(agentId: string) {
  return readAudit(agentId, 200)
    .filter((e) => e.fields.includes("systemPrompt") && e.after)
    .slice(0, 30)
    .map((e) => ({
      auditId: e.id,
      ts: e.ts,
      prompt: String((e.after as AgentEntry).systemPrompt ?? ""),
      previous: String((e.before as AgentEntry | null)?.systemPrompt ?? ""),
    }));
}

/** Save one agent (create when missing), with validation + audit. */
async function saveAgent(params: {
  id: string;
  build: (current: AgentEntry | undefined, cfg: InfinibotConfig) => AgentEntry | null;
  bindings?: unknown[];
  expectedHash?: string;
  action: AuditEntry["action"];
  dryRun?: boolean;
}): Promise<
  | {
      ok: true;
      agent: AgentEntry | null;
      hash: string;
      preview?: EffectivePreview;
      warnings: Issue[];
      audit?: AuditEntry;
    }
  | { ok: false; error: string; errors: Issue[]; warnings: Issue[] }
> {
  const run = async () => {
    const cfg = await readRawConfig();
    const list = listOf(cfg);
    const idx = list.findIndex((a) => a?.id === params.id);
    const current = idx >= 0 ? list[idx] : undefined;
    if (params.expectedHash && current && entryHash(current) !== params.expectedHash) {
      return {
        ok: false as const,
        error:
          "This agent was changed somewhere else since you opened it. Reload to see the latest, then save again.",
        errors: [{ path: "", message: "stale" }],
        warnings: [],
      };
    }
    const next = params.build(current ? structuredClone(current) : undefined, cfg);
    const bindingsBefore = bindingsFor(cfg, params.id);
    if (next === null) {
      if (idx >= 0) list.splice(idx, 1);
      setBindings(cfg, params.id, []);
    } else if (idx >= 0) list[idx] = next;
    else list.push(next);
    if (params.bindings && next) setBindings(cfg, params.id, params.bindings);
    let warnings: Issue[] = [];
    if (next) {
      const v = validateAgentEntry(next, cfg, { known: knownToolNames(cfg) });
      const schema = schemaIssues(cfg, list.indexOf(next));
      warnings = v.warnings;
      const errors = [...v.errors, ...schema];
      if (errors.length) {
        return {
          ok: false as const,
          error: errors.map((e) => `${e.path || "agent"}: ${e.message}`).join("; "),
          errors,
          warnings,
        };
      }
    }
    if (params.dryRun) {
      return {
        ok: true as const,
        agent: next,
        hash: entryHash(next),
        preview: next ? previewEffectiveTools(cfg, params.id) : undefined,
        warnings,
      };
    }
    await writeConfigFile(cfg);
    const audit = appendAudit({
      agentId: params.id,
      action: params.action,
      fields: changedKeys(current ?? null, next),
      before: current ?? null,
      after: next,
      bindingsBefore,
      bindingsAfter: bindingsFor(cfg, params.id),
    });
    return {
      ok: true as const,
      agent: next,
      hash: entryHash(next),
      preview: next ? previewEffectiveTools(cfg, params.id) : undefined,
      warnings,
      audit,
    };
  };
  return params.dryRun ? run() : withWriteLock(run);
}

function respondSave(respond: RespondFn, r: Awaited<ReturnType<typeof saveAgent>>) {
  if (!r.ok) {
    fail(respond, r.error, { errors: r.errors, warnings: r.warnings });
    return;
  }
  respond(true, {
    ok: true,
    agent: r.agent,
    hash: r.hash,
    preview: r.preview,
    warnings: r.warnings,
    auditId: r.audit?.id,
    hotReloaded: true,
  });
}

const handlers: GatewayRequestHandlers = {
  /** Tool catalog, groups, presets, templates, CLI readiness, channels, agent ids. */
  "agents.editor.catalog": async ({ respond }) => {
    try {
      const cfg = loadConfig();
      const groups = Object.fromEntries(
        Object.entries(TOOL_GROUPS).filter(([k]) => k.startsWith("group:")),
      );
      const channels = Object.keys((cfg.channels ?? {}) as Record<string, unknown>);
      respond(true, {
        tools: catalogTools(cfg),
        groups,
        presets: TOOL_PRESETS,
        templates: AGENT_TEMPLATES,
        cliCoders: listCliCoders(),
        channels,
        agents: listOf(cfg).map((a) => ({
          id: a.id,
          name: typeof a.name === "string" ? a.name : a.id,
          archived: a.archived === true,
          department: typeof a.department === "string" ? a.department : undefined,
        })),
        defaults: {
          limits: resolveSpawnLimits(cfg),
          orchestrationGroup: ORCHESTRATION_GROUP,
        },
      });
    } catch (e) {
      respond(false, undefined, errorShape(ErrorCodes.INTERNAL_ERROR, String(e)));
    }
  },

  /** One agent's full raw entry + bindings + effective tools + history. */
  "agents.editor.get": async ({ params, respond }) => {
    const id = str((params as { id?: unknown })?.id);
    if (!id) return fail(respond, "id required");
    try {
      const cfg = await readRawConfig();
      const agent = findAgent(cfg, id);
      if (!agent) return fail(respond, `No agent "${id}".`);
      respond(true, {
        agent,
        hash: entryHash(agent),
        bindings: bindingsFor(cfg, id),
        preview: previewEffectiveTools(loadConfig(), id),
        promptVersions: promptVersions(id),
        audit: readAudit(id, 30).map(({ before: _b, after: _a, ...rest }) => rest),
        seedManaged: typeof agent._seedVersion === "string",
        plugin: typeof agent._plugin === "string" ? agent._plugin : null,
      });
    } catch (e) {
      respond(false, undefined, errorShape(ErrorCodes.INTERNAL_ERROR, String(e)));
    }
  },

  /** Validate a draft and preview its effective tools without saving. */
  "agents.editor.validate": async ({ params, respond }) => {
    const p = (params ?? {}) as {
      id?: unknown;
      patch?: Record<string, unknown>;
      bindings?: unknown[];
    };
    const id = str(p.id);
    if (!id) return fail(respond, "id required");
    try {
      const r = await saveAgent({
        id,
        build: (cur) => applyPatch(cur ?? { id }, p.patch ?? {}),
        bindings: Array.isArray(p.bindings) ? p.bindings : undefined,
        action: "update",
        dryRun: true,
      });
      if (!r.ok) {
        respond(true, { ok: false, errors: r.errors, warnings: r.warnings });
        return;
      }
      respond(true, { ok: true, errors: [], warnings: r.warnings, preview: r.preview });
    } catch (e) {
      respond(false, undefined, errorShape(ErrorCodes.INTERNAL_ERROR, String(e)));
    }
  },

  /** Save a patch (top-level replace; null deletes). Hot-reloaded on the next turn. */
  "agents.editor.save": async ({ params, respond }) => {
    const p = (params ?? {}) as {
      id?: unknown;
      patch?: Record<string, unknown>;
      bindings?: unknown[];
      expectedHash?: unknown;
    };
    const id = str(p.id);
    if (!id) return fail(respond, "id required");
    try {
      const r = await saveAgent({
        id,
        build: (cur) => {
          if (!cur) throw new Error(`No agent "${id}". Use agents.editor.create.`);
          return applyPatch(cur, p.patch ?? {});
        },
        bindings: Array.isArray(p.bindings) ? p.bindings : undefined,
        expectedHash: str(p.expectedHash) || undefined,
        action:
          p.patch && "archived" in p.patch ? (p.patch.archived ? "archive" : "restore") : "update",
      });
      respondSave(respond, r);
    } catch (e) {
      fail(respond, e instanceof Error ? e.message : String(e));
    }
  },

  /** Create from a template, duplicate an agent (`from`), or import an entry. */
  "agents.editor.create": async ({ params, respond }) => {
    const p = (params ?? {}) as {
      id?: unknown;
      name?: unknown;
      template?: unknown;
      from?: unknown;
      entry?: Record<string, unknown>;
    };
    const id = str(p.id).toLowerCase();
    if (!id) return fail(respond, "id required");
    try {
      const r = await saveAgent({
        id,
        action: p.entry ? "import" : "create",
        build: (cur, cfg) => {
          if (cur) throw new Error(`An agent with id "${id}" already exists.`);
          let base: Record<string, unknown> = {};
          const from = str(p.from);
          if (from) {
            const src = findAgent(cfg, from);
            if (!src) throw new Error(`No agent "${from}" to duplicate.`);
            base = structuredClone(src);
            delete base._seedVersion;
            delete base._seedTools;
            delete base.default;
            base.name = `${String(src.name ?? src.id)} copy`;
          } else if (p.entry && typeof p.entry === "object") {
            base = Object.fromEntries(Object.entries(p.entry).filter(([k]) => EDITABLE.has(k)));
          } else {
            const t = AGENT_TEMPLATES.find((x) => x.id === str(p.template)) ?? AGENT_TEMPLATES[0]!;
            base = {
              name: t.name,
              type: "native",
              role: t.role,
              department: t.department,
              identity: { icon: t.icon, color: t.color, description: t.description },
              ...(t.systemPrompt ? { systemPrompt: t.systemPrompt } : {}),
              tools: structuredClone(TOOL_PRESETS[t.preset]?.tools ?? TOOL_PRESETS.standard!.tools),
            };
          }
          const name = str(p.name);
          return { ...base, ...(name ? { name } : {}), id } as AgentEntry;
        },
      });
      respondSave(respond, r);
    } catch (e) {
      fail(respond, e instanceof Error ? e.message : String(e));
    }
  },

  "agents.editor.delete": async ({ params, respond }) => {
    const id = str((params as { id?: unknown })?.id);
    if (!id) return fail(respond, "id required");
    try {
      const cfg = loadConfig();
      const entry = findAgent(cfg, id);
      if (!entry) return fail(respond, `No agent "${id}".`);
      if (entry.default === true) {
        return fail(respond, "This is your default agent. Make another agent the default first.");
      }
      const r = await saveAgent({ id, action: "delete", build: () => null });
      respondSave(respond, r);
    } catch (e) {
      fail(respond, e instanceof Error ? e.message : String(e));
    }
  },

  /** Apply one change to many agents: add/remove tools, deny, preset, model, archive. */
  "agents.editor.bulk": async ({ params, respond }) => {
    const p = (params ?? {}) as {
      ids?: unknown;
      op?: {
        addTools?: string[];
        removeTools?: string[];
        denyTools?: string[];
        undenyTools?: string[];
        preset?: string;
        model?: string | null;
        department?: string | null;
        archived?: boolean;
      };
    };
    const ids = Array.isArray(p.ids) ? p.ids.map(str).filter(Boolean) : [];
    const op = p.op ?? {};
    if (ids.length === 0) return fail(respond, "Pick at least one agent.");
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of ids) {
      try {
        const r = await saveAgent({
          id,
          action: "bulk",
          build: (cur) => {
            if (!cur) throw new Error("not found");
            const patch: Record<string, unknown> = {};
            let tools = structuredClone((cur.tools ?? {}) as Record<string, unknown>);
            if (op.preset && TOOL_PRESETS[op.preset])
              tools = structuredClone(TOOL_PRESETS[op.preset]!.tools);
            const allow = Array.isArray(tools.allow) ? (tools.allow as string[]) : undefined;
            if (op.addTools?.length && allow)
              tools.allow = [...new Set([...allow, ...op.addTools])];
            if (op.removeTools?.length && Array.isArray(tools.allow)) {
              tools.allow = (tools.allow as string[]).filter((t) => !op.removeTools!.includes(t));
            }
            const deny = Array.isArray(tools.deny) ? (tools.deny as string[]) : [];
            let nextDeny = deny;
            if (op.denyTools?.length) nextDeny = [...new Set([...nextDeny, ...op.denyTools])];
            if (op.undenyTools?.length)
              nextDeny = nextDeny.filter((t) => !op.undenyTools!.includes(t));
            if (op.addTools?.length) nextDeny = nextDeny.filter((t) => !op.addTools!.includes(t));
            if (nextDeny.length) tools.deny = nextDeny;
            else delete tools.deny;
            if (op.preset || op.addTools || op.removeTools || op.denyTools || op.undenyTools)
              patch.tools = tools;
            if (op.model !== undefined) {
              patch.model = op.model
                ? { ...((typeof cur.model === "object" && cur.model) || {}), primary: op.model }
                : null;
            }
            if (op.department !== undefined) patch.department = op.department || null;
            if (op.archived !== undefined) patch.archived = op.archived ? true : null;
            return applyPatch(cur, patch);
          },
        });
        results.push(r.ok ? { id, ok: true } : { id, ok: false, error: r.error });
      } catch (e) {
        results.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    respond(true, { ok: results.every((r) => r.ok), results });
  },

  /** Export agents (and their bindings) as a portable JSON document. */
  "agents.editor.export": async ({ params, respond }) => {
    const want = Array.isArray((params as { ids?: unknown })?.ids)
      ? ((params as { ids: unknown[] }).ids.map(str).filter(Boolean) as string[])
      : null;
    const cfg = await readRawConfig();
    const agents = listOf(cfg)
      .filter((a) => !want || want.includes(a.id))
      .map((a) => ({
        ...Object.fromEntries(Object.entries(a).filter(([k]) => EDITABLE.has(k) || k === "id")),
        bindings: bindingsFor(cfg, a.id).map((b) => {
          const { agentId: _a, ...rest } = b as Record<string, unknown>;
          return rest;
        }),
      }));
    respond(true, { format: "infinibot.agents/v1", exportedAt: new Date().toISOString(), agents });
  },

  /** Import an export document: new ids are created, existing ones skipped or overwritten. */
  "agents.editor.import": async ({ params, respond }) => {
    const p = (params ?? {}) as { doc?: { agents?: unknown[] }; overwrite?: boolean };
    const agents = Array.isArray(p.doc?.agents) ? p.doc!.agents : null;
    if (!agents) return fail(respond, 'Not an agents export (expected { "agents": [...] }).');
    const results: Array<{ id: string; ok: boolean; action?: string; error?: string }> = [];
    for (const raw of agents) {
      const a = (raw ?? {}) as Record<string, unknown>;
      const id = str(a.id).toLowerCase();
      if (!id) {
        results.push({ id: "?", ok: false, error: "missing id" });
        continue;
      }
      const bindings = Array.isArray(a.bindings) ? a.bindings : undefined;
      const fields = Object.fromEntries(Object.entries(a).filter(([k]) => EDITABLE.has(k)));
      try {
        let action = "created";
        const r = await saveAgent({
          id,
          action: "import",
          bindings,
          build: (cur) => {
            if (cur && !p.overwrite) throw new Error("exists (skipped)");
            if (cur) action = "overwritten";
            return cur ? applyPatch(cur, fields) : ({ ...fields, id } as AgentEntry);
          },
        });
        results.push(r.ok ? { id, ok: true, action } : { id, ok: false, error: r.error });
      } catch (e) {
        results.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    respond(true, { ok: results.every((r) => r.ok), results });
  },

  /** Change history (newest first) for one agent or all. */
  "agents.editor.history": async ({ params, respond }) => {
    const id = str((params as { id?: unknown })?.id) || undefined;
    const full = (params as { full?: unknown })?.full === true;
    const entries = readAudit(id, 100);
    respond(true, {
      entries: full ? entries : entries.map(({ before: _b, after: _a, ...rest }) => rest),
    });
  },

  /** Undo: restore the agent (and its bindings) to the state before an audit entry. */
  "agents.editor.undo": async ({ params, respond }) => {
    const p = (params ?? {}) as { id?: unknown; auditId?: unknown };
    const id = str(p.id);
    if (!id) return fail(respond, "id required");
    const entries = readAudit(id, 200);
    const target = str(p.auditId)
      ? entries.find((e) => e.id === str(p.auditId))
      : entries.find((e) => e.action !== "undo");
    if (!target) return fail(respond, "Nothing to undo for this agent.");
    try {
      const r = await saveAgent({
        id,
        action: "undo",
        bindings: (target.bindingsBefore as unknown[] | undefined) ?? undefined,
        build: () => (target.before ? structuredClone(target.before) : null),
      });
      respondSave(respond, r);
    } catch (e) {
      fail(respond, e instanceof Error ? e.message : String(e));
    }
  },

  /** Restore one prompt version (keeps everything else as it is now). */
  "agents.editor.restorePrompt": async ({ params, respond }) => {
    const p = (params ?? {}) as { id?: unknown; auditId?: unknown; which?: unknown };
    const id = str(p.id);
    const auditId = str(p.auditId);
    if (!id || !auditId) return fail(respond, "id and auditId required");
    const e = readAudit(id, 500).find((x) => x.id === auditId);
    if (!e) return fail(respond, "That version is no longer in the history.");
    const src = p.which === "previous" ? e.before : e.after;
    const prompt = typeof src?.systemPrompt === "string" ? src.systemPrompt : null;
    try {
      const r = await saveAgent({
        id,
        action: "update",
        build: (cur) => {
          if (!cur) throw new Error(`No agent "${id}".`);
          return applyPatch(cur, { systemPrompt: prompt });
        },
      });
      respondSave(respond, r);
    } catch (err) {
      fail(respond, err instanceof Error ? err.message : String(err));
    }
  },
};

export const AGENTS_EDITOR_READ_METHODS = [
  "agents.editor.catalog",
  "agents.editor.get",
  "agents.editor.validate",
  "agents.editor.export",
  "agents.editor.history",
] as const;

export const AGENTS_EDITOR_ADMIN_METHODS = [
  "agents.editor.save",
  "agents.editor.create",
  "agents.editor.delete",
  "agents.editor.bulk",
  "agents.editor.import",
  "agents.editor.undo",
  "agents.editor.restorePrompt",
] as const;

export const agentsEditorHandlers = proxyMethodsToMaster(handlers, [
  ...AGENTS_EDITOR_READ_METHODS,
  ...AGENTS_EDITOR_ADMIN_METHODS,
]);

/** Test hook: the raw (un-proxied) handlers. */
export const _agentsEditorHandlersForTests = handlers;
