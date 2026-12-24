/**
 * <mesh-customize-panel> — the "Customize map" side panel on /mesh.
 *
 * Sections: Theme · Background · Agents · Rooms · Decorations. Every change is a
 * patch to the shared MeshMapCustomization (meshCustomizationStore.save), so
 * the map re-renders live and any other open map (dashboard band, HUD) follows
 * via "mesh.customization.changed". Agents edit the same object through the
 * gateway, which is why the panel carries an "Ask your agent" hint.
 *
 * Image choice uses the shared <office-asset-picker> (`asset-selected` {url}).
 */
import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../../icons";
import { SECTORS } from "./iso/sector-defs";
import {
  MESH_THEMES,
  newDecorationId,
  resolveMeshTheme,
  type MeshMapCustomization,
} from "./mesh-customization.js";
import { meshCustomizationStore, type AssetKind, type RpcClient } from "./mesh-customization-client.js";
import { MESH_DECOR_SELECTED_EVENT, MESH_EDIT_EVENT, MESH_VIEW_CENTER_REQUEST } from "./mesh-customization-engine.js";
import "../../components/office-asset-picker.js";
import { AGENT_SPRITE_SRC } from "./agent-sprites";
import { openCharacterEditor } from "./character-editor-bus";
import {
  CLI_BACKENDS,
  CLI_BACKEND_LABEL,
  type CliBackend,
  type CliCharacterProfile,
} from "./cli-characters";
import { providerLogoFor, providerLogoUrl } from "./provider-logos";

const BACKEND_SLOT: Record<CliBackend, string> = { "claude-code": "claude", codex: "codex", opencode: "opencode", gemini: "gemini", grok: "default" };

type Section = "theme" | "background" | "agents" | "characters" | "rooms" | "decorations";
type PickTarget = { kind: AssetKind; label: string; apply: (url: string) => Promise<unknown>; agentId?: string; agentName?: string };

export interface PanelAgent {
  id: string;
  name: string;
}

const SECTIONS: Array<{ id: Section; label: string; icon: TemplateResult }> = [
  { id: "theme", label: "Theme", icon: icons.palette },
  { id: "background", label: "Background", icon: icons.image },
  { id: "agents", label: "Agents", icon: icons.users },
  { id: "characters", label: "Characters", icon: icons.person },
  { id: "rooms", label: "Rooms", icon: icons.house },
  { id: "decorations", label: "Decor", icon: icons.layers },
];

const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

@customElement("mesh-customize-panel")
export class MeshCustomizePanel extends LitElement {
  @property({ attribute: false }) client: RpcClient | null = null;
  /** Agents to offer (else loaded via agents.list). */
  @property({ attribute: false }) agents: PanelAgent[] | null = null;
  @property() section: Section = "theme";
  @state() private value: MeshMapCustomization = meshCustomizationStore.get();
  @state() private picking: PickTarget | null = null;
  @state() private loadedAgents: PanelAgent[] = [];
  @state() private selectedDecor: string | null = null;
  @state() private error = "";
  private off: (() => void) | null = null;

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      width: 384px;
      max-width: 100%;
      max-height: 100%;
      box-sizing: border-box;
      color: var(--text, #e8e6e3);
      font-size: 12.5px;
      background: linear-gradient(180deg, rgba(20, 18, 14, 0.9), rgba(10, 10, 12, 0.94));
      border: 1px solid rgba(212, 175, 55, 0.26);
      border-radius: 16px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.05);
      backdrop-filter: blur(18px) saturate(1.2);
      -webkit-backdrop-filter: blur(18px) saturate(1.2);
      overflow: hidden;
    }
    header { display: flex; align-items: center; gap: 10px; padding: 14px 14px 10px; }
    header .ttl { flex: 1; min-width: 0; }
    header h2 { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: 0.04em; }
    header p { margin: 2px 0 0; color: var(--muted, #a7a29a); font-size: 11px; }
    .badge { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: rgba(212, 175, 55, 0.14); color: var(--g-primary, #d4af37); }
    button { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; border-radius: 8px; }
    button:focus-visible { outline: 2px solid var(--g-primary, #d4af37); outline-offset: 1px; }
    .icon-btn { width: 30px; height: 30px; justify-content: center; color: var(--muted, #a7a29a); }
    .icon-btn:hover { background: rgba(255, 255, 255, 0.06); color: var(--text, #e8e6e3); }
    nav { display: flex; gap: 2px; margin: 0 10px; padding: 3px; border-radius: 11px; background: rgba(255, 255, 255, 0.035); border: 1px solid rgba(255, 255, 255, 0.05); }
    nav button { flex: 1; min-width: 0; flex-direction: column; gap: 3px; justify-content: center; padding: 7px 1px; font-size: 9px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted, #a7a29a); }
    nav button[aria-selected="true"] { background: linear-gradient(180deg, rgba(212, 175, 55, 0.22), rgba(212, 175, 55, 0.08)); color: var(--g-primary, #d4af37); }
    nav button:hover { color: var(--text, #e8e6e3); }
    .body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 14px; scrollbar-width: thin; }
    h3 { margin: 0 0 8px; font-size: 10.5px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted, #a7a29a); font-weight: 600; }
    .themes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .theme { flex-direction: column; gap: 6px; padding: 8px; border: 1px solid rgba(255, 255, 255, 0.07); background: rgba(255, 255, 255, 0.025); font-size: 11px; font-weight: 600; }
    .theme[aria-pressed="true"] { border-color: var(--g-primary, #d4af37); background: rgba(212, 175, 55, 0.1); }
    .theme .sw { width: 100%; height: 34px; border-radius: 6px; }
    .preview { position: relative; height: 150px; border-radius: 12px; overflow: hidden; border: 1px solid rgba(255, 255, 255, 0.08); background: #0b0b0d; }
    .preview img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .preview .empty { position: absolute; inset: 0; display: grid; place-items: center; color: var(--muted, #a7a29a); font-size: 11.5px; }
    .row { display: flex; gap: 8px; margin-top: 10px; }
    .btn { flex: 1; justify-content: center; padding: 8px 10px; font-weight: 600; border: 1px solid rgba(212, 175, 55, 0.28); color: var(--text, #e8e6e3); }
    .btn:hover { background: rgba(212, 175, 55, 0.12); }
    .btn.primary { background: var(--g-primary, #d4af37); color: #0b0b0d; border-color: transparent; }
    .btn.primary:hover { background: #e6c45a; }
    .btn.ghost { border-color: rgba(255, 255, 255, 0.1); color: var(--muted, #a7a29a); }
    .agents { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .agent { flex-direction: column; gap: 6px; padding: 10px 6px 8px; border: 1px solid rgba(255, 255, 255, 0.07); background: rgba(255, 255, 255, 0.025); text-align: center; position: relative; }
    .agent:hover { border-color: rgba(212, 175, 55, 0.4); }
    .avatar { width: 52px; height: 52px; border-radius: 50%; display: grid; place-items: center; background: radial-gradient(circle at 30% 25%, rgba(212, 175, 55, 0.3), rgba(20, 20, 24, 0.9)); border: 2px solid rgba(212, 175, 55, 0.5); overflow: hidden; color: var(--g-primary, #d4af37); font-weight: 700; font-size: 16px; }
    .avatar img { width: 100%; height: 100%; object-fit: cover; }
    .agent .nm { font-size: 11px; font-weight: 600; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .agent .reset { position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; justify-content: center; border-radius: 6px; color: var(--muted, #a7a29a); }
    .agent .reset:hover { background: rgba(255, 90, 90, 0.16); color: #ff8a8a; }
    .agent .reset svg, .mini svg { width: 13px; height: 13px; }
    .rooms { display: flex; flex-direction: column; gap: 8px; }
    .room { display: grid; grid-template-columns: 44px 1fr auto auto; gap: 8px; align-items: center; padding: 8px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.06); background: rgba(255, 255, 255, 0.02); }
    .thumb { width: 44px; height: 30px; border-radius: 6px; overflow: hidden; border: 1px solid rgba(255, 255, 255, 0.1); background: rgba(212, 175, 55, 0.06); display: grid; place-items: center; color: var(--muted, #a7a29a); }
    .thumb img { width: 100%; height: 100%; object-fit: cover; }
    .thumb svg { width: 14px; height: 14px; }
    input[type="text"] { box-sizing: border-box; width: 100%; min-width: 0; padding: 6px 8px; border-radius: 7px; border: 1px solid rgba(255, 255, 255, 0.1); background: rgba(0, 0, 0, 0.3); color: inherit; font: inherit; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.06em; }
    input[type="text"]:focus { outline: none; border-color: var(--g-primary, #d4af37); }
    input[type="color"] { width: 28px; height: 28px; padding: 0; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 7px; background: none; cursor: pointer; }
    .mini { width: 26px; height: 26px; justify-content: center; color: var(--muted, #a7a29a); border: 1px solid rgba(255, 255, 255, 0.08); }
    .mini:hover { color: var(--g-primary, #d4af37); border-color: rgba(212, 175, 55, 0.4); }
    .decos { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
    .deco { display: grid; grid-template-columns: 44px 1fr auto; gap: 10px; align-items: center; padding: 8px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.06); }
    .deco.sel { border-color: var(--g-primary, #d4af37); background: rgba(212, 175, 55, 0.07); }
    .deco input[type="range"] { width: 100%; accent-color: var(--g-primary, #d4af37); }
    .deco .meta { font-size: 10.5px; color: var(--muted, #a7a29a); }
    .hint { margin-top: 14px; display: flex; gap: 10px; padding: 10px 12px; border-radius: 12px; background: linear-gradient(135deg, rgba(212, 175, 55, 0.12), rgba(212, 175, 55, 0.03)); border: 1px solid rgba(212, 175, 55, 0.22); font-size: 11.5px; line-height: 1.45; }
    .hint svg { flex-shrink: 0; color: var(--g-primary, #d4af37); margin-top: 1px; }
    .hint em { color: var(--g-primary, #d4af37); font-style: normal; font-weight: 600; }
    .picker-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .picker-head strong { flex: 1; font-size: 12.5px; }
    .note { margin-top: 8px; color: var(--muted, #a7a29a); font-size: 11px; }
    .err { margin-top: 8px; color: #ff8a8a; font-size: 11.5px; }
    .chars { display: flex; flex-direction: column; gap: 8px; }
    .char { display: grid; grid-template-columns: 44px 1fr auto auto; gap: 10px; align-items: center; padding: 8px 10px; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.06); background: rgba(255, 255, 255, 0.02); }
    .char.set { border-color: rgba(212, 175, 55, 0.3); background: linear-gradient(90deg, rgba(212, 175, 55, 0.08), rgba(255, 255, 255, 0.01)); }
    .char .fig { position: relative; width: 44px; height: 48px; border-radius: 10px; display: grid; place-items: center; background: radial-gradient(circle at 50% 90%, var(--glow, rgba(212, 175, 55, 0.25)), rgba(10, 10, 12, 0.6) 70%); overflow: hidden; }
    .char .fig img.s { height: 42px; image-rendering: pixelated; }
    .char .fig .tint { position: absolute; left: 50%; top: 3px; width: 28px; height: 42px; transform: translateX(-50%); mix-blend-mode: multiply; opacity: 0.62;
      -webkit-mask-size: contain; mask-size: contain; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; -webkit-mask-position: center; mask-position: center; }
    .char .fig img.p { width: 36px; height: 36px; border-radius: 50%; object-fit: cover; border: 2px solid var(--tag, rgba(212, 175, 55, 0.6)); }
    .char .fig img.l { position: absolute; right: 2px; top: 2px; width: 12px; height: 12px; }
    .char .meta { min-width: 0; }
    .char .meta b { display: block; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .char .meta span { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; font-size: 10.5px; color: var(--muted, #a7a29a); margin-top: 2px; }
    .char .dot { width: 9px; height: 9px; border-radius: 50%; border: 1px solid rgba(255, 255, 255, 0.25); display: inline-block; }
    .subh { display: flex; align-items: center; justify-content: space-between; margin: 16px 0 8px; }
    .subh h3 { margin: 0; }
    @media (max-width: 640px) {
      :host { width: 100%; border-radius: 16px 16px 0 0; }
      .themes { grid-template-columns: repeat(3, 1fr); }
      .agents { grid-template-columns: repeat(3, 1fr); }
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    this.off = meshCustomizationStore.subscribe((c) => (this.value = c));
    this.value = meshCustomizationStore.get();
    window.addEventListener(MESH_DECOR_SELECTED_EVENT, this.onDecorSelected as EventListener);
    void meshCustomizationStore.attach(this.client);
    void this.loadAgents();
    this.syncEdit();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    window.removeEventListener(MESH_DECOR_SELECTED_EVENT, this.onDecorSelected as EventListener);
    window.dispatchEvent(new CustomEvent(MESH_EDIT_EVENT, { detail: { on: false } }));
  }

  override updated(changed: Map<string, unknown>): void {
    if (changed.has("section") || changed.has("selectedDecor")) this.syncEdit();
    if (changed.has("client") && this.client) {
      void meshCustomizationStore.attach(this.client);
      if (!this.loadedAgents.length) void this.loadAgents();
    }
  }

  private syncEdit(): void {
    window.dispatchEvent(
      new CustomEvent(MESH_EDIT_EVENT, { detail: { on: this.section === "decorations", selected: this.selectedDecor } }),
    );
  }

  private readonly onDecorSelected = (e: CustomEvent<{ id: string | null }>): void => {
    this.selectedDecor = e.detail?.id ?? null;
  };

  private async loadAgents(): Promise<void> {
    if (this.agents?.length || !this.client) return;
    try {
      const res = await this.client.request<{ agents?: Array<{ id: string; name?: string; identity?: { name?: string } }> }>("agents.list", {});
      this.loadedAgents = (res?.agents ?? []).map((a) => ({ id: a.id, name: a.identity?.name || a.name || a.id }));
    } catch {
      /* offline — the grid still shows agents that already have images */
    }
  }

  private agentList(): PanelAgent[] {
    const base = this.agents?.length ? this.agents : this.loadedAgents;
    const out = [...base];
    for (const id of Object.keys(this.value.agentImages)) if (!out.some((a) => a.id === id)) out.push({ id, name: id });
    if (!out.length) out.push({ id: "main", name: "Main" });
    return out;
  }

  private async save(patch: Parameters<typeof meshCustomizationStore.save>[0]): Promise<void> {
    this.error = "";
    try {
      await meshCustomizationStore.save(patch);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private pick(target: PickTarget): void {
    this.picking = target;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async onAssetSelected(e: CustomEvent<{ url?: string }>): Promise<void> {
    const url = e.detail?.url;
    const target = this.picking;
    if (!url || !target) return;
    this.picking = null;
    await target.apply(url);
  }

  private renderPicker(t: PickTarget) {
    // Shared <office-asset-picker> (Upload + FlyPic) — talks to office.asset.* on the app gateway.
    return html`
      <div class="picker-head">
        <button class="icon-btn" type="button" title="Back" aria-label="Back" @click=${() => (this.picking = null)}>${icons.arrowLeft}</button>
        <strong>${t.label}</strong>
      </div>
      <office-asset-picker
        kind=${t.kind}
        agentid=${t.agentId ?? ""}
        @asset-selected=${(e: CustomEvent<{ url?: string }>) => void this.onAssetSelected(e)}
      ></office-asset-picker>
    `;
  }

  private renderTheme() {
    const active = resolveMeshTheme(this.value.themeId)?.id ?? "";
    return html`
      <h3>Map theme</h3>
      <div class="themes">
        ${MESH_THEMES.map(
          (t) => html`<button
            class="theme"
            type="button"
            aria-pressed=${active === t.id}
            @click=${() => void this.save({ themeId: active === t.id ? null : t.id })}
          >
            <span class="sw" style="background: linear-gradient(135deg, ${hex(t.wash)} 0%, ${hex(t.accent)} 140%); box-shadow: inset 0 0 0 1px ${hex(t.accent)}55"></span>
            ${t.name}
          </button>`,
        )}
      </div>
      <p class="note">${active ? "Tap the active theme again to follow your app colours." : "Following your app colours."}</p>
    `;
  }

  private renderBackground() {
    const bg = this.value.backgroundUrl;
    return html`
      <h3>Backdrop</h3>
      <div class="preview">${bg ? html`<img src=${bg} alt="Map backdrop" />` : html`<div class="empty">Default starfield</div>`}</div>
      <div class="row">
        <button class="btn primary" type="button" @click=${() => this.pick({ kind: "background", label: "Map backdrop", apply: (url) => this.save({ backgroundUrl: url }) })}>
          ${icons.sparkles} ${bg ? "Change" : "Add backdrop"}
        </button>
        ${bg ? html`<button class="btn ghost" type="button" @click=${() => void this.save({ backgroundUrl: null })}>${icons.x} Clear</button>` : nothing}
      </div>
      <p class="note">Scaled to cover the screen — never stretched — with a soft parallax as you pan.</p>
    `;
  }

  private renderAgents() {
    return html`
      <h3>Agent images</h3>
      <div class="agents">
        ${this.agentList().map((a) => {
          const img = this.value.agentImages[a.id];
          return html`<button
            class="agent"
            type="button"
            title="Set ${a.name}'s image"
            @click=${() =>
              this.pick({
                kind: "agent-image",
                label: `${a.name} — portrait or sprite`,
                agentId: a.id,
                agentName: a.name,
                apply: (url) => this.save({ agentImages: { [a.id]: url } }),
              })}
          >
            <span class="avatar">${img ? html`<img src=${img} alt="" />` : a.name.slice(0, 1).toUpperCase()}</span>
            <span class="nm">${a.name}</span>
            ${img
              ? html`<span
                  class="reset"
                  role="button"
                  tabindex="0"
                  title="Reset to the default character"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    void this.save({ agentImages: { [a.id]: null } });
                  }}
                  >${icons.refresh}</span
                >`
              : nothing}
          </button>`;
        })}
      </div>
      <p class="note">Every session of an agent uses its image. Transparent PNGs stand on the floor; photos become round portraits.</p>
    `;
  }

  private charSummary(p: CliCharacterProfile | undefined) {
    if (!p) return html`<span>Default look</span>`;
    const bits: unknown[] = [];
    for (const k of ["bodyColor", "glowColor", "tagColor"] as const) if (p[k]) bits.push(html`<i class="dot" style="background:${p[k]}" title=${k}></i>`);
    const words = [p.displayName, p.outfit, p.accessory && p.accessory !== "none" ? p.accessory : "", p.model3d === "helmet" ? "helmet" : p.model3d === "bot" ? "bot" : "", p.badge === false ? "no badge" : "", p.homeZone ? p.homeZone.replace(/-/g, " ") : ""].filter(Boolean);
    return html`<span>${bits}${words.join(" · ") || "Custom colours"}</span>`;
  }

  private charFigure(p: CliCharacterProfile | undefined, backend: CliBackend | null) {
    const slot = p?.sprite ?? (backend ? BACKEND_SLOT[backend] : "default");
    const style = `${p?.glowColor ? `--glow:${p.glowColor}66;` : ""}${p?.tagColor ? `--tag:${p.tagColor};` : ""}`;
    return html`<span class="fig" style=${style}>
      ${p?.imageUrl
        ? html`<img class="p" src=${p.imageUrl} alt="" />`
        : html`<img class="s" src=${AGENT_SPRITE_SRC[slot] ?? AGENT_SPRITE_SRC.default} alt="" />${p?.bodyColor
              ? html`<i class="tint" style="background:${p.bodyColor};-webkit-mask-image:url(${AGENT_SPRITE_SRC[slot] ?? AGENT_SPRITE_SRC.default});mask-image:url(${AGENT_SPRITE_SRC[slot] ?? AGENT_SPRITE_SRC.default})"></i>`
              : nothing}`}
      ${backend && p?.badge !== false ? html`<img class="l" src=${providerLogoUrl(providerLogoFor(backend))} alt="" />` : nothing}
    </span>`;
  }

  private charRow(key: string, title: string, p: CliCharacterProfile | undefined, backend: CliBackend | null, edit: () => void, reset: () => void) {
    return html`<div class="char ${p ? "set" : ""}" data-char=${key}>
      ${this.charFigure(p, backend)}
      <div class="meta"><b>${title}</b>${this.charSummary(p)}</div>
      <button class="mini" type="button" title="Edit ${title}" aria-label="Edit ${title}" @click=${edit}>${icons.edit}</button>
      <button class="mini" type="button" title="Reset ${title}" aria-label="Reset ${title}" ?disabled=${!p} @click=${reset}>${icons.refresh}</button>
    </div>`;
  }

  private renderCharacters() {
    const ch = this.value.cliCharacters;
    const save = (bucket: "backends" | "labels" | "runs" | "pinned", key: string) => () => void this.save({ cliCharacters: { [bucket]: { [key]: null } } });
    const labels = Object.entries(ch?.labels ?? {});
    const runs = Object.entries(ch?.runs ?? {});
    const pinned = Object.entries(ch?.pinned ?? {});
    return html`
      <h3>CLI agent characters</h3>
      <div class="chars">
        ${CLI_BACKENDS.map((b) =>
          this.charRow(
            `backend:${b}`,
            `All ${CLI_BACKEND_LABEL[b]} agents`,
            ch?.backends[b],
            b,
            () => openCharacterEditor({ sessionKey: "", coderBackend: b, isBuild: true }, { scope: "backend", backend: b }),
            save("backends", b),
          ),
        )}
      </div>
      <div class="subh">
        <h3>Label patterns</h3>
        <button class="mini" type="button" title="Add a label pattern" aria-label="Add a label pattern" @click=${() => openCharacterEditor({ sessionKey: "", isBuild: true }, { scope: "label", labelPattern: "" })}>${icons.plus}</button>
      </div>
      <div class="chars">
        ${labels.length
          ? labels.map(([pat, p]) => this.charRow(`label:${pat}`, pat, p, null, () => openCharacterEditor({ sessionKey: "", isBuild: true, label: pat.replace(/[*?]/g, "") }, { scope: "label", labelPattern: pat }), save("labels", pat)))
          : html`<p class="note">Style every run whose label matches, e.g. <em>Office3D*</em>.</p>`}
      </div>
      ${runs.length || pinned.length
        ? html`<div class="subh"><h3>Runs & pinned agents</h3></div>
            <div class="chars">
              ${pinned.map(([id, p]) => this.charRow(`pinned:${id}`, `Pinned · ${id}`, p, null, () => openCharacterEditor({ sessionKey: "", agentId: id }, { scope: "pinned", pinned: true }), save("pinned", id)))}
              ${runs.map(([id, p]) => this.charRow(`run:${id}`, p.displayName ? `${p.displayName} · run` : `Run ${id.slice(0, 14)}`, p, null, () => openCharacterEditor({ sessionKey: "", runId: id, isBuild: true }, { scope: "run" }), save("runs", id)))}
            </div>`
        : nothing}
      <div class="row">
        <button class="btn ghost" type="button" ?disabled=${!ch} @click=${() => {
          if (confirm("Reset every CLI agent character to the default look?")) void this.save({ cliCharacters: { reset: true } });
        }}>${icons.refresh} Reset all characters</button>
      </div>
      <p class="note">Click any agent on the map and choose <em>Character</em> to style just that run. Order: run, label pattern, pinned agent, backend.</p>
    `;
  }

  private renderRooms() {
    const ov = this.value.roomOverrides ?? {};
    return html`
      <h3>Rooms</h3>
      <div class="rooms">
        ${SECTORS.map((s) => {
          const o = ov[s.id] ?? {};
          return html`<div class="room">
            <button
              class="thumb"
              type="button"
              title="Room floor image"
              @click=${() => this.pick({ kind: "decoration", label: `${titleCase(s.name)} — floor image`, apply: (url) => this.save({ roomOverrides: { [s.id]: { imageUrl: url } } }) })}
            >
              ${o.imageUrl ? html`<img src=${o.imageUrl} alt="" />` : icons.image}
            </button>
            <input
              type="text"
              maxlength="40"
              .value=${o.name ?? ""}
              placeholder=${s.name}
              aria-label="Rename ${s.name}"
              @change=${(e: Event) => void this.save({ roomOverrides: { [s.id]: { name: (e.target as HTMLInputElement).value.trim() || null } } })}
            />
            <input
              type="color"
              .value=${o.color ?? "#d4af37"}
              aria-label="${s.name} colour"
              @change=${(e: Event) => void this.save({ roomOverrides: { [s.id]: { color: (e.target as HTMLInputElement).value } } })}
            />
            <button class="mini" type="button" title="Reset room" aria-label="Reset ${s.name}" ?disabled=${!ov[s.id]} @click=${() => void this.save({ roomOverrides: { [s.id]: null } })}>
              ${icons.refresh}
            </button>
          </div>`;
        })}
      </div>
    `;
  }

  private viewCenter(): { x: number; y: number } {
    let at = { x: 800, y: 600 };
    window.dispatchEvent(new CustomEvent(MESH_VIEW_CENTER_REQUEST, { detail: { reply: (x: number, y: number) => (at = { x, y }) } }));
    return at;
  }

  private renderDecorations() {
    const list = this.value.decorations ?? [];
    const update = (id: string, patch: Partial<(typeof list)[number]>) =>
      this.save({ decorations: list.map((d) => (d.id === id ? { ...d, ...patch } : d)) });
    return html`
      <h3>Decorations</h3>
      <button
        class="btn primary"
        style="width:100%"
        type="button"
        @click=${() =>
          this.pick({
            kind: "decoration",
            label: "New decoration",
            apply: async (url) => {
              const c = this.viewCenter();
              const id = newDecorationId(list);
              await this.save({ decorations: [...list, { id, imageUrl: url, x: c.x, y: c.y, scale: 1 }] });
              this.selectedDecor = id;
            },
          })}
      >
        ${icons.plus} Add decoration
      </button>
      <p class="note">${icons.move} Drag decorations on the map to move them while this tab is open.</p>
      <div class="decos">
        ${list.map(
          (d, i) => html`<div class="deco ${this.selectedDecor === d.id ? "sel" : ""}" @click=${() => (this.selectedDecor = d.id)}>
            <span class="thumb"><img src=${d.imageUrl} alt="" /></span>
            <div>
              <div class="meta">Decoration ${i + 1} · size ${Math.round((d.scale ?? 1) * 100)}%</div>
              <input
                type="range"
                min="0.2"
                max="4"
                step="0.05"
                .value=${String(d.scale ?? 1)}
                aria-label="Decoration size"
                @change=${(e: Event) => void update(d.id, { scale: Number((e.target as HTMLInputElement).value) })}
              />
            </div>
            <button class="mini" type="button" title="Delete decoration" aria-label="Delete decoration" @click=${(e: Event) => {
              e.stopPropagation();
              void this.save({ decorations: list.filter((x) => x.id !== d.id) });
            }}>${icons.trash}</button>
          </div>`,
        )}
      </div>
    `;
  }

  override render() {
    const body = this.picking
      ? this.renderPicker(this.picking)
      : this.section === "theme"
        ? this.renderTheme()
        : this.section === "background"
          ? this.renderBackground()
          : this.section === "agents"
            ? this.renderAgents()
            : this.section === "characters"
              ? this.renderCharacters()
            : this.section === "rooms"
              ? this.renderRooms()
              : this.renderDecorations();
    return html`
      <header>
        <span class="badge">${icons.palette}</span>
        <div class="ttl">
          <h2>Customize map</h2>
          <p>${meshCustomizationStore.gatewayBacked === false ? "Saved on this device" : "Saved to your gateway · live on every screen"}</p>
        </div>
        <button class="icon-btn" type="button" title="Close" aria-label="Close customize panel" @click=${() => this.close()}>${icons.x}</button>
      </header>
      <nav role="tablist" aria-label="Customize sections">
        ${SECTIONS.map(
          (s) => html`<button
            type="button"
            role="tab"
            aria-selected=${this.section === s.id}
            @click=${() => {
              this.picking = null;
              this.section = s.id;
            }}
          >
            ${s.icon}${s.label}
          </button>`,
        )}
      </nav>
      <div class="body">
        ${body}
        ${this.error ? html`<div class="err" role="alert">${this.error}</div>` : nothing}
        ${this.picking
          ? nothing
          : html`<div class="hint">
              ${icons.bot}
              <span>Agents can customize this too. Ask your agent: ${this.section === "characters" ? html`<em>“make all Codex agents wear hoodies with a green glow”</em>` : html`<em>“make the mesh map a neon Tokyo night theme”</em> or <em>“give Coder a FlyPic portrait as a samurai”</em>`}.</span>
            </div>`}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mesh-customize-panel": MeshCustomizePanel;
  }
}
