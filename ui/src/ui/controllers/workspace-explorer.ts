/**
 * Workspace explorer glue: turns an explorer pick (a folder on this device or a
 * paired satellite) into a workspace (`directories.create` with peerId) and opens it.
 * Kept out of workspace.ts so the chat/stream fixes there stay untouched.
 */
import type { AppViewState } from "../app-view-state.js";
import type { GatewayBrowserClient } from "../gateway.js";
import type { ExplorerPick } from "../components/workspace-explorer.js";
import { closeNewWorkspaceDialog, loadWorkspaces, selectWorkspace } from "./workspace.js";

type WsLike = {
  workspaces: Array<{ id: string; path: string; peerId?: string }>;
  error: string | null;
};

function wsState(state: AppViewState): WsLike {
  return (state as unknown as { workspaceState: WsLike }).workspaceState;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

/** Open (and register when new) the picked folder as the active workspace. */
export async function openWorkspaceFromExplorer(
  state: AppViewState,
  client: GatewayBrowserClient,
  pick: ExplorerPick,
): Promise<void> {
  const ws = wsState(state) as WsLike & { explorerError?: string };
  ws.explorerError = undefined;
  try {
    const existing = ws.workspaces.find(
      (w) => samePath(w.path, pick.path) && (w.peerId ?? null) === (pick.peerId ?? null),
    );
    let id = existing?.id;
    if (!id) {
      let projectId: string | undefined;
      try {
        const created = await client.request<{ id?: string }>("kanban.projects.create", {
          name: pick.name,
          description: `Workspace at ${pick.path}${pick.peerId ? ` on ${pick.peerLabel}` : ""}`,
          projectDirectory: pick.path,
        });
        projectId = created?.id;
      } catch {
        projectId = undefined; // the workspace is still created
      }
      const res = await client.request<{ id: string }>("directories.create", {
        path: pick.path,
        name: pick.name,
        active: true,
        ...(pick.peerId ? { peerId: pick.peerId, peerLabel: pick.peerLabel } : {}),
        ...(projectId ? { projectId } : {}),
      });
      id = res?.id;
      if (projectId) {
        void client
          .request<unknown>("kanban.projects.list", {})
          .then((list) => {
            if (Array.isArray(list)) {
              state.kanbanProjects = list as typeof state.kanbanProjects;
              state.requestUpdate?.();
            }
          })
          .catch(() => {});
      }
      await loadWorkspaces(state, client);
    }
    closeNewWorkspaceDialog(state);
    if (id) await selectWorkspace(state, client, id, { explicit: true });
  } catch (err) {
    ws.explorerError = (err as Error).message;
    state.requestUpdate?.();
  }
}

export { remoteChatParams } from "./workspace-remote.js";
