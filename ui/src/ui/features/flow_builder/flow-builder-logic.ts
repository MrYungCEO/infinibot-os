/**
 * Canvas + panel logic for <ib-flow-builder> (DOM-free, unit tested).
 * Geometry is in "world" units (node x/y); the view maps world → screen with
 * `screen = world * zoom + pan`.
 */
import { FLOW_NODE_SPEC_BY_TYPE, defaultConfig } from "../../../../../src/shared/flows/catalog.js";
import { connectNodes, isTriggerType, newId, topoOrder } from "../../../../../src/shared/flows/graph.js";
import type { FlowRunStatus, FlowRunSummary } from "../../../../../src/shared/flows/host.js";
import type {
  FlowEdge,
  FlowGraph,
  FlowNode,
  FlowNodeCategory,
  FlowNodeRunStatus,
  FlowNodeType,
} from "../../../../../src/shared/flows/types.js";
import { FLOW_INPUT_MIME, FLOW_LIMITS } from "../../../../../src/shared/flows/types.js";

export const NODE_W = 196;
export const NODE_H = 64;
export const COL_GAP = 84;
export const ROW_GAP = 36;
export const MARGIN = 40;
export const ZOOM_MIN = 0.3;
export const ZOOM_MAX = 2;

export const CATEGORY_COLOR: Record<FlowNodeCategory, string> = {
  trigger: "#d4af37",
  file: "#60a5fa",
  parse: "#22d3ee",
  transform: "#a78bfa",
  logic: "#f59e0b",
  ai: "#f472b6",
  action: "#fb7185",
  output: "#34d399",
};

export const PORT_LABEL: Record<string, string> = { true: "Yes", false: "No" };

export function outputsOf(type: string): string[] {
  return FLOW_NODE_SPEC_BY_TYPE[type]?.outputs ?? ["out"];
}

export function hasInput(type: string): boolean {
  return FLOW_NODE_SPEC_BY_TYPE[type]?.hasInput ?? true;
}

// ── Port geometry ────────────────────────────────────────────────────────

/** World position of an output port (right edge; two ports at 1/3 and 2/3). */
export function outPortPos(node: Pick<FlowNode, "x" | "y" | "type">, port = "out"): { x: number; y: number } {
  const outs = outputsOf(node.type);
  const idx = Math.max(0, outs.indexOf(port));
  const y = outs.length > 1 ? node.y + (NODE_H * (idx + 1)) / (outs.length + 1) : node.y + NODE_H / 2;
  return { x: node.x + NODE_W, y };
}

export function inPortPos(node: Pick<FlowNode, "x" | "y">): { x: number; y: number } {
  return { x: node.x, y: node.y + NODE_H / 2 };
}

export function curve(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const dx = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
}

export interface EdgeShape {
  id: string;
  path: string;
  port: string;
  mid: { x: number; y: number };
}

export function edgeShapes(graph: FlowGraph): EdgeShape[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out: EdgeShape[] = [];
  for (const e of graph.edges) {
    const a = byId.get(e.source);
    const b = byId.get(e.target);
    if (!a || !b) continue;
    const port = e.sourcePort ?? "out";
    const p1 = outPortPos(a, port);
    const p2 = inPortPos(b);
    out.push({ id: e.id, path: curve(p1, p2), port, mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 } });
  }
  return out;
}

/** Topmost node under a world point. */
export function nodeAt(graph: FlowGraph, x: number, y: number, exceptId?: string): FlowNode | null {
  for (let i = graph.nodes.length - 1; i >= 0; i--) {
    const n = graph.nodes[i];
    if (n.id === exceptId) continue;
    if (x >= n.x && x <= n.x + NODE_W && y >= n.y && y <= n.y + NODE_H) return n;
  }
  return null;
}

export function graphBounds(graph: FlowGraph): { x: number; y: number; w: number; h: number } {
  if (!graph.nodes.length) return { x: 0, y: 0, w: NODE_W, h: NODE_H };
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const n of graph.nodes) {
    x1 = Math.min(x1, n.x);
    y1 = Math.min(y1, n.y);
    x2 = Math.max(x2, n.x + NODE_W);
    y2 = Math.max(y2, n.y + NODE_H);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// ── Pan / zoom ───────────────────────────────────────────────────────────

export interface View {
  x: number;
  y: number;
  zoom: number;
}

export function clampZoom(z: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
}

/** Screen (relative to canvas) → world. */
export function toWorld(view: View, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - view.x) / view.zoom, y: (sy - view.y) / view.zoom };
}

/** Zoom keeping the screen point (cx, cy) fixed. */
export function zoomAt(view: View, factor: number, cx: number, cy: number): View {
  const zoom = clampZoom(view.zoom * factor);
  const k = zoom / view.zoom;
  return { zoom, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
}

/** View that fits the whole graph in a viewport (never zooms in past 1, never below minZoom). */
export function fitView(graph: FlowGraph, vw: number, vh: number, minZoom = 0.5): View {
  const b = graphBounds(graph);
  const pad = 24;
  const z = Math.min(1, (vw - pad * 2) / Math.max(1, b.w), (vh - pad * 2) / Math.max(1, b.h));
  const zoom = clampZoom(Math.max(minZoom, z));
  const fitsX = b.w * zoom <= vw - pad * 2;
  const fitsY = b.h * zoom <= vh - pad * 2;
  return {
    zoom,
    x: fitsX ? (vw - b.w * zoom) / 2 - b.x * zoom : pad - b.x * zoom,
    y: fitsY ? (vh - b.h * zoom) / 2 - b.y * zoom : pad - b.y * zoom,
  };
}

// ── Layout ───────────────────────────────────────────────────────────────

/** "Tidy": left → right by topological layers; rows keep their current vertical order. */
export function tidyLayout(graph: FlowGraph): FlowGraph {
  const order = topoOrder(graph) ?? graph.nodes.map((n) => n.id);
  const layer = new Map<string, number>();
  for (const id of order) {
    const preds = graph.edges.filter((e) => e.target === id).map((e) => layer.get(e.source) ?? 0);
    layer.set(id, preds.length ? Math.max(...preds) + 1 : 0);
  }
  const cols = new Map<number, FlowNode[]>();
  for (const n of graph.nodes) {
    const l = layer.get(n.id) ?? 0;
    if (!cols.has(l)) cols.set(l, []);
    cols.get(l)!.push(n);
  }
  const pos = new Map<string, { x: number; y: number }>();
  for (const [l, nodes] of cols) {
    // Keep yes-branch above no-branch, otherwise keep current y order.
    nodes.sort((a, b) => portRank(graph, a.id) - portRank(graph, b.id) || a.y - b.y);
    nodes.forEach((n, i) => pos.set(n.id, { x: MARGIN + l * (NODE_W + COL_GAP), y: MARGIN + i * (NODE_H + ROW_GAP) }));
  }
  return { ...graph, nodes: graph.nodes.map((n) => ({ ...n, ...pos.get(n.id)! })) };
}

function portRank(graph: FlowGraph, id: string): number {
  const e = graph.edges.find((x) => x.target === id);
  return e?.sourcePort === "false" ? 1 : 0;
}

// ── Editing helpers ──────────────────────────────────────────────────────

export function makeNode(type: FlowNodeType, at: { x: number; y: number }): FlowNode {
  return {
    id: newId("n"),
    type,
    x: Math.max(0, Math.round(at.x)),
    y: Math.max(0, Math.round(at.y)),
    config: defaultConfig(type),
  };
}

/**
 * Tap-to-add: chain the new step after the selected step (or the last step
 * in run order) and link it when that makes sense.
 */
export function quickAdd(
  graph: FlowGraph,
  type: FlowNodeType,
  selectedId: string | null,
): { graph: FlowGraph; nodeId: string } {
  if (isTriggerType(type)) {
    const triggers = graph.nodes.filter((n) => isTriggerType(n.type));
    const y = triggers.length ? Math.max(...triggers.map((n) => n.y)) + NODE_H + ROW_GAP : MARGIN;
    const node = makeNode(type, { x: MARGIN, y });
    return { graph: { ...graph, nodes: [...graph.nodes, node] }, nodeId: node.id };
  }
  const order = topoOrder(graph) ?? graph.nodes.map((n) => n.id);
  const anchorId =
    selectedId && graph.nodes.some((n) => n.id === selectedId)
      ? selectedId
      : [...order].reverse().find((id) => !graph.edges.some((e) => e.source === id)) ?? order[order.length - 1];
  const anchor = graph.nodes.find((n) => n.id === anchorId);
  const at = anchor ? { x: anchor.x + NODE_W + COL_GAP, y: anchor.y } : { x: MARGIN, y: MARGIN };
  // Avoid stacking exactly on top of an existing node.
  while (graph.nodes.some((n) => Math.abs(n.x - at.x) < 20 && Math.abs(n.y - at.y) < 20)) at.y += NODE_H + ROW_GAP;
  const node = makeNode(type, at);
  let next: FlowGraph = { ...graph, nodes: [...graph.nodes, node] };
  if (anchor) next = connectNodes(next, anchor.id, node.id, outputsOf(anchor.type)[0]);
  return { graph: next, nodeId: node.id };
}

export function moveNode(graph: FlowGraph, id: string, x: number, y: number): FlowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.id === id ? { ...n, x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) } : n)),
  };
}

export function patchConfig(graph: FlowGraph, id: string, patch: Record<string, unknown>): FlowGraph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? { ...n, config: { ...n.config, ...patch } } : n)) };
}

/** Try to connect; returns a plain-language reason when it can't. */
export function tryConnect(
  graph: FlowGraph,
  source: string,
  target: string,
  port = "out",
): { graph: FlowGraph; error?: string } {
  if (source === target) return { graph };
  const tgt = graph.nodes.find((n) => n.id === target);
  if (!tgt) return { graph };
  if (!hasInput(tgt.type)) return { graph, error: "Nothing can link into a start step." };
  if (graph.edges.some((e) => e.source === source && e.target === target && (e.sourcePort ?? "out") === port))
    return { graph };
  const next = connectNodes(graph, source, target, port);
  if (next === graph) return { graph, error: "That link would go in a circle." };
  return { graph: next };
}

export function edgeById(graph: FlowGraph, id: string): FlowEdge | undefined {
  return graph.edges.find((e) => e.id === id);
}

/** Which inspector fields to show (hide the ones that don't apply to the current choice). */
export function fieldVisible(type: string, key: string, config: Record<string, unknown>): boolean {
  if (type === "file.input") {
    const src = String(config.source ?? "kv_upload");
    if (key === "kvFileId") return src === "kv_upload";
    if (key === "path") return src === "infinibot";
    if (key === "inlineName" || key === "inlineText") return src === "inline";
  }
  if (type === "trigger.schedule") {
    const mode = String(config.mode ?? "interval");
    if (key === "intervalSeconds") return mode === "interval";
    if (key === "cron") return mode === "cron";
  }
  if (type === "transform.filter" || type === "logic.if") {
    if (key === "value") return !["exists", "is_empty"].includes(String(config.op ?? ""));
  }
  return true;
}

/** Secret fields only accept a vault NAME, never a value. */
export function isValidSecretName(v: string): boolean {
  return v === "" || /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(v);
}

// ── Run status ───────────────────────────────────────────────────────────

const TERMINAL: FlowRunStatus[] = ["completed", "failed", "cancelled", "timeout"];

export function isTerminal(status: FlowRunStatus | string): boolean {
  return (TERMINAL as string[]).includes(status);
}

export function nodeStatusMap(run: Pick<FlowRunSummary, "detail"> | null | undefined): Map<string, FlowNodeRunStatus> {
  const m = new Map<string, FlowNodeRunStatus>();
  for (const n of run?.detail?.nodes ?? []) m.set(n.nodeId, n.status);
  return m;
}

export const NODE_STATUS_TEXT: Record<FlowNodeRunStatus, string> = {
  pending: "Waiting",
  running: "Working…",
  done: "Done",
  error: "Problem",
  skipped: "Skipped",
  waiting_approval: "Waiting for your OK in InfiniBot",
};

export const RUN_STATUS_TEXT: Record<FlowRunStatus, string> = {
  queued: "Queued",
  running: "Running",
  waiting_approval: "Needs your OK",
  completed: "Done",
  failed: "Failed",
  cancelled: "Stopped",
  timeout: "Took too long",
};

export function runTone(status: string): "ok" | "err" | "warn" | "busy" | "idle" {
  if (status === "completed" || status === "done") return "ok";
  if (status === "failed" || status === "timeout" || status === "error") return "err";
  if (status === "waiting_approval" || status === "cancelled") return "warn";
  if (status === "running" || status === "queued") return "busy";
  return "idle";
}

// ── Formatting ───────────────────────────────────────────────────────────

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(startIso?: string | null, endIso?: string | null): string {
  if (!startIso || !endIso) return "–";
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return "–";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export function formatWhen(iso?: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "flow"
  );
}

// ── Files ────────────────────────────────────────────────────────────────

export const FLOW_INPUT_ACCEPT = Object.keys(FLOW_INPUT_MIME)
  .map((e) => `.${e}`)
  .join(",");

/** Client-side upload check (the host re-checks ext + magic bytes). */
export function checkUpload(file: { name: string; size: number; type?: string }): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!ext || !(ext in FLOW_INPUT_MIME))
    return `That file type is not allowed. Use: ${Object.keys(FLOW_INPUT_MIME).join(", ")}.`;
  if (file.size > FLOW_LIMITS.maxInputFileBytes)
    return `That file is too big. The limit is ${formatBytes(FLOW_LIMITS.maxInputFileBytes)}.`;
  if (file.size === 0) return "That file is empty.";
  return null;
}

// ── Webhooks ─────────────────────────────────────────────────────────────

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export function randomNonce(len = 24): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += chars[b % chars.length];
  return s;
}

/** Ready-to-paste curl for the v1 signing scheme. The secret is never filled in. */
export function curlExample(hookUrl: string, body = '{"hello":"world"}'): string {
  const esc = body.replace(/'/g, "'\\''");
  return [
    `SECRET='paste-your-signing-secret'`,
    `BODY='${esc}'`,
    `TS=$(date +%s)`,
    `NONCE=$(openssl rand -hex 16)`,
    `SIG=$(printf 'v1:%s:%s:%s' "$TS" "$NONCE" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')`,
    `curl -X POST '${hookUrl}' \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H "X-KV-Timestamp: $TS" \\`,
    `  -H "X-KV-Nonce: $NONCE" \\`,
    `  -H "X-KV-Signature: v1=$SIG" \\`,
    `  --data "$BODY"`,
  ].join("\n");
}
