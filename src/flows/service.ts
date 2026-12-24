/**
 * Flow service: save (with versions), list, describe and run flows.
 *
 * Flows live in the workflow store (`kind: "flow"`), so the existing trigger
 * manager arms their schedules, serves their webhooks and listens to app
 * events. Trigger nodes are mapped onto trigger defs on every save.
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FLOW_NODE_SPEC_BY_TYPE } from "../shared/flows/catalog.js";
import { isTriggerType, sanitizeGraph, validateFlowGraph } from "../shared/flows/graph.js";
import type {
  FlowDoc,
  FlowRunSummary,
  FlowSummary,
  FlowTriggerState,
  FlowRunStatus,
} from "../shared/flows/host.js";
import type { FlowGraph, FlowIssue, FlowNode } from "../shared/flows/types.js";
import { FLOW_LIMITS } from "../shared/flows/types.js";
import { WorkflowStore } from "../workflows/store.js";
import { WorkflowRunStore } from "../workflows/runner.js";
import type { AnyTriggerDef, TriggerRunContext } from "../workflows/triggers/types.js";
import type { Workflow, WorkflowRun } from "../workflows/types.js";
import { generateSecret, newVaultRef } from "../workflows/triggers/secrets.js";
import type { WorkflowTriggerManager } from "../workflows/triggers/manager.js";
import { normalizeTrigger, newTriggerId } from "../workflows/triggers/manager.js";
import { executeFlow, type FlowEngineDeps } from "./engine.js";

export class FlowError extends Error {
  constructor(
    message: string,
    readonly issues: FlowIssue[] = [],
  ) {
    super(message);
  }
}

const VERSIONS_KEEP = 50;
const OUTPUT_RETENTION_MS = 7 * 24 * 3600 * 1000;

export function flowsDir(stateDir: string): string {
  return path.join(stateDir, "flows");
}
export function flowRunDir(stateDir: string, runId: string): string {
  if (!/^wfr_[A-Za-z0-9-]+$/.test(runId)) throw new FlowError("bad run id");
  return path.join(flowsDir(stateDir), "runs", runId);
}
/** Member's "InfiniBot files" folder that file.input (source infinibot) may read from. */
export function flowFilesDir(stateDir: string): string {
  return path.join(flowsDir(stateDir), "files");
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "flow"
  );
}

// ── Trigger mapping ──

function triggerInputFor(node: FlowNode, flowName: string): Record<string, unknown> {
  const c = node.config ?? {};
  const base = {
    id: c.triggerId,
    name: node.label || `${flowName}: ${FLOW_NODE_SPEC_BY_TYPE[node.type]?.label ?? node.type}`,
    enabled: c.enabled !== false,
  };
  switch (node.type) {
    case "trigger.manual":
      return { ...base, type: "manual", config: { testPayload: c.testPayload } };
    case "trigger.schedule":
      return {
        ...base,
        type: "schedule",
        config:
          c.mode === "cron"
            ? { mode: "cron", cron: c.cron, timezone: c.timezone || undefined }
            : {
                mode: "interval",
                intervalSeconds: c.intervalSeconds,
                timezone: c.timezone || undefined,
              },
      };
    case "trigger.webhook":
      return {
        ...base,
        type: "webhook",
        config: {
          methods: ["POST"],
          auth: "hmac",
          signatureVersion: "v1",
          requireToken: c.requireToken === true || c.auth === "token",
          maxBodyBytes: c.maxBodyBytes,
          rateLimitPerMinute: c.rateLimitPerMinute,
          allowIps:
            typeof c.allowIps === "string"
              ? c.allowIps
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : c.allowIps,
          responseMode: "immediate",
        },
      };
    case "trigger.file":
      // File types are checked by the file.input step (extension + magic bytes).
      return { ...base, type: "app_event", config: { event: "kv.file.uploaded" } };
    case "trigger.kv_event":
    case "trigger.app_event":
      return { ...base, type: "app_event", config: { event: c.event } };
    default:
      throw new FlowError(`not a trigger: ${node.type}`);
  }
}

// ── Save ──

export interface SaveFlowInput {
  id?: string;
  name: string;
  description?: string;
  graph: unknown;
  kvFlowId?: string;
  kvHooks?: Record<string, string>;
}

export async function saveFlow(
  stateDir: string,
  manager: WorkflowTriggerManager,
  input: SaveFlowInput,
): Promise<{ flow: FlowDoc; issues: FlowIssue[] }> {
  const name = String(input.name ?? "")
    .trim()
    .slice(0, 120);
  if (!name) throw new FlowError("Give your flow a name.");
  const graph = sanitizeGraph(input.graph);
  const issues = validateFlowGraph(graph);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) throw new FlowError(errors[0].message, issues);

  const store = new WorkflowStore(stateDir);
  const existing = input.id ? store.get(input.id) : null;
  if (input.id && !existing) throw new FlowError(`flow "${input.id}" not found`);
  if (existing && existing.kind !== "flow") throw new FlowError("That workflow is not a flow.");
  if (existing?.kvFlowId && input.kvFlowId && existing.kvFlowId !== input.kvFlowId)
    throw new FlowError("This flow belongs to a different KinglyVault flow.");

  // Map trigger nodes → trigger defs (stable ids, vault-managed secrets).
  const prevTriggers = new Map((existing?.triggers ?? []).map((t) => [t.id, t]));
  const nextTriggers: AnyTriggerDef[] = [];
  const keep = new Set<string>();
  const secrets = manager.secretStore;
  for (const node of graph.nodes) {
    if (!isTriggerType(node.type)) continue;
    const want = typeof node.config.triggerId === "string" ? node.config.triggerId : undefined;
    const prev = want ? prevTriggers.get(want) : undefined;
    const triggerInput = triggerInputFor(node, name);
    if (!prev)
      triggerInput.id =
        want && /^wft_[A-Za-z0-9]{6,32}$/.test(want) && !manager.resolve(want)
          ? want
          : newTriggerId();
    let trig: AnyTriggerDef;
    try {
      trig = normalizeTrigger(
        triggerInput,
        prev && prev.type === triggerInput.type ? prev : undefined,
      );
    } catch (e) {
      throw new FlowError(`${FLOW_NODE_SPEC_BY_TYPE[node.type]?.label}: ${(e as Error).message}`, [
        { nodeId: node.id, severity: "error", message: (e as Error).message },
      ]);
    }
    if (trig.type === "webhook") {
      const cfg = trig.config as { secretRef?: string; tokenRef?: string; requireToken?: boolean };
      if (!cfg.secretRef) {
        cfg.secretRef = newVaultRef();
        await secrets.set(cfg.secretRef, generateSecret());
      }
      if (cfg.requireToken && !cfg.tokenRef) {
        cfg.tokenRef = newVaultRef();
        await secrets.set(cfg.tokenRef, generateSecret());
      }
    }
    node.config = { ...node.config, triggerId: trig.id };
    keep.add(trig.id);
    nextTriggers.push(trig);
  }
  // Forget secrets of removed triggers.
  for (const [id, t] of prevTriggers) {
    if (keep.has(id)) continue;
    const c = t.config as { secretRef?: string; tokenRef?: string };
    if (c.secretRef) await secrets.delete(c.secretRef).catch(() => undefined);
    if (c.tokenRef) await secrets.delete(c.tokenRef).catch(() => undefined);
  }

  const version = (existing?.flowVersion ?? 0) + 1;
  const body = describeGraph(name, input.description, graph);
  let wf: Workflow;
  if (existing) {
    wf = store.update({
      id: existing.id,
      name,
      description: input.description,
      body,
      kind: "flow",
      graph,
      flowVersion: version,
      triggers: nextTriggers,
      kvFlowId: input.kvFlowId ?? existing.kvFlowId,
      kvHooks: input.kvHooks ?? existing.kvHooks,
    })!;
  } else {
    let id = `flow-${slug(name)}-${randomBytes(3).toString("hex")}`;
    while (store.get(id)) id = `flow-${slug(name)}-${randomBytes(3).toString("hex")}`;
    wf = store.create({
      id,
      name,
      description: input.description,
      body,
      kind: "flow",
      graph,
      flowVersion: version,
      triggers: nextTriggers,
      kvFlowId: input.kvFlowId,
      kvHooks: input.kvHooks,
      author: input.kvFlowId ? "kinglyvault" : "ui",
    });
  }
  writeVersion(stateDir, wf.id, version, graph);
  manager.rescan();
  return { flow: toFlowDoc(stateDir, manager, wf), issues };
}

function describeGraph(name: string, description: string | undefined, graph: FlowGraph): string {
  const lines = [
    `# ${name}`,
    "",
    description ?? "",
    "",
    "This is a node-based flow. Open it in the flow builder to edit.",
    "",
    "## Steps",
  ];
  for (const n of graph.nodes)
    lines.push(`- ${n.label || FLOW_NODE_SPEC_BY_TYPE[n.type]?.label || n.type} (${n.type})`);
  return lines.join("\n") + "\n";
}

function versionsDir(stateDir: string, id: string): string {
  return path.join(stateDir, "workflows", "versions", id.replace(/[^A-Za-z0-9_-]/g, "_"));
}

function writeVersion(stateDir: string, id: string, version: number, graph: FlowGraph): void {
  const dir = versionsDir(stateDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${version}.json`),
    JSON.stringify({ version, savedAt: new Date().toISOString(), graph }),
  );
  const all = fs
    .readdirSync(dir)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number(f.slice(0, -5)))
    .sort((a, b) => a - b);
  for (const v of all.slice(0, Math.max(0, all.length - VERSIONS_KEEP)))
    fs.rmSync(path.join(dir, `${v}.json`), { force: true });
}

export function listVersions(
  stateDir: string,
  id: string,
): Array<{ version: number; savedAt: string }> {
  const dir = versionsDir(stateDir, id);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as {
          version: number;
          savedAt: string;
        };
        return { version: j.version, savedAt: j.savedAt };
      } catch {
        return null;
      }
    })
    .filter((x): x is { version: number; savedAt: string } => !!x)
    .sort((a, b) => b.version - a.version);
}

// ── Describe ──

function triggerStates(
  stateDir: string,
  manager: WorkflowTriggerManager,
  wf: Workflow,
): FlowTriggerState[] {
  const out: FlowTriggerState[] = [];
  for (const node of wf.graph?.nodes ?? []) {
    if (!isTriggerType(node.type)) continue;
    const tid = node.config?.triggerId as string | undefined;
    const t = (wf.triggers ?? []).find((x) => x.id === tid);
    const s = tid ? manager.runtimeState(tid) : undefined;
    out.push({
      nodeId: node.id,
      type: node.type,
      enabled: t?.enabled ?? false,
      nextRunAt: s?.nextRunAtMs && t?.enabled ? new Date(s.nextRunAtMs).toISOString() : null,
      lastRunAt: s?.lastFiredAt ?? null,
      lastStatus: s?.lastStatus ?? null,
      hookUrl:
        node.type === "trigger.webhook"
          ? (wf.kvHooks?.[node.id] ?? (tid ? `/hooks/wf/${tid}` : null))
          : null,
    });
  }
  void stateDir;
  return out;
}

const RUN_STATUS: Record<string, FlowRunStatus> = {
  pending: "queued",
  running: "running",
  paused: "waiting_approval",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  timeout: "timeout",
};

export function toRunSummary(run: WorkflowRun): FlowRunSummary {
  const waiting =
    run.status === "running" && run.flow?.nodes.some((n) => n.status === "waiting_approval");
  return {
    id: run.id,
    flowId: run.workflowId,
    status: waiting ? "waiting_approval" : (RUN_STATUS[run.status] ?? "failed"),
    trigger: run.trigger?.type ?? "manual",
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? null,
    error: run.error ?? null,
    detail: run.flow ?? null,
    kvRunId: run.kvRunId ?? null,
    kvFlowId: run.kvFlowId ?? null,
    outputs: (run.flow?.outputs ?? []).map((o) => ({
      id: o.kvFileId ?? `${run.id}/${o.name}`,
      name: o.name,
      mime: o.mime,
      size: o.size,
      downloadable: true,
    })),
  };
}

export function toSummary(
  stateDir: string,
  manager: WorkflowTriggerManager,
  wf: Workflow,
): FlowSummary {
  const last = new WorkflowRunStore(stateDir).list({ workflowId: wf.id, limit: 1 })[0];
  return {
    id: wf.id,
    name: wf.name,
    description: wf.description,
    version: wf.flowVersion ?? 1,
    updatedAt: wf.updatedAt,
    kvFlowId: wf.kvFlowId ?? null,
    triggers: triggerStates(stateDir, manager, wf),
    lastRun: last
      ? { id: last.id, status: toRunSummary(last).status, startedAt: last.startedAt }
      : null,
  };
}

export function toFlowDoc(
  stateDir: string,
  manager: WorkflowTriggerManager,
  wf: Workflow,
): FlowDoc {
  return {
    ...toSummary(stateDir, manager, wf),
    graph: wf.graph ?? { schema: 1, nodes: [], edges: [] },
    versions: listVersions(stateDir, wf.id),
  };
}

export function listFlows(
  stateDir: string,
  manager: WorkflowTriggerManager,
  opts: { kvOnly?: boolean } = {},
): FlowSummary[] {
  const store = new WorkflowStore(stateDir);
  return store
    .list({ limit: 1000 })
    .filter((w) => w.kind === "flow" && (!opts.kvOnly || !!w.kvFlowId))
    .map((w) => store.get(w.id))
    .filter((w): w is Workflow => !!w)
    .map((w) => toSummary(stateDir, manager, w));
}

export function getFlow(stateDir: string, id: string): Workflow {
  const wf = new WorkflowStore(stateDir).get(id);
  if (!wf || wf.kind !== "flow") throw new FlowError(`flow "${id}" not found`);
  return wf;
}

/** Turn a trigger node on/off without a full save. */
export function setTriggerEnabled(
  stateDir: string,
  manager: WorkflowTriggerManager,
  id: string,
  nodeId: string,
  enabled: boolean,
): FlowTriggerState[] {
  const store = new WorkflowStore(stateDir);
  const wf = getFlow(stateDir, id);
  const node = wf.graph?.nodes.find((n) => n.id === nodeId);
  if (!node || !isTriggerType(node.type)) throw new FlowError("trigger step not found");
  node.config = { ...node.config, enabled };
  const triggers = (wf.triggers ?? []).map((t) =>
    t.id === node.config.triggerId ? { ...t, enabled } : t,
  ) as AnyTriggerDef[];
  const updated = store.update({ id, graph: wf.graph, triggers })!;
  manager.rescan();
  return triggerStates(stateDir, manager, updated);
}

export function deleteFlow(stateDir: string, manager: WorkflowTriggerManager, id: string): void {
  const wf = getFlow(stateDir, id);
  void manager.forgetWorkflow(wf.triggers ?? []);
  new WorkflowStore(stateDir).delete(id);
  fs.rmSync(versionsDir(stateDir, id), { recursive: true, force: true });
  manager.rescan();
}

// ── Run ──

export interface FlowInputFile {
  kvFileId: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export interface StartFlowRunOptions {
  trigger?: TriggerRunContext;
  payload?: Record<string, unknown>;
  inputFiles?: FlowInputFile[];
  kvRunId?: string;
  /** Wiring for approvals / AI / HTTP / secrets (provided by the gateway; fakes in tests). */
  deps: Omit<FlowEngineDeps, "workDir" | "loadFile"> & {
    fetchFile?: (url: string, maxBytes: number) => Promise<Buffer>;
  };
  onFinished?: (run: WorkflowRun) => void;
}

const runningControllers = new Map<string, AbortController>();
const finishedListeners = new Set<(run: WorkflowRun) => void>();

/** Observe every finished flow run (used by the KinglyVault relay to report runs + upload files). */
export function onFlowRunFinished(fn: (run: WorkflowRun) => void): () => void {
  finishedListeners.add(fn);
  return () => finishedListeners.delete(fn);
}

export function cancelFlowRun(runId: string): boolean {
  const c = runningControllers.get(runId);
  if (!c) return false;
  c.abort();
  return true;
}

/** Hosts a KV download link may point at (signed Supabase Storage URLs). */
export const ALLOWED_FILE_HOSTS = [/\.supabase\.co$/i, /(^|\.)kinglyvault\.com$/i];

export function isAllowedFileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && ALLOWED_FILE_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

async function defaultFetchFile(url: string, maxBytes: number): Promise<Buffer> {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new FlowError(`Could not download the file (HTTP ${res.status}).`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new FlowError("File is too big.");
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FlowError("File is too big.");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function pruneOldRunDirs(stateDir: string): void {
  const root = path.join(flowsDir(stateDir), "runs");
  if (!fs.existsSync(root)) return;
  const now = Date.now();
  for (const d of fs.readdirSync(root)) {
    try {
      const st = fs.statSync(path.join(root, d));
      if (now - st.mtimeMs > OUTPUT_RETENTION_MS)
        fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** Start a flow run in the background. Returns the run record (status running). */
export function startFlowRun(
  stateDir: string,
  wf: Workflow,
  opts: StartFlowRunOptions,
): WorkflowRun {
  if (wf.kind !== "flow" || !wf.graph) throw new FlowError("not a flow");
  const runStore = new WorkflowRunStore(stateDir);
  const runId = `wfr_${randomUUID()}`;
  const trigger: TriggerRunContext = opts.trigger ?? {
    triggerId: "manual",
    type: "manual",
    firedAt: new Date().toISOString(),
    payload: opts.payload ?? {},
  };
  const run: WorkflowRun = {
    id: runId,
    workflowId: wf.id,
    workflowName: wf.name,
    kind: "flow",
    status: "running",
    inputs: {},
    agent: "flows",
    startedAt: new Date().toISOString(),
    trigger,
    kvRunId: opts.kvRunId,
    kvFlowId: wf.kvFlowId,
    flow: { graphVersion: wf.flowVersion ?? 1, nodes: [], outputs: [] },
  };
  runStore.insert(run);
  pruneOldRunDirs(stateDir);
  const runDir = flowRunDir(stateDir, runId);
  const workDir = path.join(runDir, "work");
  const outDir = path.join(runDir, "out");
  const controller = new AbortController();
  runningControllers.set(runId, controller);
  const fetchFile = opts.deps.fetchFile ?? defaultFetchFile;
  const triggerNodeId = wf.graph.nodes.find((n) => n.config?.triggerId === trigger.triggerId)?.id;

  let lastWrite = 0;
  const deps: FlowEngineDeps = {
    ...opts.deps,
    workDir,
    onNode: (nr, detail) => {
      opts.deps.onNode?.(nr, detail);
      const now = Date.now();
      if (now - lastWrite > 400 || nr.status === "waiting_approval") {
        lastWrite = now;
        runStore.update(runId, { flow: { ...detail } });
      }
    },
    loadFile: async ({ source, config, trigger: payload }) => {
      if (source === "kv_upload") {
        const id = String(config.kvFileId ?? "");
        const f =
          (opts.inputFiles ?? []).find((x) => x.kvFileId === id) ??
          (id ? undefined : opts.inputFiles?.[0]);
        if (!f) throw new FlowError("Upload a file in KinglyVault and pick it in this step.");
        if (!isAllowedFileUrl(f.url))
          throw new FlowError("That file link is not from KinglyVault.");
        return { name: f.name, data: await fetchFile(f.url, FLOW_LIMITS.maxInputFileBytes) };
      }
      if (source === "trigger") {
        const p = payload as Record<string, unknown>;
        const body = (p.body && typeof p.body === "object" ? p.body : p) as Record<string, unknown>;
        const url = String(
          (body.file as Record<string, unknown> | undefined)?.url ?? body.url ?? "",
        );
        const name = String(
          (body.file as Record<string, unknown> | undefined)?.name ?? body.name ?? "file.txt",
        );
        if (!isAllowedFileUrl(url))
          throw new FlowError("The trigger did not bring a KinglyVault file link.");
        return { name, data: await fetchFile(url, FLOW_LIMITS.maxInputFileBytes) };
      }
      if (source === "infinibot") {
        const root = flowFilesDir(stateDir);
        const rel = String(config.path ?? "");
        const full = path.resolve(root, rel);
        if (!rel || !full.startsWith(path.resolve(root) + path.sep))
          throw new FlowError("Pick a file inside your InfiniBot files folder.");
        if (!fs.existsSync(full) || !fs.statSync(full).isFile())
          throw new FlowError(`File ${rel} is not in your InfiniBot files folder.`);
        if (fs.statSync(full).size > FLOW_LIMITS.maxInputFileBytes)
          throw new FlowError("File is too big.");
        return { name: path.basename(full), data: fs.readFileSync(full) };
      }
      throw new FlowError(`Unknown file source ${source}`);
    },
  };

  void (async () => {
    let finalRun: WorkflowRun | null = null;
    try {
      const res = await executeFlow(
        wf.graph!,
        {
          runId,
          flowId: wf.id,
          graphVersion: wf.flowVersion ?? 1,
          trigger: { type: trigger.type, nodeId: triggerNodeId, payload: trigger.payload },
          signal: controller.signal,
        },
        deps,
      );
      // Keep outputs (for download / KV upload); delete the scratch inputs ("unload").
      fs.mkdirSync(outDir, { recursive: true });
      for (const f of res.outputFiles) fs.renameSync(f.localPath, path.join(outDir, f.name));
      finalRun = runStore.update(runId, {
        status: res.status,
        finishedAt: new Date().toISOString(),
        error: res.error,
        result:
          res.status === "completed" ? `${res.detail.outputs.length} file(s) made` : undefined,
        flow: res.detail,
      });
    } catch (e) {
      finalRun = runStore.update(runId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      runningControllers.delete(runId);
      fs.rmSync(workDir, { recursive: true, force: true });
      if (finalRun) {
        opts.onFinished?.(finalRun);
        for (const fn of finishedListeners) {
          try {
            fn(finalRun);
          } catch {
            /* listener errors never break runs */
          }
        }
      }
    }
  })();
  return run;
}

/** Read an output file of a run (path-safe). */
export function readRunOutput(
  stateDir: string,
  runId: string,
  name: string,
  offset = 0,
  length = 256 * 1024,
): { dataB64: string; size: number; done: boolean } {
  const dir = path.join(flowRunDir(stateDir, runId), "out");
  const full = path.resolve(dir, path.basename(name));
  if (!full.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(full))
    throw new FlowError("output file not found");
  const size = fs.statSync(full).size;
  const len = Math.max(1, Math.min(512 * 1024, length));
  const fd = fs.openSync(full, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, Math.min(len, size - offset)));
    fs.readSync(fd, buf, 0, buf.length, offset);
    return { dataB64: buf.toString("base64"), size, done: offset + buf.length >= size };
  } finally {
    fs.closeSync(fd);
  }
}

export function getFlowRun(stateDir: string, runId: string): WorkflowRun {
  const run = new WorkflowRunStore(stateDir).get(runId);
  if (!run || run.kind !== "flow") throw new FlowError("run not found");
  return run;
}

export function listFlowRuns(
  stateDir: string,
  opts: { id?: string; limit?: number; kvOnly?: boolean; since?: string } = {},
): WorkflowRun[] {
  return new WorkflowRunStore(stateDir)
    .list({ workflowId: opts.id, limit: Math.min(200, opts.limit ?? 50) })
    .filter(
      (r) =>
        r.kind === "flow" &&
        (!opts.kvOnly || !!r.kvFlowId) &&
        (!opts.since || (r.finishedAt ?? r.startedAt) >= opts.since),
    );
}

export async function revealHookSecret(
  manager: WorkflowTriggerManager,
  stateDir: string,
  id: string,
  nodeId: string,
  rotate: boolean,
): Promise<{ secret: string; token?: string; hookUrl: string | null }> {
  const wf = getFlow(stateDir, id);
  const node = wf.graph?.nodes.find((n) => n.id === nodeId && n.type === "trigger.webhook");
  const tid = node?.config?.triggerId as string | undefined;
  if (!node || !tid) throw new FlowError("webhook step not found");
  const secret = rotate ? await manager.rotateSecret(tid) : await manager.getSecret(tid);
  if (!secret) throw new FlowError("no secret yet; save the flow first");
  const t = manager.resolve(tid)?.trigger;
  const tokenRef = (t?.config as { tokenRef?: string } | undefined)?.tokenRef;
  const token = tokenRef ? await manager.secretStore.get(tokenRef) : undefined;
  return { secret, token, hookUrl: wf.kvHooks?.[nodeId] ?? `/hooks/wf/${tid}` };
}
