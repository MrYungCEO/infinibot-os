/**
 * <community-customize> — the Customize tab: everything that makes a community its own.
 *
 *   Next steps    the community's offers (name, wording, channel, link, interest role, gates,
 *                 fallback), the default route and a live "who goes where" preview
 *   Welcome       welcome DM, greeting line and link buttons
 *   Rules         numbered rules posted above the Verify button
 *   Auto-replies  keyword → reply rules with channel limits and cooldowns
 *   AI persona    name, tone, language, instructions + knowledge notes the AI may answer from
 *   Moderation    banned phrases, scam sites, financial-claims filter, exempt roles, disclaimer
 *   Permissions   manager roles, ticket roles, what the AI agent may do on its own
 *   Structure     names for "Create missing" channels and roles
 *
 * Every section saves only its own fields (`customize.save`), validated server-side
 * (src/customize.ts). Light DOM; styles in customize-styles.ts.
 */

import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import {
  CHANNEL_PURPOSES,
  GATE_LABELS,
  ROLE_PURPOSES,
  type AutoResponse,
  type Customization,
  type GateKind,
  type GuildDiscovery,
  type KnowledgeSource,
  type OfferDef,
  type TemplateId,
} from "../src/contract.js";
import { channelCreateSpec, roleCreateSpec } from "../src/features.js";
import { offerIdFrom, roleKeyOf } from "../src/routing.js";
import { templateSummaries } from "../src/templates.js";
import { icon, type IconName } from "../../../ui/src/ui/icons.js";
import { CommunityApi, type GatewayCallable } from "./api.js";
import { ensureCustomizeStyles } from "./customize-styles.js";

type Section = "offers" | "welcome" | "rules" | "auto" | "persona" | "moderation" | "permissions" | "structure";
const SECTIONS: Array<{ id: Section; label: string; icon: IconName; hint: string }> = [
  { id: "offers", label: "Next steps", icon: "target", hint: "Where members are pointed" },
  { id: "welcome", label: "Welcome", icon: "personPlus", hint: "Greeting and welcome DM" },
  { id: "rules", label: "Rules", icon: "scrollText", hint: "Shown above Verify" },
  { id: "auto", label: "Auto-replies", icon: "zap", hint: "Keyword answers" },
  { id: "persona", label: "AI persona", icon: "brain", hint: "Voice and knowledge" },
  { id: "moderation", label: "Moderation", icon: "shieldCheck", hint: "Lists and disclaimer" },
  { id: "permissions", label: "Permissions", icon: "lock", hint: "Who can do what" },
  { id: "structure", label: "Structure", icon: "layers", hint: "Channel and role names" },
];
const GATES: GateKind[] = ["age", "region", "capital"];
const LANGUAGES: Array<[string, string]> = [
  ["en", "English"], ["es", "Español"], ["pt-BR", "Português (Brasil)"], ["fr", "Français"], ["de", "Deutsch"], ["it", "Italiano"],
  ["nl", "Nederlands"], ["pl", "Polski"], ["tr", "Türkçe"], ["ar", "العربية"], ["hi", "हिन्दी"], ["ja", "日本語"], ["ko", "한국어"], ["zh", "中文"],
];
const lines = (t: string) => t.split("\n").map((x) => x.trim()).filter(Boolean);
const commaList = (t: string) => t.split(",").map((x) => x.trim()).filter(Boolean);
const val = (e: Event) => (e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
const checked = (e: Event) => (e.target as HTMLInputElement).checked;

@customElement("community-customize")
export class CommunityCustomize extends LitElement {
  @property({ attribute: false }) client: GatewayCallable | null = null;
  /** Bumped by the shell when the community changes (forces a reload). */
  @property({ type: String }) communityId = "";

  @state() private section: Section = "offers";
  @state() private c: Customization | null = null;
  @state() private discovery: GuildDiscovery | null = null;
  @state() private busy = false;
  @state() private notice: string | null = null;
  @state() private issues: Array<{ field: string; message: string }> = [];
  @state() private preview: Array<{ id: string; who: string; route: { primaryOffer: string; secondaryOffer: string; cta: string } }> = [];
  @state() private error: string | null = null;

  private api: CommunityApi | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;

  protected createRenderRoot() {
    ensureCustomizeStyles();
    return this;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has("client") || changed.has("communityId")) && this.client) {
      this.api = new CommunityApi(this.client);
      void this.load();
    }
  }

  private async load() {
    try {
      const r = await this.api!.customization();
      this.c = r.customization;
      this.error = null;
      this.schedulePreview();
      // Channel / role pickers when the bot is connected; ids stay editable without it.
      this.discovery = await this.api!.discovery().catch(() => null);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private schedulePreview() {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => {
      const c = this.c;
      if (!c) return;
      void this.api!.previewRouting({ offers: c.offers, routing: c.routing, questions: c.questions })
        .then((r) => (this.preview = r.rows))
        .catch(() => {});
    }, 300);
  }

  private set<K extends keyof Customization>(key: K, value: Customization[K]) {
    if (!this.c) return;
    this.c = { ...this.c, [key]: value };
    if (key === "offers" || key === "routing") this.schedulePreview();
  }

  private async save(fields: Array<keyof Customization>, label: string) {
    if (!this.c || this.busy) return;
    this.busy = true;
    this.notice = null;
    try {
      const patch = Object.fromEntries(fields.map((f) => [f, this.c![f]])) as Partial<Customization>;
      const r = await this.api!.saveCustomization(patch);
      this.c = r.customization;
      this.issues = r.issues;
      this.notice = r.issues.length ? `${label} saved with ${r.issues.length} fix${r.issues.length === 1 ? "" : "es"} needed.` : `${label} saved.`;
      this.schedulePreview();
      this.dispatchEvent(new CustomEvent("community-changed", { bubbles: true, composed: true }));
    } catch (err) {
      this.notice = `Not saved: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.busy = false;
    }
  }

  private async applyTemplate(id: TemplateId) {
    if (!confirm("Apply this template? Wording, questions, rules, next steps and auto-responses are replaced. Channels, roles and live features stay as they are.")) return;
    this.busy = true;
    try {
      const r = await this.api!.applyTemplate(id);
      this.c = r.customization;
      this.notice = `Template applied: ${templateSummaries().find((t) => t.id === id)?.label ?? id}.`;
      this.schedulePreview();
      this.dispatchEvent(new CustomEvent("community-changed", { bubbles: true, composed: true }));
    } catch (err) {
      this.notice = `Failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.busy = false;
    }
  }

  // ── pickers ───────────────────────────────────────────────────────────

  private textChannels() {
    return (this.discovery?.channels ?? []).filter((c) => c.type === 0 || c.type === 5 || c.type === "text" || c.type === "announcement");
  }

  private channelPicker(value: string | null, onChange: (v: string | null) => void, testId?: string): TemplateResult {
    const list = this.textChannels();
    if (!list.length) {
      return html`<input class="cmx-input" inputmode="numeric" placeholder="Channel id (connect the bot to pick by name)" data-testid=${testId ?? nothing}
        .value=${value ?? ""} @change=${(e: Event) => onChange(val(e).trim() || null)} />`;
    }
    return html`<select class="cmx-select" data-testid=${testId ?? nothing} @change=${(e: Event) => onChange(val(e) || null)}>
      <option value="">— none (the start channel) —</option>
      ${list.map((c) => html`<option value=${c.id} ?selected=${value === c.id}>#${c.name}</option>`)}
    </select>`;
  }

  private rolesPicker(value: string[], onChange: (v: string[]) => void, testId: string): TemplateResult {
    const roles = (this.discovery?.roles ?? []).filter((r) => !r.managed && r.name !== "@everyone");
    if (!roles.length) {
      return html`<input class="cmx-input" placeholder="Role ids, comma separated" data-testid=${testId} .value=${value.join(", ")}
        @change=${(e: Event) => onChange(commaList(val(e)))} />`;
    }
    return html`<div class="cmc-chips" data-testid=${testId}>${roles.map((r) => {
      const on = value.includes(r.id);
      return html`<button type="button" class="cmx-chip ${on ? "on" : ""}" aria-pressed=${on ? "true" : "false"}
        @click=${() => onChange(on ? value.filter((x) => x !== r.id) : [...value, r.id])}>@${r.name}</button>`;
    })}</div>`;
  }

  // ── render ────────────────────────────────────────────────────────────

  render() {
    const c = this.c;
    if (this.error) return html`<div class="cmx-banner fail">${icon("alert")}<span>${this.error}</span></div>`;
    if (!c) return html`<div class="cmx-empty">Loading…</div>`;
    const tpl = templateSummaries().find((t) => t.id === c.template);
    return html`<div class="cmc" data-testid="community-customize">
      <section class="cmx-panel cmc-hero">
        <div class="cmc-hero-b">
          <span class="cmc-hero-icon">${icon("palette")}</span>
          <div><h2>Make it yours</h2>
            <p>Every word the bot says, where it points people and what it may do is set here, per community. Started from: <b data-testid="current-template">${tpl?.label ?? "Custom"}</b>.</p></div>
        </div>
        <label class="cmc-template"><span class="cmx-label">Switch template</span>
          <select class="cmx-select" data-testid="template-select" ?disabled=${this.busy} @change=${(e: Event) => {
            const v = val(e) as TemplateId;
            (e.target as HTMLSelectElement).value = "";
            if (v) void this.applyTemplate(v);
          }}>
            <option value="">Choose a template…</option>
            ${templateSummaries().map((t) => html`<option value=${t.id}>${t.label}</option>`)}
          </select></label>
      </section>
      <div class="cmc-layout">
        <nav class="cmc-nav" role="tablist" aria-label="Customize sections">${SECTIONS.map((s) => html`<button role="tab" class="cmc-nav-b ${this.section === s.id ? "on" : ""}"
            aria-selected=${this.section === s.id ? "true" : "false"} data-section=${s.id} @click=${() => (this.section = s.id)}>
            ${icon(s.icon)}<span><b>${s.label}</b><small>${s.hint}</small></span></button>`)}</nav>
        <div class="cmc-body">
          ${this.notice ? html`<div class="cmx-banner ${this.issues.length ? "warn" : ""}" role="status" data-testid="customize-notice">${icon(this.issues.length ? "alert" : "checkCircle")}<span>${this.notice}</span></div>` : nothing}
          ${this.issues.length ? html`<ul class="cmc-issues">${this.issues.map((i) => html`<li>${i.message}</li>`)}</ul>` : nothing}
          ${this.renderSection(c)}
        </div>
      </div>
    </div>`;
  }

  private renderSection(c: Customization): TemplateResult {
    switch (this.section) {
      case "offers":
        return this.renderOffers(c);
      case "welcome":
        return this.renderWelcome(c);
      case "rules":
        return this.renderRules(c);
      case "auto":
        return this.renderAuto(c);
      case "persona":
        return this.renderPersona(c);
      case "moderation":
        return this.renderModeration(c);
      case "permissions":
        return this.renderPermissions(c);
      default:
        return this.renderStructure(c);
    }
  }

  private panel(title: string, ic: IconName, sub: string, body: TemplateResult, save?: () => void, testId?: string): TemplateResult {
    return html`<section class="cmx-panel cmc-panel" data-testid=${testId ?? nothing}>
      <div class="cmx-panel-h"><h2>${icon(ic)} ${title}</h2>
        ${save ? html`<button class="cmx-btn primary sm" data-testid="save-${testId ?? title}" ?disabled=${this.busy} @click=${save}>${icon("save")} Save</button>` : nothing}</div>
      <div class="cmx-panel-b"><p class="cmc-sub">${sub}</p>${body}</div>
    </section>`;
  }

  // ── next steps ──

  private renderOffers(c: Customization) {
    // Read the latest state (not this render's snapshot) so edits made before the next render all stick.
    const setOffer = (i: number, patch: Partial<OfferDef>) => this.set("offers", (this.c?.offers ?? c.offers).map((o, j) => (j === i ? { ...o, ...patch } : o)));
    const open = c.offers.filter((o) => !o.gates.length);
    const add = () => {
      const n = c.offers.length + 1;
      this.set("offers", [...c.offers, { id: `step-${n}`, label: `Next step ${n}`, step: "Head to {where}", channelId: null, link: null, roleKey: null, gates: [], fallback: null, secondary: null, keywords: [], checklist: [] }]);
    };
    const body = html`
      <div class="cmc-offers">${c.offers.map((o, i) => html`<div class="cmc-offer" data-offer=${o.id}>
        <div class="cmc-offer-h">
          <input class="cmx-input cmc-offer-name" aria-label="Name" data-testid="offer-label-${i}" .value=${o.label}
            @input=${(e: Event) => setOffer(i, { label: val(e), ...(o.id.startsWith("step-") ? { id: offerIdFrom(val(e)) } : {}) })} />
          <span class="cmx-mono cmc-id" title="Id used by the questions">${o.id}</span>
          <button class="cmx-btn sm ghost" title="Remove" aria-label="Remove ${o.label}" ?disabled=${c.offers.length <= 1}
            @click=${() => this.set("offers", c.offers.filter((_, j) => j !== i))}>${icon("trash")}</button>
        </div>
        <label><span class="cmx-label">What members are told ({where} = the channel and link)</span>
          <input class="cmx-input" data-testid="offer-step-${i}" .value=${o.step} @input=${(e: Event) => setOffer(i, { step: val(e) })} /></label>
        <div class="cmc-2">
          <label><span class="cmx-label">Channel</span>${this.channelPicker(o.channelId, (v) => setOffer(i, { channelId: v }), `offer-channel-${i}`)}</label>
          <label><span class="cmx-label">Link (optional, https)</span>
            <input class="cmx-input" type="url" placeholder="https://" .value=${o.link ?? ""} @input=${(e: Event) => setOffer(i, { link: val(e).trim() || null })} /></label>
        </div>
        <div class="cmc-2">
          <label><span class="cmx-label">Keywords (comma separated: count as interest)</span>
            <input class="cmx-input" .value=${o.keywords.join(", ")} @change=${(e: Event) => setOffer(i, { keywords: commaList(val(e)) })} /></label>
          <label><span class="cmx-label">Interest role key</span>
            <input class="cmx-input cmx-mono" placeholder=${roleKeyOf({ ...o, roleKey: null })} .value=${o.roleKey ?? ""} @change=${(e: Event) => setOffer(i, { roleKey: val(e).trim() || null })} /></label>
        </div>
        <div class="cmc-gates"><span class="cmx-label">Only for members who pass</span>
          ${GATES.map((g) => html`<label class="cmc-check"><input type="checkbox" .checked=${o.gates.includes(g)}
            @change=${(e: Event) => setOffer(i, { gates: checked(e) ? [...o.gates, g] : o.gates.filter((x) => x !== g) })} />${GATE_LABELS[g]}</label>`)}
        </div>
        ${o.gates.length ? html`<label><span class="cmx-label">Members who don't pass go to</span>
          <select class="cmx-select" @change=${(e: Event) => setOffer(i, { fallback: val(e) || null })}>
            <option value="">The default next step</option>
            ${open.filter((x) => x.id !== o.id).map((x) => html`<option value=${x.id} ?selected=${o.fallback === x.id}>${x.label}</option>`)}
          </select></label>` : nothing}
        <label><span class="cmx-label">Hot-lead checklist for your team (one per line)</span>
          <textarea class="cmx-textarea sm" .value=${o.checklist.join("\n")} @change=${(e: Event) => setOffer(i, { checklist: lines(val(e)) })}></textarea></label>
      </div>`)}</div>
      <div class="cmx-row"><button class="cmx-btn sm" data-testid="add-offer" ?disabled=${c.offers.length >= 25} @click=${add}>${icon("plus")} Add a next step</button></div>
      <div class="cmc-2">
        <label><span class="cmx-label">Default next step (no clear answer)</span>
          <select class="cmx-select" data-testid="default-primary" @change=${(e: Event) => this.set("routing", { ...c.routing, defaultPrimary: val(e) })}>
            ${c.offers.map((o) => html`<option value=${o.id} ?selected=${c.routing.defaultPrimary === o.id}>${o.label}</option>`)}</select></label>
        <label><span class="cmx-label">Also suggest</span>
          <select class="cmx-select" @change=${(e: Event) => this.set("routing", { ...c.routing, defaultSecondary: val(e) || null })}>
            <option value="">Nothing else</option>
            ${c.offers.filter((o) => o.id !== c.routing.defaultPrimary).map((o) => html`<option value=${o.id} ?selected=${c.routing.defaultSecondary === o.id}>${o.label}</option>`)}</select></label>
      </div>
      <div class="cmx-label">Who goes where (live preview of your questions)</div>
      <div class="cmx-matrix" data-testid="customize-routing">${this.preview.map((r) => {
        const label = (id: string) => c.offers.find((o) => o.id === id)?.label ?? id;
        return html`<div class="cmx-matrix-row ${r.id === "fallback" ? "fallback" : ""}"><span class="who">${r.who}</span>
          <span class="offers"><span class="cmx-offer">${label(r.route.primaryOffer)}</span>${r.route.secondaryOffer !== r.route.primaryOffer ? html`<span class="cmx-offer2">+ ${label(r.route.secondaryOffer)}</span>` : nothing}</span>
          <span class="cta">${r.route.cta.split("\n")[0]}</span></div>`;
      })}</div>`;
    return this.panel("Next steps", "target", "Your offers, products, programs or channels. The intake questions point answers at them; everyone always gets at least one next step.", body, () => this.save(["offers", "routing"], "Next steps"), "offers");
  }

  // ── welcome ──

  private renderWelcome(c: Customization) {
    const links = c.greetingLinks ?? [];
    const setLink = (i: number, patch: Partial<{ label: string; url: string }>) => this.set("greetingLinks", links.map((l, j) => (j === i ? { ...l, ...patch } : l)));
    const body = html`
      <label><span class="cmx-label">Welcome DM ({name} = member, {server} = server name, {offers} = their next step)</span>
        <textarea class="cmx-textarea" data-testid="welcome-dm" .value=${c.welcomeDm} @input=${(e: Event) => this.set("welcomeDm", val(e))}></textarea></label>
      <label><span class="cmx-label">Greeting line 1 ("Read #start-here: …")</span>
        <input class="cmx-input" data-testid="greeting-intro" .value=${c.greetingIntro ?? ""} @input=${(e: Event) => this.set("greetingIntro", val(e))} /></label>
      <div class="cmx-label">Link buttons under the greeting (up to 5, https)</div>
      ${links.map((l, i) => html`<div class="cmc-2 cmc-linkrow">
        <input class="cmx-input" aria-label="Button label" placeholder="Label" .value=${l.label} @input=${(e: Event) => setLink(i, { label: val(e) })} />
        <div class="cmx-row"><input class="cmx-input grow" type="url" aria-label="Button link" placeholder="https://" .value=${l.url} @input=${(e: Event) => setLink(i, { url: val(e).trim() })} />
          <button class="cmx-btn sm ghost" aria-label="Remove button" @click=${() => this.set("greetingLinks", links.filter((_, j) => j !== i))}>${icon("trash")}</button></div>
      </div>`)}
      ${links.length < 5 ? html`<div><button class="cmx-btn sm" @click=${() => this.set("greetingLinks", [...links, { label: "", url: "" }])}>${icon("plus")} Add a button</button></div>` : nothing}`;
    return this.panel("Welcome", "personPlus", "What every new member sees in the welcome channel and in their DMs.", body, () => this.save(["welcomeDm", "greetingIntro", "greetingLinks"], "Welcome"), "welcome");
  }

  // ── rules ──

  private renderRules(c: Customization) {
    const r = c.rules;
    const body = html`
      <label><span class="cmx-label">Title</span><input class="cmx-input" .value=${r.title} @input=${(e: Event) => this.set("rules", { ...r, title: val(e) })} /></label>
      <label><span class="cmx-label">Rules (one per line, numbered when posted)</span>
        <textarea class="cmx-textarea tall" data-testid="rules-items" .value=${r.items.join("\n")} @change=${(e: Event) => this.set("rules", { ...r, items: lines(val(e)) })}></textarea></label>
      <label class="cmc-check"><input type="checkbox" data-testid="rules-show" .checked=${r.showInStartHere} @change=${(e: Event) => this.set("rules", { ...r, showInStartHere: checked(e) })} /> Post them above the Verify button in the start channel</label>
      <div class="cmx-preview"><span class="who">Start channel</span><span class="bot">BOT</span>
        <div class="cmc-pre"><b>${r.title}</b>${r.showInStartHere ? r.items.map((x, i) => html`<br />${i + 1}. ${x}`) : html`<br /><i>(rules hidden)</i>`}<br /><br /><b>Welcome!</b> Press <b>Verify</b> to unlock the server, or <b>Get help</b> to talk to staff.</div></div>`;
    return this.panel("Rules", "scrollText", "Your server's rules. They are posted with the Verify button and the AI follows them too.", body, () => this.save(["rules"], "Rules"), "rules");
  }

  // ── auto-responses ──

  private renderAuto(c: Customization) {
    const list = c.autoResponses;
    const setRule = (i: number, patch: Partial<AutoResponse>) => this.set("autoResponses", (this.c?.autoResponses ?? list).map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const body = html`
      <div class="cmc-offers">${list.map((r, i) => html`<div class="cmc-offer" data-rule=${r.id}>
        <div class="cmc-offer-h">
          <label class="cmc-check"><input type="checkbox" .checked=${r.enabled} @change=${(e: Event) => setRule(i, { enabled: checked(e) })} /> On</label>
          <input class="cmx-input grow" aria-label="Trigger phrases" data-testid="auto-triggers-${i}" placeholder="Phrases, comma separated" .value=${r.triggers.join(", ")}
            @change=${(e: Event) => setRule(i, { triggers: commaList(val(e)) })} />
          <button class="cmx-btn sm ghost" aria-label="Remove rule" @click=${() => this.set("autoResponses", list.filter((_, j) => j !== i))}>${icon("trash")}</button>
        </div>
        <label><span class="cmx-label">Reply</span><textarea class="cmx-textarea sm" data-testid="auto-reply-${i}" .value=${r.reply} @input=${(e: Event) => setRule(i, { reply: val(e) })}></textarea></label>
        <div class="cmc-3">
          <label><span class="cmx-label">Match</span><select class="cmx-select" @change=${(e: Event) => setRule(i, { match: val(e) === "contains" ? "contains" : "word" })}>
            <option value="word" ?selected=${r.match === "word"}>Whole words</option><option value="contains" ?selected=${r.match === "contains"}>Anywhere</option></select></label>
          <label><span class="cmx-label">Cooldown (minutes)</span><input class="cmx-input" type="number" min="0" max="1440" .value=${String(r.cooldownMinutes)}
            @input=${(e: Event) => setRule(i, { cooldownMinutes: Number(val(e)) || 0 })} /></label>
          <label><span class="cmx-label">Only in channel</span>${this.channelPicker(r.channelIds[0] ?? null, (v) => setRule(i, { channelIds: v ? [v] : [] }))}</label>
        </div>
      </div>`)}</div>
      ${list.length ? nothing : html`<div class="cmx-empty">No auto-replies yet.</div>`}
      <div><button class="cmx-btn sm" data-testid="add-auto" ?disabled=${list.length >= 50} @click=${() => this.set("autoResponses", [...list, { id: `rule-${list.length + 1}`, triggers: [], match: "word", reply: "", channelIds: [], cooldownMinutes: 30, enabled: true }])}>${icon("plus")} Add an auto-reply</button></div>
      <p class="cmx-note">Turn the <b>Auto-responses</b> feature on (Features tab) and test it before it goes live. Replies never ping anyone.</p>`;
    return this.panel("Auto-replies", "zap", "Answer common questions automatically when a message matches your phrases.", body, () => this.save(["autoResponses"], "Auto-replies"), "auto");
  }

  // ── persona + knowledge ──

  private renderPersona(c: Customization) {
    const p = c.persona;
    const k = c.knowledge;
    const setK = (i: number, patch: Partial<KnowledgeSource>) => this.set("knowledge", (this.c?.knowledge ?? k).map((x, j) => (j === i ? { ...x, ...patch } : x)));
    const body = html`
      <div class="cmc-2">
        <label><span class="cmx-label">Name the AI uses</span><input class="cmx-input" data-testid="persona-name" .value=${p.name} @input=${(e: Event) => this.set("persona", { ...p, name: val(e) })} /></label>
        <label><span class="cmx-label">Language</span><select class="cmx-select" data-testid="persona-language" @change=${(e: Event) => this.set("persona", { ...p, language: val(e) })}>
          ${LANGUAGES.map(([id, label]) => html`<option value=${id} ?selected=${p.language === id}>${label}</option>`)}
          ${LANGUAGES.some(([id]) => id === p.language) ? nothing : html`<option value=${p.language} selected>${p.language}</option>`}</select></label>
      </div>
      <label><span class="cmx-label">Tone</span><input class="cmx-input" .value=${p.tone} placeholder="friendly and concise" @input=${(e: Event) => this.set("persona", { ...p, tone: val(e) })} /></label>
      <label><span class="cmx-label">Instructions (what to focus on, what never to say)</span>
        <textarea class="cmx-textarea" data-testid="persona-instructions" .value=${p.instructions} @input=${(e: Event) => this.set("persona", { ...p, instructions: val(e) })}></textarea></label>
      <div class="cmx-label">Knowledge the AI may answer from</div>
      <div class="cmc-offers">${k.map((x, i) => html`<div class="cmc-offer">
        <div class="cmc-offer-h"><input class="cmx-input grow" aria-label="Title" placeholder="Title" data-testid="knowledge-title-${i}" .value=${x.title} @input=${(e: Event) => setK(i, { title: val(e) })} />
          <button class="cmx-btn sm ghost" aria-label="Remove note" @click=${() => this.set("knowledge", k.filter((_, j) => j !== i))}>${icon("trash")}</button></div>
        <input class="cmx-input" type="url" placeholder="Link (optional, https)" .value=${x.url ?? ""} @input=${(e: Event) => setK(i, { url: val(e).trim() || null })} />
        <textarea class="cmx-textarea" placeholder="FAQ answers, product notes, policies…" data-testid="knowledge-content-${i}" .value=${x.content} @input=${(e: Event) => setK(i, { content: val(e) })}></textarea>
      </div>`)}</div>
      <div><button class="cmx-btn sm" data-testid="add-knowledge" ?disabled=${k.length >= 30} @click=${() => this.set("knowledge", [...k, { id: `note-${k.length + 1}`, title: "", content: "", url: null }])}>${icon("plus")} Add a note</button></div>`;
    return this.panel("AI persona", "brain", "How the AI sounds in 1:1 guide threads, and what it knows about your community. It never invents links or prices.", body, () => this.save(["persona", "knowledge"], "AI persona"), "persona");
  }

  // ── moderation ──

  private renderModeration(c: Customization) {
    const m = c.moderation;
    const body = html`
      <label class="cmc-check"><input type="checkbox" data-testid="financial-claims" .checked=${m.financialClaims === true}
        @change=${(e: Event) => this.set("moderation", { ...m, financialClaims: checked(e) })} /> Remove financial promises ("guaranteed profit", "risk-free", "20% a month"…): for trading / investing communities</label>
      <label class="cmc-check"><input type="checkbox" .checked=${m.blockInvites} @change=${(e: Event) => this.set("moderation", { ...m, blockInvites: checked(e) })} /> Remove invite links to other servers</label>
      <div class="cmc-2">
        <label><span class="cmx-label">Phrases to remove (one per line)</span><textarea class="cmx-textarea" data-testid="banned-phrases" .value=${m.extraBannedClaims.join("\n")}
          @change=${(e: Event) => this.set("moderation", { ...m, extraBannedClaims: lines(val(e)) })}></textarea></label>
        <label><span class="cmx-label">Scam websites (one per line)</span><textarea class="cmx-textarea" .value=${m.extraScamDomains.join("\n")}
          @change=${(e: Event) => this.set("moderation", { ...m, extraScamDomains: lines(val(e)) })}></textarea></label>
      </div>
      <div class="cmx-label">Never auto-moderate these roles</div>
      ${this.rolesPicker(m.exemptRoleIds ?? [], (v) => this.set("moderation", { ...m, exemptRoleIds: v }), "exempt-roles")}
      <label><span class="cmx-label">Disclaimer (attached in the channels you tag on the Setup › Channels step)</span>
        <textarea class="cmx-textarea" data-testid="disclaimer" .value=${c.disclaimer} @input=${(e: Event) => this.set("disclaimer", val(e))}></textarea></label>`;
    return this.panel("Moderation", "shieldCheck", "Your own lists on top of the built-in scam protection. How strict (account age, raids) is the preset on Setup › Fine-tune.", body, () => this.save(["moderation", "disclaimer"], "Moderation"), "moderation");
  }

  // ── permissions ──

  private renderPermissions(c: Customization) {
    const p = c.permissions;
    const a = p.agent;
    const body = html`
      <div class="cmx-label">Manager roles (claim leads; never auto-moderated)</div>
      ${this.rolesPicker(p.managerRoleIds, (v) => this.set("permissions", { ...p, managerRoleIds: v }), "manager-roles")}
      <div class="cmx-label">Ticket team (added to every new ticket)</div>
      ${this.rolesPicker(p.ticketRoleIds, (v) => this.set("permissions", { ...p, ticketRoleIds: v }), "ticket-roles")}
      <div class="cmx-label">What the AI agent may do on its own (bans, kicks and @everyone always wait for your OK)</div>
      <div class="cmc-col">
        <label class="cmc-check"><input type="checkbox" data-testid="agent-moderate" .checked=${a.moderate} @change=${(e: Event) => this.set("permissions", { ...p, agent: { ...a, moderate: checked(e) } })} /> Warn and time out members</label>
        <label class="cmc-check"><input type="checkbox" data-testid="agent-post" .checked=${a.post} @change=${(e: Event) => this.set("permissions", { ...p, agent: { ...a, post: checked(e) } })} /> Schedule posts</label>
        <label class="cmc-check"><input type="checkbox" data-testid="agent-dm" .checked=${a.dm} @change=${(e: Event) => this.set("permissions", { ...p, agent: { ...a, dm: checked(e) } })} /> DM members</label>
      </div>`;
    return this.panel("Permissions", "lock", "Who on your team can act, and what the AI may do without asking.", body, () => this.save(["permissions"], "Permissions"), "permissions");
  }

  // ── structure ──

  private renderStructure(c: Customization) {
    const st = c.structure;
    const setC = (id: string, patch: Partial<{ name: string; private: boolean; topic: string }>) => {
      const now = this.c?.structure ?? st;
      const cur = channelCreateSpec({ structure: now }, id as never);
      this.set("structure", { ...now, channels: { ...now.channels, [id]: { ...cur, ...patch } } });
    };
    const roleIds = [...ROLE_PURPOSES.map((r) => r.id as string), ...c.offers.map(roleKeyOf)];
    const setR = (id: string, name: string) => {
      const now = this.c?.structure ?? st;
      const cur = roleCreateSpec({ structure: now, offers: c.offers }, id);
      this.set("structure", { ...now, roles: { ...now.roles, [id]: { ...cur, name } } });
    };
    const body = html`
      <div class="cmx-label">Channels</div>
      <div class="cmc-struct">${CHANNEL_PURPOSES.map((p) => {
        const spec = channelCreateSpec({ structure: st }, p.id);
        return html`<div class="cmc-struct-row"><span class="cmc-struct-l">${p.label}</span>
          <input class="cmx-input cmx-mono" aria-label="${p.label} channel name" data-testid="struct-channel-${p.id}" .value=${spec.name} @change=${(e: Event) => setC(p.id, { name: val(e) })} />
          <label class="cmc-check"><input type="checkbox" .checked=${spec.private} @change=${(e: Event) => setC(p.id, { private: checked(e) })} /> Staff only</label></div>`;
      })}</div>
      <div class="cmx-label">Roles</div>
      <div class="cmc-struct">${[...new Set(roleIds)].map((r) => html`<div class="cmc-struct-row"><span class="cmc-struct-l cmx-mono">${r}</span>
        <input class="cmx-input" aria-label="${r} role name" .value=${roleCreateSpec({ structure: st, offers: c.offers }, r).name} @change=${(e: Event) => setR(r, val(e))} /><span></span></div>`)}</div>`;
    return this.panel("Structure", "layers", "Names the bot uses when you press Create on the Channels & roles step. Existing channels and roles are never renamed.", body, () => this.save(["structure"], "Structure"), "structure");
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "community-customize": CommunityCustomize;
  }
}
