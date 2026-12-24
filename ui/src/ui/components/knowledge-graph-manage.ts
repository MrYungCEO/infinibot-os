/**
 * Knowledge-graph management planners — node create / edit / delete, link /
 * relabel / unlink, merge — and the undo for each. Every write is a `kg.*`
 * RPC (src/gateway/server-methods/kg.ts), the same methods the
 * `knowledge_graph` agent tool calls, so the page and the agents share one
 * set of rules. Pure: no DOM, no gateway — the host runs the calls.
 */

import type { RpcCall } from "./knowledge-graph-ops";

export const NODE_KINDS = ["note", "project", "task", "person", "decision", "issue", "opportunity", "client"] as const;
export type EditableKind = (typeof NODE_KINDS)[number];

export function isEditableKind(k: string): k is EditableKind {
  return (NODE_KINDS as readonly string[]).includes(k);
}

export interface MNode {
  id: string;
  kind: string;
  label: string;
  meta?: Record<string, unknown>;
}

export interface MEdge {
  source: string;
  target: string;
  rel: string;
  inferred?: boolean;
}

/** Calls the gateway; resolves with the RPC payload. */
export type Caller = (c: RpcCall) => Promise<unknown>;

export interface NodeDraft {
  kind: EditableKind;
  label: string;
  tags: string;
  notes: string;
  /** Optional node to link the new one to (an id). */
  linkTo?: string | null;
  linkLabel?: string;
}

export function parseTags(raw: string | string[] | undefined): string[] {
  const arr = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  const out: string[] = [];
  for (const t of arr) {
    const v = String(t).trim().replace(/^#+/, "").replace(/\s+/g, "-").toLowerCase().slice(0, 48);
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export function tagsOf(n: MNode | undefined): string[] {
  const t = n?.meta?.tags;
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : [];
}

export type Planned =
  | { ok: true; call: RpcCall; label: string; undo: (result: unknown) => RpcCall[] }
  | { ok: false; reason: string };

const idOf = (res: unknown): string | undefined =>
  res && typeof res === "object" && typeof (res as Record<string, unknown>).id === "string"
    ? ((res as Record<string, unknown>).id as string)
    : undefined;

/** Create: kg.node.create; undo deletes what was made. */
export function planCreate(d: NodeDraft): Planned {
  const label = d.label.trim();
  if (!label) return { ok: false, reason: "Give the node a title." };
  if (!isEditableKind(d.kind)) return { ok: false, reason: "Pick a type." };
  const tags = parseTags(d.tags);
  const params: Record<string, unknown> = { kind: d.kind, label: label.slice(0, 200) };
  if (tags.length) params.tags = tags;
  if (d.notes.trim()) params.notes = d.notes;
  if (d.linkTo) {
    params.linkTo = d.linkTo;
    if (d.linkLabel?.trim()) params.linkLabel = d.linkLabel.trim();
  }
  return {
    ok: true,
    call: { method: "kg.node.create", params },
    label: `Created ${label}`,
    undo: (res) => {
      const id = idOf(res);
      return id ? [{ method: "kg.node.delete", params: { id } }] : [];
    },
  };
}

export interface NodePatch {
  label?: string;
  kind?: string;
  tags?: string;
  notes?: string;
}

/** Edit: only changed fields are sent; undo restores the previous title/tags (or type). */
export function planEdit(n: MNode, patch: NodePatch): Planned {
  if (!isEditableKind(n.kind) || (n.kind === "note" && n.id.startsWith("note:doc:")))
    return { ok: false, reason: "This node is edited on its own page." };
  const params: Record<string, unknown> = { id: n.id };
  const undoParams: Record<string, unknown> = { id: n.id };
  const label = patch.label?.trim();
  if (label != null && label && label !== n.label) {
    params.label = label;
    undoParams.label = n.label;
  }
  if (patch.tags != null) {
    const next = parseTags(patch.tags);
    const prev = tagsOf(n);
    if (next.join(",") !== prev.join(",")) {
      params.tags = next;
      undoParams.tags = prev;
    }
  }
  if (patch.notes != null && patch.notes.trim()) params.notes = patch.notes;
  const kindChange = patch.kind && patch.kind !== n.kind ? patch.kind : null;
  if (kindChange) {
    if (!isEditableKind(kindChange)) return { ok: false, reason: "Pick a type." };
    params.kind = kindChange;
  }
  if (Object.keys(params).length <= 1) return { ok: false, reason: "Nothing changed." };
  return {
    ok: true,
    call: { method: "kg.node.update", params },
    label: `Edited ${label || n.label}`,
    undo: (res) => {
      if (kindChange) {
        // Re-typing gave the node a new id: change it back under that id.
        const id = idOf(res);
        return id ? [{ method: "kg.node.update", params: { id, kind: n.kind, ...(undoParams.label ? { label: undoParams.label } : {}) } }] : [];
      }
      return Object.keys(undoParams).length > 1 ? [{ method: "kg.node.update", params: undoParams }] : [];
    },
  };
}

/**
 * Delete: kg.node.delete. The undo re-creates the node (same type, title,
 * tags) and re-links its stored connections — the store id changes, so the
 * undo is a sequence the host runs with `runUndoDelete`.
 */
export function planDelete(n: MNode, edges: readonly MEdge[]): Planned & { restore?: DeleteRestore } {
  if (!isEditableKind(n.kind) || (n.kind === "note" && n.id.startsWith("note:doc:")))
    return { ok: false, reason: "This node is deleted on its own page." };
  const links = edges
    .filter((e) => !e.inferred && (e.source === n.id || e.target === n.id))
    .map((e) => ({ other: e.source === n.id ? e.target : e.source, rel: e.rel }));
  const restore: DeleteRestore = { kind: n.kind, label: n.label, tags: tagsOf(n), links };
  return {
    ok: true,
    call: { method: "kg.node.delete", params: { id: n.id } },
    label: `Deleted ${n.label}`,
    undo: () => [],
    restore,
  };
}

export interface DeleteRestore {
  kind: string;
  label: string;
  tags: string[];
  links: Array<{ other: string; rel: string }>;
}

/** Re-create a deleted node and its stored links; returns the new id. */
export async function runUndoDelete(r: DeleteRestore, call: Caller): Promise<string | undefined> {
  const res = await call({
    method: "kg.node.create",
    params: { kind: r.kind, label: r.label, ...(r.tags.length ? { tags: r.tags } : {}) },
  });
  const id = idOf(res);
  if (!id) return undefined;
  for (const l of r.links) {
    try {
      await call({ method: "kg.link", params: { from: id, to: l.other, label: l.rel } });
    } catch {
      /* the other end may be gone or structural (e.g. "contains") */
    }
  }
  return id;
}

/** Link two nodes (optional relation label); undo removes that relation by id. */
export function planLinkPair(from: MNode, to: MNode, label: string, adjacency?: Map<string, Set<string>>): Planned {
  if (from.id === to.id) return { ok: false, reason: "A node can't link to itself." };
  if (adjacency?.get(from.id)?.has(to.id) && !label.trim()) return { ok: false, reason: "These are already linked — give the link a label to add another." };
  const params: Record<string, unknown> = { from: from.id, to: to.id };
  if (label.trim()) params.label = label.trim().slice(0, 60);
  return {
    ok: true,
    call: { method: "kg.link", params },
    label: `Linked ${from.label} → ${to.label}`,
    undo: (res) => {
      const rid = res && typeof res === "object" ? (res as Record<string, unknown>).relationId : undefined;
      return typeof rid === "string" ? [{ method: "kg.unlink", params: { relationId: rid } }] : [{ method: "kg.unlink", params: { from: from.id, to: to.id } }];
    },
  };
}

/** Relabel a stored link; undo writes the previous label back. */
export function planRelabel(a: MNode, b: MNode, label: string, previous: string): Planned {
  const next = label.trim().slice(0, 60);
  if (!next) return { ok: false, reason: "Type a label." };
  if (next === previous) return { ok: false, reason: "Nothing changed." };
  return {
    ok: true,
    call: { method: "kg.link.update", params: { from: a.id, to: b.id, label: next } },
    label: `Relabelled ${a.label} — ${next}`,
    undo: () => (previous ? [{ method: "kg.link.update", params: { from: a.id, to: b.id, label: previous } }] : []),
  };
}

/** Unlink; undo re-creates the removed objrel rows from the restore list the RPC returns. */
export function planUnlink(a: MNode, b: MNode): Planned {
  return {
    ok: true,
    call: { method: "kg.unlink", params: { from: a.id, to: b.id } },
    label: `Unlinked ${a.label} — ${b.label}`,
    undo: (res) => {
      const rows = res && typeof res === "object" ? (res as Record<string, unknown>).restore : undefined;
      if (!Array.isArray(rows)) return [];
      return rows
        .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
        .map((r) => ({
          method: "objrel.link",
          params: { fromType: r.fromType, fromId: r.fromId, toType: r.toType, toId: r.toId, edge: r.edge, ...(r.meta ? { meta: r.meta } : {}), createdBy: "knowledge-graph" },
        }));
    },
  };
}

/** Merge same-type duplicates into the keeper (not undoable — the dialog says so). */
export function planMerge(keep: MNode | undefined, nodes: readonly MNode[]): Planned {
  if (!keep) return { ok: false, reason: "Pick the node to keep." };
  const dupes = nodes.filter((n) => n.id !== keep.id);
  if (!dupes.length) return { ok: false, reason: "Select at least two nodes to merge." };
  const other = dupes.find((n) => n.kind !== keep.kind);
  if (other) return { ok: false, reason: `Only nodes of one type merge (${other.label} is a ${other.kind}).` };
  if (!isEditableKind(keep.kind)) return { ok: false, reason: `${keep.kind} nodes can't be merged here.` };
  return {
    ok: true,
    call: { method: "kg.merge", params: { keep: keep.id, merge: dupes.map((d) => d.id) } },
    label: `Merged ${dupes.length} into ${keep.label}`,
    undo: () => [],
  };
}

/** The keeper a merge suggests: most connected, then longest-lived label. */
export function suggestKeeper(nodes: readonly MNode[], adjacency: Map<string, Set<string>>): MNode | undefined {
  return [...nodes].sort(
    (a, b) => (adjacency.get(b.id)?.size ?? 0) - (adjacency.get(a.id)?.size ?? 0) || a.label.length - b.label.length || a.id.localeCompare(b.id),
  )[0];
}

/** Undo history with either replayable calls or a custom async step. */
export interface UndoItem {
  label: string;
  calls: RpcCall[];
  run?: (call: Caller) => Promise<unknown>;
}

export class ManageHistory {
  private items: UndoItem[] = [];
  constructor(private readonly max = 30) {}
  push(item: UndoItem): void {
    if (!item.calls.length && !item.run) return;
    this.items.push(item);
    if (this.items.length > this.max) this.items.shift();
  }
  peek(): UndoItem | undefined {
    return this.items[this.items.length - 1];
  }
  get size(): number {
    return this.items.length;
  }
  /** Undo the newest entry: runs its calls in order (or its custom step). */
  async undo(call: Caller): Promise<{ label: string; failed: number } | null> {
    const it = this.items.pop();
    if (!it) return null;
    let failed = 0;
    if (it.run) {
      try {
        await it.run(call);
      } catch {
        failed++;
      }
    }
    for (const c of it.calls) {
      try {
        await call(c);
      } catch {
        failed++;
      }
    }
    return { label: it.label, failed };
  }
}
