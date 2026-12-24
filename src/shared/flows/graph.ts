import { FLOW_NODE_SPEC_BY_TYPE } from "./catalog.js";
import type { FlowEdge, FlowGraph, FlowIssue, FlowNode } from "./types.js";
import { FLOW_LIMITS, FLOW_SCHEMA_VERSION } from "./types.js";

export function emptyGraph(): FlowGraph {
  return { schema: FLOW_SCHEMA_VERSION, nodes: [], edges: [] };
}

export function isTriggerType(type: string): boolean {
  return type.startsWith("trigger.");
}

/** Strings that look like real credentials. Config must use `secretRef` names instead. */
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/, // OpenAI / Anthropic style
  /\bsk_(live|test)_[A-Za-z0-9]{10,}/, // Stripe / Clerk
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAKIA[0-9A-Z]{16}\b/, // AWS
  /\bAIza[0-9A-Za-z_-]{30,}/, // Google
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
  /\bBearer\s+[A-Za-z0-9._-]{20,}/i,
];

export function findSecretLikeStrings(value: unknown, path = ""): string[] {
  const hits: string[] = [];
  const walk = (v: unknown, p: string) => {
    if (typeof v === "string") {
      if (SECRET_PATTERNS.some((re) => re.test(v))) hits.push(p || "(root)");
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
  };
  walk(value, path);
  return hits;
}

export function validateFlowGraph(graph: FlowGraph): FlowIssue[] {
  const issues: FlowIssue[] = [];
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return [{ severity: "error", message: "The flow is empty or broken." }];
  }
  if (graph.nodes.length > FLOW_LIMITS.maxNodes)
    issues.push({ severity: "error", message: `Too many steps (max ${FLOW_LIMITS.maxNodes}).` });
  if (graph.edges.length > FLOW_LIMITS.maxEdges)
    issues.push({ severity: "error", message: `Too many links (max ${FLOW_LIMITS.maxEdges}).` });
  const ids = new Set<string>();
  for (const n of graph.nodes) {
    if (!n.id || ids.has(n.id))
      issues.push({ nodeId: n.id, severity: "error", message: "Every step needs its own id." });
    ids.add(n.id);
    const spec = FLOW_NODE_SPEC_BY_TYPE[n.type];
    if (!spec) {
      issues.push({ nodeId: n.id, severity: "error", message: `Unknown step type "${n.type}".` });
      continue;
    }
    for (const f of spec.fields) {
      if (f.required && (n.config?.[f.key] === undefined || n.config?.[f.key] === "")) {
        issues.push({
          nodeId: n.id,
          severity: "error",
          message: `${spec.label}: fill in "${f.label}".`,
        });
      }
    }
    if (n.type === "code.js" && String(n.config?.code ?? "").length > FLOW_LIMITS.maxCodeChars) {
      issues.push({ nodeId: n.id, severity: "error", message: "Code is too long." });
    }
    if (n.type === "http.request") {
      const url = String(n.config?.url ?? "");
      if (
        url &&
        !/^https:\/\//i.test(url) &&
        !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/i.test(url)
      ) {
        issues.push({
          nodeId: n.id,
          severity: "error",
          message: "Web address must start with https://",
        });
      }
    }
    const secretHits = findSecretLikeStrings(n.config ?? {});
    if (secretHits.length) {
      issues.push({
        nodeId: n.id,
        severity: "error",
        message: `Looks like a password or key in ${secretHits.join(", ")}. Save it in your InfiniBot vault and use its name.`,
      });
    }
  }
  for (const e of graph.edges) {
    if (!ids.has(e.source) || !ids.has(e.target))
      issues.push({ severity: "error", message: "A link points to a missing step." });
    const tgt = graph.nodes.find((n) => n.id === e.target);
    if (tgt && isTriggerType(tgt.type))
      issues.push({
        nodeId: tgt.id,
        severity: "error",
        message: "Nothing can link INTO a start step.",
      });
  }
  const triggers = graph.nodes.filter((n) => isTriggerType(n.type));
  if (triggers.length === 0)
    issues.push({
      severity: "error",
      message: "Add a start step (Run button, schedule, webhook…).",
    });
  if (topoOrder(graph) === null)
    issues.push({ severity: "error", message: "The links go in a circle. Remove one link." });
  for (const n of graph.nodes) {
    if (isTriggerType(n.type)) continue;
    if (!graph.edges.some((e) => e.target === n.id))
      issues.push({
        nodeId: n.id,
        severity: "warning",
        message: `${FLOW_NODE_SPEC_BY_TYPE[n.type]?.label ?? n.type} is not linked to anything.`,
      });
  }
  return issues;
}

/** Kahn topological order of node ids, or null when there is a cycle. */
export function topoOrder(graph: Pick<FlowGraph, "nodes" | "edges">): string[] | null {
  const indeg = new Map<string, number>(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges)
    if (indeg.has(e.target)) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  const queue = graph.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of graph.edges) {
      if (e.source !== id || !indeg.has(e.target)) continue;
      const d = (indeg.get(e.target) ?? 0) - 1;
      indeg.set(e.target, d);
      if (d === 0) queue.push(e.target);
    }
  }
  return order.length === graph.nodes.length ? order : null;
}

export function incoming(graph: FlowGraph, nodeId: string): FlowEdge[] {
  return graph.edges.filter((e) => e.target === nodeId);
}

export function newId(prefix: string): string {
  const rnd = Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  return `${prefix}_${rnd}`;
}

export function addNode(graph: FlowGraph, node: FlowNode): FlowGraph {
  return { ...graph, nodes: [...graph.nodes, node] };
}

export function connectNodes(
  graph: FlowGraph,
  source: string,
  target: string,
  sourcePort = "out",
): FlowGraph {
  if (source === target) return graph;
  if (
    graph.edges.some(
      (e) => e.source === source && e.target === target && (e.sourcePort ?? "out") === sourcePort,
    )
  )
    return graph;
  const next: FlowGraph = {
    ...graph,
    edges: [...graph.edges, { id: newId("e"), source, target, sourcePort }],
  };
  return topoOrder(next) ? next : graph;
}

export function removeNodeFrom(graph: FlowGraph, nodeId: string): FlowGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => n.id !== nodeId),
    edges: graph.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
  };
}

export function removeEdgeFrom(graph: FlowGraph, edgeId: string): FlowGraph {
  return { ...graph, edges: graph.edges.filter((e) => e.id !== edgeId) };
}

/** Normalise an untrusted graph (from KV / import) to the known shape. */
export function sanitizeGraph(raw: unknown): FlowGraph {
  const g = (raw && typeof raw === "object" ? raw : {}) as Partial<FlowGraph>;
  const nodes = (Array.isArray(g.nodes) ? g.nodes : []).slice(0, FLOW_LIMITS.maxNodes).map((n) => ({
    id: String((n as FlowNode).id ?? "").slice(0, 64),
    type: String((n as FlowNode).type ?? "") as FlowNode["type"],
    label:
      typeof (n as FlowNode).label === "string" ? (n as FlowNode).label!.slice(0, 80) : undefined,
    x: Number.isFinite((n as FlowNode).x) ? Math.round((n as FlowNode).x) : 0,
    y: Number.isFinite((n as FlowNode).y) ? Math.round((n as FlowNode).y) : 0,
    config:
      (n as FlowNode).config && typeof (n as FlowNode).config === "object"
        ? (n as FlowNode).config
        : {},
    disabled: (n as FlowNode).disabled === true ? true : undefined,
  }));
  const edges = (Array.isArray(g.edges) ? g.edges : []).slice(0, FLOW_LIMITS.maxEdges).map((e) => ({
    id: String((e as FlowEdge).id ?? newId("e")).slice(0, 64),
    source: String((e as FlowEdge).source ?? ""),
    target: String((e as FlowEdge).target ?? ""),
    sourcePort:
      typeof (e as FlowEdge).sourcePort === "string" ? (e as FlowEdge).sourcePort : undefined,
  }));
  return { schema: FLOW_SCHEMA_VERSION, nodes, edges };
}
