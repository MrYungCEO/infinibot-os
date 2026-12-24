import { describe, expect, it } from "vitest";

import { docPath, resolveDocument, type ResolvableDoc } from "./doc-resolve";

const nodes: ResolvableDoc[] = [
  { id: "f1", kind: "folder", title: "Clients", parentId: null },
  { id: "f2", kind: "folder", title: "Acme", parentId: "f1" },
  { id: "d1", kind: "doc", title: "Q4 Plan", parentId: "f2", updatedAt: "2026-11-20T00:00:00Z" },
  { id: "d2", kind: "doc", title: "Q4 Plan", parentId: null, updatedAt: "2026-11-27T00:00:00Z" },
  { id: "d3", kind: "doc", title: "Romeo onboarding checklist", parentId: null, source: { type: "note", id: "note-77" } },
  { id: "d4", kind: "file", title: "contract.pdf", parentId: "f2" },
  { id: "d5", kind: "doc", title: "Old draft", parentId: null, deletedAt: "2026-11-01T00:00:00Z" },
  { id: "f3", kind: "folder", title: "Specs", parentId: null },
];

describe("resolveDocument", () => {
  it("opens by id, and by a legacy note id via its mirror doc", () => {
    expect(resolveDocument(nodes, { id: "d3" })).toMatchObject({ ok: true, doc: { id: "d3" }, matchedOn: "id" });
    expect(resolveDocument(nodes, { id: "note-77" })).toMatchObject({ ok: true, doc: { id: "d3" }, matchedOn: "note-id" });
  });

  it("opens a just-created doc by exact title (case/space-insensitive)", () => {
    const fresh = [...nodes, { id: "new1", kind: "doc", title: "Romeo Demo Doc 1127", parentId: null }];
    expect(resolveDocument(fresh, { title: "  romeo demo   doc 1127 " })).toMatchObject({ ok: true, doc: { id: "new1", path: "Romeo Demo Doc 1127" } });
  });

  it("prefix / contains match when unique", () => {
    expect(resolveDocument(nodes, { title: "Romeo onboarding" })).toMatchObject({ ok: true, doc: { id: "d3" }, matchedOn: "title-prefix" });
    expect(resolveDocument(nodes, { title: "checklist" })).toMatchObject({ ok: true, doc: { id: "d3" }, matchedOn: "title-contains" });
  });

  it("duplicate titles are AMBIGUOUS with ids + paths (newest first) instead of a guess", () => {
    const r = resolveDocument(nodes, { title: "q4 plan" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe("AMBIGUOUS");
    expect(r.candidates?.map((c) => c.id)).toEqual(["d2", "d1"]);
    expect(r.candidates?.[1]?.path).toBe("Clients / Acme / Q4 Plan");
  });

  it("a path disambiguates", () => {
    expect(resolveDocument(nodes, { path: "Acme / Q4 Plan" })).toMatchObject({ ok: true, doc: { id: "d1" }, matchedOn: "path" });
    expect(resolveDocument(nodes, { query: "clients/acme/contract.pdf" })).toMatchObject({ ok: true, doc: { id: "d4" } });
  });

  it("ignores trashed docs and prefers documents over same-named folders", () => {
    expect(resolveDocument(nodes, { title: "Old draft" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(resolveDocument(nodes, { id: "d5" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(resolveDocument(nodes, { title: "specs" })).toMatchObject({ ok: true, doc: { id: "f3", kind: "folder" } });
  });

  it("misses list near candidates; empty ref is INVALID", () => {
    const r = resolveDocument(nodes, { title: "onboarding guide" });
    expect(r).toMatchObject({ ok: false, code: "NOT_FOUND" });
    if (!r.ok) expect(r.candidates?.map((c) => c.id)).toContain("d3");
    expect(resolveDocument(nodes, {})).toMatchObject({ ok: false, code: "INVALID" });
  });

  it("docPath walks parents", () => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(docPath(byId, nodes[3 - 1]!)).toBe("Clients / Acme / Q4 Plan");
  });
});
