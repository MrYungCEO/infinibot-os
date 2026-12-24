/**
 * Flow engine: executes a FlowGraph node by node on this InfiniBot.
 *
 * - Items flow along edges (n8n style). Triggers emit the trigger payload.
 * - Risky nodes (catalog `risky`) stop and ask the owner through InfiniBot's
 *   approval registry before they act; "no" or timeout fails the run.
 * - Secrets are resolved by NAME from the vault at the moment of use and are
 *   redacted from every preview / error / log.
 * - Uploaded files are parsed only (see files.ts); code nodes run in the
 *   sandbox (see sandbox.ts).
 * All side effects go through `deps`, so the engine is fully unit-testable.
 */
import fs from "node:fs";
import path from "node:path";
import { isRiskyNode, FLOW_NODE_SPEC_BY_TYPE } from "../shared/flows/catalog.js";
import { topoOrder, isTriggerType } from "../shared/flows/graph.js";
import type {
  FlowFileRef,
  FlowGraph,
  FlowItem,
  FlowNode,
  FlowNodeRun,
  FlowOutputFormat,
  FlowRunDetail,
  FlowRunOutputFile,
} from "../shared/flows/types.js";
import { FLOW_LIMITS, FLOW_OUTPUT_FORMATS } from "../shared/flows/types.js";
import {
  checkInputFile,
  getPath,
  parseCsv,
  parseImageItem,
  parseJsonItems,
  parsePdfItems,
  parseTextItems,
  renderOutput,
  safeFileName,
  sha256Hex,
} from "./files.js";
import { runSandboxedCode } from "./sandbox.js";

export type ApprovalOutcome = "approved" | "denied" | "expired";

export interface FlowEngineDeps {
  /** Per-run scratch dir; the caller deletes it after the run ("unload"). */
  workDir: string;
  getSecret(name: string): Promise<string | undefined>;
  requestApproval(input: {
    title: string;
    summary: string;
    details?: string;
    nodeId: string;
  }): Promise<{ id: string; wait(): Promise<ApprovalOutcome> }>;
  /** Loads an input file's bytes. */
  loadFile(req: {
    source: string;
    config: Record<string, unknown>;
    trigger: Record<string, unknown>;
  }): Promise<{ name: string; data: Buffer }>;
  ai?(prompt: string): Promise<string>;
  fetch?(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
  ): Promise<{
    status: number;
    ok: boolean;
    text(): Promise<string>;
    headers: { get(n: string): string | null };
  }>;
  /** SSRF guard for outbound URLs; throws when blocked. */
  checkUrl?(url: string): Promise<void>;
  sendEmail?(msg: { to: string; subject: string; body: string }): Promise<void>;
  sleep?(ms: number): Promise<void>;
  onNode?(run: FlowNodeRun, detail: FlowRunDetail): void;
  now?(): number;
}

export interface FlowRunContext {
  runId: string;
  flowId: string;
  graphVersion: number;
  trigger: { type: string; nodeId?: string; payload: Record<string, unknown> };
  /** Abort the run (cancel). */
  signal?: AbortSignal;
}

export interface FlowRunResult {
  status: "completed" | "failed" | "cancelled";
  error?: string;
  detail: FlowRunDetail;
  outputFiles: Array<FlowRunOutputFile & { localPath: string }>;
}

// ── helpers ──

const TEMPLATE_RE = /\{\{\s*([A-Za-z_][\w]*(?:\.[\w-]+|\[\d+\])*)\s*\}\}/g;

export function renderFlowTemplate(tpl: string, scope: Record<string, unknown>): string {
  return String(tpl ?? "").replace(TEMPLATE_RE, (whole, expr: string) => {
    const root = expr.split(/[.[]/, 1)[0];
    if (!(root in scope)) return whole;
    const v = getPath(scope, expr);
    if (v === undefined || v === null) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

function toNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

export function compareOp(actual: unknown, op: string, expected: unknown): boolean {
  const a = toNum(actual);
  const b = toNum(expected);
  const s = (x: unknown) => (x === undefined || x === null ? "" : String(x)).toLowerCase();
  switch (op) {
    case "equals":
      return a !== null && b !== null ? a === b : s(actual) === s(expected);
    case "not_equals":
      return a !== null && b !== null ? a !== b : s(actual) !== s(expected);
    case "contains":
      return s(actual).includes(s(expected));
    case "not_contains":
      return !s(actual).includes(s(expected));
    case "gt":
      return a !== null && b !== null && a > b;
    case "gte":
      return a !== null && b !== null && a >= b;
    case "lt":
      return a !== null && b !== null && a < b;
    case "lte":
      return a !== null && b !== null && a <= b;
    case "exists":
      return actual !== undefined && actual !== null && actual !== "";
    case "not_exists":
      return actual === undefined || actual === null || actual === "";
    case "is_empty":
      return (
        actual === undefined ||
        actual === null ||
        actual === "" ||
        (Array.isArray(actual) && actual.length === 0)
      );
    case "is_not_empty":
      return !(
        actual === undefined ||
        actual === null ||
        actual === "" ||
        (Array.isArray(actual) && actual.length === 0)
      );
    default:
      return false;
  }
}

export function redactText(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[secret]");
  return out;
}

function preview(items: FlowItem[], secrets: string[]): string {
  const shown = items.slice(0, 3).map((i) => i.json);
  let text = JSON.stringify(shown);
  if (text.length > 600) text = `${text.slice(0, 600)}…`;
  return redactText(text, secrets);
}

const nowIso = (deps: FlowEngineDeps) => new Date(deps.now ? deps.now() : Date.now()).toISOString();
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class NodeError extends Error {
  constructor(
    message: string,
    readonly stopRun = true,
  ) {
    super(message);
  }
}

// ── main ──

export async function executeFlow(
  graph: FlowGraph,
  ctx: FlowRunContext,
  deps: FlowEngineDeps,
): Promise<FlowRunResult> {
  const order = topoOrder(graph);
  const detail: FlowRunDetail = {
    graphVersion: ctx.graphVersion,
    nodes: graph.nodes.map((n) => ({
      nodeId: n.id,
      type: n.type,
      status: "pending",
      itemsIn: 0,
      itemsOut: 0,
    })),
    outputs: [],
    approvals: [],
  };
  const outputFiles: FlowRunResult["outputFiles"] = [];
  if (!order) return { status: "failed", error: "The links go in a circle.", detail, outputFiles };
  fs.mkdirSync(deps.workDir, { recursive: true });

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const runOf = (id: string) => detail.nodes.find((r) => r.nodeId === id)!;
  /** nodeId → port → items */
  const outputs = new Map<string, Map<string, FlowItem[]>>();
  const usedSecrets: string[] = [];
  const started = deps.now ? deps.now() : Date.now();
  const emit = (r: FlowNodeRun) => deps.onNode?.(r, detail);

  // Which trigger node fired: the named one, else the first trigger of the matching type, else the first trigger.
  const triggers = graph.nodes.filter((n) => isTriggerType(n.type));
  const firing =
    (ctx.trigger.nodeId && byId.get(ctx.trigger.nodeId)) ||
    triggers.find((t) => t.type === `trigger.${ctx.trigger.type}`) ||
    triggers[0];

  for (const id of order) {
    const node = byId.get(id)!;
    const nr = runOf(id);
    if (ctx.signal?.aborted) {
      nr.status = "skipped";
      continue;
    }
    if ((deps.now ? deps.now() : Date.now()) - started > FLOW_LIMITS.maxRunMs) {
      return finish("failed", "The run took longer than 10 minutes.");
    }

    // Gather input items.
    let input: FlowItem[] = [];
    if (isTriggerType(node.type)) {
      if (node !== firing) {
        nr.status = "skipped";
        emit(nr);
        continue;
      }
    } else {
      const inEdges = graph.edges.filter((e) => e.target === id);
      let anyUpstream = false;
      for (const e of inEdges) {
        const up = outputs.get(e.source);
        if (!up) continue;
        anyUpstream = true;
        input = input.concat(up.get(e.sourcePort ?? "out") ?? []);
      }
      if (!anyUpstream) {
        nr.status = "skipped";
        emit(nr);
        continue;
      }
    }
    nr.itemsIn = input.length;
    nr.startedAt = nowIso(deps);
    nr.status = "running";
    emit(nr);

    try {
      if (node.disabled) {
        outputs.set(id, new Map([["out", input]]));
      } else {
        if (isRiskyNode(node.type, node.config ?? {})) {
          nr.status = "waiting_approval";
          emit(nr);
          const spec = FLOW_NODE_SPEC_BY_TYPE[node.type];
          const ask = await deps.requestApproval({
            nodeId: id,
            title: `Flow step needs your OK: ${node.label || spec?.label || node.type}`,
            summary: describeRisk(node, input.length),
            details: `Run ${ctx.runId} · flow ${ctx.flowId}`,
          });
          const entry = { nodeId: id, approvalId: ask.id, status: "pending" as const };
          detail.approvals!.push(entry);
          const outcome = await ask.wait();
          (entry as { status: string }).status = outcome;
          if (outcome !== "approved")
            throw new NodeError(
              outcome === "denied"
                ? "You said no, so this step did not run."
                : "No answer in time, so this step did not run.",
            );
          nr.status = "running";
          emit(nr);
        }
        const out = await runNode(node, input, ctx, deps, usedSecrets, outputFiles, detail);
        outputs.set(id, out);
        nr.itemsOut = [...out.values()].reduce((a, b) => a + b.length, 0);
        nr.preview = preview([...out.values()].flat(), usedSecrets);
      }
      nr.status = "done";
      nr.finishedAt = nowIso(deps);
      emit(nr);
    } catch (e) {
      nr.status = "error";
      nr.finishedAt = nowIso(deps);
      nr.error = redactText(e instanceof Error ? e.message : String(e), usedSecrets).slice(0, 500);
      emit(nr);
      return finish(
        "failed",
        `${node.label || FLOW_NODE_SPEC_BY_TYPE[node.type]?.label || node.type}: ${nr.error}`,
      );
    }
  }
  return finish(ctx.signal?.aborted ? "cancelled" : "completed");

  function finish(status: FlowRunResult["status"], error?: string): FlowRunResult {
    for (const n of detail.nodes)
      if (n.status === "pending" || n.status === "running") n.status = "skipped";
    detail.outputs = outputFiles.map(({ localPath: _lp, ...rest }) => rest);
    return { status, error, detail, outputFiles };
  }
}

function describeRisk(node: FlowNode, items: number): string {
  const c = node.config ?? {};
  switch (node.type) {
    case "http.request":
      return `Send ${String(c.method ?? "POST").toUpperCase()} to ${String(c.url ?? "?")} (${c.perItem ? `${items} calls` : "1 call"}).`;
    case "action.email":
      return `Send an email to ${String(c.to ?? "?")}: "${String(c.subject ?? "")}".`;
    case "logic.approval":
      return String(c.message ?? "OK to continue?");
    default:
      return `Run ${node.type} on ${items} item(s).`;
  }
}

async function runNode(
  node: FlowNode,
  input: FlowItem[],
  ctx: FlowRunContext,
  deps: FlowEngineDeps,
  usedSecrets: string[],
  outputFiles: FlowRunResult["outputFiles"],
  detail: FlowRunDetail,
): Promise<Map<string, FlowItem[]>> {
  const c = node.config ?? {};
  const one = (items: FlowItem[]) => new Map([["out", items.slice(0, FLOW_LIMITS.maxItems)]]);
  const scopeFor = (item: FlowItem | undefined, index: number) => ({
    item: { ...(item?.json ?? {}), index },
    run: { id: ctx.runId, flowId: ctx.flowId },
    trigger: ctx.trigger.payload,
  });

  switch (node.type) {
    case "trigger.manual":
    case "trigger.schedule":
    case "trigger.webhook":
    case "trigger.file":
    case "trigger.kv_event":
    case "trigger.app_event": {
      const payload = {
        ...(node.type === "trigger.manual" && c.testPayload && typeof c.testPayload === "object"
          ? (c.testPayload as Record<string, unknown>)
          : {}),
        ...ctx.trigger.payload,
      };
      return one([{ json: payload }]);
    }

    case "file.input": {
      const source = String(c.source ?? "kv_upload");
      let name: string;
      let data: Buffer;
      if (source === "inline") {
        name = safeFileName(String(c.inlineName ?? "sample.csv"));
        data = Buffer.from(String(c.inlineText ?? ""), "utf8");
      } else {
        ({ name, data } = await deps.loadFile({ source, config: c, trigger: ctx.trigger.payload }));
        name = safeFileName(name);
      }
      const { mime } = checkInputFile(name, data);
      const localPath = path.join(deps.workDir, `in-${node.id}-${name}`);
      fs.writeFileSync(localPath, data, { mode: 0o600 });
      const file: FlowFileRef = {
        name,
        mime,
        size: data.length,
        sha256: sha256Hex(data),
        localPath,
      };
      return one([{ json: { fileName: name, mime, size: data.length }, file }]);
    }

    case "parse.csv":
    case "parse.json":
    case "parse.text":
    case "parse.pdf":
    case "parse.image": {
      const out: FlowItem[] = [];
      for (const it of input) {
        if (!it.file?.localPath)
          throw new NodeError(
            "There is no file to read. Put a 'Load a file' step before this one.",
          );
        const buf = fs.readFileSync(it.file.localPath);
        const text = () => buf.toString("utf8");
        if (node.type === "parse.csv")
          out.push(
            ...parseCsv(text(), { delimiter: c.delimiter as string, header: c.header !== false }),
          );
        else if (node.type === "parse.json")
          out.push(...parseJsonItems(text(), (c.path as string) || undefined));
        else if (node.type === "parse.text")
          out.push(...parseTextItems(text(), c.split === "none" ? "none" : "lines"));
        else if (node.type === "parse.pdf") {
          if (it.file.mime !== "application/pdf") throw new NodeError("This file is not a PDF.");
          out.push(...(await parsePdfItems(buf, c.perPage === true)));
        } else {
          if (!it.file.mime.startsWith("image/")) throw new NodeError("This file is not an image.");
          out.push(...(await parseImageItem(buf, it.file.name)));
        }
      }
      return one(out);
    }

    case "transform.set": {
      const fields = (c.fields && typeof c.fields === "object" ? c.fields : {}) as Record<
        string,
        unknown
      >;
      return one(
        input.map((it, i) => {
          const json: Record<string, unknown> = c.keepOthers === false ? {} : { ...it.json };
          for (const [k, v] of Object.entries(fields)) {
            if (k === "__proto__" || k === "constructor") continue;
            json[k] = typeof v === "string" ? renderFlowTemplate(v, scopeFor(it, i)) : v;
          }
          return { json, file: it.file };
        }),
      );
    }

    case "transform.filter":
      return one(
        input.filter((it) =>
          compareOp(getPath(it.json, String(c.field ?? "")), String(c.op ?? "equals"), c.value),
        ),
      );

    case "transform.sort": {
      const field = String(c.field ?? "");
      const dir = c.dir === "asc" ? 1 : -1;
      return one(
        [...input].sort((a, b) => {
          const x = getPath(a.json, field);
          const y = getPath(b.json, field);
          const nx = toNum(x);
          const ny = toNum(y);
          if (nx !== null && ny !== null) return (nx - ny) * dir;
          return String(x ?? "").localeCompare(String(y ?? "")) * dir;
        }),
      );
    }

    case "transform.limit":
      return one(
        input.slice(0, Math.max(0, Math.min(FLOW_LIMITS.maxItems, Number(c.count ?? 10) || 0))),
      );

    case "transform.aggregate": {
      const groupBy = String(c.groupBy ?? "");
      const sumField = String(c.sumField ?? "");
      const groups = new Map<string, { count: number; total: number }>();
      for (const it of input) {
        const key = groupBy ? String(getPath(it.json, groupBy) ?? "(none)") : "all";
        const g = groups.get(key) ?? { count: 0, total: 0 };
        g.count++;
        if (sumField) g.total += toNum(getPath(it.json, sumField)) ?? 0;
        groups.set(key, g);
      }
      return one(
        [...groups.entries()].map(([key, g]) => ({
          json: {
            ...(groupBy ? { [groupBy]: key } : {}),
            count: g.count,
            ...(sumField ? { total: Math.round(g.total * 100) / 100 } : {}),
          },
        })),
      );
    }

    case "code.js": {
      const res = await runSandboxedCode(
        String(c.code ?? ""),
        input.map((i) => i.json),
      );
      return one(res.map((json) => ({ json })));
    }

    case "logic.if": {
      const yes: FlowItem[] = [];
      const no: FlowItem[] = [];
      for (const it of input)
        (compareOp(getPath(it.json, String(c.field ?? "")), String(c.op ?? "equals"), c.value)
          ? yes
          : no
        ).push(it);
      return new Map([
        ["true", yes],
        ["false", no],
      ]);
    }

    case "logic.approval":
      return one(input); // the approval itself already happened (risky node)

    case "ai.prompt": {
      if (!deps.ai)
        throw new NodeError("AI is not set up on this InfiniBot yet. Add a model in Settings.");
      const max = Math.max(1, Math.min(100, Number(c.maxItems ?? 20) || 20));
      const field = String(c.outputField ?? "ai") || "ai";
      const out: FlowItem[] = [];
      for (const [i, it] of input.entries()) {
        if (i >= max) {
          out.push(it);
          continue;
        }
        const prompt = renderFlowTemplate(String(c.prompt ?? ""), scopeFor(it, i));
        const answer = (await deps.ai(prompt)).trim();
        out.push({ json: { ...it.json, [field]: answer }, file: it.file });
      }
      return one(out);
    }

    case "http.request": {
      if (!deps.fetch) throw new NodeError("Web calls are not available here.");
      const method = String(c.method ?? "GET").toUpperCase();
      const url = String(c.url ?? "");
      if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/i.test(url))
        throw new NodeError("Web address must start with https://");
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((c.headers as Record<string, unknown>) ?? {}))
        if (typeof v === "string") headers[k.toLowerCase()] = v;
      if (c.secretRef) {
        const secret = await deps.getSecret(String(c.secretRef));
        if (!secret)
          throw new NodeError(`Secret "${String(c.secretRef)}" is not in your InfiniBot vault.`);
        usedSecrets.push(secret);
        headers.authorization = `Bearer ${secret}`;
      }
      const targets = c.perItem ? input.map((it, i) => ({ it, i })) : [{ it: input[0], i: 0 }];
      const out: FlowItem[] = [];
      for (const { it, i } of targets) {
        const scope = scopeFor(it, i);
        const finalUrl = renderFlowTemplate(url, scope);
        await deps.checkUrl?.(finalUrl);
        const idem = c.idempotencyKey
          ? renderFlowTemplate(String(c.idempotencyKey), scope)
          : `${ctx.runId}-${i}`;
        const h: Record<string, string> = { ...headers, "idempotency-key": idem.slice(0, 200) };
        let body: string | undefined;
        if (method !== "GET" && method !== "DELETE") {
          body = c.body
            ? renderFlowTemplate(String(c.body), scope)
            : JSON.stringify(c.perItem ? (it?.json ?? {}) : input.map((x) => x.json));
          h["content-type"] ??= "application/json";
        }
        const res = await httpWithRetry(
          deps,
          finalUrl,
          { method, headers: h, body },
          Number(c.retries ?? 3),
          Number(c.backoffMs ?? 500),
          detail,
          node.id,
        );
        out.push({ json: { ...(it?.json ?? {}), status: res.status, response: res.body } });
      }
      return one(out);
    }

    case "action.email": {
      if (!deps.sendEmail) throw new NodeError("Email is not connected on this InfiniBot.");
      for (const [i, it] of (input.length ? input : [{ json: {} }]).entries()) {
        const scope = scopeFor(it, i);
        await deps.sendEmail({
          to: renderFlowTemplate(String(c.to ?? ""), scope),
          subject: renderFlowTemplate(String(c.subject ?? ""), scope),
          body: renderFlowTemplate(String(c.body ?? ""), scope),
        });
      }
      return one(input);
    }

    case "output.file": {
      const format = (FLOW_OUTPUT_FORMATS as readonly string[]).includes(String(c.format))
        ? (String(c.format) as FlowOutputFormat)
        : "csv";
      const filename = renderFlowTemplate(String(c.filename ?? "result"), scopeFor(input[0], 0));
      const file = await renderOutput(format, input, {
        title: c.title ? String(c.title) : undefined,
        columns: c.columns ? String(c.columns) : undefined,
        filename,
      });
      const localPath = path.join(deps.workDir, `out-${node.id}-${file.name}`);
      fs.writeFileSync(localPath, file.data, { mode: 0o600 });
      const sha = sha256Hex(file.data);
      outputFiles.push({
        nodeId: node.id,
        name: file.name,
        mime: file.mime,
        size: file.data.length,
        sha256: sha,
        localPath,
      });
      return one([
        {
          json: {
            fileName: file.name,
            mime: file.mime,
            size: file.data.length,
            sha256: sha,
            items: input.length,
          },
          file: {
            name: file.name,
            mime: file.mime,
            size: file.data.length,
            sha256: sha,
            localPath,
          },
        },
      ]);
    }

    default:
      throw new NodeError(`Unknown step type ${String(node.type)}`);
  }
}

async function httpWithRetry(
  deps: FlowEngineDeps,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  retries: number,
  backoffMs: number,
  detail: FlowRunDetail,
  nodeId: string,
): Promise<{ status: number; body: unknown }> {
  const max = Math.max(
    0,
    Math.min(FLOW_LIMITS.httpMaxRetries, Number.isFinite(retries) ? retries : 3),
  );
  const base = Math.max(100, Math.min(10000, Number.isFinite(backoffMs) ? backoffMs : 500));
  const sleep = deps.sleep ?? defaultSleep;
  let lastErr = "";
  const nr = detail.nodes.find((n) => n.nodeId === nodeId);
  for (let attempt = 0; attempt <= max; attempt++) {
    if (nr) nr.attempts = attempt + 1;
    try {
      const res = await deps.fetch!(url, {
        ...init,
        signal: AbortSignal.timeout(FLOW_LIMITS.httpTimeoutMs),
      });
      const text = (await res.text()).slice(0, 200_000);
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* keep text */
      }
      // Retry only on 429 / 5xx; 4xx is a real answer.
      if (res.status === 429 || res.status >= 500) {
        lastErr = `HTTP ${res.status}`;
      } else {
        if (!res.ok) throw new NodeError(`The app answered HTTP ${res.status}.`);
        return { status: res.status, body };
      }
    } catch (e) {
      if (e instanceof NodeError) throw e;
      lastErr = e instanceof Error ? e.message : String(e);
    }
    if (attempt < max)
      await sleep(Math.min(30000, base * 2 ** attempt) + Math.floor(Math.random() * 100));
  }
  throw new NodeError(`Gave up after ${max + 1} tries (${lastErr}).`);
}
