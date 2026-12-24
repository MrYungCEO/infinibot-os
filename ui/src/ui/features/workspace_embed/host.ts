/**
 * WorkspaceHost: what an embedding app (KinglyVault) gives <ib-workspace>.
 *
 * The embed renders InfiniBot's own Workspace Studio (views/workspace.ts +
 * controllers/workspace.ts) unchanged. Those talk to "the gateway" through
 * `client.request(method, params)`; createHostClient() answers exactly the
 * methods the studio uses from this host interface, so KinglyVault can back
 * them with its relay (ws.* actions on the member's own InfiniBot). Anything
 * the host does not offer fails with a plain message.
 */
import type { FileTreeNode } from "../../controllers/files.js";

export interface WorkspaceHostProject {
  /** Absolute folder on the member's InfiniBot. Used as the studio's directory id too. */
  path: string;
  name: string;
}

export interface WorkspaceHostMessage {
  role: "user" | "assistant" | "system";
  text: string;
  ts: number;
}

export interface WorkspaceHostCheckpoint {
  id: string;
  label: string;
  createdAt: number;
  /** Short summary, e.g. "3 files changed". */
  stats?: string;
}

export interface WorkspaceHost {
  /** Shown in empty states, e.g. "KinglyVault". */
  readonly name: string;
  listProjects(): Promise<WorkspaceHostProject[]>;
  tree(path: string): Promise<FileTreeNode>;
  read(path: string): Promise<{ content: string; redacted?: boolean }>;
  write(path: string, content: string): Promise<void>;
  /** A URL the preview iframe can load (expiring, authenticated by the host), or null. */
  previewStart(projectPath: string): Promise<string | null>;
  previewStop?(projectPath: string): Promise<void>;
  checkpoints(projectPath: string): Promise<WorkspaceHostCheckpoint[]>;
  createCheckpoint(projectPath: string, label: string): Promise<void>;
  /** Unified diff of everything changed since the checkpoint. */
  checkpointDiff(projectPath: string, id: string): Promise<string>;
  revertCheckpoint(projectPath: string, id: string): Promise<void>;
  /** Starts an AI build turn. Progress arrives through `onChange` + agentHistory(). */
  agentSend(projectPath: string, message: string): Promise<void>;
  agentHistory(projectPath: string): Promise<WorkspaceHostMessage[]>;
  /** Called by the host whenever files / chat / preview changed (studio refreshes). */
  subscribe(fn: (evt: { type: "chat" | "files" | "preview"; projectPath?: string }) => void): () => void;
  /** "Add workspace" in the studio opens the host's own new-project flow. */
  addProject?(): void;
}

type Params = Record<string, unknown>;

/** The tiny slice of GatewayBrowserClient the studio uses, answered by a host. */
export function createHostClient(host: WorkspaceHost) {
  const previews = new Map<string, string>();
  const listeners = new Set<(evt: { type?: string; data?: unknown }) => void>();
  host.subscribe((evt) => {
    if (evt.type === "chat") for (const l of listeners) l({ type: "chat", data: { sessionKey: evt.projectPath ? `agent:coder:workspace-${evt.projectPath}` : undefined } });
  });
  const projectOf = (p: Params) => String(p.directoryId ?? p.path ?? "");
  const server = (dir: string) => {
    const url = previews.get(dir) ?? null;
    return { directoryId: dir, status: url ? "ready" : "stopped", port: null, previewPath: url, command: null, error: null, startedAt: null, readyAt: url ? Date.now() : null };
  };
  const startPreview = async (dir: string) => {
    const url = await host.previewStart(dir);
    if (url) previews.set(dir, url);
    else previews.delete(dir);
    return server(dir);
  };
  const sessionProject = (key: unknown) => String(key ?? "").replace(/^agent:coder:workspace-/, "");

  const handlers: Record<string, (p: Params) => Promise<unknown>> = {
    "directories.list": async () => (await host.listProjects()).map((p) => ({ id: p.path, path: p.path, name: p.name })),
    "files.roots.list": async () => ({ roots: (await host.listProjects()).map((p) => ({ path: p.path, name: p.name })) }),
    "files.roots.add": async () => ({ ok: true }),
    "files.tree": async (p) => host.tree(String(p.path)),
    "files.read": async (p) => host.read(String(p.path)),
    "files.write": async (p) => {
      await host.write(String(p.path), String(p.content ?? ""));
      return { ok: true };
    },
    "workspace.dev.detect": async (p) => ({
      root: projectOf(p),
      appPath: projectOf(p),
      relativeAppPath: ".",
      kind: "static site",
      packageManager: "none",
      installCmd: null,
      devCmd: null,
      expectedPort: 0,
      envHints: [],
      confidence: 1,
      missingDependencies: false,
      nodeVersion: null,
      monorepo: false,
      gitBranch: null,
      candidates: [],
    }),
    "workspace.dev.status": async (p) => server(projectOf(p)),
    "workspace.dev.logs": async () => ({ text: "", cursor: 0 }),
    "workspace.dev.start": async (p) => ({ record: await startPreview(projectOf(p)) }),
    "workspace.dev.restart": async (p) => ({ record: await startPreview(projectOf(p)) }),
    "workspace.dev.stop": async (p) => {
      const dir = projectOf(p);
      previews.delete(dir);
      await host.previewStop?.(dir);
      return server(dir);
    },
    "workspace.version.list": async (p) => ({
      versions: (await host.checkpoints(projectOf(p))).map((c) => ({ id: c.id, commit: c.id.replace(/^snap-/, ""), description: c.label, createdAt: c.createdAt, stats: c.stats ?? "" })),
    }),
    "workspace.version.create": async (p) => {
      await host.createCheckpoint(projectOf(p), String(p.description ?? "Checkpoint"));
      return { ok: true };
    },
    "workspace.version.diff": async (p) => ({ diff: await host.checkpointDiff(projectOf(p), String(p.versionId)) }),
    "workspace.version.revert": async (p) => {
      await host.revertCheckpoint(projectOf(p), String(p.versionId));
      return { ok: true };
    },
    // The studio makes a checkpoint itself before every agent turn; the host's AI build does too, so this one is skipped.
    "chat.send": async (p) => {
      void host.agentSend(sessionProject(p.sessionKey), String(p.message ?? ""));
      return { ok: true };
    },
    "chat.history": async (p) => ({
      messages: (await host.agentHistory(sessionProject(p.sessionKey))).map((m) => ({ role: m.role, content: m.text, timestamp: m.ts })),
    }),
    "sessions.list": async () => ({ sessions: [], defaults: {} }),
    "sessions.patch": async () => ({ ok: true }),
  };

  return {
    connected: true,
    async request<T = unknown>(method: string, params: Params = {}): Promise<T> {
      const h = handlers[method];
      if (!h) throw new Error(`${host.name} does not offer this here yet.`);
      // The studio checkpoints before each agent turn; the host's build already does.
      if (method === "workspace.version.create" && /^Before agent turn:/.test(String(params.description ?? ""))) return { ok: true } as T;
      return (await h(params)) as T;
    },
    subscribe(fn: (evt: { type?: string; data?: unknown }) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** For the element: drop a cached preview URL (e.g. it expired). */
    forgetPreview(dir: string) {
      previews.delete(dir);
    },
  };
}

export type HostClient = ReturnType<typeof createHostClient>;
