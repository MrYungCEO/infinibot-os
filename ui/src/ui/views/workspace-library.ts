/**
 * App Builder › Library (<ib-ws-library>): styles, components, motion and photos
 * that go straight into the open app. Sits where the agent chat is, next to the
 * live preview, so every change is visible at once. The host (views/workspace.ts)
 * reloads the preview on `library-changed`.
 */
import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import {
  COMPONENT_CATEGORIES,
  dominantColours,
  ENTRANCE_ROLES,
  HOVER_ROLES,
  jobText,
  libraryImage,
  licenceTone,
  pageLabel,
  selectedItemId,
  selectionLabel,
  surprisePreset,
  type BrandMatchView,
  type LibraryAppImage,
  type LibraryAppView,
  type LibraryChange,
  type LibraryComponent,
  type LibraryJob,
  type LibraryKey,
  type LibraryPack,
  type LibraryPhoto,
  type LibraryPlace,
  type LibraryPreset,
  type LibrarySelection,
  type LibraryStatus,
  type LibraryTab,
} from "../controllers/workspace-library.js";
import { forgeSrc } from "../controllers/workspace-forge.js";
import type { GatewayBrowserClient } from "../gateway.js";
import { icons } from "../icons.js";
import { forgeBaseStyles } from "./workspace-forge-styles.js";
import { libraryStyles } from "./workspace-library-styles.js";

const TAB_KEY = "infinibot.workspace.library.tab";
const TABS: Array<{ id: LibraryTab; label: string; icon: TemplateResult }> = [
  { id: "themes", label: "Themes", icon: icons.palette },
  { id: "components", label: "Components", icon: icons.puzzle },
  { id: "motion", label: "Motion", icon: icons.activity },
  { id: "media", label: "Media", icon: icons.image },
];
const LEVELS = [
  { id: "all", label: "Any strength" },
  { id: "subtle", label: "Quiet" },
  { id: "medium", label: "Balanced" },
  { id: "bold", label: "Eye-catching" },
];
const SHAPES = [
  { id: "card", label: "Standard" },
  { id: "hero", label: "Wide" },
  { id: "avatar", label: "Square" },
];

type Fill = { image: LibraryAppImage; query: string; photo: LibraryPhoto | null; busy: boolean; error: string | null; skip: boolean };
type MotionTarget = { itemId?: string; selector?: string; label: string; page: string };

@customElement("ib-ws-library")
export class IbWsLibrary extends LitElement {
  static override styles = [forgeBaseStyles, libraryStyles];

  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property() appId = "";
  @property() appName = "";
  @property() page = "/";
  @property({ attribute: false }) ticket: string | null = null;
  @property({ attribute: false }) selection: LibrarySelection | null = null;
  @property({ type: Boolean }) picking = false;

  @state() private tab: LibraryTab = "themes";
  @state() private online: boolean | null = null;
  @state() private installed = true;
  @state() private starting = false;
  @state() private app: LibraryAppView | null = null;
  @state() private keys: LibraryKey[] = [];
  @state() private ideas: { q: string; items: LibraryPhoto[] | null } | null = null;
  @state() private working: string | null = null;
  @state() private toast: { text: string; error?: boolean; undo?: boolean; show?: boolean } | null = null;
  @state() private manage = false;

  @state() private packs: LibraryPack[] | null = null;
  @state() private modes: Record<string, "light" | "dark"> = {};
  @state() private brand: BrandMatchView | null = null;
  @state() private brandBusy = false;
  @state() private useBrand = true;

  @state() private q = "";
  @state() private category = "";
  @state() private freeOnly = false;
  @state() private results: LibraryComponent[] | null = null;
  @state() private searchError: string | null = null;
  @state() private place: LibraryPlace = "end";
  @state() private open: LibraryComponent | null = null;
  @state() private openUrl: string | null = null;
  @state() private openError: string | null = null;

  @state() private presets: { entrance: LibraryPreset[]; hover: LibraryPreset[] } | null = null;
  @state() private motionKind: "entrance" | "hover" = "entrance";
  @state() private motionRole = "all";
  @state() private motionLevel = "all";
  @state() private motionPick: { id: string; role: string } | null = null;
  @state() private motionUrl: string | null = null;
  @state() private motionError: string | null = null;
  @state() private target: MotionTarget | null = null;

  @state() private photoQ = "";
  @state() private shape = "card";
  @state() private photos: LibraryPhoto[] | null = null;
  @state() private unchecked = false;
  @state() private photoError: string | null = null;
  @state() private searching = false;
  @state() private photo: LibraryPhoto | null = null;
  @state() private job: LibraryJob | null = null;
  @state() private images: LibraryAppImage[] | null = null;
  @state() private fills: Fill[] | null = null;
  @state() private replaceId = "";

  private searchSeq = 0;
  private photoSeq = 0;
  private debounce = 0;
  private toastTimer = 0;
  private sheetReturn: HTMLElement | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    try {
      const t = (new URLSearchParams(location.search).get("library") || localStorage.getItem(TAB_KEY)) as LibraryTab | null;
      if (t && TABS.some((x) => x.id === t)) this.tab = t;
    } catch {
      /* no storage */
    }
    window.addEventListener("message", this.onFrame);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("message", this.onFrame);
    clearTimeout(this.debounce);
    clearTimeout(this.toastTimer);
  }

  override willUpdate(ch: PropertyValues<this>): void {
    if (ch.has("appId") || (ch.has("client") && !this.app)) {
      this.app = null;
      this.images = null;
      this.ideas = null;
      this.fills = null;
      this.brand = null;
      this.target = null;
      this.motionUrl = null;
      void this.loadStatus();
    }
    if (ch.has("selection") && this.selection && ch.get("selection") !== undefined) this.onPicked(this.selection);
  }

  // ── requests ─────────────────────────────────────────────────────

  private async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.client) throw new Error("Not connected");
    try {
      return (await this.client.request<T>(`workspace.library.${method}`, { directoryId: this.appId, ...params })) as T;
    } catch (err) {
      if ((err as { code?: string }).code === "LIBRARY_OFFLINE" || /design library is not running/i.test(String((err as Error)?.message))) this.online = false;
      throw err;
    }
  }
  private msg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  private async loadStatus(): Promise<void> {
    if (!this.client || !this.appId) return;
    const id = this.appId;
    try {
      const s = await this.call<LibraryStatus>("status");
      if (id !== this.appId) return;
      this.online = s.online;
      this.installed = s.installed;
      this.keys = s.keys;
      this.app = s.app;
      if (s.online) this.ensureTab();
    } catch (err) {
      this.say(this.msg(err), { error: true });
    }
  }

  private start = async (): Promise<void> => {
    this.starting = true;
    try {
      await this.call("start");
      await this.loadStatus();
    } catch (err) {
      this.say(this.msg(err), { error: true });
    } finally {
      this.starting = false;
    }
  };

  private setTab(tab: LibraryTab): void {
    this.tab = tab;
    this.manage = false;
    this.open = null;
    try {
      localStorage.setItem(TAB_KEY, tab);
    } catch {
      /* no storage */
    }
    this.ensureTab();
  }

  private ensureTab(): void {
    if (!this.online) return;
    if (!this.packs) void this.loadPacks();
    if (this.tab === "components" && !this.results) void this.search();
    if (this.tab === "motion") {
      if (!this.presets) void this.loadPresets();
      if (!this.motionUrl) void this.loadBoard();
    }
    if (this.tab === "media" && !this.images && this.app?.supported) void this.scan();
  }

  private async loadPacks(): Promise<void> {
    try {
      this.packs = (await this.call<{ packs: LibraryPack[] }>("packs")).packs;
    } catch (err) {
      this.say(this.msg(err), { error: true });
    }
  }

  /** Every change: run it, keep the new state, tell the host to show it. */
  private async change(label: string, method: string, params: Record<string, unknown>, done: (r: { selector?: string }) => LibraryChange): Promise<boolean> {
    if (this.working) return false;
    this.working = label;
    try {
      const r = await this.call<{ app: LibraryAppView; selector?: string }>(method, { page: this.page || "/", ...params });
      this.app = r.app;
      const c = done(r);
      this.say(c.label, { undo: true, show: true });
      this.dispatchEvent(new CustomEvent("library-changed", { detail: c, bubbles: true, composed: true }));
      return true;
    } catch (err) {
      this.say(this.msg(err), { error: true });
      return false;
    } finally {
      this.working = null;
    }
  }

  private undo = async (): Promise<void> => {
    if (this.working) return;
    this.working = "Undoing";
    try {
      const r = await this.call<{ label: string | null; skipped: string[]; app: LibraryAppView }>("undo");
      this.app = r.app;
      this.images = null;
      this.ideas = null;
      this.say(r.label ? (r.skipped.length ? `Undone, but ${r.skipped.join(", ")} was edited since, so it stayed as it is.` : `Undone: ${r.label}`) : "Nothing to undo", {});
      this.dispatchEvent(new CustomEvent("library-changed", { detail: { label: "Undone" }, bubbles: true, composed: true }));
      this.ensureTab();
    } catch (err) {
      this.say(this.msg(err), { error: true });
    } finally {
      this.working = null;
    }
  };

  private say(text: string, opts: { error?: boolean; undo?: boolean; show?: boolean }): void {
    this.toast = { text, ...opts };
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toast = null), opts.error ? 9000 : 6500);
  }
  private emit(name: string, detail: unknown = null): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  // ── picking a place on the page ──────────────────────────────────

  private onPicked(sel: LibrarySelection): void {
    const itemId = selectedItemId(sel);
    if (this.tab === "motion") {
      const item = this.app?.items?.find((i) => i.id === itemId);
      this.target = item ? { itemId: item.id, label: item.name, page: item.page } : { selector: sel.selector, label: selectionLabel(sel), page: this.page || "/" };
      this.motionUsesTarget();
    } else if (this.place === "end" || this.place === "start") this.place = "after";
    if (this.picking) this.emit("library-picked");
  }

  private anchor(): Record<string, unknown> {
    if ((this.place === "before" || this.place === "after") && this.selection) return { mode: this.place, selector: this.selection.selector };
    return { mode: this.place === "start" ? "start" : "end" };
  }

  private renderPlace(): TemplateResult {
    const near = this.place === "before" || this.place === "after";
    return html`
      <div class="place">
        <div class="row">
          <span class="label grow clip where">Where on ${pageLabel(this.page || "/")}</span>
          ${near && this.selection
            ? html`<button class="link" @click=${() => (this.place = this.place === "after" ? "before" : "after")}>${this.place === "after" ? "Put above instead" : "Put below instead"}</button>`
            : nothing}
        </div>
        <div class="seg" role="group" aria-label="Where to add it">
          <button class=${this.place === "start" ? "on" : ""} aria-pressed=${String(this.place === "start")} @click=${() => (this.place = "start")}>Top</button>
          <button class=${this.place === "end" ? "on" : ""} aria-pressed=${String(this.place === "end")} @click=${() => (this.place = "end")}>Bottom</button>
          <button class=${near ? "on" : ""} aria-pressed=${String(near)} title="Click a spot in the preview" @click=${() => { this.place = "after"; this.emit("library-pick", { on: true }); }}>
            ${icons.target}${this.picking ? "Click the page" : near && this.selection ? html`<span class="clip" style="max-width:150px">${this.place === "after" ? "Below" : "Above"} ${selectionLabel(this.selection)}</span>` : "Pick a spot"}
          </button>
        </div>
      </div>
    `;
  }

  // ── themes ───────────────────────────────────────────────────────

  private modeOf(p: LibraryPack): "light" | "dark" {
    const have = Object.keys(p.swatches ?? {}) as Array<"light" | "dark">;
    const applied = this.app?.theme?.id === p.id ? this.app.theme.mode : null;
    const want = this.modes[p.id] ?? applied ?? p.defaultMode ?? "light";
    return have.includes(want) ? want : (have[0] ?? "light");
  }

  private async applyTheme(p: LibraryPack, mode: "light" | "dark", brand?: string | null): Promise<void> {
    const ok = await this.change(`Applying ${p.name}`, "theme", { id: p.id, mode, ...(brand ? { brand } : {}) }, () => ({ label: `${p.name} applied` }));
    if (ok) {
      this.motionUrl = null;
    }
  }

  private async matchBrand(colours?: string[]): Promise<void> {
    this.brandBusy = true;
    try {
      this.brand = await this.call<BrandMatchView>("brand", colours ? { colours } : {});
      if (!this.brand.colours.length) this.say("No brand colour found in this app. Add your logo instead.", { error: true });
    } catch (err) {
      this.say(this.msg(err), { error: true });
    } finally {
      this.brandBusy = false;
    }
  }

  private onLogo = async (e: Event): Promise<void> => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      const k = Math.min(1, 120 / Math.max(img.naturalWidth || 120, img.naturalHeight || 120));
      c.width = Math.max(1, Math.round((img.naturalWidth || 120) * k));
      c.height = Math.max(1, Math.round((img.naturalHeight || 120) * k));
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0, c.width, c.height);
      const colours = dominantColours(g.getImageData(0, 0, c.width, c.height).data);
      if (!colours.length) throw new Error("No clear colour in this picture. Try a logo with colour.");
      await this.matchBrand(colours);
    } catch (err) {
      this.say(/decode|source image/i.test(this.msg(err)) ? "This file is not a picture we can read." : this.msg(err), { error: true });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  private renderThemes(): TemplateResult {
    const theme = this.app?.theme ?? null;
    const rank = new Map((this.brand?.matches ?? []).map((m, i) => [m.id, { ...m, i }]));
    const list = [...(this.packs ?? [])].sort((a, b) => (rank.get(a.id)?.i ?? 99) - (rank.get(b.id)?.i ?? 99));
    const matched = rank.size > 0;
    return html`
      <div class="scroll">
        <section class="brand" data-testid="library-brand">
          ${matched && this.brand
            ? html`
                <div class="row">
                  <h3 class="grow">Best fits for your colours</h3>
                  <button class="link" @click=${() => (this.brand = null)}>Clear</button>
                </div>
                <div class="dots">
                  ${this.brand.colours.map(
                    (c, i) => html`<button class="dot ${i === 0 ? "on" : ""}" style="background:${c}" aria-label="Use ${c} as the main colour" title=${c}
                      @click=${() => void this.matchBrand([c, ...this.brand!.colours.filter((x) => x !== c)])}></button>`,
                  )}
                  <span class="label" style="margin-left:4px">${this.brand.from === "logo" ? "from your logo" : "from your app"}</span>
                </div>
                <label class="row label" style="cursor:pointer;min-height:28px">
                  <input type="checkbox" role="switch" class="sw" .checked=${this.useBrand} @change=${(e: Event) => (this.useBrand = (e.target as HTMLInputElement).checked)} />
                  Use my colour for buttons and links
                </label>
              `
            : html`
                <div>
                  <h3>Match my brand</h3>
                  <p class="hint" style="margin-top:4px">We look at your colours and put the styles that suit them first.</p>
                </div>
                <div class="row" style="flex-wrap:wrap">
                  <button class="btn gold" ?disabled=${this.brandBusy || !this.app?.supported} data-testid="library-brand-detect" @click=${() => void this.matchBrand()}>
                    ${this.brandBusy ? html`<span class="spin"></span>` : icons.palette}Use my app's colours
                  </button>
                  <button class="btn" ?disabled=${this.brandBusy || !this.app?.supported} @click=${() => this.renderRoot.querySelector<HTMLInputElement>("#logo")?.click()}>${icons.upload}Add a logo</button>
                </div>
              `}
          <input id="logo" class="sr" type="file" accept="image/*" aria-label="Logo picture" tabindex="-1" @change=${this.onLogo} />
        </section>
        <div class="packs" data-testid="library-packs">
          ${!this.packs ? this.skeletons(6, "230px") : list.map((p) => this.renderPack(p, theme, rank.get(p.id) ?? null))}
        </div>
      </div>
    `;
  }

  private renderPack(p: LibraryPack, theme: LibraryAppView["theme"], match: { mode: "light" | "dark"; reason: string; brand: string } | null): TemplateResult {
    const on = theme?.id === p.id;
    const mode = match && !this.modes[p.id] ? match.mode : this.modeOf(p);
    const s = p.swatches?.[mode] ?? {};
    const both = Object.keys(p.swatches ?? {}).length > 1;
    const img = mode === p.defaultMode ? libraryImage(p.preview, this.ticket) : null;
    const same = on && theme?.mode === mode;
    const brand = match && this.useBrand ? match.brand : null;
    const main = brand ?? s.brand;
    const mini = html`
      <span class="mini" style="background:${s.canvas};color:${s.ink}">
        <b style="font-family:'${p.fonts?.display ?? "Inter"}',${/fraunces|serif|playfair|newsreader/i.test(p.fonts?.display ?? "") ? "Georgia,serif" : "system-ui,sans-serif"}">${p.name}</b>
        <span class="sws">${[main, s["brand-2"], s.accent, s.surface, s.ink].map((c) => html`<i style="background:${c}"></i>`)}</span>
        <span class="ctas"><i style="background:${main};color:${s.canvas}">Get started</i><i style="border:1px solid ${s.line};background:${s.surface}">Learn more</i></span>
        <span class="card" style="background:${s.surface};border:1px solid ${s.line}"><small style="color:${s["ink-muted"]}">Revenue today</small><strong>$18,572</strong></span>
      </span>
    `;
    const go = () => void this.applyTheme(p, mode, brand);
    return html`
      <article class="pack ${on ? "on" : ""}" data-pack=${p.id}>
        <button class="shot" aria-label="Apply ${p.name}" ?disabled=${Boolean(this.working) || !this.app?.supported} @click=${go}>
          ${mini}
          ${img ? html`<img src=${img} alt="" loading="lazy" @error=${(e: Event) => (e.target as HTMLElement).remove()} />` : nothing}
        </button>
        <div class="meta">
          <div>
            <h3 class="row"><span class="grow">${p.name}</span>${on ? html`<span class="tag">${icons.check}In use</span>` : nothing}</h3>
            <p class="hint" style="font-size:13px;margin-top:2px">${match ? match.reason : (p.description.split(/(?<=\.)\s/)[0] ?? "")}</p>
          </div>
          <div class="row">
            ${same && (theme?.brand ?? null) === brand
              ? html`<button class="btn grow" ?disabled=${Boolean(this.working)} @click=${() => void this.change("Removing the style", "theme", { id: "" }, () => ({ label: "Back to your own look" })).then(() => (this.motionUrl = null))}>Remove</button>`
              : html`<button class="btn ${match ? "gold" : ""} grow" ?disabled=${Boolean(this.working) || !this.app?.supported} data-testid="library-apply" @click=${go}>${this.working === `Applying ${p.name}` ? html`<span class="spin"></span>Applying` : "Apply"}</button>`}
            ${both
              ? html`<button class="btn" aria-label="Show ${p.name} in ${mode === "dark" ? "light" : "dark"}" @click=${() => (this.modes = { ...this.modes, [p.id]: mode === "dark" ? "light" : "dark" })}>${mode === "dark" ? "Dark" : "Light"}</button>`
              : nothing}
          </div>
        </div>
      </article>
    `;
  }

  // ── components ───────────────────────────────────────────────────

  private async search(): Promise<void> {
    const seq = ++this.searchSeq;
    this.results = null;
    this.searchError = null;
    try {
      const r = await this.call<{ results: LibraryComponent[] }>("components", { q: this.q.trim(), category: this.category, ...(this.freeOnly ? { license: "free" } : {}) });
      if (seq === this.searchSeq) this.results = r.results;
    } catch (err) {
      if (seq === this.searchSeq) {
        this.results = [];
        this.searchError = this.msg(err);
      }
    }
  }
  private onSearch = (e: Event): void => {
    this.q = (e.target as HTMLInputElement).value;
    this.results = null;
    this.searchSeq++;
    clearTimeout(this.debounce);
    this.debounce = window.setTimeout(() => void this.search(), 420);
  };

  private async peek(c: LibraryComponent, from: HTMLElement | null): Promise<void> {
    this.sheetReturn = from;
    this.open = c;
    this.openUrl = null;
    this.openError = null;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".sheet-head button")?.focus());
    try {
      const r = await this.call<{ url: string }>("preview", { kind: "component", id: c.id });
      if (this.open?.id === c.id) this.openUrl = forgeSrc(r.url, this.ticket);
    } catch (err) {
      if (this.open?.id === c.id) this.openError = this.msg(err);
    }
  }
  private closeSheet(): void {
    this.open = null;
    this.manage = false;
    this.sheetReturn?.focus();
    this.sheetReturn = null;
  }

  private async add(c: LibraryComponent): Promise<void> {
    const ok = await this.change(`Adding ${c.name}`, "insert", { component: c.id, anchor: this.anchor() }, (r) => ({ selector: r.selector, label: `${this.nice(c.name)} added` }));
    if (ok) this.open = null;
  }

  private licence(c: LibraryComponent): TemplateResult {
    const l = licenceTone(c);
    return html`<span class="lic ${l.free ? "" : "warn"}" title="${c.license}. ${l.hint}">${l.free ? icons.check : icons.alert}${l.label}</span>`;
  }

  private renderComponents(): TemplateResult {
    const busy = (c: LibraryComponent) => this.working === `Adding ${c.name}`;
    const wide = new Set(["hero", "pricing", "footer", "testimonial", "cta", "bento", "stats", "faq"]);
    return html`
      <div class="scroll flush">
      <div class="tools">
        <div class="search">
          ${icons.search}
          <input type="search" aria-label="Search components" placeholder="Search, for example: price table" .value=${this.q} @input=${this.onSearch} data-testid="library-search" />
        </div>
        <div class="chips" role="group" aria-label="Kind">
          ${COMPONENT_CATEGORIES.map(
            (c) => html`<button class="chip ${this.category === c.id && (c.id || !this.q.trim()) ? "on" : ""}" aria-pressed=${String(this.category === c.id && Boolean(c.id || !this.q.trim()))} @click=${() => { this.category = c.id; if (!c.id) this.q = ""; void this.search(); }}>${c.label}</button>`,
          )}
        </div>
      </div>
      <div class="inner">
        <div class="row" style="margin-bottom:12px">
          <span class="label grow" aria-live="polite">${this.results ? `${this.results.length} ${this.results.length === 1 ? "result" : "results"}` : this.q.trim() ? `Searching for ${this.q.trim()}` : "Getting components"}</span>
          <label class="row label" style="cursor:pointer;min-height:32px"><input type="checkbox" role="switch" class="sw" .checked=${this.freeOnly} @change=${(e: Event) => { this.freeOnly = (e.target as HTMLInputElement).checked; void this.search(); }} />Open licence only</label>
        </div>
        ${this.results && !this.results.length
          ? html`<div class="center"><span class="badge">${icons.search}</span><h3>${this.searchError ? "Search did not work" : "Nothing found"}</h3><p class="hint">${this.searchError ?? "Try a simpler word, or pick a kind above."}</p>
              <button class="btn" @click=${() => { this.q = ""; this.category = ""; void this.search(); }}>${this.searchError ? "Try again" : "Show popular"}</button></div>`
          : html`<div class="grid" data-testid="library-components">
              ${!this.results
                ? this.skeletons(6, "190px")
                : this.results.map((c, i) => {
                    const src = libraryImage(c.preview, this.ticket);
                    return html`<article class="comp ${i === 0 && wide.has(c.category ?? "") ? "wide" : ""}" data-component=${c.id}>
                      <button class="shot" aria-label="See ${c.name} live" @click=${(e: Event) => void this.peek(c, e.currentTarget as HTMLElement)}>
                        ${src ? html`<img src=${src} alt="" loading="lazy" />` : nothing}<span class="peek">${icons.play}See it live</span>
                      </button>
                      <div class="meta"><div><strong>${this.nice(c.name)}</strong>${this.licence(c)}</div>
                        <button class="btn gold" aria-label="Add ${c.name}" ?disabled=${Boolean(this.working) || !this.app?.supported} data-testid="library-add" @click=${() => void this.add(c)}>${busy(c) ? html`<span class="spin" style="border-color:rgba(26,19,5,.25);border-top-color:#1a1305"></span>` : icons.plus}Add</button>
                      </div>
                    </article>`;
                  })}
            </div>`}
      </div>
      </div>
      ${this.renderPlace()}
      ${this.open ? this.renderPeek(this.open) : nothing}
    `;
  }

  /** "PricingTable" → "Pricing table". */
  private nice(name: string): string {
    const s = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[-_]/g, " ");
    return s.split(" ").map((w, i) => (i && !/^[A-Z]{2,}$/.test(w) ? w.toLowerCase() : w)).join(" ");
  }

  private renderPeek(c: LibraryComponent): TemplateResult {
    return html`
      <div class="sheet" role="dialog" aria-label=${c.name} @keydown=${(e: KeyboardEvent) => e.key === "Escape" && this.closeSheet()}>
        <div class="sheet-head"><button class="btn quiet" @click=${() => this.closeSheet()}>${icons.arrowLeft}Back</button><h3 class="clip">${this.nice(c.name)}</h3>${this.licence(c)}</div>
        <div class="stage" data-testid="library-live">
          ${this.openUrl ? html`<iframe title="${c.name} live" src=${this.openUrl} @load=${this.fitStage}></iframe>` : nothing}
          ${this.openUrl ? nothing : html`<div class="busy">${this.openError ? html`<span>${this.openError}</span>` : html`<span class="spin"></span>Building a live view`}</div>`}
        </div>
        ${this.renderPlace()}
        <div class="sheet-foot" style="border-top:0;padding-top:0">
          <div class="row">
            <span class="label grow clip">${c.library === "kit" ? "Wears your app's style" : `From ${c.library}`}${c.sourceUrl && /^https?:/.test(c.sourceUrl) ? html`, <a href=${c.sourceUrl} target="_blank" rel="noopener" style="color:inherit">source</a>` : nothing}</span>
            <button class="btn gold" ?disabled=${Boolean(this.working) || !this.app?.supported} data-testid="library-add-live" @click=${() => void this.add(c)}>${this.working ? html`<span class="spin"></span>` : icons.plus}Add to app</button>
          </div>
        </div>
      </div>
    `;
  }
  /** The live view is a desktop page scaled to the panel width. */
  private fitStage = (): void => {
    const stage = this.renderRoot.querySelector<HTMLElement>(".stage");
    const f = stage?.querySelector("iframe");
    if (!stage || !f) return;
    const w = innerWidth <= 600 ? 390 : 1080;
    const k = stage.clientWidth / w;
    f.style.width = `${w}px`;
    f.style.height = `${stage.clientHeight / k}px`;
    f.style.transform = `scale(${k})`;
  };

  // ── motion ───────────────────────────────────────────────────────

  private async loadPresets(): Promise<void> {
    try {
      const r = await this.call<{ entrance: { presets: LibraryPreset[] }; hover: { presets: LibraryPreset[] } | null }>("presets");
      this.presets = { entrance: r.entrance.presets, hover: r.hover?.presets ?? [] };
    } catch (err) {
      this.motionError = this.msg(err);
    }
  }
  private async loadBoard(): Promise<void> {
    this.motionError = null;
    try {
      const r = await this.call<{ url: string }>("preview", { kind: "motion" });
      this.motionUrl = forgeSrc(r.url, this.ticket);
    } catch (err) {
      this.motionError = this.msg(err);
    }
  }
  private board(): HTMLIFrameElement | null {
    return this.renderRoot.querySelector<HTMLIFrameElement>("iframe.board");
  }
  private syncBoard(): void {
    this.board()?.contentWindow?.postMessage({ type: "ib-library:motion", filter: { kind: this.motionKind, role: this.motionRole, level: this.motionLevel, pick: this.motionPick?.id ?? null } }, "*");
  }
  private onFrame = (e: MessageEvent): void => {
    const d = e.data as { type?: string; id?: string; role?: string } | null;
    if (!d?.type?.startsWith("ib-library:")) return;
    if (e.source && e.source === this.board()?.contentWindow) {
      if (d.type === "ib-library:motion-ready") this.syncBoard();
      if (d.type === "ib-library:motion-pick" && d.id) this.motionPick = { id: d.id, role: d.role ?? "card" };
    }
    if (d.type === "ib-library:preview-error" && e.source === this.renderRoot.querySelector<HTMLIFrameElement>(".stage iframe")?.contentWindow)
      this.openError = "This one needs data to show. You can still add it and ask the agent to fill it.";
  };
  override updated(ch: PropertyValues): void {
    if (["motionKind", "motionRole", "motionLevel", "motionPick"].some((k) => ch.has(k))) this.syncBoard();
    if (ch.has("motionUrl") && !this.motionUrl && this.tab === "motion" && this.online && !this.motionError) void this.loadBoard();
  }

  private setKind(kind: "entrance" | "hover"): void {
    this.motionKind = kind;
    this.motionRole = kind === "hover" ? "card" : "all";
    this.motionPick = null;
    this.motionUsesTarget();
  }
  private motionUsesTarget(): void {
    const cur = this.currentMotion();
    if (this.motionKind === "entrance") this.motionPick = cur?.entrance ? { id: cur.entrance, role: "all" } : null;
    else if (cur?.hover) {
      this.motionPick = cur.hover;
      this.motionRole = cur.hover.role;
    }
  }
  private currentMotion() {
    const t = this.target;
    if (!t) return null;
    return t.itemId ? (this.app?.items?.find((i) => i.id === t.itemId) ?? null) : (this.app?.motions?.find((m) => m.selector === t.selector && m.page === t.page) ?? null);
  }
  private surprise(): void {
    const style = this.packs?.find((p) => p.id === this.app?.theme?.id)?.hoverStyle ?? null;
    const p = surprisePreset(this.presets?.[this.motionKind] ?? [], this.motionRole, style, this.motionPick?.id ?? null);
    if (p) this.motionPick = { id: p.id, role: this.motionRole === "all" ? (p.roles[0] ?? "card") : this.motionRole };
  }
  private async applyMotion(remove = false): Promise<void> {
    const t = this.target;
    if (!t || (!this.motionPick && !remove)) return;
    const name = this.presets?.[this.motionKind].find((p) => p.id === this.motionPick?.id)?.name ?? "Motion";
    const value = remove ? "" : this.motionPick!.id;
    await this.change(
      "Adding motion",
      "motion",
      { page: t.page, ...(t.itemId ? { itemId: t.itemId } : { selector: t.selector }), ...(this.motionKind === "entrance" ? { entrance: value } : { hover: value, role: this.motionPick?.role }) },
      (r) => ({ selector: r.selector, label: remove ? `Motion removed from ${t.label}` : `${name} on ${t.label}` }),
    );
  }

  private renderMotion(): TemplateResult {
    const items = this.app?.items ?? [];
    const roles = this.motionKind === "hover" ? HOVER_ROLES : ENTRANCE_ROLES;
    const pick = this.motionPick ? this.presets?.[this.motionKind].find((p) => p.id === this.motionPick!.id) : null;
    const cur = this.currentMotion();
    const has = this.motionKind === "entrance" ? cur?.entrance : cur?.hover?.id;
    return html`
      <div class="tools">
        <div class="seg" role="group" aria-label="Kind of motion">
          <button class=${this.motionKind === "entrance" ? "on" : ""} aria-pressed=${String(this.motionKind === "entrance")} @click=${() => this.setKind("entrance")}>When it appears</button>
          <button class=${this.motionKind === "hover" ? "on" : ""} aria-pressed=${String(this.motionKind === "hover")} data-testid="library-hover" @click=${() => this.setKind("hover")}>When you point at it</button>
        </div>
        <div class="chips" role="group" aria-label="What moves">
          ${roles.map((r) => html`<button class="chip ${this.motionRole === r.id ? "on" : ""}" aria-pressed=${String(this.motionRole === r.id)} @click=${() => { this.motionRole = r.id; }}>${r.label}</button>`)}
        </div>
        <div class="row lvl">
          <select class="pick-one" aria-label="Strength" .value=${this.motionLevel} @change=${(e: Event) => (this.motionLevel = (e.target as HTMLSelectElement).value)}>
            ${LEVELS.map((l) => html`<option value=${l.id}>${l.label}</option>`)}
          </select>
          <span class="grow"></span>
          <button class="btn" ?disabled=${!this.presets} @click=${() => this.surprise()}>${icons.wand}Surprise me</button>
        </div>
      </div>
      ${this.motionUrl
        ? html`<iframe class="board" title="Motion examples" src=${this.motionUrl} data-testid="library-motion-board"></iframe>`
        : html`<div class="center">${this.motionError ? html`<span class="badge">${icons.alert}</span><h3>The examples did not load</h3><p class="hint">${this.motionError}</p><button class="btn" @click=${() => void this.loadBoard()}>Try again</button>` : html`<span class="spin"></span><p class="hint">Getting the examples ready</p>`}</div>`}
      <div class="place ${pick || this.target ? "" : "idle"}">
        <div class="row">
          <span class="label">Put it on</span>
          <select class="pick-one grow" aria-label="Section" data-testid="library-motion-target"
            @change=${(e: Event) => {
              const v = (e.target as HTMLSelectElement).value;
              const it = items.find((i) => i.id === v);
              if (it) this.target = { itemId: it.id, label: this.nice(it.name), page: it.page };
              this.motionUsesTarget();
            }}>
            <option value="" ?selected=${!this.target} disabled>Choose a section</option>
            ${items.map((i) => html`<option value=${i.id} ?selected=${this.target?.itemId === i.id}>${this.nice(i.name)}</option>`)}
            ${this.target?.selector ? html`<option value="sel" selected>${this.target.label}</option>` : nothing}
          </select>
          <button class="btn" title="Click something in the preview" @click=${() => this.emit("library-pick", { on: true })}>${icons.target}${this.picking ? "Click the page" : "Pick"}</button>
        </div>
        <div class="row">
          <span class="grow hint clip" style="font-size:14px">${pick ? html`<strong style="color:var(--fx-fg)">${pick.name}</strong> ${pick.desc}` : "Choose an effect above"}</span>
          ${has ? html`<button class="btn" ?disabled=${Boolean(this.working)} @click=${() => void this.applyMotion(true)}>Remove</button>` : nothing}
          <button class="btn gold" ?disabled=${Boolean(this.working) || !this.target || !this.motionPick || has === this.motionPick.id} data-testid="library-motion-apply" @click=${() => void this.applyMotion()}>${this.working ? html`<span class="spin"></span>` : nothing}${has && has === this.motionPick?.id ? "In use" : "Use it"}</button>
        </div>
      </div>
    `;
  }

  // ── media ────────────────────────────────────────────────────────

  private async scan(): Promise<void> {
    try {
      this.images = (await this.call<{ images: LibraryAppImage[] }>("media.images")).images;
      void this.suggest();
    } catch {
      this.images = [];
    }
  }
  /** Photos that fit this app, shown before anyone types. Only when its pages say what they are about. */
  private async suggest(): Promise<void> {
    const q = this.ideaWords()[0];
    if (!q || this.ideas || this.photos || this.searching) return;
    this.ideas = { q, items: null };
    try {
      const r = await this.call<{ items: LibraryPhoto[]; checked: boolean }>("media.search", { q, role: "card", count: 6 });
      this.ideas = { q, items: r.items };
      if (!this.photos) this.unchecked = !r.checked;
    } catch {
      this.ideas = { q, items: [] };
    }
  }
  private ideaWords(): string[] {
    return [...new Set((this.images ?? []).map((i) => i.query.split(/\s+/).slice(0, 2).join(" ")).filter((q) => q.length > 3))].slice(0, 4);
  }

  private async searchPhotos(): Promise<void> {
    const q = this.photoQ.trim();
    if (!q) return;
    const seq = ++this.photoSeq;
    this.searching = true;
    this.photo = null;
    this.photoError = null;
    this.photos = null;
    try {
      const r = await this.call<{ items: LibraryPhoto[]; checked: boolean }>("media.search", { q, role: this.shape, count: 9 });
      if (seq === this.photoSeq) {
        this.photos = r.items;
        this.unchecked = !r.checked;
      }
    } catch (err) {
      if (seq === this.photoSeq) {
        this.photos = [];
        this.photoError = this.msg(err);
      }
    } finally {
      if (seq === this.photoSeq) this.searching = false;
    }
  }
  private async generate(prompt: string): Promise<void> {
    if (!prompt.trim()) return;
    try {
      this.job = await this.call<LibraryJob>("media.generate", { prompt, role: this.shape });
      const id = this.job.id;
      while (this.isConnected && this.job && this.job.id === id && !["done", "error"].includes(this.job.status)) {
        await new Promise((r) => setTimeout(r, 1500));
        this.job = await this.call<LibraryJob>("media.job", { id });
      }
      if (this.job?.item) {
        this.photos = [this.job.item, ...(this.photos ?? [])];
        this.photo = this.job.item;
        this.job = null;
      }
    } catch (err) {
      this.job = null;
      this.say(this.msg(err), { error: true });
    }
  }
  private async usePhoto(): Promise<void> {
    if (!this.photo) return;
    const p = this.photo;
    const pick = this.replaceId ? { ref: p.ref, imageId: this.replaceId, alt: this.photoQ } : { ref: p.ref, alt: this.photoQ };
    const ok = await this.change("Adding the photo", "media.use", { picks: [pick], anchor: this.anchor() }, (r) => ({ selector: r.selector, label: "Photo added" }));
    if (ok) {
      this.photo = null;
      this.replaceId = "";
      void this.scan();
    }
  }

  private startFill(): void {
    this.fills = (this.images ?? []).filter((i) => i.missing).slice(0, 12).map((image) => ({ image, query: image.query, photo: null, busy: false, error: null, skip: false }));
    void (async () => {
      for (const f of this.fills ?? []) if (this.fills) await this.findFill(f);
    })();
  }
  private async findFill(f: Fill): Promise<void> {
    f.busy = true;
    f.error = null;
    this.requestUpdate();
    try {
      const r = await this.call<{ items: LibraryPhoto[] }>("media.search", { q: f.query, role: "card", count: 3 });
      const used = new Set((this.fills ?? []).filter((x) => x !== f).map((x) => x.photo?.ref));
      f.photo = r.items.find((i) => !used.has(i.ref)) ?? r.items[0] ?? null;
      if (!f.photo) f.error = "No photo found. Try other words.";
    } catch (err) {
      f.error = this.msg(err);
    }
    f.busy = false;
    this.requestUpdate();
  }
  private async applyFills(): Promise<void> {
    const list = (this.fills ?? []).filter((f) => f.photo && !f.skip);
    const ok = await this.change("Filling images", "media.use", { picks: list.map((f) => ({ ref: f.photo!.ref, imageId: f.image.id, alt: f.image.alt || f.query })) }, (r) => ({
      selector: r.selector,
      label: list.length === 1 ? "1 image filled" : `${list.length} images filled`,
    }));
    if (ok) {
      this.fills = null;
      void this.scan();
    }
  }

  private credit(p: LibraryPhoto): TemplateResult {
    const who = p.creator ? p.creator.slice(0, 40) : null;
    return html`${who ? (p.landing ? html`<a href=${p.landing} target="_blank" rel="noopener">${who}</a>` : who) : (p.title ?? "Photo").slice(0, 40)}<br />${p.licenceUrl ? html`<a href=${p.licenceUrl} target="_blank" rel="noopener">${p.licenceName}</a>` : p.licenceName}`;
  }

  private async askKey(k: LibraryKey): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.request("user_input.request", {
        kind: "secret",
        title: `${k.name} key`,
        prompt: `Adds ${k.name} photos to your searches. This is optional.`,
        secret: { target: "named", name: k.env, envVar: k.env, helpUrl: k.help },
      });
      this.say(`Paste the ${k.name} key in the window that opened. It is used the next time the library starts.`, {});
    } catch (err) {
      this.say(this.msg(err), { error: true });
    }
  }

  private uncheckedNote(): TemplateResult | typeof nothing {
    return this.unchecked ? html`<p class="unchk">${icons.eye}<span>Not checked for you. Look at each photo before you use it.</span></p>` : nothing;
  }
  private photoGrid(list: LibraryPhoto[], id: string): TemplateResult {
    return html`<div class="shots" data-testid=${id}>${list.map((p) => {
      const on = this.photo?.ref === p.ref;
      return html`<figure class="photo ${on ? "on" : ""}"><button class="pick" aria-pressed=${String(on)} aria-label="Choose ${p.title ?? "photo"}" @click=${() => (this.photo = on ? null : p)}><img src=${libraryImage(p.ref, this.ticket) ?? ""} alt=${p.title ?? ""} loading="lazy" /></button>${on ? html`<span class="ok">${icons.check}</span>` : nothing}<figcaption>${this.credit(p)}</figcaption></figure>`;
    })}</div>`;
  }

  private renderMedia(): TemplateResult {
    if (this.fills) return this.renderFills(this.fills);
    const missing = (this.images ?? []).filter((i) => i.missing);
    const there = (this.images ?? []).filter((i) => !i.missing);
    const none = this.photos && !this.photos.length && !this.searching;
    const ideas = this.ideas;
    const words = this.ideaWords();
    return html`
      <div class="scroll flush">
      <div class="tools">
        <form class="search" @submit=${(e: Event) => { e.preventDefault(); void this.searchPhotos(); }}>
          ${icons.search}
          <input type="search" enterkeyhint="search" aria-label="Search photos" placeholder="What should the photo show?" .value=${this.photoQ} @input=${(e: Event) => (this.photoQ = (e.target as HTMLInputElement).value)} data-testid="library-photo-search" />
          <button class="btn gold" style="height:auto" ?disabled=${this.searching || !this.photoQ.trim()}>Search</button>
        </form>
        <div class="row">
          <div class="seg grow" role="group" aria-label="Shape">${SHAPES.map((s) => html`<button type="button" class=${this.shape === s.id ? "on" : ""} aria-pressed=${String(this.shape === s.id)} @click=${() => { this.shape = s.id; if (this.photos) void this.searchPhotos(); }}>${s.label}</button>`)}</div>
          <button class="btn" ?disabled=${!this.photoQ.trim() || Boolean(this.job)} title="Make a picture on this machine" data-testid="library-generate" @click=${() => void this.generate(this.photoQ)}>${icons.sparkles}Generate instead</button>
        </div>
      </div>
      <div class="inner">
        ${this.job
          ? html`<div class="note act" role="status" data-testid="library-job"><div class="row">${this.job.status === "error" ? icons.alert : html`<span class="spin"></span>`}<strong class="grow" style="font-size:14px">${jobText(this.job)}</strong>${this.job.status === "error" ? html`<button class="btn" @click=${() => (this.job = null)}>Close</button>` : nothing}</div>
              ${this.job.status === "error" ? nothing : html`<p class="hint">Your local chat model may pause for a few minutes while the graphics card makes the picture. It comes back by itself.</p>`}</div>`
          : nothing}
        ${missing.length && !this.photos && !this.searching
          ? html`<div class="note act" data-testid="library-missing"><div><h3>${missing.length === 1 ? "1 image is missing" : `${missing.length} images are missing`} in your app</h3><p class="hint" style="margin-top:4px">We find a photo for each one from the words around it. You check them first.</p></div>
              <div><button class="btn gold" data-testid="library-fill" @click=${() => this.startFill()}>${icons.gallery}Fill missing images</button></div></div>`
          : nothing}
        ${this.searching
          ? html`<p class="label" role="status" style="margin:0 0 12px">Looking for photos and checking each one. About 10 seconds.</p><div class="shots">${[150, 190, 130, 170, 140, 180].map((h) => html`<div class="photo skel" style="height:${h}px"></div>`)}</div>`
          : none
            ? html`<div class="center"><span class="badge">${icons.image}</span><h3>${this.photoError ? "Search did not work" : "No good photo found"}</h3><p class="hint">${this.photoError ?? "Nothing matched well enough. Try simpler words, or make the picture on this machine."}</p>
                <button class="btn gold" ?disabled=${Boolean(this.job)} @click=${() => void this.generate(this.photoQ)}>${icons.sparkles}Generate instead</button></div>`
            : this.photos
              ? html`${this.uncheckedNote()}${this.photoGrid(this.photos, "library-photos")}`
              : html`${ideas?.items?.length || (ideas && !ideas.items)
                  ? html`<h3>Photos for this app</h3><p class="hint" style="margin:4px 0 12px">Free for business use. Credits are added for you when a photographer asks for one.</p>`
                  : html`<div class="center" style="padding:${missing.length ? "22px" : "48px"} 12px 16px"><span class="badge">${icons.image}</span><h3>Free photos for your app</h3><p class="hint">Type what you need. Every photo is free for business use, and credits are added for you when the photographer asks for them.</p></div>`}
                  <div class="row" style="flex-wrap:wrap;margin-bottom:14px;${ideas?.items?.length === 0 || !ideas ? "justify-content:center" : ""}">${(words.length > 1 ? words : ["coffee shop", "happy team", "city at night", "fresh food"]).map((q) => html`<button class="chip" @click=${() => { this.photoQ = q; void this.searchPhotos(); }}>${q}</button>`)}</div>
                  ${ideas && !ideas.items ? html`<div class="shots" role="status" aria-label="Looking for photos">${[150, 190, 130, 170].map((h) => html`<div class="photo skel" style="height:${h}px"></div>`)}</div>` : ideas?.items?.length ? html`${this.uncheckedNote()}${this.photoGrid(ideas.items, "library-ideas")}` : nothing}`}
        <details class="keys">
          <summary>${icons.key}<span class="grow">Add more photo sites (optional)</span>${icons.chevronDown}</summary>
          ${this.keys.map((k) => html`<div class="row"><span class="grow" style="font-size:14px">${k.name}</span>${k.set ? html`<span class="lic">${icons.check}Added</span>` : html`<button class="btn" @click=${() => void this.askKey(k)}>${icons.key}Add key</button>`}</div>`)}
          <p class="hint" style="margin-top:8px">Search works without these.</p>
        </details>
      </div>
      </div>
      ${this.photo
        ? html`
            <div class="place" style="padding-bottom:4px">
              <select class="pick-one" style="width:100%" aria-label="How to use the photo" data-testid="library-photo-target" @change=${(e: Event) => (this.replaceId = (e.target as HTMLSelectElement).value)}>
                <option value="" ?selected=${!this.replaceId}>Add as a new section</option>
                ${[...missing, ...there].map((i) => html`<option value=${i.id} ?selected=${this.replaceId === i.id}>${i.missing ? "Fill" : "Replace"}: ${i.alt || i.query} (${i.file})</option>`)}
              </select>
            </div>
            ${this.replaceId ? nothing : this.renderPlace()}
            <div class="sheet-foot" style="border-top:0"><button class="btn gold" ?disabled=${Boolean(this.working) || !this.app?.supported} data-testid="library-photo-use" @click=${() => void this.usePhoto()}>${this.working ? html`<span class="spin"></span>` : icons.plus}Use this photo</button></div>
          `
        : nothing}
    `;
  }

  private renderFills(fills: Fill[]): TemplateResult {
    const ready = fills.filter((f) => f.photo && !f.skip);
    const busy = fills.some((f) => f.busy);
    return html`
      <div class="sheet-head"><button class="btn quiet" @click=${() => (this.fills = null)}>${icons.arrowLeft}Back</button><h3>Fill missing images</h3></div>
      <div class="scroll"><div class="slots" data-testid="library-fills">
        ${fills.map(
          (f) => html`<div class="slot" style=${f.skip ? "opacity:.5" : ""}>
            <div class="frame">${f.busy ? html`<span class="spin"></span>` : f.photo ? html`<img src=${libraryImage(f.photo.ref, this.ticket) ?? ""} alt=${f.photo.title ?? ""} />` : icons.image}</div>
            <div style="display:grid;gap:7px;min-width:0">
              <form class="row" @submit=${(e: Event) => { e.preventDefault(); void this.findFill(f); }}>
                <input class="field grow" aria-label="Words for ${f.image.file}" .value=${f.query} @input=${(e: Event) => (f.query = (e.target as HTMLInputElement).value)} />
                <button class="btn icon" title="Find another photo" aria-label="Find another photo" ?disabled=${f.busy}>${icons.refresh}</button>
                <button type="button" class="btn icon quiet" title=${f.skip ? "Use it" : "Skip"} aria-label=${f.skip ? "Use it" : "Skip this image"} @click=${() => { f.skip = !f.skip; this.requestUpdate(); }}>${f.skip ? icons.plus : icons.x}</button>
              </form>
              <span class="label clip">${f.error ?? (f.photo ? html`${f.photo.creator ?? f.photo.title ?? "Photo"}, ${f.photo.licenceName}` : f.busy ? "Looking for a photo" : `On ${f.image.file}`)}</span>
            </div>
          </div>`,
        )}
      </div></div>
      <div class="sheet-foot"><button class="btn gold" ?disabled=${busy || !ready.length || Boolean(this.working)} data-testid="library-fill-apply" @click=${() => void this.applyFills()}>${this.working || busy ? html`<span class="spin"></span>` : icons.check}${busy ? "Finding photos" : `Use ${ready.length === 1 ? "this photo" : `these ${ready.length} photos`}`}</button></div>
    `;
  }

  // ── in this app ──────────────────────────────────────────────────

  private renderManage(): TemplateResult {
    const a = this.app!;
    const items = a.items ?? [];
    const ask = (name: string, file: string) =>
      this.emit("library-ask", { text: `Change the "${name}" section I added from the Library. Its text and layout are in ib-library/src/${file}. Keep the file's default export. The preview updates by itself after you save. What I want: ` });
    const doing = Boolean(this.working);
    return html`
      <div class="sheet" role="dialog" aria-label="In this app" @keydown=${(e: KeyboardEvent) => e.key === "Escape" && this.closeSheet()}>
        <div class="sheet-head"><button class="btn quiet" @click=${() => this.closeSheet()}>${icons.arrowLeft}Back</button><h3>In this app</h3>
          <button class="btn" ?disabled=${doing || (!items.length && !a.theme)} title="Use after editing files in ib-library/src" @click=${() => void this.change("Rebuilding", "rebuild", {}, () => ({ label: "Rebuilt" }))}>${icons.refresh}Rebuild</button></div>
        <div class="scroll">
          <h3>Style</h3>
          <ul class="list"><li><div><strong>${a.theme ? a.theme.name : "Your own look"}</strong><small>${a.theme ? `${a.theme.mode === "dark" ? "Dark" : "Light"}${a.theme.brand ? ", with your brand colour" : ""}` : "No style applied"}</small></div>
            ${a.theme ? html`<button class="btn icon quiet" title="Remove" aria-label="Remove the style" ?disabled=${doing} @click=${() => void this.change("Removing", "theme", { id: "" }, () => ({ label: "Back to your own look" }))}>${icons.trash}</button>` : nothing}</li></ul>
          <h3>Sections</h3>
          ${items.length
            ? html`<ul class="list" data-testid="library-items">${items.map((i, n) => {
                const same = items.filter((x) => x.page === i.page);
                const at = same.indexOf(i);
                const name = this.nice(i.name);
                return html`<li data-item=${i.id}><div><strong class="clip">${name}</strong><small class="clip">${pageLabel(i.page)}${i.license && i.library !== "kit" ? `, ${i.license}` : ""}</small></div>
                  <button class="btn icon quiet" title="Move up" aria-label="Move ${name} up" ?disabled=${doing || at === 0} @click=${() => void this.change("Moving", "move", { id: i.id, direction: "up" }, (r) => ({ selector: r.selector, label: `${name} moved up` }))}>${icons.arrowUp}</button>
                  <button class="btn icon quiet" title="Move down" aria-label="Move ${name} down" ?disabled=${doing || at === same.length - 1} @click=${() => void this.change("Moving", "move", { id: i.id, direction: "down" }, (r) => ({ selector: r.selector, label: `${name} moved down` }))}>${icons.arrowDown}</button>
                  <button class="btn icon quiet" title="Ask the agent to change it" aria-label="Ask the agent to change ${name}" data-n=${n} @click=${() => ask(name, i.file)}>${icons.penLine}</button>
                  <button class="btn icon quiet" title="Remove" aria-label="Remove ${name}" ?disabled=${doing} @click=${() => void this.change("Removing", "remove", { id: i.id }, () => ({ label: `${name} removed` }))}>${icons.trash}</button></li>`;
              })}</ul>`
            : html`<p class="hint" style="margin:8px 0 22px">Nothing added yet. Open Components or Media to add a section.</p>`}
          ${a.motions?.length ? html`<h3>Motion on your own sections</h3><ul class="list">${a.motions.map((m) => html`<li><div><strong class="clip">${[m.entrance, m.hover?.id].filter(Boolean).map((x) => this.nice(x!)).join(", ")}</strong><small class="clip">${m.selector}</small></div><button class="btn icon quiet" title="Remove" aria-label="Remove motion" ?disabled=${doing} @click=${() => void this.change("Removing", "remove", { id: m.id }, () => ({ label: "Motion removed" }))}>${icons.trash}</button></li>`)}</ul>` : nothing}
          ${a.credits?.length ? html`<h3>Photo credits</h3><p class="hint" style="margin-top:4px">${a.credits.some((c) => c.required) ? "Photos that need a credit are listed at the bottom of your page." : "None of these photos need a credit."}</p>
            <ul class="list">${a.credits.map((c) => html`<li><div><strong class="clip">${c.title ?? c.file}</strong><small class="clip">${c.creator ?? "Unknown"}, ${c.licenceName}</small></div>${c.landing ? html`<a class="btn icon quiet" href=${c.landing} target="_blank" rel="noopener" title="Open the photo page" aria-label="Open the photo page">${icons.externalLink}</a>` : nothing}</li>`)}</ul>` : nothing}
        </div>
      </div>
    `;
  }

  // ── shell ────────────────────────────────────────────────────────

  private skeletons(n: number, height: string): TemplateResult[] {
    return Array.from({ length: n }, () => html`<div class="skel" style="height:${height}" aria-hidden="true"></div>`);
  }

  private renderOffline(): TemplateResult {
    return html`<div class="center" data-testid="library-offline"><span class="badge">${icons.layers}</span>
      <h3>${this.installed ? "The library is not running" : "The library is not on this machine"}</h3>
      <p class="hint">${this.installed ? "Start it to browse styles, components, motion and photos. What you already added to your app keeps working." : "It comes with UI Forge. Install UI Forge on the machine that runs InfiniBot, then try again."}</p>
      <button class="btn gold" ?disabled=${this.starting} data-testid="library-start" @click=${this.installed ? this.start : () => void this.loadStatus()}>${this.starting ? html`<span class="spin"></span>Starting` : this.installed ? html`${icons.play}Start the library` : "Check again"}</button></div>`;
  }

  override render(): TemplateResult {
    const added = (this.app?.items?.length ?? 0) + (this.app?.theme ? 1 : 0) + (this.app?.motions?.length ?? 0);
    const off = this.online === false;
    return html`
      <section class="fx-panel lib" aria-label="Library" data-testid="workspace-library">
        <header class="top">
          <div class="ttl"><span class="app">${this.appName}</span><h2>Library</h2></div>
          ${this.app?.undo ? html`<button class="btn icon quiet" title="Undo: ${this.app.undo}" aria-label="Undo: ${this.app.undo}" ?disabled=${Boolean(this.working)} data-testid="library-undo" @click=${this.undo}>${icons.clockRotate}</button>` : nothing}
          <button class="btn" ?disabled=${!this.app?.supported} data-testid="library-manage" @click=${(e: Event) => { this.sheetReturn = e.currentTarget as HTMLElement; this.open = null; this.manage = true; }}>In this app${added ? html`<strong style="color:var(--fx-gold)">${added}</strong>` : nothing}</button>
          <button class="btn icon quiet" title="Close" aria-label="Close the library" @click=${() => this.emit("library-close")}>${icons.x}</button>
        </header>
        <nav class="tabs" role="tablist" aria-label="Library">
          ${TABS.map((t) => html`<button role="tab" aria-selected=${String(this.tab === t.id)} data-tab=${t.id} @click=${() => this.setTab(t.id)}>${t.icon}${t.label}</button>`)}
        </nav>
        <div class="body">
          ${this.app && !this.app.supported && !off
            ? html`<div class="note" style="margin:12px 16px 0"><p class="hint">${this.app.reason}</p><div><button class="btn" @click=${() => this.emit("library-ask", { text: "Create a simple start page (index.html) for this app." })}>${icons.sparkles}Ask the agent</button></div></div>`
            : nothing}
          ${this.online === null
            ? html`<div class="scroll"><div class="packs">${this.skeletons(6, "230px")}</div></div>`
            : off
              ? this.renderOffline()
              : this.tab === "themes"
                ? this.renderThemes()
                : this.tab === "components"
                  ? this.renderComponents()
                  : this.tab === "motion"
                    ? this.renderMotion()
                    : this.renderMedia()}
          ${this.manage && this.app ? this.renderManage() : nothing}
          ${this.toast
            ? html`<div class="toast ${this.toast.error ? "err" : ""}" role=${this.toast.error ? "alert" : "status"}>${this.toast.error ? icons.alert : icons.check}<span>${this.toast.text}</span>
                ${this.toast.show && innerWidth <= 600 ? html`<button class="btn" @click=${() => { this.toast = null; this.emit("library-show"); }}>See it</button>` : nothing}
                ${this.toast.undo ? html`<button class="btn" ?disabled=${Boolean(this.working)} @click=${this.undo}>Undo</button>` : nothing}
                ${this.toast.error ? html`<button class="btn icon quiet" aria-label="Close message" @click=${() => (this.toast = null)}>${icons.x}</button>` : nothing}</div>`
            : nothing}
        </div>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-ws-library": IbWsLibrary;
  }
}
