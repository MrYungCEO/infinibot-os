/**
 * Project ⇄ workspace: a project is a first-class workspace for building.
 *
 * A workspace is a `directories.*` entry bound to a kanban `projectId` (the
 * existing workspace system — controllers/workspace.ts, terminals, worktrees,
 * coder spawns all key off it). This module only finds / creates that binding
 * and opens it; it never builds a parallel store.
 *
 *   findProjectWorkspace   → the directory entry whose projectId is this project
 *   ensureProjectWorkspace → … or create one: the project's local repo path when
 *                            it has one, else <files root>/projects/<slug>; then
 *                            links the project back (projectDirectory)
 *   openProjectWorkspace   → select it in the Workspace view and switch tabs
 *   spawnProjectCoder      → claude_coder scoped to the workspace + projectId
 */
import type { AppViewState } from "../app-view-state";
import type { GatewayBrowserClient } from "../gateway";

export interface ProjectRef {
  id: string;
  name: string;
  notionId?: string;
  githubLocalPath?: string;
  description?: string;
}

export interface DirectoryEntry {
  id: string;
  path: string;
  name: string;
  projectId?: string;
  icon?: string;
}

function asEntries(res: unknown): DirectoryEntry[] {
  const list = Array.isArray(res) ? res : ((res as { entries?: unknown[] })?.entries ?? []);
  return (list as DirectoryEntry[]).filter((e) => e && typeof e.id === "string" && typeof e.path === "string");
}

export function projectSlug(name: string, id: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || `project-${id.slice(0, 8)}`;
}

export async function listWorkspaces(client: GatewayBrowserClient): Promise<DirectoryEntry[]> {
  return asEntries(await client.request<unknown>("directories.list", { active: true }));
}

const norm = (v: string) => v.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * The workspace a project builds in: bound by projectId (or its Notion id),
 * else an unbound workspace at the project's repo path, else whatever
 * workspace already sits at the project's default folder (ids can differ
 * between the local store and its Notion mirror — the folder can't).
 */
export function matchProjectWorkspace(entries: DirectoryEntry[], p: ProjectRef, defaultPath?: string | null): DirectoryEntry | null {
  const ids = new Set([p.id, p.notionId].filter(Boolean) as string[]);
  const bound = entries.find((e) => e.projectId && ids.has(e.projectId));
  if (bound) return bound;
  const local = p.githubLocalPath ? norm(p.githubLocalPath) : "";
  const atRepo = local ? entries.find((e) => norm(e.path) === local && !e.projectId) : undefined;
  if (atRepo) return atRepo;
  const def = defaultPath ? norm(defaultPath) : "";
  return (def && entries.find((e) => norm(e.path) === def)) || null;
}

let mainRootCache: string | null = null;

/** Where a project's workspace lives: its local repo, else <files root>/projects/<slug>. */
export async function defaultWorkspacePath(client: GatewayBrowserClient, p: ProjectRef): Promise<{ path: string; rel: string | null }> {
  const repo = p.githubLocalPath?.trim();
  if (repo) return { path: repo, rel: null };
  if (!mainRootCache) {
    const roots = (await client.request<{ mainRoot?: { path?: string } }>("files.roots.list", {})) ?? {};
    mainRootCache = roots.mainRoot?.path ? norm(roots.mainRoot.path) : null;
  }
  if (!mainRootCache) throw new Error("No files root to create the workspace in");
  const rel = `projects/${projectSlug(p.name, p.id)}`;
  return { path: `${mainRootCache}/${rel}`, rel };
}

export async function findProjectWorkspace(client: GatewayBrowserClient, p: ProjectRef): Promise<DirectoryEntry | null> {
  const entries = await listWorkspaces(client);
  const direct = matchProjectWorkspace(entries, p);
  if (direct) return direct;
  const def = await defaultWorkspacePath(client, p).catch(() => null);
  return def ? matchProjectWorkspace(entries, p, def.path) : null;
}

export async function ensureProjectWorkspace(client: GatewayBrowserClient, p: ProjectRef): Promise<DirectoryEntry> {
  const entries = await listWorkspaces(client);
  const def = await defaultWorkspacePath(client, p);
  const existing = matchProjectWorkspace(entries, p, def.path);
  if (existing) {
    if (!existing.projectId) {
      await client.request("directories.update", { id: existing.id, projectId: p.id }).catch(() => {});
      existing.projectId = p.id;
    }
    return existing;
  }
  if (def.rel) await client.request("files.mkdir", { path: def.rel, recursive: true });
  let created: DirectoryEntry;
  try {
    created = (await client.request<DirectoryEntry>("directories.create", {
      path: def.path,
      name: p.name,
      projectId: p.id,
      description: p.description?.slice(0, 200) || undefined,
      active: true,
    })) as DirectoryEntry;
  } catch (err) {
    // Already registered (e.g. inactive or created in another tab): reuse it.
    if (!/unique|exists/i.test(String((err as Error)?.message ?? err))) throw err;
    const all = asEntries(await client.request<unknown>("directories.list", {}));
    const found = all.find((e) => norm(e.path) === norm(def.path));
    if (!found) throw err;
    if (!found.projectId) await client.request("directories.update", { id: found.id, projectId: p.id, active: true }).catch(() => {});
    return { ...found, projectId: found.projectId ?? p.id };
  }
  // Link back: the project row gets its "Project directory" file link.
  await client.request("kanban.projects.update", { id: p.id, projectDirectory: def.path }).catch(() => {});
  return { ...created, path: created?.path ?? def.path, projectId: p.id, name: created?.name ?? p.name };
}

const LS_LAST = "infinibot.workspace.lastSelected";

/** Open (creating if needed) a project's workspace in the Workspace view. */
export async function openProjectWorkspace(state: AppViewState, client: GatewayBrowserClient, p: ProjectRef): Promise<DirectoryEntry> {
  const entry = await ensureProjectWorkspace(client, p);
  try {
    localStorage.setItem(LS_LAST, entry.id);
  } catch {
    /* private mode */
  }
  // Switch first so the click feels instant; the Workspace view shows its own
  // loading state while files / terminal / runtime come up.
  (state as unknown as { setTab?: (t: string) => void }).setTab?.("workspace");
  state.requestUpdate?.();
  const wsc = await import("../controllers/workspace");
  await wsc.loadWorkspaces(state, client);
  if (wsc.getWorkspaceState(state).selectedId !== entry.id) {
    await wsc.selectWorkspace(state, client, entry.id, { explicit: true });
  }
  state.requestUpdate?.();
  return entry;
}

export interface SpawnResult {
  runId?: string;
  projectId?: string;
  text: string;
}

/** Spawn a detached claude_coder run scoped to a workspace; always carries the projectId. */
export async function spawnProjectCoder(
  client: GatewayBrowserClient,
  opts: { task: string; workdir: string; projectId?: string; projectHint?: string },
): Promise<SpawnResult> {
  const res = await client.request<{
    result?: { content?: Array<{ type?: string; text?: string }>; details?: { runId?: string; projectId?: string } };
    runId?: string;
  }>("agent.tools.invoke", {
    tool: "claude_coder",
    args: {
      task: opts.task,
      workdir: opts.workdir,
      ...(opts.projectHint ? { projectHint: opts.projectHint } : {}),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      mode: "detach",
    },
    source: "workspace-ui",
  });
  const text =
    res?.result?.content
      ?.filter((c) => c?.type === "text" && typeof c.text === "string")
      ?.map((c) => c.text!)
      ?.join("\n")
      ?.trim() ?? "";
  let parsed: { runId?: string; projectId?: string } = {};
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    /* plain-text result */
  }
  return {
    // The coder run id (coder-…) from the tool result; the invoke id is only a fallback.
    runId: parsed.runId ?? res?.result?.details?.runId ?? res?.runId,
    projectId: parsed.projectId ?? res?.result?.details?.projectId ?? opts.projectId,
    text: text || "(spawned — see Activity for streaming output)",
  };
}
