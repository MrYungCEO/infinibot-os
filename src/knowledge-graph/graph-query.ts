/**
 * Knowledge-graph queries — pure, dependency-free graph algorithms shared by
 * the gateway (`kg.*` RPCs, the `knowledge_graph` agent tool, the script
 * agent's `knowledge.query`) and the control UI (path / neighbourhood
 * highlight in `<infinibot-knowledge-graph>`). The UI bundle imports this file
 * by relative path, so keep it free of node / DOM imports.
 *
 * Node ids are the graph snapshot ids (`<kind>:<storeId>`, e.g. `note:abc`).
 */

export interface KgNodeLike {
  id: string;
  kind: string;
  label: string;
  meta?: Record<string, unknown>;
}

export interface KgEdgeLike {
  source: string;
  target: string;
  rel: string;
  inferred?: boolean;
}

export type Adjacency = Map<string, Set<string>>;

/** Undirected adjacency (self-loops and dangling ids are kept out by callers). */
export function buildAdjacency(
  edges: readonly KgEdgeLike[],
  opts: { stored?: boolean } = {},
): Adjacency {
  const adj: Adjacency = new Map();
  const add = (a: string, b: string) => {
    let s = adj.get(a);
    if (!s) adj.set(a, (s = new Set()));
    s.add(b);
  };
  for (const e of edges) {
    if (e.source === e.target) continue;
    if (opts.stored && e.inferred) continue;
    add(e.source, e.target);
    add(e.target, e.source);
  }
  return adj;
}

/**
 * Shortest (fewest hops) path between two nodes — BFS, neighbours visited in
 * sorted order so the result is deterministic. Returns the node ids from
 * `from` to `to` inclusive, `[from]` when they are equal, or null when no
 * path exists within `maxHops` edges.
 */
export function shortestPath(
  adj: Adjacency,
  from: string,
  to: string,
  maxHops = 8,
): string[] | null {
  if (from === to) return adj.has(from) ? [from] : null;
  if (!adj.has(from) || !adj.has(to)) return null;
  const prev = new Map<string, string | null>([[from, null]]);
  let frontier = [from];
  for (let depth = 0; depth < maxHops && frontier.length; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      const nb = [...(adj.get(id) ?? [])].sort();
      for (const o of nb) {
        if (prev.has(o)) continue;
        prev.set(o, id);
        if (o === to) {
          const path = [to];
          let cur: string | null | undefined = id;
          while (cur != null) {
            path.push(cur);
            cur = prev.get(cur);
          }
          return path.reverse();
        }
        next.push(o);
      }
    }
    frontier = next;
  }
  return null;
}

/** Every node within `hops` edges of `id` → its hop distance (the node itself is 0). */
export function neighbourhood(
  adj: Adjacency,
  id: string,
  hops = 1,
  cap = 5000,
): Map<string, number> {
  const dist = new Map<string, number>([[id, 0]]);
  let frontier = [id];
  for (let d = 1; d <= hops && frontier.length; d++) {
    const next: string[] = [];
    for (const n of frontier) {
      for (const o of adj.get(n) ?? []) {
        if (dist.has(o)) continue;
        dist.set(o, d);
        next.push(o);
        if (dist.size >= cap) return dist;
      }
    }
    frontier = next;
  }
  return dist;
}

/** The edges that join consecutive nodes of a path (first match per hop, either direction). */
export function pathEdges<E extends KgEdgeLike>(path: readonly string[], edges: readonly E[]): E[] {
  const byPair = new Map<string, E>();
  for (const e of edges) {
    const k1 = `${e.source}\u0000${e.target}`;
    const k2 = `${e.target}\u0000${e.source}`;
    // Prefer stored over inferred edges for the label.
    const prev = byPair.get(k1);
    if (!prev || (prev.inferred && !e.inferred)) {
      byPair.set(k1, e);
      byPair.set(k2, e);
    }
  }
  const out: E[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const e = byPair.get(`${path[i]}\u0000${path[i + 1]}`);
    if (e) out.push(e);
  }
  return out;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export interface SearchHit<N extends KgNodeLike = KgNodeLike> {
  node: N;
  score: number;
}

/**
 * Rank nodes for a free-text query: exact label > prefix > word prefix >
 * substring > all-words, with tags as a weaker match. Ties favour shorter
 * labels and then the id (stable order).
 */
export function searchNodes<N extends KgNodeLike>(
  nodes: readonly N[],
  query: string,
  opts: { kinds?: readonly string[]; limit?: number } = {},
): SearchHit<N>[] {
  const q = norm(query);
  const limit = Math.max(1, Math.min(500, opts.limit ?? 20));
  const kinds = opts.kinds?.length ? new Set(opts.kinds) : null;
  if (!q) return [];
  const words = q.split(" ").filter(Boolean);
  const hits: SearchHit<N>[] = [];
  for (const n of nodes) {
    if (kinds && !kinds.has(n.kind)) continue;
    if (n.id === query) {
      hits.push({ node: n, score: 100 });
      continue;
    }
    const l = norm(n.label);
    let score = 0;
    if (l === q) score = 90;
    else if (l.startsWith(q)) score = 75;
    else if (` ${l}`.includes(` ${q}`)) score = 65;
    else if (l.includes(q)) score = 50;
    else if (words.length > 1 && words.every((w) => l.includes(w))) score = 40;
    if (!score) {
      const tags = Array.isArray(n.meta?.tags)
        ? (n.meta!.tags as unknown[]).filter((t): t is string => typeof t === "string")
        : [];
      if (tags.some((t) => norm(t) === q)) score = 30;
      else if (n.kind === q || `${n.kind}s` === q) score = 0; // kind words alone don't match
    }
    if (score) hits.push({ node: n, score: score - Math.min(9, l.length / 40) });
  }
  hits.sort(
    (a, b) =>
      b.score - a.score ||
      a.node.label.length - b.node.label.length ||
      a.node.id.localeCompare(b.node.id),
  );
  return hits.slice(0, limit);
}

export type ResolveResult<N extends KgNodeLike = KgNodeLike> =
  | { ok: true; node: N }
  | { ok: false; error: string; candidates: Array<{ id: string; kind: string; label: string }> };

/**
 * Turn an id or a name the user said ("Acme", "the launch plan note") into
 * one node. An exact id wins; otherwise the top search hit wins when it is
 * clearly ahead of the runner-up.
 */
export function resolveNodeRef<N extends KgNodeLike>(
  nodes: readonly N[],
  ref: string,
  opts: { kinds?: readonly string[] } = {},
): ResolveResult<N> {
  const r = (ref ?? "").trim();
  if (!r) return { ok: false, error: "Name a node (id or label).", candidates: [] };
  const exact = nodes.find((n) => n.id === r);
  if (exact) return { ok: true, node: exact };
  // `kind:label` shorthand ("project:Website") narrows the kind.
  const m = /^([a-z]+):(.+)$/.exec(r);
  let kinds = opts.kinds;
  let q = r;
  if (m && nodes.some((n) => n.kind === m[1])) {
    kinds = [m[1]];
    q = m[2];
  }
  const hits = searchNodes(nodes, q, { kinds, limit: 6 });
  const cands = hits.map((h) => ({ id: h.node.id, kind: h.node.kind, label: h.node.label }));
  if (!hits.length) return { ok: false, error: `No node matches "${r}".`, candidates: [] };
  const [a, b] = hits;
  if (a.score >= 89 && (!b || b.score < 89)) return { ok: true, node: a.node };
  if (!b || a.score - b.score >= 10) return { ok: true, node: a.node };
  return { ok: false, error: `"${r}" matches several nodes — pass an id.`, candidates: cands };
}

/** Compact, agent-readable description of a node and its links. */
export function describeNode(
  node: KgNodeLike,
  edges: readonly KgEdgeLike[],
  byId: Map<string, KgNodeLike>,
  maxLinks = 12,
): string {
  const lines = [`${node.label} (${node.kind}, id ${node.id})`];
  const tags = Array.isArray(node.meta?.tags)
    ? (node.meta!.tags as unknown[]).filter((t) => typeof t === "string")
    : [];
  if (tags.length) lines.push(`  tags: ${tags.slice(0, 8).join(", ")}`);
  let n = 0;
  for (const e of edges) {
    if (e.source !== node.id && e.target !== node.id) continue;
    const otherId = e.source === node.id ? e.target : e.source;
    const other = byId.get(otherId);
    if (!other) continue;
    const dir = e.source === node.id ? "→" : "←";
    lines.push(
      `  ${dir} ${e.rel}${e.inferred ? " (inferred)" : ""}: ${other.label} (${other.kind})`,
    );
    if (++n >= maxLinks) break;
  }
  return lines.join("\n");
}
