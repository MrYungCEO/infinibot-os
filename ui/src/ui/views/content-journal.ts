/**
 * Content Journal — Content Studio › Journal (route /content-journal,
 * folded into /content-pages?view=journal).
 *
 * A friendly niche notebook over the existing content pages: each page's
 * `features.journal` (niche, audience, angle, pillars, saved hooks, the Learn
 * lesson it came from) next to that page's newest scripts, drafts, ideas and
 * video projects. Data: content.pages.journal / content.pages.journal.set
 * (src/content/journal.ts). Nothing here is mocked: loading, empty and error
 * states reflect the real RPC result.
 *
 * Query params: ?page=<id> selects an entry, ?item=<rowId> highlights a row.
 */

import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import {
  JET_NEW_NICHE_QUESTION,
  JOURNAL_FORM_LIMITS,
  JOURNAL_SURFACES,
  contentPagesPath,
  emptyForm,
  entryTitle,
  formFromEntry,
  formToParams,
  lessonPath,
  mergeEntry,
  pickEntry,
  relativeTime,
  splitPillars,
  surfaceLabel,
  totalItems,
  validateForm,
  type JournalEntry,
  type JournalForm,
  type JournalRow,
} from "../content-journal-model";
import { navigateTo } from "../../learn/guided/engine";

type EditMode = { kind: "edit"; pageId: string } | { kind: "new" } | null;

function readQuery(): { page: string | null; item: string | null } {
  try {
    const q = new URLSearchParams(window.location.search);
    return { page: q.get("page"), item: q.get("item") };
  } catch {
    return { page: null, item: null };
  }
}

function navigate(path: string): void {
  // Base-path aware (Cloud serves the app under /app).
  navigateTo(path);
}

function errMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

@customElement("content-journal-view")
export class ContentJournalView extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;

  @state() private entries: JournalEntry[] = [];
  @state() private loading = true;
  @state() private error: string | null = null;
  @state() private selectedId: string | null = null;
  @state() private highlightItem: string | null = null;
  @state() private edit: EditMode = null;
  @state() private form: JournalForm = emptyForm();
  @state() private saving = false;
  @state() private formError: string | null = null;
  @state() private savedFlash = false;
  /** Jet is filling the niche form for the learner (jet-live-actions-1222): which field it is on. */
  @state() private agentFill: string | null = null;
  @state() private agentBusy = false;
  /** Page id Jet just saved: its card pulses + shows "Done". */
  @state() private agentDoneId: string | null = null;
  private agentDoneTimer: ReturnType<typeof setTimeout> | null = null;
  private agentRun = 0;

  private loadedFor: GatewayBrowserClient | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly onPopState = () => {
    const q = readQuery();
    if (q.page) this.selectedId = q.page;
    this.highlightItem = q.item;
  };

  override connectedCallback(): void {
    super.connectedCallback();
    const q = readQuery();
    this.selectedId = q.page;
    this.highlightItem = q.item;
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener("ib:agent-fill", this.onAgentFill);
    window.addEventListener("ib:agent-saved", this.onAgentSaved);
    if (this.client) void this.load();
  }

  override disconnectedCallback(): void {
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("ib:agent-fill", this.onAgentFill);
    window.removeEventListener("ib:agent-saved", this.onAgentSaved);
    if (this.agentDoneTimer) clearTimeout(this.agentDoneTimer);
    this.agentRun++;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.loadedFor = null;
    super.disconnectedCallback();
  }

  override updated(changed: Map<string, unknown>): void {
    if (changed.has("client") && this.client && this.loadedFor !== this.client) void this.load();
    if (changed.has("highlightItem") || changed.has("entries")) {
      const id = this.highlightItem;
      if (id) {
        const el = this.renderRoot.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`);
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
  }

  // ── Jet works in the real form, in plain sight ───────────────────────────

  private userIsTyping(): boolean {
    const a = this.renderRoot.querySelector(":focus");
    return !!a && this.edit !== null && !this.agentBusy && /^(INPUT|TEXTAREA)$/.test(a.tagName);
  }

  private reducedMotion(): boolean {
    return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  }

  private readonly onAgentFill = (e: Event) => {
    const fields = ((e as CustomEvent).detail?.fields ?? {}) as Record<string, unknown>;
    if (this.userIsTyping()) return; // never overwrite what the learner is typing
    if (this.agentDoneId) return; // already saved and highlighted: a repeat call must not reopen the form
    this.startNew();
    this.agentBusy = true;
    this.agentFill = "niche";
    void this.typeFields(fields);
  };

  private async typeFields(fields: Record<string, unknown>): Promise<void> {
    const run = ++this.agentRun;
    const order = ["niche", "audience", "angle", "pillars", "hooks"] as const;
    const text = (k: string): string => {
      const v = fields[k];
      if (Array.isArray(v)) return v.map(String).join(k === "hooks" ? "\n" : ", ");
      return typeof v === "string" ? v : "";
    };
    for (const k of order) {
      const full = text(k);
      if (!full) continue;
      this.agentFill = k;
      if (this.reducedMotion()) {
        this.form = { ...this.form, [k]: full };
        continue;
      }
      const step = Math.max(1, Math.ceil(full.length / 28));
      for (let i = step; ; i += step) {
        if (run !== this.agentRun) return;
        this.form = { ...this.form, [k]: full.slice(0, i) };
        await new Promise((r) => setTimeout(r, 32));
        if (i >= full.length) break;
      }
    }
  }

  private readonly onAgentSaved = (e: Event) => {
    const d = ((e as CustomEvent).detail ?? {}) as { pageId?: string; entry?: JournalEntry };
    void (async () => {
      const run = ++this.agentRun;
      // The form still empty (no args reached us)? Show the saved values going in, then close it.
      if (d.entry && this.agentBusy && !this.form.niche) {
        this.form = formFromEntry(d.entry);
        this.agentFill = "niche";
        await new Promise((r) => setTimeout(r, this.reducedMotion() ? 0 : 700));
        if (run !== this.agentRun) return;
      }
      await this.load();
      this.edit = null;
      this.agentBusy = false;
      this.agentFill = null;
      const id = d.pageId ?? d.entry?.page.id ?? null;
      if (!id) return;
      this.select(id);
      this.agentDoneId = id;
      if (this.agentDoneTimer) clearTimeout(this.agentDoneTimer);
      this.agentDoneTimer = setTimeout(() => (this.agentDoneId = null), 12000);
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: this.reducedMotion() ? "auto" : "smooth" });
    })();
  };

  private async load(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.loadedFor = client;
    this.loading = true;
    this.error = null;
    try {
      const res = await client.request<{ entries?: JournalEntry[] }>("content.pages.journal", {});
      this.entries = Array.isArray(res?.entries) ? res.entries : [];
    } catch (e) {
      this.error = errMessage(e);
    } finally {
      this.loading = false;
    }
  }

  private select(id: string): void {
    this.selectedId = id;
    this.highlightItem = null;
    if (this.edit?.kind === "edit" && this.edit.pageId !== id) this.edit = null;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("page", id);
      url.searchParams.delete("item");
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      /* non-fatal */
    }
    // On a phone the detail sits under the list: bring it into view.
    if (window.matchMedia?.("(max-width: 999px)").matches) {
      requestAnimationFrame(() =>
        this.renderRoot.querySelector(".cj-detail")?.scrollIntoView({ block: "start", behavior: "smooth" }),
      );
    }
  }

  private startEdit(entry: JournalEntry): void {
    this.form = formFromEntry(entry);
    this.formError = null;
    this.edit = { kind: "edit", pageId: entry.page.id };
  }

  private startNew(): void {
    this.form = emptyForm();
    this.formError = null;
    this.edit = { kind: "new" };
  }

  private cancelEdit(): void {
    this.edit = null;
    this.formError = null;
  }

  private askJet(): void {
    window.dispatchEvent(
      new CustomEvent("infinibot:jet", { detail: { action: "ask", question: JET_NEW_NICHE_QUESTION } }),
    );
  }

  private async save(e: Event): Promise<void> {
    e.preventDefault();
    const client = this.client;
    if (!client || !this.edit || this.saving) return;
    const invalid = validateForm(this.form);
    if (invalid) {
      this.formError = invalid;
      return;
    }
    this.saving = true;
    this.formError = null;
    try {
      const pageId = this.edit.kind === "edit" ? this.edit.pageId : null;
      const res = await client.request<{ entry: JournalEntry }>(
        "content.pages.journal.set",
        formToParams(this.form, pageId),
      );
      if (!res?.entry) throw new Error("The gateway did not return the saved niche.");
      this.entries = mergeEntry(this.entries, res.entry);
      // A Learn build waiting for this niche ticks its result step (learn-jet-results-1221).
      window.dispatchEvent(new CustomEvent("ib:journal-saved", { detail: { entry: res.entry } }));
      this.edit = null;
      this.select(res.entry.page.id);
      this.savedFlash = true;
      if (this.flashTimer) clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => (this.savedFlash = false), 2400);
    } catch (err) {
      this.formError = errMessage(err);
    } finally {
      this.saving = false;
    }
  }

  // ── render ────────────────────────────────────────────────────

  override render(): TemplateResult {
    return html`
      <div class="cj" data-learn-id="content-journal">
        <header class="cj-head">
          <div class="cj-head-text">
            <span class="cj-eyebrow">${icons.book} Content Journal</span>
            <h1>Your niches, in one notebook</h1>
            <p>Who each page is for, the angle you take, your pillars and saved hooks, next to the scripts, drafts, ideas and videos you are making for it.</p>
          </div>
          <div class="cj-head-actions">
            <button class="cj-btn cj-btn--gold" data-learn-id="content-journal-new" @click=${() => this.startNew()}>
              ${icons.plus} New niche
            </button>
            <button class="cj-btn" data-learn-id="content-journal-jet" @click=${() => this.askJet()}>
              ${icons.jet} Build it with Jet
            </button>
            <button class="cj-btn cj-btn--icon" title="Refresh" aria-label="Refresh" ?disabled=${this.loading} @click=${() => void this.load()}>
              <span class=${this.loading ? "cj-spin" : ""}>${icons.refresh}</span>
            </button>
          </div>
        </header>
        ${this.renderBody()}
      </div>
    `;
  }

  private renderBody(): TemplateResult {
    if (this.loading && !this.entries.length) {
      return html`<div class="cj-state" role="status">
        <span class="cj-spin">${icons.loader}</span> Loading your journal…
      </div>`;
    }
    if (this.error && !this.entries.length) {
      return html`<div class="cj-state cj-state--error" role="alert">
        <span>${icons.alertCircle}</span>
        <div>
          <b>Could not load the journal.</b>
          <p>${this.error}</p>
        </div>
        <button class="cj-btn" @click=${() => void this.load()}>${icons.refresh} Try again</button>
      </div>`;
    }
    if (this.edit?.kind === "new" && !this.entries.length) {
      return html`<div class="cj-solo">${this.renderForm(null)}</div>`;
    }
    if (!this.entries.length) return this.renderEmpty();

    const selected = pickEntry(this.entries, this.selectedId);
    return html`
      ${this.error
        ? html`<div class="cj-banner" role="alert">${icons.alertCircle} Refresh failed: ${this.error}</div>`
        : nothing}
      <div class="cj-grid">
        <aside class="cj-list" aria-label="Niches">
          <div class="cj-list-head">
            <span>${this.entries.length} ${this.entries.length === 1 ? "page" : "pages"}</span>
            <span>${this.entries.filter((e) => e.journal).length} with a niche</span>
          </div>
          ${this.entries.map((e) => this.renderCard(e, e.page.id === selected?.page.id))}
        </aside>
        <section class="cj-detail" aria-live="polite">
          ${this.edit?.kind === "new"
            ? this.renderForm(null)
            : selected
              ? this.edit?.kind === "edit" && this.edit.pageId === selected.page.id
                ? this.renderForm(selected)
                : this.renderDetail(selected)
              : nothing}
        </section>
      </div>
    `;
  }

  private renderEmpty(): TemplateResult {
    return html`
      <div class="cj-empty" data-learn-id="content-journal-empty">
        <div class="cj-empty-mark">${icons.book}</div>
        <h2>Start your Content Journal</h2>
        <p>
          A niche is the corner of the internet you make content for: who it is for, the angle only you
          take, three to six pillars you keep coming back to, and the hooks worth saving. Write it down
          once and every script, draft, idea and video for that page lines up under it.
        </p>
        <div class="cj-empty-actions">
          <button class="cj-btn cj-btn--gold" @click=${() => this.startNew()}>${icons.plus} New niche</button>
          <button class="cj-btn" @click=${() => this.askJet()}>${icons.jet} Build it with Jet</button>
        </div>
      </div>
    `;
  }

  private renderCard(entry: JournalEntry, active: boolean): TemplateResult {
    const j = entry.journal;
    const c = entry.counts;
    return html`
      <button
        class="cj-card ${active ? "is-active" : ""} ${j ? "" : "is-bare"} ${this.agentDoneId === entry.page.id ? "is-agent-done" : ""}"
        aria-pressed=${active ? "true" : "false"}
        data-page-id=${entry.page.id}
        @click=${() => this.select(entry.page.id)}
      >
        <span class="cj-card-top">
          <span class="cj-chip">${surfaceLabel(entry.page.surface)}${entry.page.handle ? html` · ${entry.page.handle}` : nothing}</span>
          ${j ? nothing : html`<span class="cj-chip cj-chip--muted">No niche yet</span>`}
          ${this.agentDoneId === entry.page.id ? html`<span class="cj-done-badge" role="status">${icons.check} Done · saved by Jet</span>` : nothing}
        </span>
        <span class="cj-card-title">${entryTitle(entry)}</span>
        ${j?.audience
          ? html`<span class="cj-card-sub">For ${j.audience}</span>`
          : j
            ? nothing
            : html`<span class="cj-card-sub">${entry.page.name}</span>`}
        <span class="cj-card-counts">
          <span title="Scripts">${icons.fileText}${c.scripts}</span>
          <span title="Drafts">${icons.penLine}${c.content}</span>
          <span title="Ideas">${icons.lightbulb}${c.ideas}</span>
          <span title="Videos">${icons.video}${c.videos}</span>
        </span>
      </button>
    `;
  }

  private renderDetail(entry: JournalEntry): TemplateResult {
    const j = entry.journal;
    const lesson = j?.lesson;
    const lessonHref = lesson ? lessonPath(lesson) : null;
    return html`
      <article class="cj-panel" data-learn-id="content-journal-detail">
        <div class="cj-detail-head">
          <div class="cj-detail-title">
            <span class="cj-chip">${surfaceLabel(entry.page.surface)}${entry.page.handle ? html` · ${entry.page.handle}` : nothing}</span>
            <h2>${entryTitle(entry)}</h2>
            <small>
              ${j ? html`Page: ${entry.page.name} · updated ${relativeTime(j.updatedAt)}` : html`Page: ${entry.page.name}`}
              ${this.savedFlash ? html`<span class="cj-saved">${icons.checkCircle} Saved</span>` : nothing}
            </small>
          </div>
          <div class="cj-detail-actions">
            <button class="cj-btn cj-btn--gold" data-learn-id="content-journal-edit" @click=${() => this.startEdit(entry)}>
              ${icons.edit} ${j ? "Edit niche" : "Add niche"}
            </button>
            <button class="cj-btn" @click=${() => navigate(contentPagesPath(entry.page.id))}>
              ${icons.externalLink} Open page
            </button>
          </div>
        </div>

        ${lesson && lessonHref
          ? html`<button class="cj-lesson" @click=${() => navigate(lessonHref)}>
              ${icons.book}<span>From lesson: <b>${lesson.title}</b></span>${icons.chevronRight}
            </button>`
          : nothing}

        ${j
          ? html`
              <div class="cj-facts">
                ${this.fact("Niche", j.niche)}
                ${this.fact("Audience", j.audience)}
                ${this.fact("Angle", j.angle)}
              </div>
              <div class="cj-block">
                <h3>${icons.layers} Content pillars</h3>
                ${j.pillars.length
                  ? html`<div class="cj-pillars">${j.pillars.map((p) => html`<span class="cj-pillar">${p}</span>`)}</div>`
                  : html`<p class="cj-muted">No pillars yet. Pillars are the 3 to 6 themes you post about again and again.</p>`}
              </div>
              <div class="cj-block">
                <h3>${icons.sparkles} Saved hooks <span class="cj-count">${j.hooks.length}</span></h3>
                ${j.hooks.length
                  ? html`<ol class="cj-hooks">${j.hooks.map((h) => html`<li>${h}</li>`)}</ol>`
                  : html`<p class="cj-muted">No hooks saved. Keep the opening lines that work here.</p>`}
              </div>
            `
          : html`<div class="cj-nudge">
              <p>This page has no niche written down yet. Add who it is for, your angle and pillars so every idea and script has a home.</p>
              <div class="cj-empty-actions">
                <button class="cj-btn cj-btn--gold" @click=${() => this.startEdit(entry)}>${icons.plus} Add niche</button>
                <button class="cj-btn" @click=${() => this.askJet()}>${icons.jet} Build it with Jet</button>
              </div>
            </div>`}

        <div class="cj-lists">
          ${this.rowList("Scripts", icons.fileText, entry.scripts, entry.counts.scripts, entry.page.id)}
          ${this.rowList("Drafts", icons.penLine, entry.drafts, entry.counts.content, entry.page.id)}
          ${this.rowList("Ideas", icons.lightbulb, entry.ideas, entry.counts.ideas, entry.page.id)}
          ${this.rowList("Video projects", icons.video, entry.videos, entry.counts.videos, entry.page.id)}
        </div>
        ${totalItems(entry) === 0
          ? html`<p class="cj-muted cj-foot">Nothing made for this page yet. Ideas, scripts and drafts you add in Content Studio show up here.</p>`
          : nothing}
      </article>
    `;
  }

  private fact(label: string, value: string): TemplateResult {
    return html`<div class="cj-fact">
      <span>${label}</span>
      ${value ? html`<p>${value}</p>` : html`<p class="cj-muted">Not set</p>`}
    </div>`;
  }

  private rowList(
    label: string,
    icon: TemplateResult,
    rows: JournalRow[],
    count: number,
    pageId: string,
  ): TemplateResult {
    return html`
      <div class="cj-rows">
        <h3>${icon} ${label} <span class="cj-count">${count}</span></h3>
        ${rows.length
          ? html`<ul>
              ${rows.map(
                (r) => html`<li>
                  <button
                    class="cj-row ${this.highlightItem === r.id ? "is-hl" : ""}"
                    data-row-id=${r.id}
                    @click=${() => navigate(contentPagesPath(pageId))}
                  >
                    <span class="cj-row-title">${r.title}</span>
                    <span class="cj-row-meta">
                      ${r.stage ? html`<span class="cj-stage">${r.stage}</span>` : nothing}
                      <span>${relativeTime(r.updatedAt)}</span>
                    </span>
                  </button>
                </li>`,
              )}
            </ul>
            ${count > rows.length
              ? html`<button class="cj-more" @click=${() => navigate(contentPagesPath(pageId))}>
                  See all ${count} ${icons.chevronRight}
                </button>`
              : nothing}`
          : html`<p class="cj-muted">None yet.</p>`}
      </div>
    `;
  }

  private renderForm(entry: JournalEntry | null): TemplateResult {
    const f = this.form;
    const L = JOURNAL_FORM_LIMITS;
    const upd = (patch: Partial<JournalForm>) => {
      this.form = { ...this.form, ...patch };
      if (this.formError) this.formError = null;
    };
    const val = (e: Event) => (e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
    const pillarPreview = splitPillars(f.pillars);
    return html`
      <form class="cj-panel cj-form" data-learn-id="content-journal-form" @submit=${(e: Event) => void this.save(e)}>
        <div class="cj-detail-head">
          <div class="cj-detail-title">
            <span class="cj-eyebrow">${entry ? "Edit niche" : "New niche"}${this.agentBusy ? html` <span class="cj-agent-tag" role="status">${icons.zap} Jet is filling this in</span>` : nothing}</span>
            <h2>${entry ? entryTitle(entry) : "Write down a new niche"}</h2>
            <small>${entry ? html`Saved on the page “${entry.page.name}”.` : "Creates a content page for this niche."}</small>
          </div>
          ${entry
            ? nothing
            : html`<button type="button" class="cj-btn" @click=${() => this.askJet()}>${icons.jet} Build it with Jet</button>`}
        </div>

        <label class="cj-field ${this.agentFill === "niche" ? "is-filling" : ""}">
          <span>Niche <em>required</em></span>
          <input
            name="niche"
            maxlength=${L.niche}
            placeholder="e.g. AI workflows for solo real-estate agents"
            .value=${f.niche}
            @input=${(e: Event) => upd({ niche: val(e) })}
            required
          />
        </label>
        <div class="cj-field-row">
          <label class="cj-field ${this.agentFill === "audience" ? "is-filling" : ""}">
            <span>Audience</span>
            <input name="audience" maxlength=${L.audience} placeholder="Who is it for?" .value=${f.audience} @input=${(e: Event) => upd({ audience: val(e) })} />
          </label>
          <label class="cj-field ${this.agentFill === "angle" ? "is-filling" : ""}">
            <span>Angle</span>
            <input name="angle" maxlength=${L.angle} placeholder="Your point of view" .value=${f.angle} @input=${(e: Event) => upd({ angle: val(e) })} />
          </label>
        </div>
        <label class="cj-field ${this.agentFill === "pillars" ? "is-filling" : ""}">
          <span>Content pillars <em>up to ${L.pillars}, separated by commas</em></span>
          <input name="pillars" placeholder="Tools, Workflows, Case studies" .value=${f.pillars} @input=${(e: Event) => upd({ pillars: val(e) })} />
          ${pillarPreview.length
            ? html`<div class="cj-pillars cj-pillars--preview">${pillarPreview.map((p) => html`<span class="cj-pillar">${p}</span>`)}</div>`
            : nothing}
        </label>
        <label class="cj-field ${this.agentFill === "hooks" ? "is-filling" : ""}">
          <span>Saved hooks <em>one per line, up to ${L.hooks}</em></span>
          <textarea name="hooks" rows="5" placeholder="Your CRM is lying to you." .value=${f.hooks} @input=${(e: Event) => upd({ hooks: val(e) })}></textarea>
        </label>
        <div class="cj-field-row">
          <label class="cj-field">
            <span>Channel</span>
            <select name="surface" .value=${f.surface} @change=${(e: Event) => upd({ surface: val(e) })}>
              ${JOURNAL_SURFACES.map((s) => html`<option value=${s.id} ?selected=${s.id === f.surface}>${s.label}</option>`)}
            </select>
          </label>
          <label class="cj-field">
            <span>Handle <em>optional</em></span>
            <input name="handle" maxlength="120" placeholder="@yourhandle" .value=${f.handle} @input=${(e: Event) => upd({ handle: val(e) })} />
          </label>
        </div>

        ${this.formError ? html`<div class="cj-banner" role="alert">${icons.alertCircle} ${this.formError}</div>` : nothing}

        <div class="cj-form-actions">
          <button type="button" class="cj-btn" ?disabled=${this.saving} @click=${() => this.cancelEdit()}>Cancel</button>
          <button type="submit" class="cj-btn cj-btn--gold" ?disabled=${this.saving}>
            ${this.saving ? html`<span class="cj-spin">${icons.loader}</span> Saving…` : html`${icons.save} Save niche`}
          </button>
        </div>
      </form>
    `;
  }

  static override styles = css`
    :host {
      --cj-gold: var(--glass-gold-hi, #e9c46a);
      --cj-gold-2: var(--glass-gold-deep, #c9a227);
      --cj-gold-3: #f6e2a8;
      --cj-ink: #f6f1e7;
      --cj-dim: #d2cbbd;
      --cj-faint: #a9a294;
      --cj-line: rgba(233, 196, 106, 0.16);
      --cj-line-2: rgba(233, 196, 106, 0.34);
      --cj-surface: rgba(255, 255, 255, 0.035);
      --cj-surface-2: rgba(255, 255, 255, 0.06);
      --cj-ease: var(--glass-ease, cubic-bezier(0.2, 0.8, 0.2, 1));
      --cj-shadow: 0 24px 60px -28px rgba(0, 0, 0, 0.85), 0 2px 0 rgba(255, 255, 255, 0.03) inset;
      display: block;
      min-width: 0;
      color: var(--cj-ink);
      font-family: var(--glass-font, "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    .cj {
      width: 100%;
      max-width: min(1320px, 100%);
      margin: 0 auto;
      padding: clamp(14px, 2.4vw, 32px) clamp(12px, 2.6vw, 36px) 72px;
      overflow-wrap: anywhere;
      min-width: 0;
    }
    h1,
    h2,
    h3 {
      margin: 0;
      letter-spacing: -0.02em;
      color: var(--cj-ink);
    }
    button,
    input,
    textarea,
    select {
      font: inherit;
    }
    button:focus-visible,
    input:focus-visible,
    textarea:focus-visible,
    select:focus-visible {
      outline: 2px solid var(--cj-gold);
      outline-offset: 2px;
    }
    svg {
      flex-shrink: 0;
    }

    /* header */
    .cj-head {
      position: relative;
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 18px;
      padding: clamp(18px, 2.8vw, 32px);
      border-radius: 24px;
      border: 1px solid var(--cj-line);
      background:
        radial-gradient(120% 140% at 0% 0%, rgba(233, 196, 106, 0.14), transparent 55%),
        linear-gradient(180deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.015));
      box-shadow: var(--cj-shadow);
      backdrop-filter: blur(18px) saturate(1.2);
      -webkit-backdrop-filter: blur(18px) saturate(1.2);
      margin-bottom: 20px;
      overflow: hidden;
    }
    .cj-head-text {
      min-width: 0;
      flex: 1 1 360px;
    }
    .cj-head h1 {
      font-size: clamp(24px, 3vw, 34px);
      font-weight: 800;
      margin: 8px 0 6px;
      background: linear-gradient(100deg, #fff 0%, #fff3cf 22%, var(--cj-gold) 60%, var(--cj-gold-2) 100%);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .cj-head p {
      margin: 0;
      color: var(--cj-dim);
      font-size: 15px;
      line-height: 1.55;
      max-width: 62ch;
    }
    .cj-eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--cj-gold);
    }
    .cj-head-actions,
    .cj-detail-actions,
    .cj-empty-actions,
    .cj-form-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }

    /* buttons */
    .cj-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 42px;
      padding: 0 16px;
      border-radius: 12px;
      border: 1px solid var(--cj-line-2);
      background: var(--cj-surface-2);
      color: var(--cj-ink);
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
      white-space: nowrap;
      transition:
        transform 0.14s var(--cj-ease),
        border-color 0.24s var(--cj-ease),
        background 0.24s var(--cj-ease),
        box-shadow 0.24s var(--cj-ease);
    }
    .cj-btn:hover:not(:disabled) {
      border-color: var(--cj-gold);
      transform: translateY(-1px);
    }
    .cj-btn:active:not(:disabled) {
      transform: translateY(0) scale(0.98);
    }
    .cj-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .cj-btn--gold {
      border-color: transparent;
      color: #1a1408;
      background: linear-gradient(180deg, var(--cj-gold-3), var(--cj-gold) 45%, var(--cj-gold-2));
      box-shadow:
        0 10px 28px -12px rgba(233, 196, 106, 0.65),
        inset 0 1px 0 rgba(255, 255, 255, 0.5);
    }
    .cj-btn--icon {
      width: 42px;
      padding: 0;
    }
    .cj-spin {
      display: inline-flex;
      animation: cj-spin 0.9s linear infinite;
    }
    @keyframes cj-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @keyframes cj-rise {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }

    /* states */
    .cj-state {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      padding: 22px;
      border-radius: 18px;
      border: 1px solid var(--cj-line);
      background: var(--cj-surface);
      color: var(--cj-dim);
    }
    .cj-state--error {
      border-color: rgba(248, 113, 113, 0.4);
      color: #fecaca;
    }
    .cj-state--error p {
      margin: 2px 0 0;
      color: var(--cj-dim);
    }
    .cj-state--error > div {
      flex: 1 1 220px;
    }
    .cj-banner {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-radius: 12px;
      border: 1px solid rgba(248, 113, 113, 0.4);
      background: rgba(248, 113, 113, 0.08);
      color: #fecaca;
      font-size: 14px;
      margin-bottom: 12px;
    }
    .cj-empty {
      text-align: center;
      padding: clamp(28px, 5vw, 56px) clamp(18px, 4vw, 48px);
      border-radius: 24px;
      border: 1px dashed var(--cj-line-2);
      background: radial-gradient(80% 120% at 50% 0%, rgba(233, 196, 106, 0.08), transparent 70%), var(--cj-surface);
      box-shadow: var(--cj-shadow);
    }
    .cj-empty-mark {
      display: inline-grid;
      place-items: center;
      width: 64px;
      height: 64px;
      border-radius: 20px;
      color: var(--cj-gold);
      border: 1px solid var(--cj-line-2);
      background: rgba(233, 196, 106, 0.08);
      box-shadow: 0 0 40px -10px rgba(233, 196, 106, 0.5);
    }
    .cj-empty-mark svg {
      width: 28px;
      height: 28px;
    }
    .cj-empty h2 {
      font-size: 22px;
      margin: 16px 0 8px;
    }
    .cj-empty p {
      color: var(--cj-dim);
      max-width: 60ch;
      margin: 0 auto 20px;
      line-height: 1.6;
    }
    .cj-empty .cj-empty-actions {
      justify-content: center;
    }
    .cj-solo {
      max-width: 820px;
      margin: 0 auto;
    }

    /* layout */
    .cj-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }
    @media (min-width: 1000px) {
      .cj-grid {
        grid-template-columns: minmax(280px, 360px) minmax(0, 1fr);
      }
      .cj-list {
        position: sticky;
        top: 12px;
        max-height: calc(100vh - 140px);
        overflow-y: auto;
        overscroll-behavior: contain;
        padding-right: 4px;
      }
    }
    .cj-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .cj-list-head {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--cj-faint);
      padding: 0 4px 2px;
    }

    /* cards */
    .cj-card {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      width: 100%;
      min-height: 44px;
      text-align: left;
      padding: 14px 16px;
      border-radius: 16px;
      border: 1px solid var(--cj-line);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.015));
      box-shadow: 0 16px 40px -28px rgba(0, 0, 0, 0.9);
      color: var(--cj-ink);
      cursor: pointer;
      animation: cj-rise 0.36s var(--cj-ease) both;
      transition:
        transform 0.16s var(--cj-ease),
        border-color 0.2s var(--cj-ease),
        box-shadow 0.2s var(--cj-ease);
    }
    .cj-card:hover {
      transform: translateY(-2px);
      border-color: var(--cj-line-2);
    }
    /* Jet filling the form / finishing a save, in plain sight */
    .cj-field.is-filling input, .cj-field.is-filling textarea { border-color: var(--cj-gold); box-shadow: 0 0 0 3px rgba(233, 196, 106, 0.28), 0 0 26px -6px rgba(233, 196, 106, 0.7); background: rgba(233, 196, 106, 0.07); }
    .cj-field.is-filling > span { color: var(--cj-gold-3); }
    .cj-agent-tag { display: inline-flex; align-items: center; gap: 5px; margin-left: 8px; padding: 2px 9px; border-radius: 999px; background: rgba(233, 196, 106, 0.16); border: 1px solid var(--cj-line-2); color: var(--cj-gold-3); font-size: 11px; letter-spacing: 0.04em; text-transform: none; animation: cj-agent-blink 1.2s ease-in-out infinite; }
    .cj-agent-tag svg { width: 12px; height: 12px; }
    @keyframes cj-agent-blink { 50% { opacity: 0.55; } }
    .cj-card.is-agent-done { border-color: var(--cj-gold); animation: cj-agent-pulse 1.6s ease-in-out 3; box-shadow: 0 0 0 2px rgba(233, 196, 106, 0.55), 0 0 40px -6px rgba(233, 196, 106, 0.8); }
    @keyframes cj-agent-pulse { 0%, 100% { box-shadow: 0 0 0 2px rgba(233, 196, 106, 0.55), 0 0 24px -8px rgba(233, 196, 106, 0.5); } 50% { box-shadow: 0 0 0 5px rgba(233, 196, 106, 0.35), 0 0 52px -4px rgba(233, 196, 106, 0.95); } }
    .cj-done-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px; background: linear-gradient(135deg, #8be3ad, #3fae6c); color: #062312; font-size: 11px; font-weight: 700; }
    .cj-done-badge svg { width: 12px; height: 12px; }
    @media (prefers-reduced-motion: reduce) { .cj-agent-tag, .cj-card.is-agent-done { animation: none; } }
    .cj-card.is-active {
      border-color: var(--cj-gold);
      background:
        radial-gradient(120% 120% at 0% 0%, rgba(233, 196, 106, 0.14), transparent 60%),
        linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.02));
      box-shadow:
        0 22px 50px -26px rgba(233, 196, 106, 0.45),
        0 0 0 1px rgba(255, 236, 170, 0.18);
    }
    .cj-card.is-bare .cj-card-title {
      color: var(--cj-dim);
    }
    .cj-card-top {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-width: 100%;
    }
    .cj-card-title {
      font-size: 16px;
      font-weight: 750;
      line-height: 1.3;
      letter-spacing: -0.01em;
    }
    .cj-card-sub {
      font-size: 13.5px;
      color: var(--cj-dim);
      line-height: 1.4;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .cj-card-counts {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 2px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--cj-faint);
      font-variant-numeric: tabular-nums;
    }
    .cj-card-counts span {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .cj-card-counts svg {
      width: 13px;
      height: 13px;
      color: var(--cj-gold);
    }
    .cj-chip {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      height: 24px;
      padding: 0 10px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      color: var(--cj-gold-3);
      background: rgba(233, 196, 106, 0.08);
      border: 1px solid var(--cj-line-2);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cj-chip--muted {
      color: var(--cj-faint);
      background: var(--cj-surface);
      border-color: rgba(255, 255, 255, 0.1);
    }

    /* detail */
    .cj-detail {
      min-width: 0;
      scroll-margin-top: 12px;
    }
    .cj-panel {
      padding: clamp(16px, 2.6vw, 28px);
      border-radius: 22px;
      border: 1px solid var(--cj-line);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.015));
      box-shadow: var(--cj-shadow);
      backdrop-filter: blur(18px) saturate(1.15);
      -webkit-backdrop-filter: blur(18px) saturate(1.15);
      animation: cj-rise 0.32s var(--cj-ease) both;
      min-width: 0;
    }
    .cj-detail-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 14px;
      margin-bottom: 18px;
    }
    .cj-detail-title {
      min-width: 0;
      flex: 1 1 260px;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
    }
    .cj-detail-title h2 {
      font-size: clamp(20px, 2.4vw, 28px);
      font-weight: 800;
      line-height: 1.2;
    }
    .cj-detail-title small {
      color: var(--cj-faint);
      font-size: 13px;
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .cj-saved {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: #86efac;
      font-weight: 700;
    }
    .cj-lesson {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      min-height: 44px;
      padding: 10px 14px;
      margin-bottom: 18px;
      border-radius: 14px;
      border: 1px solid var(--cj-line-2);
      background: linear-gradient(90deg, rgba(233, 196, 106, 0.12), rgba(233, 196, 106, 0.03));
      color: var(--cj-ink);
      text-align: left;
      cursor: pointer;
      transition: border-color 0.2s var(--cj-ease);
    }
    .cj-lesson:hover {
      border-color: var(--cj-gold);
    }
    .cj-lesson > svg {
      color: var(--cj-gold);
    }
    .cj-lesson span {
      flex: 1;
      min-width: 0;
      color: var(--cj-dim);
    }
    .cj-lesson b {
      color: var(--cj-ink);
    }
    .cj-facts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .cj-fact {
      padding: 12px 14px;
      border-radius: 14px;
      background: var(--cj-surface);
      border: 1px solid var(--cj-line);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
      min-width: 0;
    }
    .cj-fact span {
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--cj-gold);
    }
    .cj-fact p {
      margin: 6px 0 0;
      font-size: 15px;
      line-height: 1.45;
    }
    .cj-muted {
      color: var(--cj-faint) !important;
      font-size: 14px;
      margin: 0;
    }
    .cj-foot {
      margin-top: 14px;
    }
    .cj-block {
      margin-bottom: 18px;
    }
    .cj-block h3,
    .cj-rows h3 {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--cj-dim);
      margin-bottom: 10px;
    }
    .cj-block h3 svg,
    .cj-rows h3 svg {
      color: var(--cj-gold);
    }
    .cj-count {
      margin-left: auto;
      min-width: 24px;
      height: 22px;
      padding: 0 7px;
      border-radius: 999px;
      display: inline-grid;
      place-items: center;
      font-size: 12px;
      letter-spacing: 0;
      color: var(--cj-gold-3);
      background: rgba(233, 196, 106, 0.1);
      font-variant-numeric: tabular-nums;
    }
    .cj-block h3 .cj-count {
      margin-left: 4px;
    }
    .cj-pillars {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .cj-pillars--preview {
      margin-top: 8px;
    }
    .cj-pillar {
      display: inline-flex;
      align-items: center;
      min-height: 32px;
      padding: 4px 14px;
      border-radius: 999px;
      font-size: 14px;
      font-weight: 650;
      color: #1a1408;
      background: linear-gradient(180deg, var(--cj-gold-3), var(--cj-gold));
      box-shadow: 0 6px 18px -10px rgba(233, 196, 106, 0.7);
      max-width: 100%;
    }
    .cj-hooks {
      margin: 0;
      padding: 0;
      list-style: none;
      counter-reset: hook;
      display: grid;
      gap: 8px;
    }
    .cj-hooks li {
      counter-increment: hook;
      position: relative;
      padding: 10px 14px 10px 44px;
      border-radius: 12px;
      background: var(--cj-surface);
      border: 1px solid rgba(255, 255, 255, 0.06);
      line-height: 1.45;
      font-size: 15px;
    }
    .cj-hooks li::before {
      content: counter(hook, decimal-leading-zero);
      position: absolute;
      left: 14px;
      top: 11px;
      font-size: 12px;
      font-weight: 800;
      color: var(--cj-gold);
      font-variant-numeric: tabular-nums;
    }
    .cj-nudge {
      padding: 16px;
      border-radius: 16px;
      border: 1px dashed var(--cj-line-2);
      background: rgba(233, 196, 106, 0.04);
      margin-bottom: 18px;
    }
    .cj-nudge p {
      margin: 0 0 12px;
      color: var(--cj-dim);
      line-height: 1.5;
    }
    .cj-lists {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
      gap: 14px;
    }
    .cj-rows {
      padding: 14px;
      border-radius: 16px;
      background: rgba(0, 0, 0, 0.18);
      border: 1px solid rgba(255, 255, 255, 0.06);
      min-width: 0;
    }
    .cj-rows ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .cj-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
      min-height: 44px;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--cj-ink);
      text-align: left;
      cursor: pointer;
      transition:
        background 0.18s var(--cj-ease),
        border-color 0.18s var(--cj-ease);
    }
    .cj-row:hover {
      background: var(--cj-surface-2);
      border-color: var(--cj-line);
    }
    .cj-row.is-hl {
      border-color: var(--cj-gold);
      background: rgba(233, 196, 106, 0.1);
      box-shadow: 0 0 0 3px rgba(233, 196, 106, 0.15);
    }
    .cj-row-title {
      min-width: 0;
      flex: 1;
      font-size: 14.5px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cj-row-meta {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
      font-size: 12px;
      color: var(--cj-faint);
    }
    .cj-stage {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--cj-line);
      color: var(--cj-gold-3);
      font-weight: 700;
    }
    .cj-more {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 40px;
      margin-top: 6px;
      padding: 0 10px;
      border: 0;
      border-radius: 10px;
      background: none;
      color: var(--cj-gold);
      font-weight: 700;
      font-size: 13.5px;
      cursor: pointer;
    }

    /* form */
    .cj-form {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .cj-form .cj-detail-head {
      margin-bottom: 4px;
    }
    .cj-field {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
      flex: 1 1 240px;
    }
    .cj-field > span {
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--cj-dim);
    }
    .cj-field em {
      font-style: normal;
      font-weight: 600;
      letter-spacing: 0;
      text-transform: none;
      color: var(--cj-faint);
      margin-left: 6px;
    }
    .cj-field-row {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
    }
    .cj-field input,
    .cj-field textarea,
    .cj-field select {
      width: 100%;
      min-height: 44px;
      padding: 10px 14px;
      border-radius: 12px;
      border: 1px solid var(--cj-line);
      background: rgba(0, 0, 0, 0.28);
      color: var(--cj-ink);
      font-size: 15px;
      transition:
        border-color 0.2s var(--cj-ease),
        box-shadow 0.2s var(--cj-ease);
    }
    .cj-field textarea {
      resize: vertical;
      line-height: 1.5;
    }
    .cj-field select option {
      background: #111014;
    }
    .cj-field input:focus,
    .cj-field textarea:focus,
    .cj-field select:focus {
      border-color: var(--cj-gold);
      box-shadow: 0 0 0 3px rgba(233, 196, 106, 0.15);
      outline: none;
    }
    .cj-form-actions {
      justify-content: flex-end;
      padding-top: 4px;
    }

    @media (max-width: 560px) {
      .cj-head {
        border-radius: 20px;
      }
      .cj-head-actions {
        width: 100%;
      }
      .cj-head-actions .cj-btn:not(.cj-btn--icon) {
        flex: 1 1 0;
      }
      .cj-detail-actions {
        width: 100%;
      }
      .cj-detail-actions .cj-btn {
        flex: 1 1 0;
      }
      .cj-form-actions .cj-btn {
        flex: 1 1 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .cj-card,
      .cj-panel {
        animation: none;
      }
      .cj-btn,
      .cj-card {
        transition: none;
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "content-journal-view": ContentJournalView;
  }
}
