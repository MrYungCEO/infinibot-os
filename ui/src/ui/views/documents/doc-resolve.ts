/**
 * Resolve an agent's document reference (id | title | path) against the
 * Documents workspace tree (documents.tree — the same store the notes tool's
 * doc_search / create_doc use). Pure: unit-tested in node.
 */

export interface ResolvableDoc {
  id: string;
  kind: string;
  title: string;
  parentId: string | null;
  updatedAt?: string;
  deletedAt?: string;
  source?: { type: string; id?: string };
}

export interface DocRef {
  id?: string;
  title?: string;
  path?: string;
  /** Free text: tried as id, then path, then title. */
  query?: string;
}

export interface DocCandidate {
  id: string;
  title: string;
  kind: string;
  path: string;
  updatedAt?: string;
}

export type DocResolveResult =
  | { ok: true; doc: DocCandidate; matchedOn: "id" | "note-id" | "path" | "title" | "title-prefix" | "title-contains" }
  | { ok: false; code: "NOT_FOUND" | "AMBIGUOUS" | "INVALID"; error: string; candidates?: DocCandidate[] };

const norm = (s: string) =>
  s.toLowerCase().replace(/[‘’]/g, "'").replace(/\.(md|markdown|txt)$/i, "").replace(/\s+/g, " ").trim();

const splitPath = (p: string) =>
  p.split(/\s*(?:\/|>|›|»|\\)\s*/).map(norm).filter(Boolean);

export function docPath(byId: Map<string, ResolvableDoc>, node: ResolvableDoc): string {
  const parts: string[] = [node.title];
  let cur = node.parentId ? byId.get(node.parentId) : undefined;
  let guard = 0;
  while (cur && guard++ < 64) {
    parts.unshift(cur.title);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return parts.join(" / ");
}

export function resolveDocument(nodes: readonly ResolvableDoc[], ref: DocRef): DocResolveResult {
  const live = nodes.filter((n) => !n.deletedAt);
  const byId = new Map(live.map((n) => [n.id, n]));
  const cand = (n: ResolvableDoc): DocCandidate => ({
    id: n.id,
    title: n.title,
    kind: n.kind,
    path: docPath(byId, n),
    ...(n.updatedAt ? { updatedAt: n.updatedAt } : {}),
  });
  const id = ref.id?.trim();
  const query = ref.query?.trim();
  const title = (ref.title ?? "").trim();
  const path = (ref.path ?? "").trim();
  if (!id && !title && !path && !query) return { ok: false, code: "INVALID", error: "pass id, title or path" };

  for (const key of [id, query].filter(Boolean) as string[]) {
    const hit = byId.get(key);
    if (hit) return { ok: true, doc: cand(hit), matchedOn: "id" };
    // A legacy notes.* id → the document that mirrors it.
    const mirror = live.find((n) => n.source?.type === "note" && n.source.id === key);
    if (mirror) return { ok: true, doc: cand(mirror), matchedOn: "note-id" };
  }
  if (id && !title && !path && !query) {
    return { ok: false, code: "NOT_FOUND", error: `no document with id ${id} (it may be in the trash or in another workspace)` };
  }

  // Path: "Folder / Sub / Title" — match the tail segments against each doc's ancestry.
  const pathQ = path || (query && /[/>›»\\]/.test(query) ? query : "");
  if (pathQ) {
    const want = splitPath(pathQ);
    const hits = live.filter((n) => {
      const have = splitPath(docPath(byId, n));
      if (have.length < want.length) return false;
      const tail = have.slice(have.length - want.length);
      return tail.every((seg, i) => seg === want[i]);
    });
    if (hits.length === 1) return { ok: true, doc: cand(hits[0]!), matchedOn: "path" };
    if (hits.length > 1) return ambiguous(hits.map(cand), pathQ);
    if (path && !title) return { ok: false, code: "NOT_FOUND", error: `no document at path "${path}"`, candidates: nearest(live, want[want.length - 1] ?? "", cand) };
  }

  const tq = norm(title || query || "");
  if (!tq) return { ok: false, code: "NOT_FOUND", error: "nothing to match" };
  // Documents & files first; a folder only when nothing else matches.
  const pool = (kindFilter: (k: string) => boolean) => live.filter((n) => kindFilter(n.kind));
  for (const filter of [(k: string) => k !== "folder", (k: string) => k === "folder"]) {
    const items = pool(filter);
    const exact = items.filter((n) => norm(n.title) === tq);
    if (exact.length === 1) return { ok: true, doc: cand(exact[0]!), matchedOn: "title" };
    if (exact.length > 1) return pickNewestOrAmbiguous(exact.map(cand), tq);
    const prefix = items.filter((n) => norm(n.title).startsWith(tq));
    if (prefix.length === 1) return { ok: true, doc: cand(prefix[0]!), matchedOn: "title-prefix" };
    const contains = items.filter((n) => norm(n.title).includes(tq));
    if (contains.length === 1) return { ok: true, doc: cand(contains[0]!), matchedOn: "title-contains" };
    if (prefix.length > 1) return ambiguous(prefix.map(cand), tq);
    if (contains.length > 1) return ambiguous(contains.map(cand), tq);
  }
  return {
    ok: false,
    code: "NOT_FOUND",
    error: `no document titled "${title || query}"`,
    candidates: nearest(live, tq, cand),
  };
}

function ambiguous(list: DocCandidate[], q: string): DocResolveResult {
  return {
    ok: false,
    code: "AMBIGUOUS",
    error: `${list.length} documents match "${q}". Call open_document again with the id (or the full path) of the one you mean.`,
    candidates: list.slice(0, 10),
  };
}

/**
 * Same exact title twice (common: an agent re-creates "Meeting notes"): still
 * ambiguous — but say which is newest so the agent can choose quickly.
 */
function pickNewestOrAmbiguous(list: DocCandidate[], q: string): DocResolveResult {
  const sorted = [...list].sort((a, b) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? ""));
  return ambiguous(sorted, q);
}

function nearest(live: ResolvableDoc[], q: string, cand: (n: ResolvableDoc) => DocCandidate): DocCandidate[] {
  const words = q.split(" ").filter((w) => w.length > 2);
  if (!words.length) return [];
  return live
    .filter((n) => n.kind !== "folder" && words.some((w) => norm(n.title).includes(w)))
    .slice(0, 6)
    .map(cand);
}
