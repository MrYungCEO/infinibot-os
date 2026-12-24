/**
 * Query-string deep links that open an item, not just a page:
 *
 *   /notes?doc=<id>                        → Documents, opens that document
 *   /documents?doc=<id>                    → same
 *   /projects?project=<id>&tab=spec        → Projects, opens the project on its
 *                                            Spec (Content) / Notes / Tasks / Files tab
 *   /projects?task=<id>                    → Projects, opens the task page
 *
 * Path deep links (/notes/:slug, /projects/:slug) keep working; these exist
 * because agents and notifications naturally build `?id=` style links and
 * those used to be ignored. Pure — unit-tested in node.
 */

import type { EntityKind } from "./lib/slugs";

export interface QueryDeepLink {
  kind: EntityKind;
  slug: string;
  /** Sub-tab of the opened item (projects: tasks | content | notes | files | subprojects | subpages). */
  section?: string;
  /** Query params consumed by this link (removed from the URL once applied). */
  consumed: string[];
}

/** Agent/user words for a project board tab → the kanban board tab id. */
export function projectBoardTab(raw: string | null | undefined): string | undefined {
  const t = (raw ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!t) return undefined;
  if (["spec", "specs", "specification", "content", "page", "doc", "docs", "brief", "overview"].includes(t)) return "content";
  if (["tasks", "task", "board", "kanban"].includes(t)) return "tasks";
  if (["notes", "note"].includes(t)) return "notes";
  if (["files", "file", "attachments"].includes(t)) return "files";
  if (["subprojects", "subproject", "children"].includes(t)) return "subprojects";
  if (["subpages", "subpage", "pages"].includes(t)) return "subpages";
  return undefined;
}

export function queryDeepLink(tab: string, search: string): QueryDeepLink | undefined {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return undefined;
  }
  const get = (k: string) => params.get(k)?.trim() || "";
  if (tab === "notes") {
    for (const key of ["doc", "document", "docId", "note"]) {
      const v = get(key);
      if (v) return { kind: "note", slug: v, consumed: [key] };
    }
    return undefined;
  }
  if (tab === "projects") {
    const project = get("project") || get("projectId");
    if (project) {
      const tabKey = params.has("tab") ? "tab" : params.has("section") ? "section" : "";
      const section = projectBoardTab(tabKey ? get(tabKey) : "");
      return {
        kind: "project",
        slug: project,
        ...(section ? { section } : {}),
        consumed: [params.has("project") ? "project" : "projectId", ...(tabKey ? [tabKey] : [])],
      };
    }
    const task = get("task") || get("taskId");
    if (task) return { kind: "task", slug: task, consumed: [params.has("task") ? "task" : "taskId"] };
  }
  return undefined;
}
