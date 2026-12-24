/**
 * Standalone ES-module entry for <ib-workspace>: InfiniBot's own Workspace
 * Studio (file tree, tabs + editor, diff, checkpoints, live preview with
 * desktop / tablet / phone widths, workspace agent chat) for KinglyVault.
 * KinglyVault loads it from /vendor/ib-workspace/<version>/ib-workspace.js and
 * passes a WorkspaceHost (see host.ts) backed by its relay.
 *
 * Lit is bundled in; styles live in shadow DOM.
 */
import { LitElement, css, html, unsafeCSS, type PropertyValues } from "lit";
import remainingCss from "../../views/work-glass/remaining.css?inline";
import type { AppViewState } from "../../app-view-state.js";
import type { GatewayBrowserClient } from "../../gateway.js";
import {
  getWorkspaceState,
  loadTree,
  loadWorkspaces,
  loadAgentHistory,
  reloadPreview,
  reloadTab,
  selectWorkspace,
  setCoderMode,
  type WorkspaceEmbed,
} from "../../controllers/workspace.js";
import { renderWorkspace } from "../../views/workspace.js";
import { createHostClient, type HostClient, type WorkspaceHost } from "./host.js";

export const WORKSPACE_EMBED_VERSION = "1.0.0";
export const WORKSPACE_TAG = "ib-workspace";

const EMBED_HIDE: WorkspaceEmbed["hide"] = ["terminal", "workflows", "database", "visualVerify", "inspector", "modelPicker", "devServerControls", "splitPreview", "projectModes"];

export class IbWorkspace extends LitElement {
  static properties = {
    host: { attribute: false },
    project: { type: String },
  };

  declare host: WorkspaceHost | null;
  /** Absolute project folder to open (on the member's InfiniBot). */
  declare project: string | null;

  private appState: AppViewState | null = null;
  private client: HostClient | null = null;
  private unsub: (() => void) | null = null;
  private loadedFor: WorkspaceHost | null = null;

  static styles = [
    css`
      :host {
        display: block;
        height: 100%;
        min-height: 520px;
        position: relative;
        color-scheme: dark;
        --g-primary: #d4af37;
        --g-accent: #f5d76e;
        --g-bg: #07060c;
        --g-fg: #f5f1e6;
        --c-fg: #f5f1e6;
        --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
        --font-ui: Inter, "SF Pro Text", system-ui, -apple-system, "Segoe UI", sans-serif;
        font-family: var(--font-ui);
        background: var(--g-bg);
        color: var(--g-fg);
        border-radius: inherit;
        overflow: hidden;
      }
      :host > .ib-ws-root {
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      .ib-ws-root > * {
        flex: 1 1 auto;
        min-height: 0;
      }
      /* Embedded in a page: a shorter composer leaves room for the chat history. */
      :host .ws-agent-textarea {
        min-height: 52px !important;
      }
    `,
    unsafeCSS(remainingCss),
  ];

  constructor() {
    super();
    this.host = null;
    this.project = null;
  }

  disconnectedCallback(): void {
    this.unsub?.();
    this.unsub = null;
    super.disconnectedCallback();
  }

  private ensure(): boolean {
    if (!this.host) return false;
    if (this.loadedFor === this.host && this.appState && this.client) return true;
    this.unsub?.();
    const client = createHostClient(this.host);
    const state = { requestUpdate: () => this.requestUpdate(), connected: true, agentsList: null, terminalsState: null } as unknown as AppViewState;
    const ws = getWorkspaceState(state);
    ws.embed = { host: this.host.name, hide: EMBED_HIDE, onAddWorkspace: this.host.addProject ? () => this.host?.addProject?.() : undefined };
    ws.coderMode = "agent";
    ws.runtimeAutoStart = true;
    // Files / code drawer open on wide screens; phones keep the studio's Chat | Preview switch (Files via the … menu).
    ws.workbenchOpen = typeof window === "undefined" || window.innerWidth >= 900;
    ws.viewMode = "files";
    this.appState = state;
    this.client = client;
    this.loadedFor = this.host;
    this.unsub = this.host.subscribe((evt) => {
      const s = this.appState;
      const c = this.client as unknown as GatewayBrowserClient;
      if (!s || !c) return;
      if (evt.type === "files") {
        void loadTree(s, c);
        // Files changed on the InfiniBot (AI build, undo): refresh open tabs that have no unsaved edits.
        for (const tab of getWorkspaceState(s).tabs) if (!tab.dirty) void reloadTab(s, c, tab.path);
      }
      if (evt.type === "preview") reloadPreview(s);
      if (evt.type === "chat") void loadAgentHistory(s, c);
    });
    void this.open();
    return true;
  }

  private async open(): Promise<void> {
    const s = this.appState;
    const c = this.client as unknown as GatewayBrowserClient | null;
    if (!s || !c) return;
    await loadWorkspaces(s, c);
    const ws = getWorkspaceState(s);
    const want = this.project && ws.workspaces.some((w) => w.id === this.project) ? this.project : ws.workspaces[0]?.id;
    if (want && ws.selectedId !== want) await selectWorkspace(s, c, want, { explicit: true });
    else if (want) {
      // Already selected from a previous visit: still an explicit open (starts the preview).
      await selectWorkspace(s, c, want, { explicit: true });
    }
    await setCoderMode(s, c, "agent");
  }

  /** Re-read projects (after the host created one) and open `path`. */
  async refresh(path?: string): Promise<void> {
    if (path) this.project = path;
    await this.open();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("host")) this.loadedFor = null;
    if (changed.has("project") && this.appState && this.client && this.project) {
      const ws = getWorkspaceState(this.appState);
      if (ws.selectedId !== this.project) void this.open();
    }
  }

  render() {
    if (!this.ensure() || !this.appState || !this.client) return html`<div class="ib-ws-root"></div>`;
    return html`<div class="ib-ws-root">${renderWorkspace(this.appState, this.client as unknown as GatewayBrowserClient)}</div>`;
  }
}

/** Make sure <ib-workspace> is defined (safe to call many times) and return its class. */
export function defineWorkspace(): CustomElementConstructor {
  const existing = customElements.get(WORKSPACE_TAG);
  if (existing) return existing;
  customElements.define(WORKSPACE_TAG, IbWorkspace);
  return IbWorkspace;
}

export type { WorkspaceHost, WorkspaceHostProject, WorkspaceHostMessage, WorkspaceHostCheckpoint } from "./host.js";
