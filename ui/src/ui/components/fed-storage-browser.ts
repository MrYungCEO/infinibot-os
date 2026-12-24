/**
 * <ib-fed-storage-browser> — browse, open and edit any federation device's
 * shared folders and git repos, run git and send an agent to a repo, with the
 * audit trail. Lives in the File Transfer view and Fleet › Files & repos.
 *
 * Consent: a device only exposes its InfiniBot files folder plus the folders
 * its owner shared there ("Share a folder" only works for the device this
 * window runs on). Every call lands in the storage audit log.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { gatewayCall } from "../gateway-client.js";
import { deviceLabel, getThisDevice } from "../federation-this-device.js";
import { icons } from "../icons.js";

interface Device {
  peerId: string;
  name: string;
  online: boolean;
}
interface Root {
  id?: string;
  path: string;
  name?: string;
}
interface Item {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  modified?: number;
}
interface Repo {
  path: string;
  name: string;
  root: string;
}
interface GitStatus {
  branch: string;
  clean: boolean;
  staged?: unknown[];
  unstaged?: unknown[];
  untracked?: unknown[];
  ahead?: number;
  behind?: number;
}
interface AuditEntry {
  ts: number;
  peerId: string;
  method: string;
  path?: string;
  ok: boolean;
  error?: string;
  actor: string;
}

type Pane = "files" | "repos" | "audit";

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

@customElement("ib-fed-storage-browser")
export class FedStorageBrowser extends LitElement {
  @state() private devices: Device[] = [];
  @state() private peerId = "local";
  @state() private pane: Pane = "files";
  @state() private roots: Root[] = [];
  @state() private mainRoot: Root | null = null;
  @state() private cwd: string | null = null;
  @state() private items: Item[] = [];
  @state() private repos: Repo[] = [];
  @state() private openFile: { path: string; content: string; dirty: boolean } | null = null;
  @state() private repo: Repo | null = null;
  @state() private git: GitStatus | null = null;
  @state() private gitLog: Array<{ hash?: string; message?: string; subject?: string }> = [];
  @state() private audit: AuditEntry[] = [];
  @state() private busy = false;
  @state() private notice: { kind: "ok" | "err"; text: string } | null = null;

  static styles = css`
    :host {
      display: block;
      font-family: var(--glass-font, Inter, system-ui, sans-serif);
      color: var(--glass-fg, #f4f1ea);
    }
    .panel {
      border-radius: 20px;
      padding: 18px 20px;
      background: var(--glass-2, rgba(24, 22, 19, 0.56));
      box-shadow: var(--glass-elev-2, 0 8px 30px rgba(0, 0, 0, 0.35));
      border: 1px solid color-mix(in srgb, var(--glass-gold, #fbbf24) 16%, transparent);
    }
    .eyebrow {
      font-size: 11px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--glass-gold, #fbbf24);
      font-weight: 700;
    }
    h3 {
      margin: 4px 0 2px;
      font-size: 18px;
      font-weight: 800;
    }
    .lede {
      margin: 0 0 12px;
      font-size: 13px;
      color: var(--glass-fg-2, rgba(244, 241, 234, 0.72));
    }
    .bar {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
      margin-bottom: 12px;
    }
    select,
    input,
    textarea {
      font: inherit;
      font-size: 13px;
      color: inherit;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid rgba(244, 241, 234, 0.14);
      border-radius: 10px;
      padding: 8px 10px;
      min-height: 40px;
      box-sizing: border-box;
    }
    textarea {
      width: 100%;
      min-height: 320px;
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12.5px;
      line-height: 1.5;
      resize: vertical;
    }
    button {
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      border-radius: 10px;
      padding: 8px 12px;
      min-height: 40px;
      cursor: pointer;
      color: inherit;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(244, 241, 234, 0.14);
      transition: transform 140ms ease, background 140ms ease;
    }
    button:hover {
      transform: translateY(-1px);
      background: rgba(255, 255, 255, 0.1);
    }
    button:focus-visible,
    select:focus-visible,
    input:focus-visible,
    textarea:focus-visible {
      outline: 2px solid var(--glass-gold, #fbbf24);
      outline-offset: 1px;
    }
    button.primary {
      background: var(--glass-gold, #fbbf24);
      color: #0b0906;
      border: 0;
      font-weight: 700;
    }
    button.on {
      background: color-mix(in srgb, var(--glass-gold, #fbbf24) 18%, transparent);
      border-color: color-mix(in srgb, var(--glass-gold, #fbbf24) 50%, transparent);
    }
    button[disabled] {
      opacity: 0.55;
      cursor: not-allowed;
      transform: none;
    }
    .grid {
      display: grid;
      grid-template-columns: minmax(220px, 300px) 1fr;
      gap: 14px;
    }
    .col {
      background: var(--glass-3, rgba(30, 27, 23, 0.66));
      border-radius: 14px;
      padding: 10px;
      min-width: 0;
    }
    .list {
      display: grid;
      gap: 2px;
      max-height: 420px;
      overflow: auto;
    }
    .entry {
      display: flex;
      gap: 8px;
      align-items: center;
      text-align: left;
      width: 100%;
      border: 0;
      background: transparent;
      min-height: 36px;
      padding: 6px 8px;
      border-radius: 8px;
    }
    .entry:hover {
      background: rgba(255, 255, 255, 0.06);
    }
    .entry .meta {
      margin-left: auto;
      font-size: 11px;
      color: var(--glass-fg-3, rgba(244, 241, 234, 0.6));
      font-variant-numeric: tabular-nums;
    }
    .k {
      font-size: 10.5px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--glass-fg-3, rgba(244, 241, 234, 0.6));
      margin: 4px 0 6px;
    }
    .path {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
      color: var(--glass-fg-2, rgba(244, 241, 234, 0.72));
      word-break: break-all;
    }
    .notice {
      margin: 0 0 10px;
      font-size: 13px;
      padding: 8px 12px;
      border-radius: 10px;
      background: rgba(111, 227, 164, 0.1);
      color: #6fe3a4;
    }
    .notice.err {
      background: rgba(255, 138, 122, 0.12);
      color: #ffb4a8;
    }
    .chip {
      font-size: 11px;
      font-weight: 700;
      border-radius: 999px;
      padding: 2px 8px;
      background: rgba(244, 241, 234, 0.08);
    }
    .chip.ok {
      color: #6fe3a4;
      background: rgba(111, 227, 164, 0.12);
    }
    .chip.err {
      color: #ff8a7a;
      background: rgba(255, 138, 122, 0.14);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
    }
    td,
    th {
      text-align: left;
      padding: 6px 8px;
      border-bottom: 1px solid rgba(244, 241, 234, 0.08);
      vertical-align: top;
    }
    th {
      font-size: 10.5px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--glass-fg-3, rgba(244, 241, 234, 0.6));
    }
    .row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
      margin: 8px 0;
    }
    .grow {
      flex: 1;
      min-width: 160px;
    }
    @media (max-width: 760px) {
      .grid {
        grid-template-columns: 1fr;
      }
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    void this.loadDevices();
  }

  private flash(kind: "ok" | "err", text: string) {
    this.notice = { kind, text };
  }

  private async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    return gatewayCall<T>(method, { peerId: this.peerId, ...params });
  }

  private async loadDevices() {
    const list: Device[] = [{ peerId: "local", name: "Master (this gateway)", online: true }];
    try {
      const st = await gatewayCall<{ devices?: Array<{ nodeId?: string; name: string; state: string }> }>(
        "federation.sync.status",
        {},
      );
      for (const d of st.devices ?? []) {
        if (d.nodeId) list.push({ peerId: d.nodeId, name: d.name, online: d.state === "online" });
      }
    } catch {
      /* standalone gateway: only local */
    }
    this.devices = list;
    const me = getThisDevice();
    if (me && list.some((d) => d.peerId === me.nodeId && d.online) && this.peerId === "local") {
      this.peerId = me.nodeId;
    }
    await this.loadRoots();
  }

  private async selectDevice(peerId: string) {
    this.peerId = peerId;
    this.cwd = null;
    this.items = [];
    this.repos = [];
    this.openFile = null;
    this.repo = null;
    this.git = null;
    this.notice = null;
    await this.loadRoots();
    if (this.pane === "repos") await this.loadRepos();
  }

  private async loadRoots() {
    this.busy = true;
    try {
      const r = await this.call<{ roots?: Root[]; mainRoot?: Root }>("federation.files.roots.list", {});
      this.roots = r.roots ?? [];
      this.mainRoot = r.mainRoot ?? null;
    } catch (err) {
      this.roots = [];
      this.mainRoot = null;
      this.flash("err", `Couldn't reach that device's folders: ${errText(err)}`);
    } finally {
      this.busy = false;
    }
  }

  private async openDir(dirPath: string) {
    this.busy = true;
    try {
      const r = await this.call<{ items?: Item[]; path?: string }>("federation.files.list", { path: dirPath });
      this.cwd = dirPath;
      this.items = r.items ?? [];
    } catch (err) {
      this.flash("err", errText(err));
    } finally {
      this.busy = false;
    }
  }

  private async openEntry(it: Item) {
    if (it.isDirectory) return this.openDir(it.path);
    this.busy = true;
    try {
      const r = await this.call<{ content?: string }>("federation.files.read", { path: it.path });
      this.openFile = { path: it.path, content: r.content ?? "", dirty: false };
      this.notice = null;
    } catch (err) {
      this.flash("err", errText(err));
    } finally {
      this.busy = false;
    }
  }

  private async save() {
    if (!this.openFile) return;
    this.busy = true;
    try {
      await this.call("federation.files.write", {
        path: this.openFile.path,
        content: this.openFile.content,
      });
      this.openFile = { ...this.openFile, dirty: false };
      this.flash("ok", `Saved on ${this.deviceName()}. Logged in the audit trail.`);
    } catch (err) {
      this.flash("err", `Save failed: ${errText(err)}`);
    } finally {
      this.busy = false;
    }
  }

  private async shareFolder() {
    const folder = window.prompt(
      `Folder on ${this.deviceName()} to share with your other devices (full path):`,
    );
    if (!folder) return;
    try {
      await this.call("federation.files.roots.add", { path: folder.trim() });
      this.flash("ok", `Shared ${folder.trim()}.`);
      await this.loadRoots();
    } catch (err) {
      this.flash("err", errText(err));
    }
  }

  private async loadRepos() {
    this.busy = true;
    try {
      const r = await this.call<{ repos?: Repo[] }>("federation.repos.list", {});
      this.repos = r.repos ?? [];
    } catch (err) {
      this.flash("err", errText(err));
    } finally {
      this.busy = false;
    }
  }

  private async openRepo(repo: Repo) {
    this.repo = repo;
    this.busy = true;
    try {
      const [st, log] = await Promise.all([
        this.call<GitStatus>("federation.git.status", { cwd: repo.path }),
        this.call<{ commits?: Array<{ hash?: string; message?: string; subject?: string }> }>(
          "federation.git.log",
          { cwd: repo.path, limit: 8 },
        ).catch(() => ({ commits: [] })),
      ]);
      this.git = st;
      this.gitLog = log.commits ?? [];
      await this.openDir(repo.path);
    } catch (err) {
      this.flash("err", errText(err));
    } finally {
      this.busy = false;
    }
  }

  private async commit() {
    if (!this.repo) return;
    const input = this.renderRoot.querySelector<HTMLInputElement>("#commit-msg");
    const message = input?.value.trim();
    if (!message) return this.flash("err", "Write a commit message first.");
    this.busy = true;
    try {
      await this.call("federation.git.add", { cwd: this.repo.path, files: ["."] });
      await this.call("federation.git.commit", { cwd: this.repo.path, message });
      if (input) input.value = "";
      this.flash("ok", `Committed on ${this.deviceName()}.`);
      await this.openRepo(this.repo);
    } catch (err) {
      this.flash("err", `Commit failed: ${errText(err)}`);
    } finally {
      this.busy = false;
    }
  }

  private async sendAgent() {
    if (!this.repo) return;
    const input = this.renderRoot.querySelector<HTMLTextAreaElement>("#agent-task");
    const ask = input?.value.trim();
    if (!ask) return this.flash("err", "Describe what the agent should do in this repo.");
    try {
      const r = await gatewayCall<{ runId?: string; childSessionKey?: string }>("sessions.spawn", {
        task: `Work in the git repo at ${this.repo.path} on this device. ${ask}`,
        label: `${this.repo.name} on ${this.deviceName()}`,
        ...(this.peerId === "local" ? {} : { node: this.peerId }),
      });
      if (input) input.value = "";
      this.flash("ok", `Agent started on ${this.deviceName()}${r.runId ? ` (run ${r.runId})` : ""}.`);
    } catch (err) {
      this.flash("err", `Couldn't start the agent: ${errText(err)}`);
    }
  }

  private async loadAudit() {
    try {
      const r = await gatewayCall<{ entries?: AuditEntry[] }>("federation.files.audit", { limit: 60 });
      this.audit = r.entries ?? [];
    } catch (err) {
      this.flash("err", errText(err));
    }
  }

  private deviceName(): string {
    return this.devices.find((d) => d.peerId === this.peerId)?.name ?? this.peerId;
  }

  private canShareHere(): boolean {
    const me = getThisDevice();
    // On a satellite window: share folders of THIS computer. On the master: local folders.
    return me ? this.peerId === me.nodeId : this.peerId === "local";
  }

  private setPane(p: Pane) {
    this.pane = p;
    if (p === "repos" && !this.repos.length) void this.loadRepos();
    if (p === "audit") void this.loadAudit();
  }

  private renderFolders() {
    const all = [...(this.mainRoot ? [{ ...this.mainRoot, name: "InfiniBot files" }] : []), ...this.roots];
    return html`
      <div class="k">Shared folders</div>
      <div class="list">
        ${all.map(
          (r) => html`<button class="entry" @click=${() => void this.openDir(r.path)} title=${r.path}>
            ${icons.folder} <span>${r.name ?? r.path}</span>
          </button>`,
        )}
        ${all.length === 0 ? html`<div class="lede">Nothing shared on this device yet.</div>` : nothing}
      </div>
      <div class="row">
        <button @click=${() => void this.shareFolder()} ?disabled=${!this.canShareHere()}
          title=${this.canShareHere() ? "Share a folder of this computer" : "Folders can only be shared from the computer that owns them"}>
          ${icons.folderPlus} Share a folder
        </button>
      </div>
    `;
  }

  private renderBrowser() {
    return html`
      <div class="grid">
        <div class="col">
          ${this.pane === "repos" ? this.renderRepoList() : this.renderFolders()}
          ${this.cwd
            ? html`<div class="k">In ${this.cwd.split(/[\\/]/).pop()}</div>
                <div class="list">
                  ${this.items.map(
                    (it) => html`<button class="entry" @click=${() => void this.openEntry(it)}>
                      ${it.isDirectory ? icons.folder : icons.fileText} <span>${it.name}</span>
                      ${it.isDirectory ? nothing : html`<span class="meta">${Math.ceil((it.size ?? 0) / 1024)} KB</span>`}
                    </button>`,
                  )}
                </div>`
            : nothing}
        </div>
        <div class="col">
          ${this.repo && this.pane === "repos" ? this.renderGit() : nothing}
          ${this.openFile
            ? html`<div class="row">
                  <span class="path grow">${this.openFile.path}</span>
                  ${this.openFile.dirty ? html`<span class="chip">Unsaved</span>` : nothing}
                  <button class="primary" @click=${() => void this.save()} ?disabled=${!this.openFile.dirty || this.busy}>
                    Save to ${this.deviceName()}
                  </button>
                </div>
                <textarea
                  aria-label="File contents"
                  .value=${this.openFile.content}
                  @input=${(e: Event) => {
                    this.openFile = {
                      ...this.openFile!,
                      content: (e.target as HTMLTextAreaElement).value,
                      dirty: true,
                    };
                  }}
                ></textarea>`
            : html`<div class="lede">Pick a folder or repo, then a file to open and edit it here.</div>`}
        </div>
      </div>
    `;
  }

  private renderRepoList() {
    return html`
      <div class="k">Git repos in shared folders</div>
      <div class="list">
        ${this.repos.map(
          (r) => html`<button class="entry" @click=${() => void this.openRepo(r)} title=${r.path}>
            ${icons.fileCode} <span>${r.name}</span>
          </button>`,
        )}
        ${this.repos.length === 0 && !this.busy
          ? html`<div class="lede">No repos found. Share the folder that holds your repos first.</div>`
          : nothing}
      </div>
    `;
  }

  private renderGit() {
    const g = this.git;
    const changes = g ? (g.staged?.length ?? 0) + (g.unstaged?.length ?? 0) + (g.untracked?.length ?? 0) : 0;
    return html`
      <div class="row">
        <strong>${this.repo!.name}</strong>
        ${g ? html`<span class="chip">${g.branch}</span>
            <span class="chip ${g.clean ? "ok" : ""}">${g.clean ? "Clean" : `${changes} changed`}</span>` : nothing}
      </div>
      <div class="row">
        <input id="commit-msg" class="grow" placeholder="Commit message" aria-label="Commit message" />
        <button @click=${() => void this.commit()} ?disabled=${this.busy || !g || g.clean}>Commit all</button>
      </div>
      <div class="row">
        <textarea id="agent-task" style="min-height:64px" placeholder="Ask an agent to work in this repo on ${this.deviceName()}…" aria-label="Agent task"></textarea>
        <button class="primary" @click=${() => void this.sendAgent()}>Run agent here</button>
      </div>
      ${this.gitLog.length
        ? html`<div class="k">Recent commits</div>
            ${this.gitLog.map((c) => html`<div class="path">${(c.hash ?? "").slice(0, 7)} ${c.subject ?? c.message ?? ""}</div>`)}`
        : nothing}
    `;
  }

  private renderAudit() {
    return html`
      <div class="col">
        <table>
          <thead><tr><th>When</th><th>Device</th><th>Action</th><th>Path</th><th>By</th><th></th></tr></thead>
          <tbody>
            ${this.audit.map(
              (e) => html`<tr>
                <td>${new Date(e.ts).toLocaleString()}</td>
                <td>${this.devices.find((d) => d.peerId === e.peerId)?.name ?? e.peerId}</td>
                <td>${e.method}</td>
                <td class="path">${e.path ?? ""}</td>
                <td>${e.actor}</td>
                <td><span class="chip ${e.ok ? "ok" : "err"}" title=${e.error ?? ""}>${e.ok ? "OK" : "Failed"}</span></td>
              </tr>`,
            )}
          </tbody>
        </table>
        ${this.audit.length === 0 ? html`<div class="lede">No cross-device file activity yet.</div>` : nothing}
      </div>
    `;
  }

  render() {
    return html`
      <section class="panel" aria-label="Files and repos on every device">
        <div class="eyebrow">Cross-device storage</div>
        <h3>Files & repos on every device</h3>
        <p class="lede">
          Open, edit and commit in any device's shared folders. Each computer decides what it shares; every change is logged.
        </p>
        <div class="bar">
          <select
            aria-label="Device"
            .value=${this.peerId}
            @change=${(e: Event) => void this.selectDevice((e.target as HTMLSelectElement).value)}
          >
            ${this.devices.map(
              (d) => html`<option value=${d.peerId} ?disabled=${!d.online} ?selected=${d.peerId === this.peerId}>
                ${deviceLabel(d.peerId, d.name)}${d.online ? "" : " (offline)"}
              </option>`,
            )}
          </select>
          <button class=${this.pane === "files" ? "on" : ""} @click=${() => this.setPane("files")}>Folders</button>
          <button class=${this.pane === "repos" ? "on" : ""} @click=${() => this.setPane("repos")}>Repos</button>
          <button class=${this.pane === "audit" ? "on" : ""} @click=${() => this.setPane("audit")}>Audit log</button>
          ${this.busy ? html`<span class="chip">Working…</span>` : nothing}
        </div>
        ${this.notice ? html`<div class="notice ${this.notice.kind}" role="status">${this.notice.text}</div>` : nothing}
        ${this.pane === "audit" ? this.renderAudit() : this.renderBrowser()}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-fed-storage-browser": FedStorageBrowser;
  }
}
