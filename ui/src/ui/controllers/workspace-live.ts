/**
 * Workspace live activity + preview bridge (UI side).
 *
 *  - restores / follows the running agent turn (chat/live-turns.ts is fed every
 *    chat/agent event by app-gateway) and refreshes history as steps land
 *  - Stop (chat.abort)
 *  - auto-refreshes the preview after the agent writes a file (debounced), with
 *    an "updated · file" toast; auto-starts the dev server / opens index.html
 *  - registers the `workspace_preview` view so the agent's preview_* tools
 *    (gateway: workspace-preview-bridge.ts) drive the preview iframe
 */
import { attachViewController, type RegistrationHandle } from "../control-bus.js";
import type { AppViewState } from "../app-view-state.js";
import type { GatewayBrowserClient } from "../gateway.js";
import { getLiveTurn, seedLiveTurn, type TurnSnapshot } from "../chat/live-turns.js";
import {
  createDebouncer,
  fileChangeFromTool,
  previewNeedsReload,
  shortFile,
} from "./workspace-live-logic.js";
import {
  getPreviewUrl,
  getWorkspaceState,
  loadAgentHistory,
  openFile,
  previewIsLocal,
  setPreviewRoute,
  setViewMode,
  startWorkspaceServer,
} from "./workspace.js";

const PREVIEW_CMD = "infinibot:preview-cmd";
const PREVIEW_RESULT = "infinibot:preview-result";

// ── preview iframe handle ───────────────────────────────────────────

let previewFrame: HTMLIFrameElement | null = null;
export function registerPreviewFrame(el: HTMLIFrameElement | null): void {
  previewFrame = el;
}
function liveFrame(): HTMLIFrameElement | null {
  if (previewFrame?.isConnected) return previewFrame;
  const found = findDeep(document, 'iframe[title="App Builder live preview"]');
  previewFrame = found as HTMLIFrameElement | null;
  return previewFrame;
}
function findDeep(root: Document | ShadowRoot | Element, sel: string): Element | null {
  const hit = (root as ParentNode).querySelector?.(sel);
  if (hit) return hit;
  for (const el of Array.from((root as ParentNode).querySelectorAll?.("*") ?? [])) {
    const sr = (el as Element).shadowRoot;
    if (sr) {
      const r = findDeep(sr, sel);
      if (r) return r;
    }
  }
  return null;
}

let cmdSeq = 0;
export function sendPreviewCommand(op: string, args: Record<string, unknown>, timeoutMs = 6000): Promise<Record<string, unknown>> {
  const frame = liveFrame();
  const win = frame?.contentWindow;
  if (!frame || !win) return Promise.reject(new Error("the preview pane is not showing a page yet"));
  const id = `pc_${Date.now().toString(36)}_${++cmdSeq}`;
  let origin = window.location.origin;
  try {
    origin = new URL(frame.src, window.location.href).origin;
  } catch {
    /* keep default */
  }
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      window.removeEventListener("message", onMsg);
      clearTimeout(timer);
      fn();
    };
    const onMsg = (e: MessageEvent) => {
      const m = e.data as { type?: string; id?: string; ok?: boolean; data?: Record<string, unknown>; error?: string } | null;
      if (!m || m.type !== PREVIEW_RESULT || m.id !== id || e.source !== win) return;
      if (m.ok) done(() => resolve(m.data ?? {}));
      else done(() => reject(new Error(m.error ?? "preview command failed")));
    };
    const timer = setTimeout(
      () => done(() => reject(new Error("the preview page did not answer (it may still be loading, or it is an external page without the control bridge)"))),
      timeoutMs,
    );
    window.addEventListener("message", onMsg);
    win.postMessage({ type: PREVIEW_CMD, id, op, args }, origin);
  });
}

// ── preview refresh ─────────────────────────────────────────────────

const TOAST_MS = 3200;

function toast(state: AppViewState, text: string): void {
  const ws = getWorkspaceState(state);
  const ts = Date.now();
  ws.previewToast = { text, ts };
  state.requestUpdate?.();
  setTimeout(() => {
    if (ws.previewToast?.ts === ts) {
      ws.previewToast = null;
      state.requestUpdate?.();
    }
  }, TOAST_MS);
}

async function ensurePreviewExists(state: AppViewState, client: GatewayBrowserClient): Promise<void> {
  const ws = getWorkspaceState(state);
  if (getPreviewUrl(ws)) return;
  const entry = ws.workspaces.find((w) => w.id === ws.selectedId);
  if (!entry) return;
  const det = ws.runtimeDetection;
  const server = ws.runtimeServer;
  if (det && det.kind && !["unknown", "static"].includes(det.kind) && !det.missingDependencies && (!server || ["stopped", "error"].includes(server.status))) {
    await startWorkspaceServer(state, client, false);
    return;
  }
  const html = ws.tabs.find((t) => /\.html?$/i.test(t.name));
  const target = html?.path ?? `${entry.path.replace(/\/+$/, "")}/index.html`;
  await openFile(state, client, target, { suppressActivate: false });
}

export async function refreshPreview(state: AppViewState, client: GatewayBrowserClient, files: string[]): Promise<void> {
  const ws = getWorkspaceState(state);
  if (!ws.selectedId) return;
  const entry = ws.workspaces.find((w) => w.id === ws.selectedId);
  const label = shortFile(files[files.length - 1] ?? "file", entry?.path);
  if (ws.viewMode !== "preview") setViewMode(state, "preview");
  await ensurePreviewExists(state, client);
  // Library sections are compiled: rebuild them when the agent edits their source.
  if (files.some((f) => /ib-library[\\/]src[\\/]/.test(f))) {
    await client.request("workspace.library.rebuild", { directoryId: ws.selectedId }).catch((err: unknown) => {
      ws.error = `The Library section could not be rebuilt: ${err instanceof Error ? err.message : String(err)}`;
    });
  }
  if (previewNeedsReload(ws.runtimeServer, ws.runtimeDetection?.kind)) {
    try {
      await sendPreviewCommand("reload", {}, 2500);
    } catch {
      // Page not up yet (or no bridge): a fresh nonce rebuilds the iframe.
      ws.previewNonce = Date.now();
    }
  }
  toast(state, `updated · ${label}`);
}

let debouncer: ReturnType<typeof createDebouncer> | null = null;
let debounceState: { state: AppViewState; client: GatewayBrowserClient } | null = null;

function scheduleRefresh(state: AppViewState, client: GatewayBrowserClient, file: string) {
  debounceState = { state, client };
  debouncer ??= createDebouncer(500, (files) => {
    if (debounceState) void refreshPreview(debounceState.state, debounceState.client, files);
  });
  debouncer.push(file);
}

// ── agent events ────────────────────────────────────────────────────

let lastHistoryRefresh = 0;
let tickTimer: ReturnType<typeof setInterval> | null = null;

/** Called for every `agent` event of the workspace session. */
export function onWorkspaceAgentEvent(state: AppViewState, client: GatewayBrowserClient, payload: unknown): void {
  const p = payload as { stream?: string; data?: Record<string, unknown> } | undefined;
  if (!p) return;
  startTicker(state);
  if (p.stream !== "tool") {
    state.requestUpdate?.();
    return;
  }
  const d = p.data ?? {};
  const phase = typeof d.phase === "string" ? d.phase : "";
  if (phase === "result") {
    // Steps that finished are persisted in the transcript: pull them in
    // (throttled) so the thread stays the source of truth.
    const now = Date.now();
    if (now - lastHistoryRefresh > 2500) {
      lastHistoryRefresh = now;
      void loadAgentHistory(state, state.client ?? client);
    }
    const turn = getLiveTurn(getWorkspaceState(state).agentSessionKey);
    const tool = turn?.tools.find((t) => t.toolCallId === d.toolCallId);
    const file = fileChangeFromTool(String(d.name ?? tool?.name ?? ""), tool?.args);
    if (file && d.isError !== true) scheduleRefresh(state, client, file);
  }
  state.requestUpdate?.();
}

function startTicker(state: AppViewState): void {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    const ws = getWorkspaceState(state);
    if (!getLiveTurn(ws.agentSessionKey) && !ws.agentSending) {
      if (tickTimer) clearInterval(tickTimer);
      tickTimer = null;
    }
    state.requestUpdate?.();
  }, 1000);
}

/** Reload / second tab / reconnect: pick the in-flight turn back up. */
export async function restoreWorkspaceLiveTurn(state: AppViewState, client: GatewayBrowserClient): Promise<void> {
  const ws = getWorkspaceState(state);
  const key = ws.agentSessionKey;
  if (!key) return;
  try {
    const res = (await client.request("chat.turn.snapshot", { sessionKey: key }, { timeoutMs: 5000 })) as
      | { turn?: TurnSnapshot | null; running?: boolean; startedAt?: number }
      | undefined;
    if (res?.turn) seedLiveTurn(key, res.turn);
    else if (res?.running) seedLiveTurn(key, { runId: `pending:${key}`, startedAt: res.startedAt ?? Date.now() });
    if (getLiveTurn(key)) {
      startTicker(state);
      void loadAgentHistory(state, client);
    }
    state.requestUpdate?.();
  } catch {
    /* older gateway without snapshots: live events still arrive */
  }
}

export async function stopWorkspaceRun(state: AppViewState, client: GatewayBrowserClient): Promise<void> {
  const ws = getWorkspaceState(state);
  if (!ws.agentSessionKey) return;
  try {
    await (state.client ?? client).request("chat.abort", { sessionKey: ws.agentSessionKey });
  } catch (err) {
    ws.agentError = `Couldn't stop: ${(err as Error).message}`;
  }
  state.requestUpdate?.();
}

export function toggleLiveTool(state: AppViewState, id: string, open: boolean): void {
  const ws = getWorkspaceState(state);
  if (open) ws.agentOpenTools.add(id);
  else ws.agentOpenTools.delete(id);
  state.requestUpdate?.();
}

// ── agent-facing view controller ────────────────────────────────────

let controller: RegistrationHandle | null = null;

export function registerWorkspacePreviewController(state: AppViewState, client: GatewayBrowserClient): void {
  if (controller) return;
  controller = attachViewController({
    viewName: "workspace_preview",
    description: "The App Builder page live preview iframe the owner is watching (agent preview_* tools).",
    getState: () => {
      const ws = getWorkspaceState(state);
      return { directoryId: ws.selectedId, previewUrl: getPreviewUrl(ws), viewMode: ws.viewMode, hasFrame: Boolean(liveFrame()) };
    },
    dispatch: async (action) => {
      const a = action as Record<string, unknown>;
      const op = String(a.type ?? "");
      const ws = getWorkspaceState(state);
      if (a.directoryId && ws.selectedId && a.directoryId !== ws.selectedId) {
        return { ok: false, error: "the App Builder page is showing a different project" };
      }
      try {
        if (ws.viewMode !== "preview") {
          setViewMode(state, "preview");
          await new Promise((r) => setTimeout(r, 400));
        }
        if (op === "reload") {
          try {
            await sendPreviewCommand("reload", {}, 2500);
          } catch {
            ws.previewNonce = Date.now();
            state.requestUpdate?.();
          }
          return { ok: true, result: { reloaded: true } };
        }
        if (op === "navigate") {
          const path = String(a.path ?? "/");
          if (ws.runtimeServer?.status === "ready") setPreviewRoute(state, path);
          else {
            const entry = ws.workspaces.find((w) => w.id === ws.selectedId);
            if (entry) await openFile(state, client, `${entry.path.replace(/\/+$/, "")}/${path.replace(/^\/+/, "") || "index.html"}`);
          }
          return { ok: true, result: { navigated: path, local: previewIsLocal(ws) } };
        }
        const result = await sendPreviewCommand(op, a, op === "screenshot" ? 10_000 : 6000);
        return { ok: true, result };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
    describeActions: () => [
      { type: "reload" }, { type: "navigate", args: { path: "string" } }, { type: "highlight", args: { selector: "string", label: "string" } },
      { type: "click", args: { selector: "string" } }, { type: "type", args: { selector: "string", text: "string" } },
      { type: "scroll", args: { selector: "string", direction: "up|down" } }, { type: "screenshot" }, { type: "console" }, { type: "dom", args: { selector: "string" } },
    ],
  });
}

export function disposeWorkspaceLive(): void {
  controller?.unregister?.();
  controller = null;
  debouncer?.cancel();
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
}
