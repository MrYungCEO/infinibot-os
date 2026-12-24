/**
 * Preview run for <ib-flow-builder> when no InfiniBot is connected.
 *
 * Pure: walks the graph in topological order on sample items, never calls
 * the host. Data steps (parse / set / filter / sort / limit / aggregate /
 * if-else) really run; AI gets a placeholder answer; anything that would
 * reach the outside world (web calls, email, approvals, code, PDF/image
 * reading) is marked "skipped in preview" and passes its items through.
 */
import { FLOW_NODE_SPEC_BY_TYPE } from "../../../../../src/shared/flows/catalog.js";
import { isTriggerType, topoOrder } from "../../../../../src/shared/flows/graph.js";
import type { FlowRunSummary } from "../../../../../src/shared/flows/host.js";
import type { FlowGraph, FlowItem, FlowNode, FlowNodeRun } from "../../../../../src/shared/flows/types.js";
import { FLOW_LIMITS, FLOW_OUTPUT_MIME, KV_FLOW_EVENTS, type FlowOutputFormat } from "../../../../../src/shared/flows/types.js";

export const AI_PREVIEW_TEXT = "(AI answer appears when you run it on your InfiniBot)";
export const SKIPPED_TEXT = "skipped in preview";

/** Sample items carry the raw file text so parse steps can read it. */
type SimItem = FlowItem & { text?: string };

export interface SimOutputFile {
  id: string;
  nodeId: string;
  name: string;
  mime: string;
  size: number;
  text: string;
  /** Always true: this is a "Preview file", not the real output. */
  preview: true;
}

export interface SimResult {
  status: "completed" | "failed";
  nodes: FlowNodeRun[];
  outputs: SimOutputFile[];
  error?: string;
}

// ── tiny helpers ─────────────────────────────────────────────────────────

export function getPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function renderTemplate(tpl: string, ctx: Record<string, unknown>): string {
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, p: string) => {
    const v = getPath(ctx, p);
    if (v == null) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

/** RFC-4180-ish CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const d = delimiter || ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === "") q = true;
    else if (c === d) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

function csvCell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Array<Record<string, unknown>>, columns?: string[]): string {
  const cols = columns?.length ? columns : [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** Shared rule check for "Keep only" and "If / else". */
export function matchRule(value: unknown, op: string, want: unknown): boolean {
  const a = num(value);
  const b = num(want);
  const s = value == null ? "" : String(value);
  const w = want == null ? "" : String(want);
  switch (op) {
    case "equals":
      return a !== null && b !== null ? a === b : s === w;
    case "not_equals":
      return a !== null && b !== null ? a !== b : s !== w;
    case "contains":
      return s.toLowerCase().includes(w.toLowerCase());
    case "gt":
      return a !== null && b !== null ? a > b : s > w;
    case "gte":
      return a !== null && b !== null ? a >= b : s >= w;
    case "lt":
      return a !== null && b !== null ? a < b : s < w;
    case "lte":
      return a !== null && b !== null ? a <= b : s <= w;
    case "exists":
      return value !== undefined && value !== null && s !== "";
    case "is_empty":
      return value === undefined || value === null || s === "";
    default:
      return false;
  }
}

function mimeFor(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return (
    ({ csv: "text/csv", json: "application/json", md: "text/markdown", txt: "text/plain" } as Record<string, string>)[ext] ??
    "text/plain"
  );
}

function preview(items: SimItem[]): string {
  const s = JSON.stringify(items.slice(0, 3).map((i) => i.json));
  return s.length > 400 ? `${s.slice(0, 397)}...` : s;
}

function triggerItems(node: FlowNode): SimItem[] {
  const c = node.config ?? {};
  switch (node.type) {
    case "trigger.manual": {
      const p = c.testPayload;
      return [{ json: p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {} }];
    }
    case "trigger.webhook":
      return [{ json: { body: { hello: "world" }, headers: {}, method: "POST" } }];
    case "trigger.schedule":
      return [{ json: { firedAt: new Date(0).toISOString() } }];
    case "trigger.kv_event": {
      const ev = KV_FLOW_EVENTS.find((e) => e.type === c.event) ?? KV_FLOW_EVENTS[0];
      return [{ json: { event: ev.type, ...ev.sample } }];
    }
    case "trigger.app_event":
      return [{ json: { event: String(c.event ?? "") } }];
    case "trigger.file":
      return [{ json: { name: "sample.csv" } }];
    default:
      return [{ json: {} }];
  }
}

function renderFile(format: FlowOutputFormat | string, rows: Array<Record<string, unknown>>, cfg: Record<string, unknown>): string {
  const cols = String(cfg.columns ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const pick = cols.length ? rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))) : rows;
  if (format === "csv") return toCsv(pick, cols);
  if (format === "json") return JSON.stringify(pick, null, 2) + "\n";
  if (format === "txt") return pick.map((r) => Object.values(r).map((v) => (v == null ? "" : String(v))).join(" ")).join("\n") + "\n";
  // md (also used to preview pdf / zip)
  const title = String(cfg.title ?? "").trim() || String(cfg.filename ?? "Result");
  const keys = cols.length ? cols : [...new Set(pick.flatMap((r) => Object.keys(r)))];
  const esc = (v: unknown) => (v == null ? "" : String(typeof v === "object" ? JSON.stringify(v) : v)).replace(/\|/g, "\\|");
  const table = keys.length
    ? [`| ${keys.join(" | ")} |`, `| ${keys.map(() => "---").join(" | ")} |`, ...pick.map((r) => `| ${keys.map((k) => esc(r[k])).join(" | ")} |`)].join("\n")
    : "_No rows._";
  const note = format === "md" ? "" : `\n\n_Preview only. Your InfiniBot makes the real ${String(format).toUpperCase()} file._`;
  return `# ${title}\n\n${table}${note}\n`;
}

// ── main ─────────────────────────────────────────────────────────────────

export function simulateFlow(graph: FlowGraph, opts: { runId?: string } = {}): SimResult {
  const order = topoOrder(graph);
  if (!order) return { status: "failed", nodes: [], outputs: [], error: "The links go in a circle. Remove one link." };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, Map<string, SimItem[]>>();
  const runs: FlowNodeRun[] = [];
  const outputs: SimOutputFile[] = [];
  const failed = new Set<string>();
  const runId = opts.runId ?? "preview";
  let firstError: string | undefined;

  for (const id of order) {
    const node = byId.get(id)!;
    const cfg = node.config ?? {};
    const inEdges = graph.edges.filter((e) => e.target === id);
    const run: FlowNodeRun = { nodeId: id, type: node.type, status: "done", itemsIn: 0, itemsOut: 0 };
    runs.push(run);
    const emit = (items: SimItem[], port = "out") => {
      if (!out.has(id)) out.set(id, new Map());
      out.get(id)!.set(port, items.slice(0, FLOW_LIMITS.maxItems));
    };

    if (isTriggerType(node.type)) {
      const items = triggerItems(node);
      run.itemsOut = items.length;
      run.preview = preview(items);
      emit(items);
      continue;
    }
    if (!inEdges.length) {
      run.status = "skipped";
      run.preview = "Not linked to anything.";
      continue;
    }
    if (inEdges.some((e) => failed.has(e.source))) {
      run.status = "skipped";
      run.preview = "An earlier step had a problem.";
      failed.add(id);
      continue;
    }
    const input: SimItem[] = inEdges.flatMap((e) => out.get(e.source)?.get(e.sourcePort ?? "out") ?? []);
    run.itemsIn = input.length;
    if (node.disabled) {
      run.status = "skipped";
      run.preview = "Turned off: items pass through.";
      run.itemsOut = input.length;
      emit(input);
      continue;
    }

    const skip = (why = SKIPPED_TEXT) => {
      run.status = "skipped";
      run.preview = why;
      run.itemsOut = input.length;
      emit(input);
    };
    try {
      let items: SimItem[] = input;
      switch (node.type) {
        case "file.input": {
          const text = typeof cfg.inlineText === "string" ? cfg.inlineText : "";
          if (!text.trim()) {
            skip("Preview needs sample text. Pick 'Sample text' and type some.");
            continue;
          }
          const name = String(cfg.inlineName || "sample.txt");
          items = [
            {
              json: { fileName: name },
              text,
              file: { name, mime: mimeFor(name), size: new TextEncoder().encode(text).length },
            },
          ];
          break;
        }
        case "parse.csv": {
          items = [];
          for (const it of input) {
            if (it.text == null) throw new Error("No file to read. Link a 'Load a file' step before this.");
            const rows = parseCsv(it.text, String(cfg.delimiter ?? ","));
            if (cfg.header === false) items.push(...rows.map((r) => ({ json: Object.fromEntries(r.map((v, i) => [`col${i + 1}`, v])) })));
            else {
              const [head = [], ...rest] = rows;
              const keys = head.map((h, i) => h.trim() || `col${i + 1}`);
              items.push(...rest.map((r) => ({ json: Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])) })));
            }
          }
          break;
        }
        case "parse.json": {
          items = [];
          for (const it of input) {
            if (it.text == null) throw new Error("No file to read. Link a 'Load a file' step before this.");
            let data: unknown;
            try {
              data = JSON.parse(it.text);
            } catch {
              throw new Error("That file is not valid JSON.");
            }
            const v = getPath(data, String(cfg.path ?? ""));
            const list = Array.isArray(v) ? v : [v];
            items.push(...list.map((x) => ({ json: x && typeof x === "object" ? (x as Record<string, unknown>) : { value: x } })));
          }
          break;
        }
        case "parse.text": {
          items = [];
          for (const it of input) {
            if (it.text == null) throw new Error("No file to read. Link a 'Load a file' step before this.");
            if (cfg.split === "none") items.push({ json: { text: it.text } });
            else
              it.text
                .split(/\r?\n/)
                .filter((l) => l.trim() !== "")
                .forEach((line, index) => items.push({ json: { line, index } }));
          }
          break;
        }
        case "transform.set": {
          const fields = cfg.fields && typeof cfg.fields === "object" ? (cfg.fields as Record<string, unknown>) : {};
          items = input.map((it, index) => {
            const ctx = { item: { ...it.json, index }, run: { id: runId } };
            const set = Object.fromEntries(
              Object.entries(fields).map(([k, t]) => [k, typeof t === "string" ? renderTemplate(t, ctx) : t]),
            );
            return { json: cfg.keepOthers === false ? set : { ...it.json, ...set } };
          });
          break;
        }
        case "transform.filter":
          items = input.filter((it) => matchRule(getPath(it.json, String(cfg.field ?? "")), String(cfg.op ?? "equals"), cfg.value));
          break;
        case "transform.sort": {
          const f = String(cfg.field ?? "");
          const dir = cfg.dir === "asc" ? 1 : -1;
          items = [...input].sort((a, b) => {
            const x = getPath(a.json, f);
            const y = getPath(b.json, f);
            const nx = num(x);
            const ny = num(y);
            if (nx !== null && ny !== null) return (nx - ny) * dir;
            return String(x ?? "").localeCompare(String(y ?? "")) * dir;
          });
          break;
        }
        case "transform.limit":
          items = input.slice(0, Math.max(0, Math.floor(num(cfg.count) ?? 10)));
          break;
        case "transform.aggregate": {
          const g = String(cfg.groupBy ?? "").trim();
          const sf = String(cfg.sumField ?? "").trim();
          const groups = new Map<string, { count: number; sum: number }>();
          for (const it of input) {
            const key = g ? String(getPath(it.json, g) ?? "") : "all";
            const cur = groups.get(key) ?? { count: 0, sum: 0 };
            cur.count++;
            if (sf) cur.sum += num(getPath(it.json, sf)) ?? 0;
            groups.set(key, cur);
          }
          items = [...groups.entries()].map(([k, v]) => ({
            json: { ...(g ? { [g]: k } : {}), count: v.count, ...(sf ? { [`total_${sf}`]: v.sum } : {}) },
          }));
          break;
        }
        case "logic.if": {
          const yes: SimItem[] = [];
          const no: SimItem[] = [];
          for (const it of input)
            (matchRule(getPath(it.json, String(cfg.field ?? "")), String(cfg.op ?? "equals"), cfg.value) ? yes : no).push(it);
          emit(yes, "true");
          emit(no, "false");
          run.itemsOut = input.length;
          run.preview = `Yes: ${yes.length}, No: ${no.length}`;
          continue;
        }
        case "ai.prompt": {
          const field = String(cfg.outputField || "ai");
          const max = Math.max(0, Math.floor(num(cfg.maxItems) ?? 20));
          items = input.map((it, i) => (i < max ? { ...it, json: { ...it.json, [field]: AI_PREVIEW_TEXT } } : it));
          break;
        }
        case "output.file": {
          const format = String(cfg.format ?? "csv");
          const base = String(cfg.filename || "result").replace(/[^\w.-]+/g, "-");
          const realExt = ["csv", "json", "md", "txt"].includes(format) ? format : "md";
          const name = `${base}${realExt === format ? "" : "-preview"}.${realExt}`;
          const text = renderFile(format, input.map((i) => i.json), cfg);
          const mime = FLOW_OUTPUT_MIME[realExt as FlowOutputFormat] ?? "text/plain";
          outputs.push({ id: `${runId}:${id}`, nodeId: id, name, mime, size: new TextEncoder().encode(text).length, text, preview: true });
          run.preview = `Preview file: ${name}`;
          run.itemsOut = input.length;
          emit(input);
          continue;
        }
        default:
          // http.request, action.email, logic.approval, code.js, parse.pdf, parse.image, unknown.
          skip(FLOW_NODE_SPEC_BY_TYPE[node.type] ? SKIPPED_TEXT : `Unknown step: ${SKIPPED_TEXT}`);
          continue;
      }
      run.itemsOut = items.length;
      run.preview = preview(items);
      emit(items);
    } catch (err) {
      run.status = "error";
      run.error = err instanceof Error ? err.message : String(err);
      failed.add(id);
      firstError ??= run.error;
    }
  }
  return { status: firstError ? "failed" : "completed", nodes: runs, outputs, error: firstError };
}

/** Wrap a preview in the host's run shape so the UI can show it like a real run. */
export function previewRunSummary(flowId: string, res: SimResult, at = new Date()): FlowRunSummary & { preview: true } {
  const iso = at.toISOString();
  return {
    id: `preview_${at.getTime().toString(36)}`,
    flowId,
    status: res.status,
    trigger: "preview",
    startedAt: iso,
    finishedAt: iso,
    error: res.error ?? null,
    detail: { graphVersion: 0, nodes: res.nodes, outputs: [] },
    outputs: res.outputs.map((o) => ({ id: o.id, name: o.name, mime: o.mime, size: o.size, downloadable: true })),
    preview: true,
  };
}
