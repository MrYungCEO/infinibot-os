/**
 * Knowledge-graph management RPCs (`kg.*`) — one surface for the graph page,
 * the `knowledge_graph` agent tool and ui_do actions.
 *
 * Reads are answered from the same aggregated snapshot `graph.global.snapshot`
 * builds. Writes never touch a store directly: each one is delegated to the
 * object's own RPC (notes.*, kanban.*, person.*, decision.*, issues.*,
 * opportunity.*, clients.*, objrel.*), so validation, broadcasts, Notion
 * mirroring and scopes are exactly what the object's own page gets.
 *
 *   kg.search        (read)  rank nodes for a query
 *   kg.node.get      (read)  a node + its N-hop neighbourhood
 *   kg.path          (read)  shortest path between two nodes
 *   kg.node.create   (write) create a note / project / task / person / … node
 *   kg.node.update   (write) rename, retag, rewrite notes, change type
 *   kg.node.delete   (write) delete through the object's own delete RPC
 *   kg.link          (write) link two nodes (typed edge or labelled relates_to)
 *   kg.link.update   (write) relabel a stored link
 *   kg.unlink        (write) remove stored links between two nodes
 *   kg.merge         (write) fold duplicates into one node (relink + delete)
 *   kg.ui            (write) animate the open graph view: highlight / path / focus / filter / clear
 */

import { KG_PAGE_ROUTE, KG_VIEW } from "../../knowledge-graph/kg-view.js";
import {
  buildAdjacency,
  describeNode,
  neighbourhood,
  pathEdges,
  resolveNodeRef,
  searchNodes,
  shortestPath,
} from "../../knowledge-graph/graph-query.js";
import type { GraphEdge, GraphNode, GraphSnapshot } from "./graph-global.js";
import type {
  GatewayRequestHandler,
  GatewayRequestHandlerOptions,
  GatewayRequestHandlers,
} from "./types.js";

export const KG_READ_METHODS = ["kg.search", "kg.node.get", "kg.path"] as const;
export const KG_WRITE_METHODS = [
  "kg.node.create",
  "kg.node.update",
  "kg.node.delete",
  "kg.link",
  "kg.link.update",
  "kg.unlink",
  "kg.merge",
  "kg.ui",
] as const;

export type KgUiOp =
  | "highlight"
  | "path"
  | "focus"
  | "filter"
  | "clear"
  | "select"
  // Passed straight to the graph view (it resolves names itself).
  | "zoom_to"
  | "search"
  | "group"
  | "toggle_hulls"
  | "expand"
  | "collapse"
  | "layout_reset"
  | "fit"
  | "screenshot";

export const KG_UI_OPS: KgUiOp[] = [
  "highlight",
  "path",
  "focus",
  "filter",
  "clear",
  "select",
  "zoom_to",
  "search",
  "group",
  "toggle_hulls",
  "expand",
  "collapse",
  "layout_reset",
  "fit",
  "screenshot",
];
const PASSTHROUGH_UI_OPS = new Set<KgUiOp>([
  "zoom_to",
  "search",
  "group",
  "toggle_hulls",
  "expand",
  "collapse",
  "layout_reset",
  "fit",
  "screenshot",
]);

export interface KgDeps {
  snapshot(refresh?: boolean): Promise<GraphSnapshot>;
  /** Run another gateway method in-process (same handler the UI calls). */
  call(
    method: string,
    params: Record<string, unknown>,
    opts: GatewayRequestHandlerOptions,
  ): Promise<unknown>;
  /** Drive the open graph view (navigates there first when needed). */
  ui(
    op: KgUiOp,
    args: Record<string, unknown>,
    sessionKey?: string,
  ): Promise<Record<string, unknown>>;
  /** Called after every write so the next read is fresh. */
  invalidate(): void;
}

// ── Per-kind writers ────────────────────────────────────────────────

export const CREATABLE_KINDS = [
  "note",
  "project",
  "task",
  "person",
  "decision",
  "issue",
  "opportunity",
  "client",
] as const;
export type CreatableKind = (typeof CREATABLE_KINDS)[number];

export interface NodeFields {
  label?: string;
  tags?: string[];
  notes?: string;
  projectId?: string;
}

type Call = { method: string; params: Record<string, unknown> };

interface Writer {
  create(f: NodeFields): Call;
  update(id: string, f: NodeFields): Call | null;
  del(id: string): Call;
  /** Fields the update can carry (others are reported as skipped). */
  fields: ReadonlyArray<keyof NodeFields>;
}

const WRITERS: Record<CreatableKind, Writer> = {
  note: {
    fields: ["label", "tags", "notes"],
    create: (f) => ({
      method: "notes.create",
      params: {
        name: f.label,
        body: f.notes ?? "",
        tags: f.tags ?? [],
        ...(f.projectId ? { projectId: f.projectId } : {}),
      },
    }),
    update: (id, f) => ({
      method: "notes.update",
      params: {
        id,
        ...(f.label != null ? { name: f.label } : {}),
        ...(f.notes != null ? { body: f.notes } : {}),
        ...(f.tags ? { tags: f.tags } : {}),
      },
    }),
    del: (id) => ({ method: "notes.delete", params: { id } }),
  },
  project: {
    fields: ["label", "notes"],
    create: (f) => ({
      method: "kanban.projects.create",
      params: { name: f.label, description: f.notes ?? "" },
    }),
    update: (id, f) => ({
      method: "kanban.projects.update",
      params: {
        id,
        ...(f.label != null ? { name: f.label } : {}),
        ...(f.notes != null ? { description: f.notes } : {}),
      },
    }),
    del: (id) => ({ method: "kanban.projects.delete", params: { id } }),
  },
  task: {
    fields: ["label", "tags", "notes"],
    create: (f) => ({
      method: "kanban.tasks.create",
      params: {
        title: f.label,
        description: f.notes ?? "",
        ...(f.projectId ? { projectId: f.projectId } : {}),
        ...(f.tags?.length ? { tags: f.tags } : {}),
      },
    }),
    update: (id, f) => ({
      method: "kanban.tasks.update",
      params: {
        id,
        ...(f.label != null ? { title: f.label } : {}),
        ...(f.notes != null ? { description: f.notes } : {}),
        ...(f.tags ? { tags: f.tags } : {}),
      },
    }),
    del: (id) => ({ method: "kanban.tasks.delete", params: { id } }),
  },
  person: {
    fields: ["label", "notes"],
    create: (f) => ({
      method: "person.create",
      params: { name: f.label, ...(f.notes ? { contactInfo: f.notes } : {}) },
    }),
    update: (id, f) => ({
      method: "person.update",
      params: {
        id,
        ...(f.label != null ? { name: f.label } : {}),
        ...(f.notes != null ? { contactInfo: f.notes } : {}),
      },
    }),
    del: (id) => ({ method: "person.delete", params: { id } }),
  },
  decision: {
    fields: ["label", "notes"],
    create: (f) => ({
      method: "decision.create",
      params: { title: f.label, ...(f.notes ? { rationale: f.notes } : {}) },
    }),
    update: (id, f) => ({
      method: "decision.update",
      params: {
        id,
        ...(f.label != null ? { title: f.label } : {}),
        ...(f.notes != null ? { rationale: f.notes } : {}),
      },
    }),
    del: (id) => ({ method: "decision.delete", params: { id } }),
  },
  issue: {
    fields: ["label", "notes"],
    create: (f) => ({
      method: "issues.create",
      params: { title: f.label, description: f.notes ?? "" },
    }),
    update: (id, f) => ({
      method: "issues.update",
      params: {
        id,
        ...(f.label != null ? { title: f.label } : {}),
        ...(f.notes != null ? { description: f.notes } : {}),
      },
    }),
    del: (id) => ({ method: "issues.delete", params: { id } }),
  },
  opportunity: {
    fields: ["label", "notes"],
    create: (f) => ({
      method: "opportunity.create",
      params: { name: f.label, ...(f.notes ? { notes: f.notes } : {}) },
    }),
    update: (id, f) => ({
      method: "opportunity.update",
      params: {
        id,
        ...(f.label != null ? { name: f.label } : {}),
        ...(f.notes != null ? { notes: f.notes } : {}),
      },
    }),
    del: (id) => ({ method: "opportunity.delete", params: { id } }),
  },
  client: {
    fields: ["label", "notes"],
    create: (f) => ({
      method: "clients.create",
      params: { name: f.label, data: { name: f.label }, ...(f.notes ? { notes: f.notes } : {}) },
    }),
    update: (id, f) => ({
      method: "clients.update",
      params: {
        id,
        ...(f.label != null ? { name: f.label } : {}),
        ...(f.notes != null ? { notes: f.notes } : {}),
      },
    }),
    del: (id) => ({ method: "clients.delete", params: { id } }),
  },
};

export function isCreatableKind(k: unknown): k is CreatableKind {
  return typeof k === "string" && (CREATABLE_KINDS as readonly string[]).includes(k);
}

/** Kinds the objrel store links and the snapshot reads back (graph-global RELATION_KIND). */
export const LINKABLE = new Set([
  "project",
  "task",
  "client",
  "opportunity",
  "product",
  "person",
  "decision",
  "issue",
  "note",
  "report",
  "agent",
  "content",
  "idea",
]);

/** Typed edges for a (from>to) kind pair — otherwise a labelled `relates_to`. */
const TYPED: Record<string, string> = {
  "client>opportunity": "client_has_opportunity",
  "opportunity>project": "opportunity_becomes_project",
  "project>task": "project_has_task",
  "project>product": "project_delivers_product",
  "product>opportunity": "product_offered_in_opportunity",
  "decision>task": "decision_guides_task",
  "task>person": "task_assigned_to_person",
  "issue>task": "issue_relates_task",
  "report>client": "report_documents_client",
  "report>opportunity": "report_documents_opportunity",
  "report>project": "report_documents_project",
};

export function rawIdOf(nodeId: string): string {
  const i = nodeId.indexOf(":");
  return i >= 0 ? nodeId.slice(i + 1) : nodeId;
}

/** Store id for a snapshot node (projects/clients ship it in meta). */
export function storeIdOf(n: { id: string; kind: string; meta?: Record<string, unknown> }): string {
  const m = n.meta ?? {};
  if (n.kind === "project" && typeof m.projectId === "string" && m.projectId) return m.projectId;
  if (n.kind === "client" && typeof m.clientId === "string" && m.clientId) return m.clientId;
  return rawIdOf(n.id);
}

export function isDocumentNode(n: {
  id: string;
  kind: string;
  meta?: Record<string, unknown>;
}): boolean {
  return n.kind === "note" && storeIdOf(n).startsWith("doc:");
}

/** objrel params for a link a→b (oriented to a typed edge when the pair has one). */
export function linkParams(
  a: { id: string; kind: string; meta?: Record<string, unknown> },
  b: { id: string; kind: string; meta?: Record<string, unknown> },
  label?: string,
): Record<string, unknown> | { error: string } {
  if (a.id === b.id) return { error: "A node can't link to itself." };
  for (const n of [a, b])
    if (!LINKABLE.has(n.kind)) return { error: `${n.kind} nodes can't hold links.` };
  let from = a;
  let to = b;
  const clean = (label ?? "").trim().slice(0, 60);
  let edge = clean ? undefined : TYPED[`${a.kind}>${b.kind}`];
  if (!clean && !edge && TYPED[`${b.kind}>${a.kind}`]) {
    edge = TYPED[`${b.kind}>${a.kind}`];
    from = b;
    to = a;
  }
  return {
    fromType: from.kind,
    fromId: storeIdOf(from),
    toType: to.kind,
    toId: storeIdOf(to),
    edge: edge ?? "relates_to",
    createdBy: "knowledge-graph",
    ...(clean ? { meta: { label: clean } } : {}),
  };
}

/** Pull the new record id out of a create RPC's response (shapes differ per store). */
export function extractId(res: unknown): string | undefined {
  if (!res || typeof res !== "object") return undefined;
  const r = res as Record<string, unknown>;
  if (typeof r.id === "string" && r.id) return r.id;
  for (const k of [
    "note",
    "project",
    "task",
    "client",
    "person",
    "decision",
    "issue",
    "opportunity",
    "record",
    "row",
  ]) {
    const v = r[k];
    if (v && typeof v === "object" && typeof (v as Record<string, unknown>).id === "string")
      return (v as Record<string, string>).id;
  }
  return undefined;
}

export function normalizeTags(raw: unknown): string[] | undefined {
  if (raw == null) return undefined;
  const arr = Array.isArray(raw) ? raw : String(raw).split(",");
  const out: string[] = [];
  for (const t of arr) {
    if (typeof t !== "string") continue;
    const v = t.trim().replace(/^#+/, "").replace(/\s+/g, "-").toLowerCase().slice(0, 48);
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

// ── Handler factory ─────────────────────────────────────────────────

type Respond = GatewayRequestHandlerOptions["respond"];

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

class KgError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

function fail(respond: Respond, err: unknown): void {
  if (err instanceof KgError)
    respond(false, err.details, { code: err.code, message: err.message } as never);
  else
    respond(false, undefined, {
      code: "INTERNAL_ERROR",
      message: err instanceof Error ? err.message : String(err),
    });
}

function brief(n: GraphNode, degree?: number) {
  const tags = Array.isArray(n.meta?.tags)
    ? (n.meta!.tags as unknown[]).filter((t) => typeof t === "string")
    : undefined;
  return {
    id: n.id,
    kind: n.kind,
    label: n.label,
    ...(tags?.length ? { tags } : {}),
    ...(degree != null ? { degree } : {}),
  };
}

export function createKgHandlers(deps: KgDeps): GatewayRequestHandlers {
  const load = async (refresh = false) => {
    const snap = await deps.snapshot(refresh);
    const byId = new Map(snap.nodes.map((n) => [n.id, n] as const));
    return { snap, byId, adj: buildAdjacency(snap.edges) };
  };

  const resolve = (nodes: GraphNode[], ref: unknown, label = "node"): GraphNode => {
    const r = str(ref);
    if (!r) throw new KgError("INVALID_REQUEST", `${label} is required (id or name)`);
    const res = resolveNodeRef(nodes, r);
    if (!res.ok)
      throw new KgError(res.candidates.length ? "AMBIGUOUS" : "NOT_FOUND", res.error, {
        candidates: res.candidates,
      });
    return res.node;
  };

  const writerOf = (n: GraphNode): Writer => {
    if (isDocumentNode(n))
      throw new KgError("UNSUPPORTED", "Documents are edited on the Documents page.");
    if (!isCreatableKind(n.kind))
      throw new KgError("UNSUPPORTED", `${n.kind} nodes are managed on their own page.`);
    return WRITERS[n.kind];
  };

  const run =
    (fn: (opts: GatewayRequestHandlerOptions) => Promise<unknown>): GatewayRequestHandler =>
    async (opts) => {
      try {
        opts.respond(true, await fn(opts));
      } catch (err) {
        fail(opts.respond, err);
      }
    };

  const write = (
    fn: (opts: GatewayRequestHandlerOptions) => Promise<unknown>,
  ): GatewayRequestHandler =>
    run(async (opts) => {
      try {
        return await fn(opts);
      } finally {
        deps.invalidate();
      }
    });

  /** objrel rows joining two nodes (either direction). */
  const relationsBetween = async (
    a: GraphNode,
    b: GraphNode,
    opts: GatewayRequestHandlerOptions,
  ) => {
    const rows: Array<Record<string, unknown>> = [];
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      const res = (await deps.call(
        "objrel.list",
        { fromType: x.kind, fromId: storeIdOf(x), toType: y.kind, toId: storeIdOf(y) },
        opts,
      )) as { relations?: unknown[] } | unknown[] | undefined;
      const list = Array.isArray(res) ? res : Array.isArray(res?.relations) ? res!.relations : [];
      for (const r of list) if (r && typeof r === "object") rows.push(r as Record<string, unknown>);
    }
    return rows;
  };

  const handlers: GatewayRequestHandlers = {
    "kg.search": run(async ({ params }) => {
      const q = str(params.query) ?? str(params.q);
      if (!q) throw new KgError("INVALID_REQUEST", "query is required");
      const { snap, adj } = await load(params.refresh === true);
      const kinds = Array.isArray(params.kinds)
        ? params.kinds.filter((k): k is string => typeof k === "string")
        : undefined;
      const hits = searchNodes(snap.nodes, q, {
        kinds,
        limit: typeof params.limit === "number" ? params.limit : 12,
      });
      return {
        query: q,
        total: snap.nodes.length,
        hits: hits.map((h) => ({
          ...brief(h.node, adj.get(h.node.id)?.size ?? 0),
          score: Math.round(h.score),
        })),
      };
    }),

    "kg.node.get": run(async ({ params }) => {
      const { snap, byId, adj } = await load(params.refresh === true);
      const node = resolve(snap.nodes, params.id ?? params.node, "id");
      const hops = Math.max(1, Math.min(3, Number(params.hops) || 1));
      const limit = Math.max(1, Math.min(400, Number(params.limit) || 80));
      const dist = neighbourhood(adj, node.id, hops, limit + 1);
      const ids = new Set(dist.keys());
      const neighbours = [...dist]
        .filter(([id]) => id !== node.id)
        .map(([id, d]) => ({ ...brief(byId.get(id)!, adj.get(id)?.size ?? 0), hops: d }))
        .filter((n) => n.id);
      const edges = snap.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
      return {
        node: { ...node, degree: adj.get(node.id)?.size ?? 0 },
        hops,
        neighbours,
        edges,
        text: describeNode(node, snap.edges, byId as Map<string, GraphNode>),
      };
    }),

    "kg.path": run(async ({ params }) => {
      const { snap, byId } = await load(params.refresh === true);
      const a = resolve(snap.nodes, params.from, "from");
      const b = resolve(snap.nodes, params.to, "to");
      const maxHops = Math.max(1, Math.min(12, Number(params.maxHops) || 8));
      const adj = buildAdjacency(snap.edges, { stored: params.storedOnly === true });
      const ids = shortestPath(adj, a.id, b.id, maxHops);
      if (!ids)
        return {
          found: false,
          from: brief(a),
          to: brief(b),
          maxHops,
          text: `${a.label} and ${b.label} are not connected within ${maxHops} hops.`,
        };
      const edges = pathEdges(ids, snap.edges as GraphEdge[]);
      const nodes = ids.map((id) => brief(byId.get(id)!));
      const text = nodes
        .map((n, i) => (i === 0 ? n.label : `—${edges[i - 1]?.rel ?? "linked"}→ ${n.label}`))
        .join(" ");
      return { found: true, hops: ids.length - 1, ids, nodes, edges, text };
    }),

    "kg.node.create": write(async (opts) => {
      const p = opts.params;
      const kind = str(p.kind) ?? "note";
      if (!isCreatableKind(kind))
        throw new KgError("INVALID_REQUEST", `kind must be one of ${CREATABLE_KINDS.join(", ")}`);
      const label = str(p.label) ?? str(p.title) ?? str(p.name);
      if (!label) throw new KgError("INVALID_REQUEST", "label is required");
      let projectId = str(p.projectId);
      // Optional "link to" target (id or name): a task/note under a project uses its field.
      let linkTarget: GraphNode | undefined;
      if (str(p.linkTo)) {
        const { snap } = await load();
        linkTarget = resolve(snap.nodes, p.linkTo, "linkTo");
        if (linkTarget.kind === "project" && (kind === "task" || kind === "note") && !projectId)
          projectId = storeIdOf(linkTarget);
      }
      const c = WRITERS[kind].create({
        label: label.slice(0, 200),
        tags: normalizeTags(p.tags),
        notes: typeof p.notes === "string" ? p.notes : undefined,
        projectId,
      });
      const res = await deps.call(c.method, c.params, opts);
      const storeId = extractId(res);
      if (!storeId) throw new KgError("INTERNAL_ERROR", `${c.method} returned no id`);
      const id = `${kind}:${storeId}`;
      let link: unknown;
      if (linkTarget && !(projectId && linkTarget.kind === "project")) {
        const lp = linkParams({ id, kind }, linkTarget, str(p.linkLabel));
        if (!("error" in lp)) link = await deps.call("objrel.link", lp, opts);
      }
      return {
        ok: true,
        id,
        kind,
        label,
        storeId,
        via: c.method,
        ...(link ? { link } : {}),
        ...(projectId ? { projectId } : {}),
      };
    }),

    "kg.node.update": write(async (opts) => {
      const p = opts.params;
      const { snap, adj } = await load(true);
      const node = resolve(snap.nodes, p.id, "id");
      const w = writerOf(node);
      const fields: NodeFields = {
        label: str(p.label) ?? str(p.title),
        tags: normalizeTags(p.tags),
        notes: typeof p.notes === "string" ? p.notes : undefined,
      };
      const prevTags = Array.isArray(node.meta?.tags) ? (node.meta!.tags as string[]) : [];
      const previous = { label: node.label, ...(fields.tags ? { tags: prevTags } : {}) };
      const newKind = str(p.kind);
      const skipped = (Object.keys(fields) as Array<keyof NodeFields>).filter(
        (k) => fields[k] !== undefined && !w.fields.includes(k),
      );
      // Change type: re-create under the new kind, carry stored links over, drop the old record.
      if (newKind && newKind !== node.kind) {
        if (!isCreatableKind(newKind))
          throw new KgError("INVALID_REQUEST", `kind must be one of ${CREATABLE_KINDS.join(", ")}`);
        const c = WRITERS[newKind].create({
          label: fields.label ?? node.label,
          tags: fields.tags ?? prevTags,
          notes: fields.notes,
        });
        const storeId = extractId(await deps.call(c.method, c.params, opts));
        if (!storeId) throw new KgError("INTERNAL_ERROR", `${c.method} returned no id`);
        const nextNode = { id: `${newKind}:${storeId}`, kind: newKind };
        let relinked = 0;
        for (const e of snap.edges) {
          if (e.inferred || (e.source !== node.id && e.target !== node.id)) continue;
          const other = snap.nodes.find(
            (n) => n.id === (e.source === node.id ? e.target : e.source),
          );
          if (!other) continue;
          const lp = linkParams(nextNode, other, e.rel);
          if ("error" in lp) continue;
          await deps.call("objrel.link", lp, opts);
          relinked++;
        }
        await deps.call(w.del(storeIdOf(node)).method, w.del(storeIdOf(node)).params, opts);
        return {
          ok: true,
          id: nextNode.id,
          previousId: node.id,
          kind: newKind,
          relinked,
          degreeBefore: adj.get(node.id)?.size ?? 0,
        };
      }
      const c = w.update(storeIdOf(node), fields);
      if (!c || Object.keys(c.params).length <= 1)
        throw new KgError("INVALID_REQUEST", "Nothing to change — pass label, tags or notes.");
      await deps.call(c.method, c.params, opts);
      return {
        ok: true,
        id: node.id,
        via: c.method,
        previous,
        ...(skipped.length ? { skipped } : {}),
      };
    }),

    "kg.node.delete": write(async (opts) => {
      const { snap } = await load(true);
      const node = resolve(snap.nodes, opts.params.id, "id");
      const w = writerOf(node);
      const c = w.del(storeIdOf(node));
      await deps.call(c.method, c.params, opts);
      // Drop stored links that pointed at it so no dangling edges stay behind.
      try {
        await deps.call("objrel.unlink", { fromType: node.kind, fromId: storeIdOf(node) }, opts);
      } catch {
        /* nothing linked from it */
      }
      try {
        await deps.call("objrel.unlink", { toType: node.kind, toId: storeIdOf(node) }, opts);
      } catch {
        /* nothing linked to it */
      }
      return { ok: true, id: node.id, label: node.label, kind: node.kind, via: c.method };
    }),

    "kg.link": write(async (opts) => {
      const { snap } = await load();
      const a = resolve(snap.nodes, opts.params.from, "from");
      const b = resolve(snap.nodes, opts.params.to, "to");
      const lp = linkParams(a, b, str(opts.params.label));
      if ("error" in lp) throw new KgError("UNSUPPORTED", String(lp.error));
      const rel = (await deps.call("objrel.link", lp, opts)) as Record<string, unknown> | undefined;
      return {
        ok: true,
        from: brief(a),
        to: brief(b),
        edge: lp.edge,
        label: str(opts.params.label) ?? null,
        relationId: rel?.id,
      };
    }),

    "kg.link.update": write(async (opts) => {
      const { snap } = await load(true);
      const a = resolve(snap.nodes, opts.params.from, "from");
      const b = resolve(snap.nodes, opts.params.to, "to");
      const label = str(opts.params.label);
      if (!label) throw new KgError("INVALID_REQUEST", "label is required");
      const rows = await relationsBetween(a, b, opts);
      if (!rows.length)
        throw new KgError(
          "NOT_FOUND",
          `No stored link between ${a.label} and ${b.label} (inferred links can't be relabelled — link them first).`,
        );
      const updated: unknown[] = [];
      const previous: Array<string | null> = [];
      for (const r of rows) {
        const meta = (r.meta && typeof r.meta === "object" ? r.meta : {}) as Record<
          string,
          unknown
        >;
        previous.push(typeof meta.label === "string" ? meta.label : null);
        updated.push(
          await deps.call(
            "objrel.update",
            { id: r.id, meta: { ...meta, label: label.slice(0, 60) } },
            opts,
          ),
        );
      }
      return { ok: true, updated: updated.length, label, previous };
    }),

    "kg.unlink": write(async (opts) => {
      const relationId = str(opts.params.relationId);
      if (relationId) {
        await deps.call("objrel.unlink", { id: relationId }, opts);
        return { ok: true, removed: 1 };
      }
      const { snap } = await load(true);
      const a = resolve(snap.nodes, opts.params.from, "from");
      const b = resolve(snap.nodes, opts.params.to, "to");
      const rows = await relationsBetween(a, b, opts);
      if (!rows.length)
        throw new KgError(
          "NOT_FOUND",
          `No stored link between ${a.label} and ${b.label}. Structural links (task in project, note about project) change by moving the item.`,
        );
      for (const r of rows) await deps.call("objrel.unlink", { id: r.id }, opts);
      return {
        ok: true,
        removed: rows.length,
        restore: rows.map((r) => ({
          fromType: r.fromType,
          fromId: r.fromId,
          toType: r.toType,
          toId: r.toId,
          edge: r.edge,
          meta: r.meta,
        })),
      };
    }),

    "kg.merge": write(async (opts) => {
      const p = opts.params;
      const { snap, adj } = await load(true);
      const keep = resolve(snap.nodes, p.keep ?? p.into ?? p.id, "keep");
      const refs = Array.isArray(p.merge) ? p.merge : Array.isArray(p.ids) ? p.ids : [];
      if (!refs.length)
        throw new KgError("INVALID_REQUEST", "merge (the duplicates to fold in) is required");
      const dupes = refs
        .map((r) => resolve(snap.nodes, r, "merge"))
        .filter((n) => n.id !== keep.id);
      for (const d of dupes) {
        if (d.kind !== keep.kind)
          throw new KgError(
            "INVALID_REQUEST",
            `Only nodes of one type merge (${d.label} is ${d.kind}, ${keep.label} is ${keep.kind}).`,
          );
        writerOf(d);
      }
      const kw = writerOf(keep);
      const linked = new Set(adj.get(keep.id) ?? []);
      let relinked = 0;
      const tags = new Set(Array.isArray(keep.meta?.tags) ? (keep.meta!.tags as string[]) : []);
      for (const d of dupes) {
        for (const t of Array.isArray(d.meta?.tags) ? (d.meta!.tags as string[]) : []) tags.add(t);
        for (const e of snap.edges) {
          if (e.inferred || (e.source !== d.id && e.target !== d.id)) continue;
          const otherId = e.source === d.id ? e.target : e.source;
          if (otherId === keep.id || linked.has(otherId) || dupes.some((x) => x.id === otherId))
            continue;
          const other = snap.nodes.find((n) => n.id === otherId);
          if (!other) continue;
          const lp = linkParams(keep, other, e.rel);
          if ("error" in lp) continue;
          await deps.call("objrel.link", lp, opts);
          linked.add(otherId);
          relinked++;
        }
      }
      if (kw.fields.includes("tags") && tags.size) {
        const c = kw.update(storeIdOf(keep), { tags: [...tags] });
        if (c) await deps.call(c.method, c.params, opts);
      }
      const deleted: string[] = [];
      for (const d of dupes) {
        const c = writerOf(d).del(storeIdOf(d));
        await deps.call(c.method, c.params, opts);
        deleted.push(d.id);
      }
      return { ok: true, kept: brief(keep), deleted, relinked };
    }),

    "kg.ui": run(async ({ params }) => {
      const op = str(params.op) as KgUiOp | undefined;
      const ops = KG_UI_OPS;
      if (!op || !ops.includes(op))
        throw new KgError("INVALID_REQUEST", `op must be one of ${ops.join(", ")}`);
      const sessionKey = str(params.sessionKey);
      const args: Record<string, unknown> = {};
      let say = "";
      if (PASSTHROUGH_UI_OPS.has(op)) {
        for (const [k, v] of Object.entries(params))
          if (k !== "op" && k !== "sessionKey") args[k] = v;
        // Names are resolved server-side too when they exist, so hidden layers come along.
        const ref = params.id ?? params.node ?? params.query;
        if (
          (op === "expand" || op === "collapse" || op === "zoom_to") &&
          typeof ref === "string" &&
          ref
        ) {
          const { snap } = await load();
          const n = resolve(snap.nodes, ref, "id");
          args.ids = [n.id];
          args.kinds = [n.kind];
          say = n.label;
        }
      } else if (op === "path") {
        const { snap, byId } = await load();
        const a = resolve(snap.nodes, params.from, "from");
        const b = resolve(snap.nodes, params.to, "to");
        const ids = shortestPath(buildAdjacency(snap.edges), a.id, b.id, 10);
        if (!ids)
          return {
            ok: false,
            code: "NO_PATH",
            error: `${a.label} and ${b.label} are not connected.`,
          };
        args.ids = ids;
        args.kinds = [...new Set(ids.map((id) => byId.get(id)!.kind))];
        const edges = pathEdges(ids, snap.edges as GraphEdge[]);
        say = ids
          .map((id, i) =>
            i === 0
              ? byId.get(id)!.label
              : `—${edges[i - 1]?.rel ?? "linked"}→ ${byId.get(id)!.label}`,
          )
          .join(" ");
      } else if (op === "highlight" || op === "focus" || op === "select") {
        const { snap } = await load();
        const refs = Array.isArray(params.ids)
          ? params.ids
          : [params.id ?? params.node ?? params.query];
        const nodes = refs.map((r) => resolve(snap.nodes, r, "id"));
        args.ids = nodes.map((n) => n.id);
        args.kinds = [...new Set(nodes.map((n) => n.kind))];
        args.hops = Math.max(
          0,
          Math.min(3, Number(params.hops ?? (op === "highlight" ? 1 : 0)) || 0),
        );
        say = nodes.map((n) => n.label).join(", ");
      } else if (op === "filter") {
        if (Array.isArray(params.kinds))
          args.kinds = params.kinds.filter((k): k is string => typeof k === "string");
        if (Array.isArray(params.hide))
          args.hide = params.hide.filter((k): k is string => typeof k === "string");
        if (typeof params.search === "string") args.search = params.search;
        if (!args.kinds && !args.hide && args.search === undefined)
          throw new KgError("INVALID_REQUEST", "filter needs kinds, hide or search");
      }
      const r = await deps.ui(op, args, sessionKey);
      return { ...r, op, ...args, ...(say ? { text: say } : {}) };
    }),
  };
  return handlers;
}

// ── Production wiring ───────────────────────────────────────────────

let snapCache: { at: number; snap: GraphSnapshot } | null = null;
const SNAP_TTL_MS = 15_000;

async function productionSnapshot(refresh = false): Promise<GraphSnapshot> {
  const now = Date.now();
  if (!refresh && snapCache && now - snapCache.at < SNAP_TTL_MS) return snapCache.snap;
  const { buildSnapshot, DEFAULT_KINDS } = await import("./graph-global.js");
  const snap = await buildSnapshot({
    kinds: new Set([...DEFAULT_KINDS, "task", "topic", "idea"]),
    maxRowsPerDatabase: 0,
    maxTasks: 6000,
    // A brand-new (or cold) client has no links yet — it must still be
    // addressable so it can be linked, edited or deleted from the graph.
    allClients: true,
  });
  snapCache = { at: now, snap };
  return snap;
}

async function productionCall(
  method: string,
  params: Record<string, unknown>,
  opts: GatewayRequestHandlerOptions,
): Promise<unknown> {
  const { coreGatewayHandlers } = await import("../server-methods.js");
  const handler = coreGatewayHandlers[method];
  if (!handler) {
    // Plugin-served methods (e.g. clients.* from the business plugin) live in the
    // gateway's live extra-handler set: go through the full dispatcher over the
    // gateway's own loopback client, exactly like an agent tool call.
    const { callGatewayTool } = await import("../../agents/tools/gateway.js");
    try {
      return await callGatewayTool(method, { timeoutMs: 30_000 }, params);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/unknown method/i.test(msg))
        throw new KgError(
          "UNAVAILABLE",
          `${method} isn't available here — turn on the Business & Agency plugin to manage these nodes.`,
        );
      throw err;
    }
  }
  return await new Promise((resolveP, reject) => {
    let settled = false;
    const respond: Respond = (ok, payload, error) => {
      if (settled) return;
      settled = true;
      if (ok) resolveP(payload);
      else
        reject(
          new KgError(String(error?.code ?? "ERROR"), String(error?.message ?? `${method} failed`)),
        );
    };
    Promise.resolve(
      handler({ ...opts, params, respond, req: { ...opts.req, method, params } as never }),
    ).catch((err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

/**
 * Dispatch to the graph view in the user's window. ui-control opens the page
 * (page:memory/graph) itself when the tab has no "knowledge-graph" view yet.
 * Old ops (highlight / path / focus / clear) are aliases the view understands.
 */
export async function dispatchToGraphView(
  op: string,
  args: Record<string, unknown>,
  sessionKey?: string,
): Promise<Record<string, unknown>> {
  const { invokeUIControlAction } = await import("./ui-control.js");
  const r = (await invokeUIControlAction({
    action: "dispatch",
    view: KG_VIEW,
    op: KG_OP_MAP[op] ?? op,
    args,
    sessionKey,
  } as never)) as Record<string, unknown>;
  if (r.ok !== false)
    return {
      ok: true,
      shown: true,
      ...(r.opened ? { opened: true } : {}),
      result: r.payload ?? r.result,
    };
  if (r.code === "NO_UI_CLIENT")
    return { ok: false, shown: false, code: r.code, error: r.error, link: KG_PAGE_ROUTE };
  return {
    ok: false,
    shown: false,
    code: typeof r.code === "string" ? r.code : "UI_DISPATCH",
    error: typeof r.error === "string" ? r.error : "the graph view did not open",
  };
}

/** kg.ui op → view action (the view also accepts the old names). */
const KG_OP_MAP: Record<string, string> = {
  highlight: "highlight_node",
  path: "show_path",
  clear: "clear_highlight",
};

export const kgHandlers: GatewayRequestHandlers = createKgHandlers({
  snapshot: productionSnapshot,
  call: productionCall,
  ui: (op, args, sessionKey) => dispatchToGraphView(op, args, sessionKey),
  invalidate: () => {
    snapCache = null;
    void import("./graph-global.js").then((m) => m.invalidateGraphSnapshotCache()).catch(() => {});
  },
});
