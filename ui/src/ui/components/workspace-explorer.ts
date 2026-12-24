/**
 * <ib-workspace-explorer> — a real file explorer for choosing / creating a Workspace
 * folder on THIS device or any paired federation device.
 *
 *  - device switcher (master + every paired satellite, online/offline + last seen)
 *  - quick places + lazy folder tree, breadcrumb, editable path bar, back / up / refresh
 *  - hidden toggle, filter, folder metadata (git, framework, dev script, modified)
 *  - keyboard: ↑/↓ move, Enter open folder, Backspace / Alt+← up, Ctrl+Enter pick, / filter
 *  - "New app": creates <workspaces root>/<slug> ON the chosen device, optional
 *    template, git init + first commit; the root is configurable per device
 *
 * All filesystem work goes through `workspace.fs.*` (peerId routes it to a satellite);
 * only folder names ever reach the browser. Emits `explorer-open` with the pick.
 */
import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../icons.js";
import type { GatewayBrowserClient } from "../gateway.js";

export type ExplorerDevice = {
  id: string;
  name: string;
  hostname: string | null;
  platform: string | null;
  online: boolean;
  isLocal: boolean;
  lastSeenAt: number | null;
};
type Entry = {
  name: string;
  path: string;
  kind: "dir" | "file";
  hidden: boolean;
  mtime: number | null;
  size: number | null;
  isGit?: boolean;
  framework?: string | null;
  devScript?: string | null;
};
type Crumb = { name: string; path: string };
type Listing = {
  path: string;
  parent: string | null;
  crumbs: Crumb[];
  entries: Entry[];
  truncated: boolean;
  isGit: boolean;
  framework: string | null;
  devScript: string | null;
  platform: string;
  sep: string;
  home: string;
  workspacesRoot: string;
  hostname: string;
};
type Place = { id: string; label: string; path: string; kind: string };

export type ExplorerPick = {
  deviceId: string;
  peerId: string | null;
  peerLabel: string;
  platform: string | null;
  path: string;
  name: string;
  created?: { collided: boolean; git: { initialized: boolean; commit: string | null }; template: string | null };
};

const TEMPLATES: Array<[string, string]> = [
  ["none", "Empty"],
  ["react-vite", "React + Vite"],
  ["next", "Next.js"],
  ["html", "Plain HTML"],
  ["astro", "Astro"],
];

export function relTime(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return "";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 60) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString();
}

/** Mirror of the server slug rules, for instant feedback. */
export function previewSlug(raw: string): { ok: boolean; slug: string; reason?: string } {
  const name = raw.trim();
  if (!name) return { ok: false, slug: "", reason: "Enter a name" };
  if (/[\\/]|\.\./.test(name)) return { ok: false, slug: "", reason: "No slashes or '..' in the name" };
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .replace(/-{2,}/g, "-");
  if (!slug) return { ok: false, slug: "", reason: "Use letters or numbers" };
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug.split(".")[0]!)) {
    return { ok: false, slug, reason: "Reserved name on Windows" };
  }
  return { ok: true, slug };
}

@customElement("ib-workspace-explorer")
export class IbWorkspaceExplorer extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ attribute: false }) initialDeviceId: string | null = null;
  @property({ attribute: false }) initialPath: string | null = null;
  /** Start in the "New app" panel. */
  @property({ type: Boolean }) startCreate = false;

  @state() private devices: ExplorerDevice[] = [];
  @state() private deviceId = "";
  @state() private places: Place[] = [];
  @state() private listing: Listing | null = null;
  @state() private loading = false;
  @state() private error = "";
  @state() private showHidden = false;
  @state() private filter = "";
  @state() private pathInput = "";
  @state() private cursor = -1;
  @state() private history: string[] = [];
  @state() private expanded = new Set<string>();
  @state() private kids = new Map<string, Entry[] | "loading" | "error">();
  @state() private treeOpen = false;
  @state() private mode: "browse" | "create" = "browse";
  @state() private newName = "";
  @state() private newTemplate = "none";
  @state() private nameNote = "";
  @state() private creating = false;
  @state() private rootEdit: string | null = null;
  @state() private rootNote = "";

  private nameTimer: ReturnType<typeof setTimeout> | undefined;
  private reqSeq = 0;

  protected createRenderRoot() {
    return super.createRenderRoot();
  }

  connectedCallback() {
    super.connectedCallback();
    this.mode = this.startCreate ? "create" : "browse";
    void this.boot();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.nameTimer) clearTimeout(this.nameTimer);
  }

  // ── data ──────────────────────────────────────────────────────────

  private get device(): ExplorerDevice | undefined {
    return this.devices.find((d) => d.id === this.deviceId);
  }
  private peerParam(): { peerId?: string } {
    const d = this.device;
    return d && !d.isLocal ? { peerId: d.id } : {};
  }
  private async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.client) throw new Error("Not connected to the gateway");
    return this.client.request<T>(method, { ...this.peerParam(), ...params });
  }

  private async boot() {
    try {
      const res = await this.client!.request<{ devices: ExplorerDevice[] }>("workspace.fs.devices", {});
      this.devices = res.devices ?? [];
    } catch (err) {
      this.devices = [{ id: "local", name: "This computer", hostname: null, platform: null, online: true, isLocal: true, lastSeenAt: Date.now() }];
      this.error = (err as Error).message;
    }
    const want = this.initialDeviceId ? this.devices.find((d) => d.id === this.initialDeviceId && d.online) : undefined;
    await this.switchDevice((want ?? this.devices.find((d) => d.isLocal) ?? this.devices[0]!).id, this.initialPath ?? undefined);
  }

  private async switchDevice(id: string, startPath?: string) {
    const d = this.devices.find((x) => x.id === id);
    if (!d || !d.online) return;
    this.deviceId = id;
    this.listing = null;
    this.places = [];
    this.kids = new Map();
    this.expanded = new Set();
    this.history = [];
    this.error = "";
    this.filter = "";
    try {
      const pl = await this.rpc<{ places: Place[]; workspacesRoot: string }>("workspace.fs.places");
      this.places = pl.places ?? [];
    } catch (err) {
      this.error = (err as Error).message;
    }
    await this.go(startPath ?? "", { push: false });
  }

  private async go(path: string, opts: { push?: boolean } = {}) {
    const seq = ++this.reqSeq;
    this.loading = true;
    this.error = "";
    try {
      const res = await this.rpc<Listing>("workspace.fs.list", {
        path,
        showHidden: this.showHidden,
        includeFiles: false,
      });
      if (seq !== this.reqSeq) return;
      if (opts.push !== false && this.listing?.path) this.history = [...this.history.slice(-40), this.listing.path];
      this.listing = res;
      this.pathInput = res.path;
      this.cursor = res.entries.length ? 0 : -1;
      this.filter = "";
      void this.updateComplete.then(() => this.scrollCursor());
    } catch (err) {
      if (seq !== this.reqSeq) return;
      this.error = (err as Error).message;
      if (this.listing) this.pathInput = this.listing.path;
    } finally {
      if (seq === this.reqSeq) this.loading = false;
    }
  }

  private back() {
    const prev = this.history[this.history.length - 1];
    if (!prev) return;
    this.history = this.history.slice(0, -1);
    void this.go(prev, { push: false });
  }
  private up() {
    const parent = this.listing?.parent;
    if (parent) void this.go(parent);
    else if (this.listing?.platform === "win32" && this.listing.path) void this.go("::computer");
  }

  private visibleEntries(): Entry[] {
    const f = this.filter.trim().toLowerCase();
    const all = this.listing?.entries ?? [];
    return f ? all.filter((e) => e.name.toLowerCase().includes(f)) : all;
  }

  private async toggleNode(path: string) {
    const next = new Set(this.expanded);
    if (next.has(path)) {
      next.delete(path);
      this.expanded = next;
      return;
    }
    next.add(path);
    this.expanded = next;
    if (this.kids.has(path)) return;
    this.kids = new Map(this.kids).set(path, "loading");
    try {
      const res = await this.rpc<Listing>("workspace.fs.list", { path, showHidden: this.showHidden });
      this.kids = new Map(this.kids).set(path, res.entries.filter((e) => e.kind === "dir"));
    } catch {
      this.kids = new Map(this.kids).set(path, "error");
    }
  }

  // ── picking / creating ────────────────────────────────────────────

  private emitPick(path: string, name: string, created?: ExplorerPick["created"]) {
    const d = this.device!;
    const detail: ExplorerPick = {
      deviceId: d.id,
      peerId: d.isLocal ? null : d.id,
      peerLabel: d.name,
      platform: d.platform,
      path,
      name,
      created,
    };
    this.dispatchEvent(new CustomEvent("explorer-open", { detail, bubbles: true, composed: true }));
  }

  private pickCurrent() {
    const target = this.cursorEntry() ?? null;
    const path = target?.path ?? this.listing?.path;
    if (!path) return;
    const name = target?.name ?? (this.listing?.crumbs[this.listing.crumbs.length - 1]?.name || path);
    this.emitPick(path, name);
  }
  private cursorEntry(): Entry | undefined {
    return this.cursor >= 0 ? this.visibleEntries()[this.cursor] : undefined;
  }

  private onNameInput(value: string) {
    this.newName = value;
    this.nameNote = "";
    if (this.nameTimer) clearTimeout(this.nameTimer);
    const slug = previewSlug(value);
    if (!slug.ok || !this.listing) return;
    this.nameTimer = setTimeout(async () => {
      try {
        const res = await this.rpc<Listing>("workspace.fs.list", { path: this.listing!.workspacesRoot, query: slug.slug, showHidden: true });
        if (res.entries.some((e) => e.name === slug.slug)) {
          this.nameNote = `"${slug.slug}" already exists — it will be created as ${slug.slug}-2 (or the next free name)`;
        }
      } catch {
        /* folder may not exist yet: no collision */
      }
    }, 250);
  }

  private async createWorkspace() {
    const slug = previewSlug(this.newName);
    if (!slug.ok || this.creating) return;
    this.creating = true;
    this.error = "";
    try {
      const res = await this.rpc<{
        path: string;
        name: string;
        collided: boolean;
        template: string | null;
        git: { initialized: boolean; commit: string | null; error?: string };
      }>("workspace.fs.create", { name: this.newName.trim(), templateId: this.newTemplate });
      this.emitPick(res.path, this.newName.trim() || res.name, { collided: res.collided, git: res.git, template: res.template });
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.creating = false;
    }
  }

  private async saveRoot() {
    if (this.rootEdit === null) return;
    try {
      const res = await this.rpc<{ workspacesRoot: string }>("workspace.fs.settings.set", { workspacesRoot: this.rootEdit });
      if (this.listing) this.listing = { ...this.listing, workspacesRoot: res.workspacesRoot };
      this.rootEdit = null;
      this.rootNote = "Saved for this device";
      const pl = await this.rpc<{ places: Place[] }>("workspace.fs.places");
      this.places = pl.places ?? this.places;
    } catch (err) {
      this.rootNote = (err as Error).message;
    }
  }

  // ── keyboard ──────────────────────────────────────────────────────

  private scrollCursor() {
    this.renderRoot.querySelector<HTMLElement>(".row.cur")?.scrollIntoView({ block: "nearest" });
  }
  private onKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
    if (e.key === "Escape") {
      if (this.mode === "create") this.mode = "browse";
      else this.dispatchEvent(new CustomEvent("explorer-cancel", { bubbles: true, composed: true }));
      return;
    }
    if (e.key === "ArrowLeft" && e.altKey) {
      e.preventDefault();
      this.back();
      return;
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && this.mode === "browse") {
      e.preventDefault();
      this.pickCurrent();
      return;
    }
    if (typing || this.mode !== "browse") return;
    const list = this.visibleEntries();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      this.cursor = Math.min(list.length - 1, this.cursor + 1);
      void this.updateComplete.then(() => this.scrollCursor());
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      this.cursor = Math.max(0, this.cursor - 1);
      void this.updateComplete.then(() => this.scrollCursor());
    } else if (e.key === "Enter" || e.key === "ArrowRight") {
      const entry = list[this.cursor];
      if (entry) {
        e.preventDefault();
        void this.go(entry.path);
      }
    } else if (e.key === "Backspace" || e.key === "ArrowLeft") {
      e.preventDefault();
      this.up();
    } else if (e.key === "/") {
      e.preventDefault();
      this.renderRoot.querySelector<HTMLInputElement>(".filter input")?.focus();
    }
  }

  // ── render ────────────────────────────────────────────────────────

  private renderDevices(): TemplateResult {
    return html`<div class="devices" role="listbox" aria-label="Device">
      ${this.devices.map((d) => {
        const on = d.id === this.deviceId;
        return html`<button
          type="button"
          role="option"
          aria-selected=${on}
          class="dev ${on ? "on" : ""} ${d.online ? "" : "off"}"
          ?disabled=${!d.online}
          title=${d.online ? d.hostname ?? d.name : `Offline${d.lastSeenAt ? ` — last seen ${relTime(d.lastSeenAt)}` : ""}`}
          @click=${() => void this.switchDevice(d.id)}
        >
          <span class="dot ${d.online ? "live" : ""}"></span>
          <span class="dev-ico">${d.platform === "win32" || d.platform === "darwin" || d.platform === "linux" ? icons.monitor : icons.server}</span>
          <span class="dev-txt">
            <span class="dev-name">${d.name}${d.isLocal ? html` <em>master</em>` : nothing}</span>
            <span class="dev-sub">${d.online ? d.platform ?? "online" : d.lastSeenAt ? `offline · seen ${relTime(d.lastSeenAt)}` : "offline"}</span>
          </span>
        </button>`;
      })}
    </div>`;
  }

  private renderTreeNode(path: string, label: string, depth: number, icon: TemplateResult): TemplateResult {
    const open = this.expanded.has(path);
    const kids = this.kids.get(path);
    const here = this.listing?.path === path;
    return html`
      <div class="tnode ${here ? "here" : ""}" style="padding-left:${6 + depth * 12}px">
        <button type="button" class="tcar ${open ? "open" : ""}" aria-label=${open ? "Collapse" : "Expand"} @click=${() => void this.toggleNode(path)}>${icons.chevronRight}</button>
        <button type="button" class="tlab" title=${path} @click=${() => { void this.go(path); this.treeOpen = false; }}>${icon}<span>${label}</span></button>
      </div>
      ${open
        ? kids === "loading"
          ? html`<div class="tmsg" style="padding-left:${26 + depth * 12}px">Loading…</div>`
          : kids === "error"
            ? html`<div class="tmsg" style="padding-left:${26 + depth * 12}px">Can't open</div>`
            : (kids ?? []).length === 0
              ? html`<div class="tmsg" style="padding-left:${26 + depth * 12}px">No folders</div>`
              : (kids ?? []).map((k) => this.renderTreeNode(k.path, k.name, depth + 1, icons.folder))
        : nothing}
    `;
  }

  private renderCrumbs(): TemplateResult {
    const crumbs = this.listing?.crumbs ?? [];
    return html`<nav class="crumbs" aria-label="Breadcrumb">
      ${this.listing?.platform === "win32"
        ? html`<button type="button" class="crumb" @click=${() => void this.go("::computer")}>This PC</button><span class="sep">${icons.chevronRight}</span>`
        : nothing}
      ${crumbs.map((c, i) => html`
        <button type="button" class="crumb ${i === crumbs.length - 1 ? "last" : ""}" @click=${() => void this.go(c.path)}>${c.name}</button>
        ${i < crumbs.length - 1 ? html`<span class="sep">${icons.chevronRight}</span>` : nothing}
      `)}
    </nav>`;
  }

  private renderRow(e: Entry, i: number): TemplateResult {
    const cur = i === this.cursor;
    return html`<div
      class="row ${cur ? "cur" : ""} ${e.hidden ? "hid" : ""}"
      role="option"
      aria-selected=${cur}
      @click=${() => { this.cursor = i; }}
      @dblclick=${() => void this.go(e.path)}
    >
      <span class="ficon">${icons.folder}</span>
      <span class="fname" title=${e.path}>${e.name}</span>
      <span class="badges">
        ${e.isGit ? html`<span class="chip git">git</span>` : nothing}
        ${e.framework ? html`<span class="chip fw">${e.framework}${e.devScript ? html` · ${e.devScript}` : nothing}</span>` : nothing}
      </span>
      <span class="meta">${relTime(e.mtime)}</span>
      <span class="acts">
        <button type="button" class="mini" title="Open folder" @click=${(ev: Event) => { ev.stopPropagation(); void this.go(e.path); }}>${icons.arrowRight}</button>
        <button type="button" class="mini gold" title="Use as app" @click=${(ev: Event) => { ev.stopPropagation(); this.emitPick(e.path, e.name); }}>${icons.check}</button>
      </span>
    </div>`;
  }

  private renderBrowse(): TemplateResult {
    const list = this.visibleEntries();
    const l = this.listing;
    const curName = this.cursorEntry()?.name ?? l?.crumbs[l.crumbs.length - 1]?.name ?? "";
    return html`
      <div class="toolbar">
        <button type="button" class="tb" title="Back (Alt+←)" ?disabled=${this.history.length === 0} @click=${() => this.back()}>${icons.arrowLeft}</button>
        <button type="button" class="tb" title="Up (Backspace)" ?disabled=${!l || (!l.parent && l.platform !== "win32")} @click=${() => this.up()}>${icons.arrowUp}</button>
        <button type="button" class="tb" title="Refresh" @click=${() => void this.go(l?.path ?? "", { push: false })}>${icons.refresh}</button>
        <input
          class="pathbar"
          aria-label="Path"
          spellcheck="false"
          autocomplete="off"
          placeholder=${l?.platform === "win32" ? "C:\\Users\\you\\project" : "/home/you/project"}
          .value=${this.pathInput}
          @input=${(e: Event) => { this.pathInput = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.stopPropagation(); void this.go(this.pathInput.trim()); } }}
        />
        <button type="button" class="tb ${this.showHidden ? "on" : ""}" title=${this.showHidden ? "Hide hidden folders" : "Show hidden folders"} aria-pressed=${this.showHidden} @click=${() => { this.showHidden = !this.showHidden; this.kids = new Map(); this.expanded = new Set(); void this.go(l?.path ?? "", { push: false }); }}>${this.showHidden ? icons.eye : icons.eyeOff}</button>
        <button type="button" class="tb treebtn ${this.treeOpen ? "on" : ""}" title="Folders" @click=${() => { this.treeOpen = !this.treeOpen; }}>${icons.folderInput}</button>
      </div>
      <div class="subbar">
        ${l ? this.renderCrumbs() : nothing}
        <label class="filter">${icons.search}<input placeholder="Filter  ( / )" .value=${this.filter} @input=${(e: Event) => { this.filter = (e.target as HTMLInputElement).value; this.cursor = this.visibleEntries().length ? 0 : -1; }} /></label>
      </div>
      ${this.error ? html`<div class="err" role="alert">${this.error}<button type="button" class="linkbtn" @click=${() => void this.go(l?.path ?? "", { push: false })}>Retry</button></div>` : nothing}
      <div class="list" role="listbox" aria-label="Folders" tabindex="0">
        ${this.loading && !l ? html`<div class="empty">Loading…</div>` : nothing}
        ${l && list.length === 0 && !this.loading
          ? html`<div class="empty">${this.filter ? "No folders match the filter." : "No sub-folders here."}${!this.showHidden ? html` <button type="button" class="linkbtn" @click=${() => { this.showHidden = true; void this.go(l.path, { push: false }); }}>Show hidden</button>` : nothing}</div>`
          : nothing}
        ${list.map((e, i) => this.renderRow(e, i))}
        ${l?.truncated ? html`<div class="empty">Showing the first ${l.entries.length} folders — filter to narrow.</div>` : nothing}
      </div>
      <div class="foot">
        <div class="sel">
          ${l?.isGit ? html`<span class="chip git">git</span>` : nothing}
          ${l?.framework ? html`<span class="chip fw">${l.framework}${l.devScript ? html` · ${l.devScript}` : nothing}</span>` : nothing}
          <span class="selpath" title=${this.cursorEntry()?.path ?? l?.path ?? ""}>${this.cursorEntry()?.path ?? l?.path ?? ""}</span>
        </div>
        <div class="footbtns">
          <button type="button" class="btn" @click=${() => { this.mode = "create"; this.newName = ""; this.nameNote = ""; }}>${icons.folderPlus}<span>New app</span></button>
          <button type="button" class="btn primary" ?disabled=${!l?.path} @click=${() => this.pickCurrent()}><span>Open ${curName ? `"${curName}"` : "folder"}</span></button>
        </div>
      </div>
    `;
  }

  private renderCreate(): TemplateResult {
    const l = this.listing;
    const slug = previewSlug(this.newName);
    const root = l?.workspacesRoot ?? "";
    const sep = l?.sep ?? "/";
    return html`
      <div class="create">
        <button type="button" class="linkbtn back" @click=${() => { this.mode = "browse"; }}>${icons.arrowLeft}<span>Back to folders</span></button>
        <h4>New app on ${this.device?.name ?? "this device"}</h4>
        ${this.error ? html`<div class="err" role="alert">${this.error}</div>` : nothing}
        <label class="lbl" for="ws-new-name">Name</label>
        <input id="ws-new-name" class="field" placeholder="my-new-app" spellcheck="false" autocomplete="off" .value=${this.newName}
          @input=${(e: Event) => this.onNameInput((e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.createWorkspace(); }} />
        <div class="hint ${this.newName && !slug.ok ? "bad" : ""}">
          ${this.newName && !slug.ok ? slug.reason : slug.ok ? html`Creates <code>${root}${sep}${slug.slug}</code>` : "Letters, numbers, dashes. Spaces become dashes."}
        </div>
        ${this.nameNote ? html`<div class="hint warn">${this.nameNote}</div>` : nothing}
        <div class="lbl">Template</div>
        <div class="tpls">
          ${TEMPLATES.map(([id, label]) => html`<button type="button" class="tpl ${this.newTemplate === id ? "on" : ""}" @click=${() => { this.newTemplate = id; }}>${label}</button>`)}
        </div>
        <div class="lbl">Apps folder on this device</div>
        ${this.rootEdit === null
          ? html`<div class="rootrow"><code class="rootval">${root}</code><button type="button" class="btn small" @click=${() => { this.rootEdit = root; this.rootNote = ""; }}>${icons.settings}<span>Change</span></button></div>`
          : html`<div class="rootrow"><input class="field" .value=${this.rootEdit} spellcheck="false" @input=${(e: Event) => { this.rootEdit = (e.target as HTMLInputElement).value; }} @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.saveRoot(); }} /><button type="button" class="btn small primary" @click=${() => void this.saveRoot()}>Save</button><button type="button" class="btn small" @click=${() => { this.rootEdit = null; }}>Cancel</button></div>
            <div class="hint">Leave empty to restore the default (<code>~${sep}.infinibot${sep}workspaces</code>).</div>`}
        ${this.rootNote ? html`<div class="hint">${this.rootNote}</div>` : nothing}
        <div class="hint">A git repository with a first commit is created so checkpoints and versions work.</div>
        <div class="footbtns end">
          <button type="button" class="btn" @click=${() => { this.mode = "browse"; }}>Cancel</button>
          <button type="button" class="btn primary" ?disabled=${!slug.ok || this.creating} @click=${() => void this.createWorkspace()}><span>${this.creating ? "Creating…" : "Create and open"}</span></button>
        </div>
      </div>
    `;
  }

  render() {
    return html`
      <div class="shell ${this.treeOpen ? "tree-open" : ""}" @keydown=${(e: KeyboardEvent) => this.onKey(e)}>
        <aside class="side">
          <div class="sidehead">Device</div>
          ${this.renderDevices()}
          <div class="sidehead sh-folders">Folders</div>
          <div class="tree">
            ${this.places.map((p) => this.renderTreeNode(p.path, p.label, 0, p.kind === "drive" || p.kind === "root" ? icons.server : icons.folder))}
            ${this.places.length === 0 && this.deviceId ? html`<div class="tmsg">Loading…</div>` : nothing}
          </div>
        </aside>
        <section class="main">${this.mode === "create" ? this.renderCreate() : this.renderBrowse()}</section>
      </div>
    `;
  }

  static styles = css`
    :host { display: block; height: 100%; min-height: 0; color: var(--g-fg, #ece7d8); font-size: 12px; }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; cursor: pointer; }
    button:disabled { cursor: not-allowed; opacity: .4; }
    button:focus-visible, input:focus-visible, .list:focus-visible { outline: 2px solid var(--g-primary, #d8b75b); outline-offset: 1px; }
    svg { width: 14px; height: 14px; }
    .shell { display: grid; grid-template-columns: 232px minmax(0,1fr); height: 100%; min-height: 0; gap: 0;
      border: 1px solid rgba(216,183,91,.18); border-radius: 12px; overflow: hidden; background: rgba(8,8,10,.72); }
    .side { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid rgba(216,183,91,.14); background: rgba(255,255,255,.015); overflow: hidden; }
    .sidehead { padding: 10px 12px 6px; font-size: 9.5px; letter-spacing: .16em; text-transform: uppercase; color: rgba(216,183,91,.7); font-weight: 700; }
    .devices { display: flex; flex-direction: column; gap: 4px; padding: 0 8px 6px; }
    .dev { display: flex; align-items: center; gap: 8px; text-align: left; padding: 7px 8px; border-radius: 8px; border: 1px solid transparent; background: transparent; min-width: 0; }
    .dev:hover:not(:disabled) { background: rgba(255,255,255,.05); }
    .dev.on { border-color: rgba(216,183,91,.55); background: linear-gradient(135deg, rgba(216,183,91,.18), rgba(216,183,91,.05)); }
    .dev.off { opacity: .5; filter: grayscale(1); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #55555c; flex: none; }
    .dot.live { background: #5fd18a; box-shadow: 0 0 6px rgba(95,209,138,.7); }
    .dev-ico { display: inline-flex; color: rgba(216,183,91,.85); }
    .dev-txt { display: flex; flex-direction: column; min-width: 0; }
    .dev-name { font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dev-name em { font-style: normal; font-size: 8.5px; letter-spacing: .1em; text-transform: uppercase; color: var(--g-primary, #d8b75b); border: 1px solid rgba(216,183,91,.4); border-radius: 4px; padding: 0 3px; margin-left: 3px; }
    .dev-sub { font-size: 10px; opacity: .55; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tree { flex: 1; min-height: 0; overflow: auto; padding: 0 4px 10px; }
    .tnode { display: flex; align-items: center; border-radius: 6px; }
    .tnode.here { background: rgba(216,183,91,.14); }
    .tnode:hover { background: rgba(255,255,255,.05); }
    .tcar { border: 0; background: transparent; padding: 4px; display: inline-flex; opacity: .6; transition: transform .12s; }
    .tcar.open { transform: rotate(90deg); }
    .tlab { display: flex; align-items: center; gap: 6px; border: 0; background: transparent; padding: 4px 4px; min-width: 0; text-align: left; flex: 1; }
    .tlab span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tlab svg { color: rgba(216,183,91,.85); flex: none; }
    .tmsg { font-size: 10.5px; opacity: .5; padding: 3px 8px; }
    .main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .toolbar { display: flex; gap: 6px; padding: 10px 10px 6px; align-items: center; }
    .tb { width: 30px; height: 30px; flex: none; display: inline-flex; align-items: center; justify-content: center; border-radius: 8px; border: 1px solid rgba(255,255,255,.1); background: rgba(255,255,255,.04); }
    .tb:hover:not(:disabled), .tb.on { border-color: rgba(216,183,91,.6); background: rgba(216,183,91,.16); color: #f3dc94; }
    .treebtn { display: none; }
    .pathbar { flex: 1; min-width: 0; height: 30px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.12); background: rgba(0,0,0,.35); color: inherit; font-family: var(--mono, "JetBrains Mono", monospace); font-size: 11.5px; }
    .subbar { display: flex; gap: 8px; align-items: center; padding: 0 10px 8px; min-width: 0; }
    .crumbs { display: flex; align-items: center; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; white-space: nowrap; }
    .crumb { border: 0; background: transparent; padding: 3px 5px; border-radius: 5px; opacity: .75; }
    .crumb:hover { background: rgba(255,255,255,.07); opacity: 1; }
    .crumb.last { color: #f3dc94; opacity: 1; font-weight: 650; }
    .sep { display: inline-flex; opacity: .35; }
    .filter { display: flex; align-items: center; gap: 6px; padding: 0 8px; height: 28px; border-radius: 8px; border: 1px solid rgba(255,255,255,.1); background: rgba(0,0,0,.3); flex: 0 0 170px; }
    .filter input { flex: 1; min-width: 0; background: transparent; border: 0; color: inherit; font: inherit; outline: none; }
    .list { flex: 1; min-height: 0; overflow: auto; padding: 0 6px; border-top: 1px solid rgba(255,255,255,.06); }
    .row { display: grid; grid-template-columns: 22px minmax(0,1fr) auto 78px 58px; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; border: 1px solid transparent; margin-top: 2px; }
    .row:hover { background: rgba(255,255,255,.045); }
    .row.cur { background: linear-gradient(135deg, rgba(216,183,91,.2), rgba(216,183,91,.06)); border-color: rgba(216,183,91,.5); }
    .row.hid { opacity: .65; }
    .ficon { color: rgba(216,183,91,.9); display: inline-flex; }
    .fname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
    .badges { display: inline-flex; gap: 4px; }
    .chip { font-size: 9.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid rgba(255,255,255,.16); opacity: .9; white-space: nowrap; }
    .chip.git { border-color: rgba(240,140,90,.55); color: #f0a77e; }
    .chip.fw { border-color: rgba(216,183,91,.5); color: #e8cf86; }
    .meta { font-size: 10.5px; opacity: .5; text-align: right; }
    .acts { display: inline-flex; gap: 4px; justify-content: flex-end; opacity: 0; }
    .row:hover .acts, .row.cur .acts { opacity: 1; }
    .mini { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.05); }
    .mini.gold { border-color: rgba(216,183,91,.6); color: #f3dc94; }
    .mini:hover { background: rgba(216,183,91,.22); }
    .empty { padding: 26px 12px; text-align: center; opacity: .6; }
    .err { margin: 0 10px 8px; padding: 8px 10px; border-radius: 8px; background: rgba(220,70,70,.12); border: 1px solid rgba(220,70,70,.4); color: #ffb4b4; display: flex; gap: 10px; align-items: center; justify-content: space-between; }
    .linkbtn { border: 0; background: transparent; color: #f3dc94; text-decoration: underline; padding: 2px 4px; display: inline-flex; gap: 4px; align-items: center; }
    .foot { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 10px; border-top: 1px solid rgba(216,183,91,.16); background: rgba(0,0,0,.25); }
    .sel { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .selpath { font-family: var(--mono, monospace); font-size: 11px; opacity: .7; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
    .footbtns { display: flex; gap: 8px; flex: none; }
    .footbtns.end { justify-content: flex-end; margin-top: 14px; }
    .btn { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 9px; border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.05); font-weight: 600; white-space: nowrap; }
    .btn:hover:not(:disabled) { border-color: rgba(216,183,91,.6); }
    .btn.primary { background: linear-gradient(135deg, #e6c765, #b8932f); border-color: #e6c765; color: #1a1404; }
    .btn.small { height: 28px; padding: 0 10px; }
    .create { padding: 12px 16px 16px; overflow: auto; min-height: 0; }
    .create h4 { margin: 8px 0 12px; font-size: 14px; letter-spacing: .02em; color: #f3dc94; }
    .lbl { margin: 12px 0 5px; font-size: 9.5px; letter-spacing: .14em; text-transform: uppercase; color: rgba(216,183,91,.75); font-weight: 700; }
    .field { width: 100%; height: 34px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.14); background: rgba(0,0,0,.35); color: inherit; font: inherit; }
    .hint { margin-top: 5px; font-size: 11px; opacity: .65; overflow-wrap: anywhere; }
    .hint.bad { color: #ff9c9c; opacity: 1; }
    .hint.warn { color: #f3dc94; opacity: 1; }
    code { font-family: var(--mono, monospace); font-size: 11px; color: #e8cf86; }
    .tpls { display: flex; flex-wrap: wrap; gap: 6px; }
    .tpl { padding: 6px 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,.15); background: rgba(255,255,255,.04); }
    .tpl.on { border-color: #e6c765; background: rgba(216,183,91,.2); color: #f3dc94; }
    .rootrow { display: flex; gap: 8px; align-items: center; }
    .rootval { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 7px 10px; border-radius: 8px; background: rgba(0,0,0,.3); border: 1px solid rgba(255,255,255,.08); }
    .back { margin-bottom: 2px; }
    @media (max-width: 680px) {
      .shell { grid-template-columns: minmax(0,1fr); grid-template-rows: auto minmax(0,1fr); border-radius: 10px; }
      .side { border-right: 0; border-bottom: 1px solid rgba(216,183,91,.14); max-height: 38vh; }
      .shell:not(.tree-open) .side .tree, .shell:not(.tree-open) .side .sh-folders { display: none; }
      .devices { flex-direction: row; overflow-x: auto; padding-bottom: 8px; scrollbar-width: none; }
      .dev { flex: 0 0 auto; max-width: 70vw; }
      .treebtn { display: inline-flex; }
      .toolbar { flex-wrap: wrap; }
      .pathbar { flex: 1 1 100%; order: 9; }
      .filter { flex: 0 0 112px; }
      .row { grid-template-columns: 20px minmax(0,1fr) auto; }
      .row .meta, .row .acts { display: none; }
      .row.cur .acts { display: inline-flex; grid-column: 1 / -1; justify-content: flex-start; padding-left: 28px; }
      .foot { flex-direction: column; align-items: stretch; }
      .footbtns { justify-content: stretch; }
      .footbtns .btn { flex: 1; justify-content: center; }
      .tb { width: 34px; height: 34px; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-workspace-explorer": IbWorkspaceExplorer;
  }
}
