/**
 * <mesh-character-editor> — "Customize character" for CLI agents on the Agent Mesh.
 *
 * Opened from the 2D hover card, the 3D agent dock or the Characters tab of the
 * Customize map panel (character-editor-bus.ts). Edits one profile at a scope —
 * this run · all <backend> agents · a label pattern · a pinned agent — with a
 * live preview of the real 2D sprite and the real 3D avatar (character-preview.ts).
 * Save patches MeshMapCustomization.cliCharacters through the shared store, so
 * every open mesh (2D + 3D + office) updates on "mesh.customization.changed".
 *
 * Portraits: upload works fully offline of FlyPic; FlyPic generation goes through
 * <office-asset-picker>, which shows a clear message when FlyPic is out of credit.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../../icons";
import "../../components/office-asset-picker.js";
import { AGENT_SPRITE_SRC } from "./agent-sprites";
import type { CharacterEditTarget } from "./character-editor-bus";
import {
  CHARACTER_ACCESSORIES,
  CHARACTER_MODELS_3D,
  CHARACTER_MODEL_LABEL,
  CHARACTER_OUTFITS,
  CHARACTER_PRESETS,
  CHARACTER_SPRITES,
  CHARACTER_SPRITE_LABEL,
  CHARACTER_ZONES,
  CLI_BACKEND_LABEL,
  IDLE_ANIMS,
  PROFILE_FIELDS,
  WORK_ANIMS,
  characterLayers,
  emptyCliCharacters,
  normalizeBackend,
  normalizeProfile,
  resolveCliCharacter,
  type CharacterSubject,
  type CliBackend,
  type CliCharacterProfile,
  type CliCharacters,
  type ProfilePatch,
} from "./cli-characters";
import { meshCustomizationStore, type RpcClient } from "./mesh-customization-client";
import { providerLogoFor, providerLogoUrl } from "./provider-logos";

type Scope = "run" | "backend" | "label" | "pinned";
type Bucket = "runs" | "backends" | "labels" | "pinned";
const BUCKET: Record<Scope, Bucket> = { run: "runs", backend: "backends", label: "labels", pinned: "pinned" };

const SLOT_FOR: Record<CliBackend, string> = { "claude-code": "claude", codex: "codex", opencode: "opencode", gemini: "gemini", grok: "default" };
const BACKEND_ACCENT: Record<CliBackend, number> = { "claude-code": 0xd97745, codex: 0x10a37f, opencode: 0x7c8cff, gemini: 0x4f8bf5, grok: 0xb9bdc6 };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const ANIM_LABEL: Record<string, string> = { breathe: "Breathe", look: "Look around", still: "Still", bounce: "Bounce", type: "Type", think: "Think", pulse: "Glow pulse" };

/** "Office3D engine fix" → "Office3D*". */
export function suggestLabelPattern(label: string | undefined): string {
  const w = (label ?? "").trim().split(/[\s:·/|-]+/)[0] ?? "";
  return w ? `${w}*` : "";
}

@customElement("mesh-character-editor")
export class MeshCharacterEditor extends LitElement {
  @property({ attribute: false }) target: CharacterEditTarget | null = null;
  @property({ attribute: false }) client: RpcClient | null = null;
  @property({ type: Boolean, reflect: true }) mobile = false;
  @state() private scope: Scope = "backend";
  @state() private pattern = "";
  @state() private draft: CliCharacterProfile = {};
  @state() private working = true;
  @state() private picking = false;
  @state() private saving = false;
  @state() private note: { text: string; err?: boolean } | null = null;
  @state() private voices: Array<{ id: string; name: string }> = [];
  @state() private chars: CliCharacters = meshCustomizationStore.get().cliCharacters ?? emptyCliCharacters();
  private off: (() => void) | null = null;
  private preview3d: import("./character-preview").Avatar3DPreview | null = null;
  private previewMod: typeof import("./character-preview") | null = null;
  private anim2d: ReturnType<typeof setInterval> | null = null;
  private dirty = false;

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      width: 392px;
      max-width: 100%;
      max-height: 100%;
      box-sizing: border-box;
      color: var(--text, #e8e6e3);
      font-size: 12.5px;
      background: linear-gradient(180deg, rgba(20, 18, 14, 0.92), rgba(10, 10, 12, 0.95));
      border: 1px solid rgba(212, 175, 55, 0.26);
      border-radius: 16px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.05);
      backdrop-filter: blur(18px) saturate(1.2);
      -webkit-backdrop-filter: blur(18px) saturate(1.2);
      overflow: hidden;
    }
    :host([mobile]) { width: 100%; border-radius: 18px 18px 0 0; }
    header { display: flex; align-items: center; gap: 10px; padding: 14px 14px 8px; }
    header .ttl { flex: 1; min-width: 0; }
    header h2 { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: 0.04em; }
    header p { margin: 2px 0 0; color: var(--muted, #a7a29a); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .logo { width: 30px; height: 30px; border-radius: 9px; background: rgba(212, 175, 55, 0.12); display: grid; place-items: center; overflow: hidden; }
    .logo img { width: 20px; height: 20px; object-fit: contain; }
    button { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; border-radius: 8px; }
    button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--g-primary, #d4af37); outline-offset: 1px; }
    button[disabled] { opacity: 0.45; cursor: default; }
    svg { width: 14px; height: 14px; flex-shrink: 0; }
    .icon-btn { width: 30px; height: 30px; justify-content: center; color: var(--muted, #a7a29a); }
    .icon-btn:hover { background: rgba(255, 255, 255, 0.06); color: var(--text, #e8e6e3); }
    .stage { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 0 14px; }
    .pv { position: relative; height: 168px; border-radius: 14px; overflow: hidden; border: 1px solid rgba(212, 175, 55, 0.18);
      background: radial-gradient(120% 90% at 50% 100%, rgba(212, 175, 55, 0.16), rgba(10, 10, 12, 0.2) 60%), linear-gradient(180deg, #121014, #0a0a0c); }
    .pv canvas { width: 100%; height: 100%; display: block; }
    .pv .cap { position: absolute; left: 8px; top: 7px; font-size: 9.5px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted, #a7a29a); font-weight: 700; }
    .pv .tag { position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); display: inline-flex; align-items: center; gap: 5px; max-width: 92%;
      padding: 3px 9px; border-radius: 999px; background: rgba(10, 10, 12, 0.82); border: 1.5px solid var(--tag, rgba(212, 175, 55, 0.55)); font-size: 10.5px; font-weight: 700; letter-spacing: 0.06em; white-space: nowrap; overflow: hidden; }
    .pv .tag img { width: 12px; height: 12px; }
    .pv .tag small { color: var(--muted, #a7a29a); font-weight: 600; letter-spacing: 0; }
    .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .bar { display: flex; justify-content: space-between; align-items: center; margin: 8px 14px 0; gap: 8px; }
    .seg { display: inline-flex; padding: 2px; border-radius: 9px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.06); }
    .seg button { padding: 5px 10px; font-size: 11px; font-weight: 600; color: var(--muted, #a7a29a); border-radius: 7px; }
    .seg button[aria-pressed="true"] { background: linear-gradient(180deg, rgba(212, 175, 55, 0.24), rgba(212, 175, 55, 0.08)); color: var(--g-primary, #d4af37); }
    .from { font-size: 10.5px; color: var(--muted, #a7a29a); display: flex; gap: 4px; flex-wrap: wrap; align-items: center; justify-content: flex-end; }
    .from b { font-weight: 600; color: var(--text, #e8e6e3); padding: 1px 6px; border-radius: 6px; background: rgba(255, 255, 255, 0.05); }
    .body { flex: 1; min-height: 0; overflow: auto; padding: 10px 14px 12px; scrollbar-width: thin; }
    h3 { margin: 14px 0 7px; font-size: 10.5px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted, #a7a29a); font-weight: 600; display: flex; align-items: center; gap: 6px; }
    h3:first-child { margin-top: 2px; }
    .scope { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
    .scope button { flex-direction: column; align-items: flex-start; gap: 2px; padding: 8px 10px; border: 1px solid rgba(255, 255, 255, 0.07); background: rgba(255, 255, 255, 0.025); border-radius: 10px; }
    .scope button span { font-weight: 700; font-size: 11.5px; }
    .scope button small { color: var(--muted, #a7a29a); font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    .scope button[aria-pressed="true"] { border-color: var(--g-primary, #d4af37); background: rgba(212, 175, 55, 0.1); }
    .scope button.saved::after { content: ""; position: absolute; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { padding: 6px 10px; font-size: 11px; font-weight: 600; border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.025); color: var(--text, #e8e6e3); border-radius: 999px; }
    .chip:hover { border-color: rgba(212, 175, 55, 0.4); }
    .chip[aria-pressed="true"] { border-color: var(--g-primary, #d4af37); background: rgba(212, 175, 55, 0.14); color: var(--g-primary, #d4af37); }
    .sprites { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
    .sprite { flex-direction: column; gap: 3px; padding: 6px 2px 5px; border: 1px solid rgba(255, 255, 255, 0.07); background: rgba(255, 255, 255, 0.02); border-radius: 10px; font-size: 9.5px; font-weight: 600; color: var(--muted, #a7a29a); text-align: center; justify-content: center; }
    .sprite img { width: 26px; height: 38px; object-fit: contain; image-rendering: pixelated; }
    .sprite[aria-pressed="true"] { border-color: var(--g-primary, #d4af37); background: rgba(212, 175, 55, 0.12); color: var(--g-primary, #d4af37); }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    label.f { display: flex; flex-direction: column; gap: 4px; font-size: 10.5px; color: var(--muted, #a7a29a); font-weight: 600; }
    input[type="text"], select { box-sizing: border-box; width: 100%; min-width: 0; padding: 7px 9px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.1); background: rgba(0, 0, 0, 0.32); color: var(--text, #e8e6e3); font: inherit; font-size: 12px; }
    select option { background: #141216; }
    .colors { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    .color { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 7px 4px; border: 1px solid rgba(255, 255, 255, 0.07); border-radius: 10px; background: rgba(255, 255, 255, 0.02); font-size: 10px; color: var(--muted, #a7a29a); font-weight: 600; position: relative; }
    .color input { width: 30px; height: 30px; padding: 0; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 8px; background: none; cursor: pointer; }
    .color .unset { position: absolute; top: 3px; right: 3px; width: 16px; height: 16px; justify-content: center; color: var(--muted, #a7a29a); border-radius: 5px; }
    .color .unset svg { width: 10px; height: 10px; }
    .color.off input { opacity: 0.35; }
    .portrait { display: grid; grid-template-columns: 54px 1fr; gap: 10px; align-items: center; }
    .ph { width: 54px; height: 54px; border-radius: 50%; overflow: hidden; border: 2px solid rgba(212, 175, 55, 0.5); display: grid; place-items: center; background: rgba(212, 175, 55, 0.06); color: var(--muted, #a7a29a); }
    .ph img { width: 100%; height: 100%; object-fit: cover; }
    .btn { justify-content: center; padding: 8px 11px; font-weight: 600; font-size: 11.5px; border: 1px solid rgba(212, 175, 55, 0.3); color: var(--text, #e8e6e3); border-radius: 9px; }
    .btn:hover { background: rgba(212, 175, 55, 0.12); }
    .btn.primary { background: var(--g-primary, #d4af37); color: #0b0b0d; border-color: transparent; }
    .btn.primary:hover { background: #e6c45a; }
    .btn.ghost { border-color: rgba(255, 255, 255, 0.1); color: var(--muted, #a7a29a); }
    .btn.danger:hover { background: rgba(255, 90, 90, 0.14); color: #ff9a9a; border-color: rgba(255, 90, 90, 0.4); }
    .toggle { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.07); background: rgba(255, 255, 255, 0.02); }
    .sw { width: 34px; height: 20px; border-radius: 999px; background: rgba(255, 255, 255, 0.14); position: relative; transition: background 0.15s; }
    .sw::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #e8e6e3; transition: transform 0.15s; }
    .sw[aria-checked="true"] { background: var(--g-primary, #d4af37); }
    .sw[aria-checked="true"]::after { transform: translateX(14px); background: #0b0b0d; }
    footer { display: flex; gap: 8px; padding: 10px 14px 14px; border-top: 1px solid rgba(255, 255, 255, 0.06); align-items: center; }
    footer .sp { flex: 1; font-size: 11px; color: var(--muted, #a7a29a); min-width: 0; }
    footer .sp.err { color: #ff8a8a; }
    .note { margin-top: 6px; color: var(--muted, #a7a29a); font-size: 10.5px; line-height: 1.4; }
    .picker-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .picker-head strong { flex: 1; }
    @media (max-width: 640px) {
      .pv { height: 140px; }
      .sprites { grid-template-columns: repeat(5, 1fr); }
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    this.off = meshCustomizationStore.subscribe((c) => {
      this.chars = c.cliCharacters ?? emptyCliCharacters();
      if (!this.dirty) this.loadDraft();
    });
    if (this.client) void meshCustomizationStore.attach(this.client);
    window.addEventListener("keydown", this.onKey);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    window.removeEventListener("keydown", this.onKey);
    if (this.anim2d) clearInterval(this.anim2d);
    this.anim2d = null;
    this.preview3d?.dispose();
    this.preview3d = null;
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !this.picking) this.close();
  };

  // ── target / scope ───────────────────────────────────────────────────────

  private get backend(): CliBackend | null {
    const t = this.target;
    if (!t) return null;
    return normalizeBackend(t.backend ?? t.coderBackend ?? "") ?? (t.isBuild ? "claude-code" : null);
  }

  private get isCli(): boolean {
    return !!this.backend;
  }

  private get subject(): CharacterSubject {
    const t = this.target!;
    return {
      runId: t.runId,
      sessionKey: t.sessionKey || undefined,
      label: t.label ?? (this.scope === "label" ? this.pattern.replace(/[*?]/g, "") : undefined),
      agentId: t.agentId,
      coderBackend: this.backend,
      isBuild: this.isCli,
      pinned: t.pinned,
    };
  }

  private scopeKey(scope: Scope = this.scope): string | null {
    const t = this.target;
    if (!t) return null;
    if (scope === "backend") return this.backend;
    if (scope === "run") return t.runId || t.sessionKey || null;
    if (scope === "label") return this.pattern.trim() || null;
    return t.agentId || null;
  }

  private availableScopes(): Scope[] {
    const t = this.target;
    if (!t) return [];
    // Opened from the Characters tab (no live agent): edit exactly that profile.
    if (!t.sessionKey && t.scope) return [t.scope];
    const out: Scope[] = [];
    if (t.runId || (t.sessionKey && this.isCli)) out.push("run");
    if (this.backend) out.push("backend");
    if (this.isCli || t.labelPattern || t.label) out.push("label");
    if (t.agentId && (t.pinned || !this.isCli)) out.push("pinned");
    return out;
  }

  private saved(scope: Scope): CliCharacterProfile | undefined {
    const k = this.scopeKey(scope);
    if (!k) return undefined;
    return (this.chars[BUCKET[scope]] as Record<string, CliCharacterProfile>)[k];
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("target") && this.target) {
      const t = this.target;
      this.pattern = t.labelPattern ?? suggestLabelPattern(t.label);
      const avail = this.availableScopes();
      this.scope = t.scope && avail.includes(t.scope) ? t.scope : avail.includes("backend") && !t.runId ? "backend" : avail.includes("run") ? "run" : avail[0] ?? "backend";
      this.dirty = false;
      this.picking = false;
      this.note = null;
      this.loadDraft();
      void this.loadVoices();
    }
  }

  private loadDraft(): void {
    this.draft = { ...(this.saved(this.scope) ?? {}) };
  }

  private setScope(s: Scope): void {
    if (s === this.scope) return;
    this.scope = s;
    this.dirty = false;
    this.loadDraft();
  }

  private set<K extends keyof CliCharacterProfile>(k: K, v: CliCharacterProfile[K] | undefined): void {
    const next = { ...this.draft };
    if (v === undefined || v === "") delete next[k];
    else next[k] = v;
    this.draft = next;
    this.dirty = true;
    this.note = null;
  }

  private toggle<K extends keyof CliCharacterProfile>(k: K, v: CliCharacterProfile[K]): void {
    this.set(k, this.draft[k] === v ? undefined : v);
  }

  private applyPreset(id: string): void {
    const p = CHARACTER_PRESETS.find((x) => x.id === id);
    if (!p) return;
    const keep: CliCharacterProfile = {};
    for (const k of ["displayName", "title", "imageUrl", "voiceId", "homeZone", "badge"] as const) if (this.draft[k] !== undefined) (keep as Record<string, unknown>)[k] = this.draft[k];
    this.draft = { ...p.profile, ...keep };
    this.dirty = true;
  }

  /** The look the agent will have once saved: every level, with this scope's draft. */
  private effective(): ReturnType<typeof resolveCliCharacter> {
    const k = this.scopeKey();
    const chars: CliCharacters = {
      backends: { ...this.chars.backends },
      runs: { ...this.chars.runs },
      labels: { ...this.chars.labels },
      pinned: { ...this.chars.pinned },
    };
    if (k) {
      const bucket = chars[BUCKET[this.scope]] as Record<string, CliCharacterProfile>;
      const d = normalizeProfile(this.draft);
      if (d) bucket[k] = d;
      else delete bucket[k];
    }
    return resolveCliCharacter(chars, this.subject);
  }

  // ── save ─────────────────────────────────────────────────────────────────

  private async save(): Promise<void> {
    const k = this.scopeKey();
    if (!k) {
      this.note = { text: this.scope === "label" ? "Enter a label pattern first, e.g. Office3D*" : "Nothing to save for this scope", err: true };
      return;
    }
    const patch: ProfilePatch = {};
    for (const f of PROFILE_FIELDS) (patch as Record<string, unknown>)[f] = this.draft[f] ?? null;
    this.saving = true;
    try {
      await meshCustomizationStore.save({ cliCharacters: { [BUCKET[this.scope]]: { [k]: normalizeProfile(this.draft) ? patch : null } } });
      this.dirty = false;
      this.note = { text: `Saved — ${this.scopeLabel(this.scope)} now look like this on every mesh.` };
    } catch (err) {
      this.note = { text: err instanceof Error ? err.message : String(err), err: true };
    } finally {
      this.saving = false;
    }
  }

  private async reset(): Promise<void> {
    const k = this.scopeKey();
    if (!k) return;
    this.saving = true;
    try {
      await meshCustomizationStore.save({ cliCharacters: { [BUCKET[this.scope]]: { [k]: null } } });
      this.draft = {};
      this.dirty = false;
      this.note = { text: "Reset to the default look." };
    } catch (err) {
      this.note = { text: err instanceof Error ? err.message : String(err), err: true };
    } finally {
      this.saving = false;
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async loadVoices(): Promise<void> {
    if (!this.client || this.voices.length) return;
    try {
      const res = await this.client.request<{ voices?: { kokoro?: Array<{ id: string; name: string }>; chatterbox?: { voices?: string[] } } }>("voice.persona.get", {
        agentId: this.target?.agentId || "main",
        voices: true,
      });
      const v = res?.voices;
      const list = [...(v?.kokoro ?? []).map((x) => ({ id: x.id, name: x.name || x.id }))];
      for (const c of v?.chatterbox?.voices ?? []) list.push({ id: `chatterbox:${c}`, name: `Chatterbox · ${c}` });
      this.voices = list;
    } catch {
      /* no voice list — the field becomes a free-text voice id */
    }
  }

  // ── previews ─────────────────────────────────────────────────────────────

  protected override updated(): void {
    this.syncPreviews();
  }

  private syncPreviews(): void {
    if (this.picking) {
      if (this.anim2d) clearInterval(this.anim2d);
      this.anim2d = null;
      this.preview3d?.stop();
      return;
    }
    const eff = this.effective();
    const c2 = this.renderRoot.querySelector<HTMLCanvasElement>("canvas.p2d");
    const c3 = this.renderRoot.querySelector<HTMLCanvasElement>("canvas.p3d");
    const backend = this.backend;
    const slot = eff.sprite ?? (backend ? SLOT_FOR[backend] : "default");
    const accent = backend ? BACKEND_ACCENT[backend] : 0xd4af37;
    if (c2) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(c2.clientWidth * dpr);
      const h = Math.round(c2.clientHeight * dpr);
      if (w && h && (c2.width !== w || c2.height !== h)) {
        c2.width = w;
        c2.height = h;
      }
      const draw = async () => {
        const mod = (this.previewMod ??= await import("./character-preview"));
        const t = (performance.now() / 1400) % 1;
        await mod.draw2DPreview(c2, this.effective(), { slot, working: this.working, t, accent }).catch(() => {});
      };
      if (this.anim2d) clearInterval(this.anim2d);
      void draw();
      this.anim2d = setInterval(() => void draw(), 66); // ~15 fps is plenty for a preview
    }
    if (c3) void this.sync3D(c3, eff);
  }

  private async sync3D(canvas: HTMLCanvasElement, eff: CliCharacterProfile): Promise<void> {
    const mod = (this.previewMod ??= await import("./character-preview"));
    if (!this.preview3d || this.preview3d.canvas !== canvas) {
      this.preview3d?.dispose();
      try {
        this.preview3d = new mod.Avatar3DPreview(canvas);
      } catch {
        this.preview3d = null; // no WebGL — the 2D preview still shows
        return;
      }
    }
    const p = this.preview3d;
    p.resize(canvas.clientWidth || 180, canvas.clientHeight || 168);
    p.ch = eff;
    p.bot = eff.model3d ? eff.model3d === "bot" : this.isCli;
    p.working = this.working;
    p.start();
  }

  // ── render ───────────────────────────────────────────────────────────────

  private scopeLabel(s: Scope): string {
    const t = this.target;
    const b = this.backend;
    if (s === "backend") return b ? `All ${CLI_BACKEND_LABEL[b]} agents` : "All agents";
    if (s === "run") return "This run";
    if (s === "label") return this.pattern ? `Labels "${this.pattern}"` : "Label pattern";
    return `Pinned ${t?.agentId ?? "agent"}`;
  }

  private renderScope() {
    const t = this.target!;
    const desc: Record<Scope, string> = {
      run: t.label || t.runId || t.sessionKey,
      backend: this.backend ? `Default for ${CLI_BACKEND_LABEL[this.backend]}` : "",
      label: this.pattern || "e.g. Office3D*",
      pinned: t.agentId ?? "",
    };
    return html`<div class="scope" role="group" aria-label="Apply to">
      ${this.availableScopes().map(
        (s) => html`<button type="button" aria-pressed=${this.scope === s} data-scope=${s} @click=${() => this.setScope(s)}>
          <span>${s === "run" ? "This run" : s === "backend" ? `All ${this.backend ? CLI_BACKEND_LABEL[this.backend] : ""}` : s === "label" ? "Label pattern" : "Pinned agent"}${this.saved(s) ? html` ${icons.check}` : nothing}</span>
          <small>${desc[s]}</small>
        </button>`,
      )}
    </div>
    ${this.scope === "label"
      ? html`<label class="f" style="margin-top:8px">Label pattern (* and ? wildcards; no wildcard = starts with)
          <input type="text" maxlength="80" .value=${this.pattern} placeholder="Office3D*" @input=${(e: Event) => {
            this.pattern = (e.target as HTMLInputElement).value;
            this.dirty = false;
            this.loadDraft();
          }} />
        </label>`
      : nothing}`;
  }

  private renderColor(k: "bodyColor" | "hair" | "glowColor" | "tagColor", label: string, fallback: string) {
    const v = this.draft[k];
    return html`<div class="color ${v ? "" : "off"}">
      <input type="color" .value=${v ?? fallback} aria-label=${label} @input=${(e: Event) => this.set(k, (e.target as HTMLInputElement).value)} />
      ${label}
      ${v ? html`<button class="unset" type="button" title="Use the default" aria-label="Clear ${label}" @click=${() => this.set(k, undefined)}>${icons.x}</button>` : nothing}
    </div>`;
  }

  private renderEditor() {
    const d = this.draft;
    const eff = this.effective();
    const backend = this.backend;
    const defSlot = backend ? SLOT_FOR[backend] : "default";
    return html`
      <h3>${icons.target} Apply to</h3>
      ${this.renderScope()}

      <h3>${icons.sparkles} Presets</h3>
      <div class="chips">
        ${CHARACTER_PRESETS.map((p) => html`<button class="chip" type="button" data-preset=${p.id} @click=${() => this.applyPreset(p.id)}>${p.name}</button>`)}
      </div>

      <h3>${icons.person} Identity</h3>
      <div class="grid2">
        <label class="f">Display name<input type="text" maxlength="40" .value=${d.displayName ?? ""} placeholder=${this.target?.label || "Agent"} @input=${(e: Event) => this.set("displayName", (e.target as HTMLInputElement).value.trim() || undefined)} /></label>
        <label class="f">Title<input type="text" maxlength="60" .value=${d.title ?? ""} placeholder="Senior builder" @input=${(e: Event) => this.set("title", (e.target as HTMLInputElement).value.trim() || undefined)} /></label>
      </div>

      <h3>${icons.grid} 2D character</h3>
      <div class="sprites">
        ${CHARACTER_SPRITES.map(
          (s) => html`<button class="sprite" type="button" data-sprite=${s} aria-pressed=${(d.sprite ?? "") === s} title=${CHARACTER_SPRITE_LABEL[s]} @click=${() => this.toggle("sprite", s)}>
            <img src=${AGENT_SPRITE_SRC[s]} alt="" />${CHARACTER_SPRITE_LABEL[s].split(" ")[0]}${!d.sprite && s === defSlot ? html`<small>default</small>` : nothing}
          </button>`,
        )}
      </div>

      <h3>${icons.layers} 3D avatar</h3>
      <div class="chips">
        ${CHARACTER_MODELS_3D.map((m) => html`<button class="chip" type="button" data-model=${m} aria-pressed=${d.model3d === m} @click=${() => this.toggle("model3d", m)}>${CHARACTER_MODEL_LABEL[m]}</button>`)}
      </div>

      <h3>${icons.briefcase} Outfit</h3>
      <div class="chips">
        ${CHARACTER_OUTFITS.map((o) => html`<button class="chip" type="button" data-outfit=${o} aria-pressed=${d.outfit === o} @click=${() => this.toggle("outfit", o)}>${o === "lab" ? "Lab coat" : cap(o)}</button>`)}
      </div>
      <h3>${icons.star} Accessory</h3>
      <div class="chips">
        ${CHARACTER_ACCESSORIES.map((a) => html`<button class="chip" type="button" data-accessory=${a} aria-pressed=${d.accessory === a} @click=${() => this.toggle("accessory", a)}>${cap(a)}</button>`)}
      </div>

      <h3>${icons.palette} Colours</h3>
      <div class="colors">
        ${this.renderColor("bodyColor", "Body", "#2f4f8f")}
        ${this.renderColor("hair", "Hair", "#3b2416")}
        ${this.renderColor("glowColor", "Glow", "#d4af37")}
        ${this.renderColor("tagColor", "Name tag", "#d4af37")}
      </div>

      <h3>${icons.image} Portrait</h3>
      <div class="portrait">
        <span class="ph">${d.imageUrl ? html`<img src=${d.imageUrl} alt="" />` : icons.person}</span>
        <div class="row">
          <button class="btn" type="button" data-testid="char-portrait" @click=${() => (this.picking = true)}>${icons.upload} ${d.imageUrl ? "Change" : "Upload or generate"}</button>
          ${d.imageUrl ? html`<button class="btn ghost" type="button" @click=${() => this.set("imageUrl", undefined)}>${icons.x} Remove</button>` : nothing}
        </div>
      </div>
      <p class="note">Upload works any time. FlyPic generation needs FlyPic credit — if it is out, the picker says so and upload still works.</p>

      <h3>${icons.tag} Badge</h3>
      <div class="toggle">
        <span>Show the ${backend ? CLI_BACKEND_LABEL[backend] : "provider"} logo badge</span>
        <button class="sw" type="button" role="switch" aria-label="Provider badge" aria-checked=${d.badge !== false} @click=${() => this.set("badge", d.badge === false ? undefined : false)}></button>
      </div>

      <h3>${icons.activity} Animation</h3>
      <div class="grid2">
        <label class="f">When idle
          <select @change=${(e: Event) => this.set("idleAnim", ((e.target as HTMLSelectElement).value || undefined) as CliCharacterProfile["idleAnim"])}>
            <option value="" ?selected=${!d.idleAnim}>Default</option>
            ${IDLE_ANIMS.map((a) => html`<option value=${a} ?selected=${d.idleAnim === a}>${ANIM_LABEL[a]}</option>`)}
          </select>
        </label>
        <label class="f">While working
          <select @change=${(e: Event) => this.set("workAnim", ((e.target as HTMLSelectElement).value || undefined) as CliCharacterProfile["workAnim"])}>
            <option value="" ?selected=${!d.workAnim}>Default</option>
            ${WORK_ANIMS.map((a) => html`<option value=${a} ?selected=${d.workAnim === a}>${ANIM_LABEL[a]}</option>`)}
          </select>
        </label>
      </div>

      <h3>${icons.house} Home zone & voice</h3>
      <div class="grid2">
        <label class="f">Home zone
          <select @change=${(e: Event) => this.set("homeZone", (e.target as HTMLSelectElement).value || undefined)}>
            <option value="" ?selected=${!d.homeZone}>Automatic</option>
            ${CHARACTER_ZONES.map((z) => html`<option value=${z.id} ?selected=${d.homeZone === z.id}>${z.name}</option>`)}
          </select>
        </label>
        <label class="f">Call voice
          ${this.voices.length
            ? html`<select @change=${(e: Event) => this.set("voiceId", (e.target as HTMLSelectElement).value || undefined)}>
                <option value="" ?selected=${!d.voiceId}>Agent default</option>
                ${this.voices.map((v) => html`<option value=${v.id} ?selected=${d.voiceId === v.id}>${v.name}</option>`)}
                ${d.voiceId && !this.voices.some((v) => v.id === d.voiceId) ? html`<option value=${d.voiceId} selected>${d.voiceId}</option>` : nothing}
              </select>`
            : html`<input type="text" maxlength="120" .value=${d.voiceId ?? ""} placeholder="Agent default" @input=${(e: Event) => this.set("voiceId", (e.target as HTMLInputElement).value.trim() || undefined)} />`}
        </label>
      </div>
      <p class="note">Precedence: this run, then label patterns, then the pinned agent, then the backend default. ${eff.sources.length ? "" : "Nothing saved yet — this agent uses the default look."}</p>
    `;
  }

  override render() {
    const t = this.target;
    if (!t) return nothing;
    const eff = this.effective();
    const backend = this.backend;
    const name = eff.displayName || t.label || (backend ? CLI_BACKEND_LABEL[backend] : t.agentId) || "Agent";
    const logo = providerLogoUrl(providerLogoFor(backend ?? undefined));
    const layers = characterLayers(
      { ...this.chars, [BUCKET[this.scope]]: { ...(this.chars[BUCKET[this.scope]] as object), ...(this.scopeKey() && normalizeProfile(this.draft) ? { [this.scopeKey()!]: this.draft } : {}) } } as CliCharacters,
      this.subject,
    );
    const levelName: Record<string, string> = { backend: "Backend", pinned: "Pinned", label: "Label", run: "Run" };
    return html`
      <header>
        <span class="logo">${backend ? html`<img src=${logo} alt="" />` : icons.person}</span>
        <div class="ttl">
          <h2>Customize character</h2>
          <p>${name}${backend ? ` · ${CLI_BACKEND_LABEL[backend]}` : ""}${eff.title ? ` · ${eff.title}` : ""}</p>
        </div>
        <button class="icon-btn" type="button" title="Close (Esc)" aria-label="Close character editor" @click=${() => this.close()}>${icons.x}</button>
      </header>
      ${this.picking
        ? nothing
        : html`<div class="stage">
              <div class="pv" data-testid="char-preview-2d">
                <span class="cap">2D map</span>
                <canvas class="p2d"></canvas>
                <span class="tag" style=${eff.tagColor ? `--tag:${eff.tagColor}` : ""}>${eff.badge !== false && backend ? html`<img src=${logo} alt="" />` : nothing}${name.toUpperCase()}${eff.title ? html`<small>${eff.title}</small>` : nothing}</span>
              </div>
              <div class="pv" data-testid="char-preview-3d">
                <span class="cap">3D world</span>
                <canvas class="p3d"></canvas>
              </div>
            </div>
            <div class="bar">
              <span class="seg" role="group" aria-label="Preview state">
                <button type="button" aria-pressed=${!this.working} @click=${() => (this.working = false)}>Idle</button>
                <button type="button" aria-pressed=${this.working} @click=${() => (this.working = true)}>Working</button>
              </span>
              <span class="from">${layers.length ? html`From ${layers.map((l) => html`<b>${levelName[l.level]}</b>`)}` : html`Default look`}</span>
            </div>`}
      <div class="body">
        ${this.picking
          ? html`<div class="picker-head">
                <button class="icon-btn" type="button" title="Back" aria-label="Back" @click=${() => (this.picking = false)}>${icons.arrowLeft}</button>
                <strong>${name} — portrait</strong>
              </div>
              <office-asset-picker
                kind="agent-image"
                agentid=${t.agentId ?? ""}
                @asset-selected=${(e: CustomEvent<{ url?: string }>) => {
                  if (e.detail?.url) this.set("imageUrl", e.detail.url);
                  this.picking = false;
                }}
              ></office-asset-picker>`
          : this.renderEditor()}
      </div>
      ${this.picking
        ? nothing
        : html`<footer>
            <span class="sp ${this.note?.err ? "err" : ""}" role="status">${this.note?.text ?? (this.dirty ? `Unsaved · applies to ${this.scopeLabel(this.scope).toLowerCase()}` : this.saved(this.scope) ? "Saved" : "")}</span>
            <button class="btn ghost danger" type="button" data-testid="char-reset" ?disabled=${this.saving || !this.saved(this.scope)} @click=${() => void this.reset()}>${icons.refresh} Reset</button>
            <button class="btn primary" type="button" data-testid="char-save" ?disabled=${this.saving} @click=${() => void this.save()}>${icons.check} ${this.saving ? "Saving…" : "Save"}</button>
          </footer>`}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mesh-character-editor": MeshCharacterEditor;
  }
}
