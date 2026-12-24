/**
 * <voice-persona-panel> — an agent's Voice Personas (voice.persona.* RPCs).
 *
 * Full mode (Agents › Voice tab, Customize › Voice): quick-switch chips,
 * presets library with Preview, the active persona's editor (sliders, style
 * rules, greeting / sign-off), the TTS voice binding with fallback, "Generate
 * with AI", a test reply and a test call.
 *
 * Compact mode (voice call screen): the persona chips only, so the caller can
 * switch character mid-call in one tap (the next reply and its voice follow).
 */

import { LitElement, css, html, nothing, svg, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { looksPrivatePersona } from "./voice-persona-library-model.js";
import "./voice-persona-rewriter.js";

type Style = {
  casual: number;
  humor: number;
  chatty: number;
  slang: number;
  pacing: "slow" | "steady" | "quick";
  sentenceLength: "short" | "medium";
};
type Binding = { engine: string; voice?: string; speed?: number };
export type Persona = {
  id: string;
  name: string;
  presetId?: string;
  card: string;
  style: Style;
  rules: string[];
  catchphrases: string[];
  avoid: string[];
  /** Words / phrases the character may use (the user's own list). */
  vocabulary?: string[];
  /** Local style rewriter (18+ / private personas only). */
  rewriter?: import("./voice-persona-rewriter.js").RewriterSettings;
  greeting?: string;
  signOff?: string;
  language?: string;
  accent?: string;
  tone: string;
  /** "user" (default) = the user's own voice; "custom" = `tts` below. */
  voiceMode?: "user" | "custom";
  tts?: Binding & { fallback?: Binding };
  /** A voice that suits the character; never applied until chosen. */
  suggestedTts?: Binding & { fallback?: Binding };
};
type ResolvedVoice = { mode: "user" | "custom"; binding: Binding & { fallback?: Binding }; label: string };
type Preset = Persona & {
  blurb: string;
  sample: string;
  /** 18+ owner-only style: never on public / customer surfaces. */
  privateOnly?: boolean;
  badge?: string;
  examples?: Array<{ owner: string; reply: string }>;
};
type View = {
  agentId: string;
  agentName: string;
  personas: Persona[];
  activePersonaId: string | null;
  source: "config" | "suggested" | "none";
  enabled: boolean;
  inChat: boolean;
  rewrite: "off" | "filter" | "llm";
  /** The user's own voice (Setup › Voice); older gateways omit it. */
  userVoice?: ResolvedVoice;
  resolvedVoices?: Record<string, ResolvedVoice>;
  /** Private-only (18+) personas in this set; older gateways omit it. */
  privatePersonaIds?: string[];
  privateLabel?: string;
  voices?: { chatterbox: { ok: boolean; voices: string[]; error?: string }; kokoro: Array<{ id: string; name: string }> };
};
type Client = { request: (method: string, params?: unknown) => Promise<unknown> };

const P = (d: TemplateResult) =>
  html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** One premium line icon per preset (no emoji). */
const PRESET_ICONS: Record<string, TemplateResult> = {
  street: P(svg`<path d="M4 20h16M6 20V9l6-4 6 4v11"/><path d="M10 20v-5h4v5"/>`),
  butler: P(svg`<path d="M8 4h8l-1 4H9z"/><path d="M12 8v3M7 21l2-8h6l2 8"/><path d="M10 13l2 2 2-2"/>`),
  hype: P(svg`<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>`),
  dry: P(svg`<circle cx="12" cy="12" r="9"/><path d="M8 15h8M9 9.5h.01M15 9.5h.01"/>`),
  mentor: P(svg`<path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/>`),
  operator: P(svg`<path d="M3 12a9 9 0 0 1 18 0"/><rect x="2" y="12" width="4" height="6" rx="1.5"/><rect x="18" y="12" width="4" height="6" rx="1.5"/><path d="M20 18a4 4 0 0 1-4 3h-2"/>`),
  sidekick: P(svg`<circle cx="12" cy="12" r="9"/><path d="M8 14a4.5 4.5 0 0 0 8 0M9 9.5h.01M15 9.5h.01"/>`),
  executive: P(svg`<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>`),
  custom: P(svg`<path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z"/>`),
};
const I = {
  play: P(svg`<path d="M8 5l11 7-11 7z"/>`),
  stop: P(svg`<rect x="7" y="7" width="10" height="10" rx="1.5"/>`),
  phone: P(svg`<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>`),
  spark: P(svg`<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>`),
  plus: P(svg`<path d="M12 5v14M5 12h14"/>`),
  trash: P(svg`<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>`),
  check: P(svg`<path d="M5 12l5 5 9-10"/>`),
  chat: P(svg`<path d="M4 5h16v11H8l-4 4z"/>`),
};
const iconFor = (p: Persona) => PRESET_ICONS[p.presetId ?? ""] ?? PRESET_ICONS.custom;

const lines = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);

@customElement("voice-persona-panel")
export class VoicePersonaPanel extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  @property() agentId = "";
  /** Chips only (voice call screen). */
  @property({ type: Boolean }) compact = false;

  @state() private view: View | null = null;
  @state() private presets: Preset[] = [];
  @state() private draft: Persona[] = [];
  @state() private activeId = "";
  @state() private dirty = false;
  @state() private busy = "";
  @state() private error = "";
  @state() private note = "";
  @state() private playing = "";
  @state() private aiText = "";
  @state() private testQ = "Give me a quick status on my day.";
  @state() private testReply = "";
  @state() private showLibrary = false;
  private audio: HTMLAudioElement | null = null;
  private loadedFor = "";

  static styles = css`
    :host { display: block; color: #ece6d6; font: 400 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    svg { width: 16px; height: 16px; flex: none; }
    .card {
      border: 1px solid rgba(214, 166, 42, 0.26); border-radius: 16px; padding: 16px;
      background: linear-gradient(180deg, rgba(255, 243, 207, 0.045), rgba(6, 7, 9, 0.82));
      box-shadow: inset 0 1px 0 rgba(255, 236, 180, 0.06), 0 12px 32px -18px rgba(0, 0, 0, 0.7);
      backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    }
    .stack { display: grid; gap: 14px; }
    .head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .orb {
      width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; flex: none; color: #1a1405;
      background: radial-gradient(120% 120% at 30% 20%, #fff0b8, #d6a62a 60%, #7a5a12);
      box-shadow: 0 0 22px -6px rgba(245, 200, 75, 0.7);
    }
    .orb svg { width: 22px; height: 22px; }
    .title { flex: 1 1 200px; min-width: 0; }
    .title h3 { margin: 0; font-size: 15px; font-weight: 650; color: #fff4d2; letter-spacing: 0.01em; }
    .title p { margin: 2px 0 0; color: rgba(236, 230, 214, 0.6); font-size: 12px; }
    .k { font: 600 9.5px/1 var(--mono, "JetBrains Mono", ui-monospace, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: rgba(236, 230, 214, 0.5); }
    .badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; font: 600 10px/1.2 var(--mono, ui-monospace, monospace); letter-spacing: 0.08em; text-transform: uppercase; border: 1px solid rgba(214, 166, 42, 0.35); color: #ffe49a; background: rgba(245, 200, 75, 0.07); }
    .badge.dim { color: rgba(236, 230, 214, 0.6); border-color: rgba(236, 230, 214, 0.18); background: transparent; }
    .chips { display: flex; gap: 8px; flex-wrap: wrap; }
    .chip {
      display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 14px 0 10px; border-radius: 999px; cursor: pointer;
      color: rgba(236, 230, 214, 0.85); font-weight: 600; font-size: 12px; line-height: 1; border: 1px solid rgba(214, 166, 42, 0.25); background: rgba(8, 9, 11, 0.6);
      transition: border-color 0.15s, background 0.15s, color 0.15s;
    }
    .chip:hover { border-color: rgba(245, 200, 75, 0.55); color: #fff4d2; }
    .chip.on { color: #1a1405; border-color: #f5c84b; background: linear-gradient(180deg, #ffe49a, #d6a62a); box-shadow: 0 0 18px -6px rgba(245, 200, 75, 0.8); }
    .chip.add { border-style: dashed; color: #ffe49a; }
    button { font: inherit; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 36px; padding: 0 14px; border-radius: 10px; cursor: pointer;
      color: #ffe49a; border: 1px solid rgba(214, 166, 42, 0.38); background: rgba(245, 200, 75, 0.06); font-weight: 600; font-size: 12.5px;
    }
    .btn:hover { background: rgba(245, 200, 75, 0.14); }
    .btn.primary { color: #1a1405; border-color: #f5c84b; background: linear-gradient(180deg, #ffe49a, #d6a62a); }
    .btn.ghost { color: rgba(236, 230, 214, 0.75); border-color: rgba(236, 230, 214, 0.16); background: transparent; }
    .btn.call { color: #04130a; border-color: #22c55e; background: #22c55e; }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn:focus-visible, .chip:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline: 1px solid #ffe49a; outline-offset: 2px; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    .spacer { flex: 1 1 auto; }
    .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .lib { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
    .preset { display: grid; gap: 8px; padding: 12px; border-radius: 14px; border: 1px solid rgba(214, 166, 42, 0.18); background: rgba(10, 11, 13, 0.55); }
    .preset:hover { border-color: rgba(245, 200, 75, 0.45); }
    .preset .ph { display: flex; align-items: center; gap: 8px 10px; flex-wrap: wrap; }
    .preset .ic { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; color: #ffe49a; border: 1px solid rgba(245, 200, 75, 0.35); background: rgba(245, 200, 75, 0.08); }
    .preset b { color: #fff4d2; font-size: 13px; }
    .r18 { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border-radius: 999px; font: 700 9.5px/1 var(--mono, "JetBrains Mono", ui-monospace, monospace); letter-spacing: 0.08em; text-transform: uppercase; color: #ffd2c2; border: 1px solid rgba(255, 120, 90, 0.55); background: rgba(255, 90, 60, 0.12); white-space: nowrap; }
    .chip .r18 { padding: 2px 5px; font-size: 8.5px; }
    .chip.on .r18 { color: #5a1404; border-color: rgba(90, 20, 4, 0.5); background: rgba(255, 255, 255, 0.35); }
    .msg.private { border-color: rgba(255, 120, 90, 0.45); background: rgba(255, 90, 60, 0.07); color: #ffe1d6; }
    .preset p { margin: 0; color: rgba(236, 230, 214, 0.62); font-size: 12px; }
    .preset .row { gap: 6px; }
    .preset .btn { min-height: 32px; padding: 0 10px; font-size: 12px; }
    label { display: grid; gap: 6px; min-width: 0; }
    label > span { font: 600 10px/1 var(--mono, ui-monospace, monospace); letter-spacing: 0.14em; text-transform: uppercase; color: rgba(236, 230, 214, 0.55); }
    input[type="text"], textarea, select {
      width: 100%; min-height: 38px; padding: 8px 11px; border-radius: 10px; color: #f4efe2; font: inherit; font-size: 13px;
      border: 1px solid rgba(214, 166, 42, 0.22); background: rgba(4, 5, 7, 0.7);
    }
    textarea { min-height: 72px; resize: vertical; line-height: 1.45; }
    select option { background: #0b0c0e; }
    .slider { display: grid; gap: 6px; }
    .slider .ends { display: flex; justify-content: space-between; font-size: 11.5px; color: rgba(236, 230, 214, 0.6); }
    .slider .ends b { color: #ffe49a; font-weight: 600; }
    input[type="range"] { width: 100%; accent-color: #f5c84b; height: 28px; }
    .sect { display: grid; gap: 12px; padding-top: 4px; }
    .sect h4 { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #fff4d2; font-weight: 650; }
    .sect h4 svg { color: #ffe49a; }
    .hr { height: 1px; background: linear-gradient(90deg, transparent, rgba(214, 166, 42, 0.3), transparent); }
    .msg { padding: 10px 12px; border-radius: 10px; font-size: 12.5px; border: 1px solid rgba(214, 166, 42, 0.22); background: rgba(245, 200, 75, 0.05); color: rgba(236, 230, 214, 0.8); }
    .msg.bad { border-color: rgba(248, 113, 113, 0.45); background: rgba(248, 113, 113, 0.07); color: #fecaca; }
    .reply { padding: 12px 14px; border-radius: 12px; border: 1px solid rgba(245, 200, 75, 0.3); background: rgba(245, 200, 75, 0.06); color: #fff4d2; font-size: 13.5px; }
    .seg { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .segb {
      display: grid; gap: 3px; text-align: left; padding: 10px 12px; border-radius: 12px; cursor: pointer; min-height: 44px;
      color: rgba(236, 230, 214, 0.8); border: 1px solid rgba(214, 166, 42, 0.22); background: rgba(8, 9, 11, 0.55);
      transition: border-color 0.15s, background 0.15s;
    }
    .segb b { font-size: 12.5px; font-weight: 650; color: inherit; }
    .segb span { font-size: 11px; color: rgba(236, 230, 214, 0.55); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .segb.on { color: #fff4d2; border-color: #f5c84b; background: linear-gradient(180deg, rgba(245, 200, 75, 0.16), rgba(245, 200, 75, 0.04)); box-shadow: 0 0 18px -8px rgba(245, 200, 75, 0.6); }
    .segb:focus-visible { outline: 1px solid #ffe49a; outline-offset: 2px; }
    .resolved { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12.5px; }
    .resolved b { color: #ffe49a; font-weight: 650; }
    .dimtxt { color: rgba(236, 230, 214, 0.5); font-size: 11.5px; }
    .btn.sm { min-height: 30px; padding: 0 10px; font-size: 11.5px; }
    fieldset.voicepick { border: 0; margin: 0; padding: 0; min-width: 0; }
    fieldset.voicepick:disabled { opacity: 0.4; }
    .toggle { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; font-size: 12.5px; color: rgba(236, 230, 214, 0.85); }
    .toggle input { width: 18px; height: 18px; accent-color: #f5c84b; }
    .compact { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .compact .k { margin-right: 2px; }
    .compact .chip { min-height: 32px; font-size: 11.5px; }
    @media (max-width: 640px) {
      .card { padding: 12px; border-radius: 14px; }
      .grid2 { grid-template-columns: 1fr; }
      .seg { grid-template-columns: 1fr; }
      .lib { grid-template-columns: 1fr; }
      .row > .btn { flex: 1 1 auto; }
    }
    @media (pointer: coarse) { .chip, .btn { min-height: 44px; } }
  `;

  // ── data ────────────────────────────────────────────────────────────────────

  protected updated(changed: Map<string, unknown>): void {
    if ((changed.has("agentId") || changed.has("client")) && this.client && this.agentId && this.loadedFor !== this.agentId) {
      this.loadedFor = this.agentId;
      void this.load();
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopAudio();
  }

  private async rpc<T>(method: string, params: unknown): Promise<T> {
    if (!this.client) throw new Error("not connected");
    return (await this.client.request(method, params)) as T;
  }

  private apply(v: View) {
    this.view = v;
    this.draft = structuredClone(v.personas);
    this.activeId = v.activePersonaId ?? v.personas[0]?.id ?? "";
    this.dirty = false;
  }

  async load(): Promise<void> {
    this.error = "";
    this.busy = "load";
    try {
      const [v, pr] = await Promise.all([
        this.rpc<View>("voice.persona.get", { agentId: this.agentId, voices: !this.compact }),
        this.compact ? Promise.resolve({ presets: [] as Preset[] }) : this.rpc<{ presets: Preset[] }>("voice.persona.presets", {}),
      ]);
      this.apply(v);
      this.presets = pr.presets ?? [];
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  private explain(err: unknown): string {
    const m = err instanceof Error ? err.message : String(err);
    if (/unknown method|not found.*voice\.persona|method not/i.test(m))
      return "This gateway doesn't have Voice Personas yet. Update and restart InfiniBot, then open this tab again.";
    return m;
  }

  private get active(): Persona | undefined {
    return this.draft.find((p) => p.id === this.activeId) ?? this.draft[0];
  }

  private patchActive(fn: (p: Persona) => void) {
    const p = this.active;
    if (!p) return;
    fn(p);
    this.draft = [...this.draft];
    this.dirty = true;
  }

  private async switchTo(id: string) {
    this.activeId = id;
    if (this.dirty) return; // unsaved edits: the switch is saved with them
    this.busy = `switch:${id}`;
    try {
      // The call screen is the in-app ("local") channel: a switch there also
      // moves that channel's default when one is set (Voice › Personas).
      this.apply(
        await this.rpc<View>("voice.persona.setActive", {
          agentId: this.agentId,
          personaId: id,
          ...(this.compact ? { channel: "local" } : {}),
        }),
      );
      this.note = this.compact ? "" : `${this.active?.name ?? id} is now speaking on calls.`;
      this.dispatchEvent(new CustomEvent("persona-change", { detail: { agentId: this.agentId, personaId: id }, bubbles: true, composed: true }));
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  /** 18+ owner-only persona (preset flag or the gateway's per-persona list). */
  private isPrivate(p: Persona | Preset | undefined): boolean {
    if (!p) return false;
    if ((p as Preset).privateOnly) return true;
    if (this.view?.privatePersonaIds?.includes(p.id)) return true;
    return this.presets.some((x) => x.privateOnly && (x.id === p.presetId || x.id === p.id));
  }
  private privateLabel(): string {
    return this.view?.privateLabel ?? "18+ / private";
  }

  private addPreset(p: Preset) {
    const { blurb: _b, sample: _s, privateOnly: _po, badge: _bd, examples: _ex, ...persona } = structuredClone(p as Preset);
    let id = persona.id;
    for (let n = 2; this.draft.some((x) => x.id === id); n++) id = `${persona.id}-${n}`;
    this.draft = [...this.draft, { ...persona, id }];
    this.activeId = id;
    this.dirty = true;
    this.showLibrary = false;
  }

  private removeActive() {
    if (!this.active) return;
    const id = this.active.id;
    this.draft = this.draft.filter((p) => p.id !== id);
    this.activeId = this.draft[0]?.id ?? "";
    this.dirty = true;
  }

  private async save(extra: Partial<{ enabled: boolean; inChat: boolean; rewrite: string }> = {}) {
    this.busy = "save";
    this.error = "";
    try {
      this.apply(
        await this.rpc<View>("voice.persona.set", {
          agentId: this.agentId,
          personas: this.draft,
          activePersonaId: this.activeId || undefined,
          ...extra,
        }),
      );
      this.note = "Saved. Every brain uses this persona on the next call turn.";
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  private async setOption(extra: Partial<{ enabled: boolean; inChat: boolean; rewrite: string }>) {
    if (this.dirty) return this.save(extra);
    this.busy = "save";
    try {
      this.apply(await this.rpc<View>("voice.persona.set", { agentId: this.agentId, ...extra }));
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  private stopAudio() {
    this.audio?.pause();
    this.audio = null;
    this.playing = "";
  }

  private async preview(key: string, params: Record<string, unknown>) {
    if (this.playing === key) return this.stopAudio();
    this.stopAudio();
    this.busy = `preview:${key}`;
    this.error = "";
    try {
      const r = await this.rpc<{ audioBase64: string; mime: string; engine: string; voice?: string; fellBack: boolean; text: string }>(
        "voice.persona.preview",
        params,
      );
      const bytes = Uint8Array.from(atob(r.audioBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
      const a = new Audio(url);
      this.audio = a;
      this.playing = key;
      this.note = `Preview: ${r.engine}${r.voice ? ` / ${r.voice}` : ""}${r.fellBack ? " (fallback voice)" : ""}`;
      a.onended = () => {
        URL.revokeObjectURL(url);
        if (this.audio === a) this.stopAudio();
      };
      await a.play().catch(() => this.stopAudio());
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  private async generate() {
    const description = this.aiText.trim();
    if (description.length < 3) return;
    this.busy = "draft";
    this.error = "";
    try {
      const r = await this.rpc<{ persona: Persona; source: string; note?: string }>("voice.persona.draft", {
        description,
        agentId: this.agentId,
      });
      let id = r.persona.id;
      for (let n = 2; this.draft.some((x) => x.id === id); n++) id = `${r.persona.id}-${n}`;
      this.draft = [...this.draft, { ...r.persona, id }];
      this.activeId = id;
      this.dirty = true;
      this.note = r.note ?? "Drafted with AI. Tweak it, preview it, then save.";
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  private async testReplyNow() {
    const p = this.active;
    if (!p || !this.testQ.trim()) return;
    this.busy = "test";
    this.testReply = "";
    this.error = "";
    try {
      const r = await this.rpc<{ reply: string; model?: string | null; totalMs: number }>("voice.persona.test", {
        agentId: this.agentId,
        message: this.testQ.trim(),
        persona: p,
        // A private-only (18+) persona only speaks to the owner, so its test
        // runs as the owner (this panel is the owner's own control UI).
        ...(this.isPrivate(p) ? { asOwner: true } : {}),
      });
      this.testReply = r.reply;
      this.note = `Answered in ${(r.totalMs / 1000).toFixed(1)} s${r.model ? ` by ${r.model}` : ""}.`;
    } catch (err) {
      this.error = this.explain(err);
    } finally {
      this.busy = "";
    }
  }

  private testCall() {
    window.dispatchEvent(new CustomEvent("infinibot:voice-call", { detail: { agentId: this.agentId, source: "voice-persona-panel" } }));
  }

  // ── render ──────────────────────────────────────────────────────────────────

  private renderChips(): TemplateResult {
    return html`<div class="chips" role="radiogroup" aria-label="Voice persona">
      ${this.draft.map(
        (p) => html`<button class="chip ${p.id === this.activeId ? "on" : ""}" role="radio" aria-checked=${p.id === this.activeId ? "true" : "false"}
          ?disabled=${this.busy.startsWith("switch")} data-persona=${p.id} @click=${() => this.switchTo(p.id)}>${iconFor(p)}<span>${p.name}</span>${this.isPrivate(p) ? html`<span class="r18" title="Only in your own voice calls and app chat">18+</span>` : nothing}</button>`,
      )}
      ${this.compact
        ? nothing
        : html`<button class="chip add" @click=${() => (this.showLibrary = !this.showLibrary)} aria-expanded=${this.showLibrary ? "true" : "false"}>${I.plus}<span>Add preset</span></button>`}
    </div>`;
  }

  private renderLibrary(): TemplateResult {
    return html`<div class="sect" data-testid="persona-presets">
      <h4>${I.spark} Presets library <span class="k">one click</span></h4>
      <div class="lib">
        ${this.presets.map(
          (p) => html`<div class="preset" data-preset=${p.id}>
            <div class="ph"><span class="ic">${PRESET_ICONS[p.id] ?? PRESET_ICONS.custom}</span><b>${p.name}</b>${p.privateOnly ? html`<span class="r18" data-testid="persona-private-badge" title="Only in your own voice calls and app chat. Never on Discord, Telegram, DMs, Content Studio, emails or video VO.">${p.badge ?? this.privateLabel()}</span>` : nothing}</div>
            <p>${p.blurb}</p>
            <div class="row">
              <button class="btn ghost" aria-label="Preview ${p.name}" @click=${() => this.preview(`preset:${p.id}`, { presetId: p.id })}
                ?disabled=${this.busy === `preview:preset:${p.id}`}>${this.playing === `preset:${p.id}` ? I.stop : I.play}<span>${this.playing === `preset:${p.id}` ? "Stop" : "Preview"}</span></button>
              <button class="btn" @click=${() => this.addPreset(p)}>${I.plus}<span>Use</span></button>
            </div>
          </div>`,
        )}
      </div>
    </div>`;
  }

  private slider(label: string, left: string, right: string, value: number, set: (n: number) => void) {
    return html`<div class="slider">
      <div class="ends"><span>${left}</span><b>${label}</b><span>${right}</span></div>
      <input type="range" min="0" max="100" step="5" .value=${String(value)} aria-label=${`${label}: ${left} to ${right}`}
        @input=${(e: Event) => set(Number((e.target as HTMLInputElement).value))} />
    </div>`;
  }

  private voiceOptions(engine: string, current?: string): TemplateResult {
    const v = this.view?.voices;
    if (engine === "chatterbox") {
      const list = v?.chatterbox.voices?.length ? v.chatterbox.voices : ["default"];
      const all = current && !list.includes(current) ? [current, ...list] : list;
      return html`${all.map((id) => html`<option value=${id} ?selected=${id === current}>${id === "default" ? "Default (built-in)" : id}</option>`)}`;
    }
    if (engine === "kokoro") {
      const list = v?.kokoro ?? [];
      return html`${list.map((x) => html`<option value=${x.id} ?selected=${x.id === current}>${x.name}</option>`)}`;
    }
    return html`<option value="" ?selected=${!current}>Setup default</option>`;
  }

  private renderEditor(p: Persona): TemplateResult {
    const custom = p.voiceMode === "custom" && !!p.tts;
    const tts = p.tts ?? p.suggestedTts ?? { engine: "auto" };
    const fb = tts.fallback ?? { engine: "kokoro", voice: "af_heart" };
    const cb = this.view?.voices?.chatterbox;
    const resolvedLabel = custom
      ? `${p.tts?.voice ?? "default"} (${p.tts?.engine === "kokoro" ? "Kokoro" : p.tts?.engine === "chatterbox" ? "Chatterbox" : "Setup › Voice"})`
      : (this.view?.userVoice?.label ?? "Your voice (Setup › Voice)");
    return html`
      <div class="sect" data-testid="persona-editor">
        <h4>${iconFor(p)} Character</h4>
        <div class="grid2">
          <label><span>Name</span><input type="text" .value=${p.name} maxlength="60" @input=${(e: Event) => this.patchActive((x) => (x.name = (e.target as HTMLInputElement).value))} /></label>
          <label><span>Language / accent</span><input type="text" .value=${[p.language, p.accent].filter(Boolean).join(" / ")} placeholder="Caller's language" maxlength="80"
            @input=${(e: Event) => this.patchActive((x) => { const [l, a] = (e.target as HTMLInputElement).value.split("/").map((s) => s.trim()); x.language = l || undefined; x.accent = a || undefined; })} /></label>
        </div>
        <label><span>Voice character card</span><textarea maxlength="900" .value=${p.card} @input=${(e: Event) => this.patchActive((x) => (x.card = (e.target as HTMLTextAreaElement).value))}></textarea></label>
      </div>
      <div class="hr"></div>
      <div class="sect" data-testid="persona-sliders">
        <h4>${I.spark} Speaking style</h4>
        <div class="grid2">
          ${this.slider("Register", "Formal", "Casual", p.style.casual, (n) => this.patchActive((x) => (x.style.casual = n)))}
          ${this.slider("Humor", "Serious", "Funny", p.style.humor, (n) => this.patchActive((x) => (x.style.humor = n)))}
          ${this.slider("Length", "Brief", "Chatty", p.style.chatty, (n) => this.patchActive((x) => (x.style.chatty = n)))}
          ${this.slider("Vernacular", "None", "Heavy", p.style.slang, (n) => this.patchActive((x) => (x.style.slang = n)))}
        </div>
        <div class="grid2">
          <label><span>Pacing</span><select @change=${(e: Event) => this.patchActive((x) => (x.style.pacing = (e.target as HTMLSelectElement).value as Style["pacing"]))}>
            ${(["slow", "steady", "quick"] as const).map((v) => html`<option value=${v} ?selected=${p.style.pacing === v}>${v[0].toUpperCase() + v.slice(1)}</option>`)}
          </select></label>
          <label><span>Sentences</span><select @change=${(e: Event) => this.patchActive((x) => (x.style.sentenceLength = (e.target as HTMLSelectElement).value as Style["sentenceLength"]))}>
            <option value="short" ?selected=${p.style.sentenceLength === "short"}>Short</option>
            <option value="medium" ?selected=${p.style.sentenceLength === "medium"}>Medium</option>
          </select></label>
        </div>
        <label><span>Style rules (one per line)</span><textarea .value=${p.rules.join("\n")} @input=${(e: Event) => this.patchActive((x) => (x.rules = lines((e.target as HTMLTextAreaElement).value).slice(0, 12)))}></textarea></label>
        <div class="grid2">
          <label><span>Catchphrases (one per line)</span><textarea .value=${p.catchphrases.join("\n")} @input=${(e: Event) => this.patchActive((x) => (x.catchphrases = lines((e.target as HTMLTextAreaElement).value).slice(0, 12)))}></textarea></label>
          <label><span>Never say (one per line)</span><textarea .value=${p.avoid.join("\n")} @input=${(e: Event) => this.patchActive((x) => (x.avoid = lines((e.target as HTMLTextAreaElement).value).slice(0, 12)))}></textarea></label>
          <label><span>Vocabulary it may use (one per line)</span><textarea data-testid="persona-vocabulary" .value=${(p.vocabulary ?? []).join("\n")} @input=${(e: Event) => this.patchActive((x) => (x.vocabulary = lines((e.target as HTMLTextAreaElement).value).slice(0, 40)))}></textarea></label>
          <label><span>Greeting</span><input type="text" maxlength="200" .value=${p.greeting ?? ""} @input=${(e: Event) => this.patchActive((x) => (x.greeting = (e.target as HTMLInputElement).value || undefined))} /></label>
          <label><span>Sign-off</span><input type="text" maxlength="200" .value=${p.signOff ?? ""} @input=${(e: Event) => this.patchActive((x) => (x.signOff = (e.target as HTMLInputElement).value || undefined))} /></label>
        </div>
      </div>
      ${this.isPrivate(p) || looksPrivatePersona(p)
        ? html`<div class="hr"></div>
            <voice-persona-rewriter .client=${this.client} .agentId=${this.agentId} .persona=${{ ...p }}
              @rewriter-change=${(e: CustomEvent<{ rewriter: Persona["rewriter"] }>) => this.patchActive((x) => (x.rewriter = e.detail.rewriter))}></voice-persona-rewriter>`
        : nothing}
      <div class="hr"></div>
      <div class="sect" data-testid="persona-voice">
        <h4>${I.play} Voice <span class="badge ${cb?.ok ? "" : "dim"}">${cb?.ok ? "Chatterbox online" : "Chatterbox offline: Kokoro speaks"}</span></h4>
        <div class="seg" role="radiogroup" aria-label="Voice for this persona">
          <button class="segb ${custom ? "" : "on"}" role="radio" aria-checked=${custom ? "false" : "true"} data-testid="persona-voice-user"
            @click=${() => this.patchActive((x) => (x.voiceMode = "user"))}>
            <b>Use my voice (default)</b><span>${this.view?.userVoice?.label ?? "Setup › Voice"}</span></button>
          <button class="segb ${custom ? "on" : ""}" role="radio" aria-checked=${custom ? "true" : "false"} data-testid="persona-voice-custom"
            @click=${() => this.patchActive((x) => { x.voiceMode = "custom"; x.tts = x.tts ?? structuredClone(x.suggestedTts ?? this.view?.userVoice?.binding ?? { engine: "auto" }); })}>
            <b>Custom voice for this persona</b><span>Pick a different voice</span></button>
        </div>
        <div class="resolved" data-testid="persona-resolved-voice"><span class="k">Speaking with</span><b>${resolvedLabel}</b>
          ${custom ? nothing : html`<span class="dimtxt">The persona changes the wording only, never your voice.</span>`}</div>
        ${!custom && p.suggestedTts?.voice
          ? html`<div class="resolved"><span class="k">Suggested for this character</span><span>${p.suggestedTts.voice}</span>
              <button class="btn ghost sm" @click=${() => this.patchActive((x) => { x.voiceMode = "custom"; x.tts = structuredClone(x.suggestedTts); })}>Use suggested voice</button></div>`
          : nothing}
        <fieldset class="grid2 voicepick" ?disabled=${!custom} aria-disabled=${custom ? "false" : "true"} data-testid="persona-voice-picker">
          <label><span>Engine</span><select @change=${(e: Event) => this.patchActive((x) => { const engine = (e.target as HTMLSelectElement).value; x.tts = { ...(x.tts ?? {}), engine, voice: engine === "kokoro" ? "af_heart" : engine === "chatterbox" ? "default" : undefined, fallback: x.tts?.fallback ?? fb }; })}>
            <option value="chatterbox" ?selected=${tts.engine === "chatterbox"}>Chatterbox (high quality, local)</option>
            <option value="kokoro" ?selected=${tts.engine === "kokoro"}>Kokoro (fast, local)</option>
            <option value="auto" ?selected=${tts.engine === "auto" || !["chatterbox", "kokoro"].includes(tts.engine)}>Setup › Voice default</option>
          </select></label>
          <label><span>Voice</span><select @change=${(e: Event) => this.patchActive((x) => (x.tts = { ...(x.tts ?? { engine: "auto" }), voice: (e.target as HTMLSelectElement).value || undefined }))}>
            ${this.voiceOptions(tts.engine, tts.voice)}
          </select></label>
          <label><span>Fallback (Kokoro)</span><select @change=${(e: Event) => this.patchActive((x) => (x.tts = { ...(x.tts ?? { engine: "auto" }), fallback: { engine: "kokoro", voice: (e.target as HTMLSelectElement).value, speed: x.tts?.speed } }))}>
            ${this.voiceOptions("kokoro", fb.voice)}
          </select></label>
          <div class="slider">
            <div class="ends"><span>Slower</span><b>Speed ${(tts.speed ?? 1).toFixed(2)}x</b><span>Faster</span></div>
            <input type="range" min="0.7" max="1.4" step="0.05" .value=${String(tts.speed ?? 1)} aria-label="Speaking speed" ?disabled=${!custom}
              @input=${(e: Event) => this.patchActive((x) => (x.tts = { ...(x.tts ?? { engine: "auto" }), speed: Number((e.target as HTMLInputElement).value) }))} />
          </div>
        </fieldset>
        <div class="row">
          <button class="btn" data-testid="persona-preview" @click=${() => this.preview(`active:${p.id}`, { persona: p, text: p.greeting })} ?disabled=${this.busy === `preview:active:${p.id}`}>
            ${this.playing === `active:${p.id}` ? I.stop : I.play}<span>${this.playing === `active:${p.id}` ? "Stop" : custom ? "Preview custom voice" : "Preview with my voice"}</span></button>
          <button class="btn call" @click=${() => this.testCall()}>${I.phone}<span>Test call</span></button>
        </div>
      </div>
      <div class="hr"></div>
      <div class="sect">
        <h4>${I.chat} Test a reply</h4>
        <div class="row">
          <input type="text" style="flex:1 1 220px" .value=${this.testQ} aria-label="Test question" @input=${(e: Event) => (this.testQ = (e.target as HTMLInputElement).value)} />
          <button class="btn" @click=${() => this.testReplyNow()} ?disabled=${this.busy === "test"}>${this.busy === "test" ? "Thinking..." : "Ask in character"}</button>
        </div>
        ${this.testReply ? html`<div class="reply" data-testid="persona-test-reply">${this.testReply}</div>` : nothing}
      </div>`;
  }

  render() {
    if (!this.agentId) return nothing;
    if (this.compact) {
      if (!this.view || !this.draft.length || !this.view.enabled) return nothing;
      return html`<div class="compact" data-testid="persona-compact"><span class="k">Persona</span>${this.renderChips()}
        <button class="chip" data-testid="persona-open-library" title="See, edit and create every persona"
          @click=${() => this.dispatchEvent(new CustomEvent("voice-open-personas", { bubbles: true, composed: true }))}>${I.plus} All personas</button></div>`;
    }
    const v = this.view;
    const p = this.active;
    return html`<div class="card stack" data-testid="voice-persona-panel">
      <div class="head">
        <span class="orb">${p ? iconFor(p) : PRESET_ICONS.custom}</span>
        <div class="title">
          <div class="k">Voice persona</div>
          <h3>${p ? p.name : "No persona yet"}</h3>
          <p>${v ? `How ${v.agentName} sounds on calls, on every brain. Safety and approval rules always win.` : this.busy === "load" ? "Loading..." : ""}</p>
        </div>
        ${v?.source === "suggested" ? html`<span class="badge">Suggested, not saved</span>` : nothing}
        ${v ? html`<label class="toggle"><input type="checkbox" .checked=${v.enabled} @change=${(e: Event) => this.setOption({ enabled: (e.target as HTMLInputElement).checked })} />On for calls</label>` : nothing}
      </div>
      ${this.error ? html`<div class="msg bad" role="alert">${this.error}</div>` : nothing}
      ${this.note && !this.error ? html`<div class="msg" role="status">${this.note}</div>` : nothing}
      ${v && this.isPrivate(p)
        ? html`<div class="msg private" role="note" data-testid="persona-private-note"><span class="r18">${this.privateLabel()}</span> ${p?.name} only speaks in your own voice calls and your app chat. Discord, Telegram, DMs, lead funnels, Content Studio, emails, video VO and sub-agents never get it. Your voice stays the same.</div>`
        : nothing}
      ${v
        ? html`
            ${this.renderChips()}
            ${this.showLibrary || !this.draft.length ? this.renderLibrary() : nothing}
            <div class="sect">
              <h4>${I.spark} Generate with AI</h4>
              <div class="row">
                <input type="text" style="flex:1 1 240px" placeholder="Describe the character, e.g. a laid-back surfer who explains things simply" .value=${this.aiText}
                  aria-label="Describe a persona" @input=${(e: Event) => (this.aiText = (e.target as HTMLInputElement).value)} @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.generate(); }} />
                <button class="btn" @click=${() => this.generate()} ?disabled=${this.busy === "draft" || this.aiText.trim().length < 3}>${I.spark}<span>${this.busy === "draft" ? "Drafting..." : "Generate"}</span></button>
              </div>
            </div>
            ${p ? html`<div class="hr"></div>${this.renderEditor(p)}` : nothing}
            <div class="hr"></div>
            <div class="row">
              <label class="toggle"><input type="checkbox" .checked=${v.inChat} @change=${(e: Event) => this.setOption({ inChat: (e.target as HTMLInputElement).checked })} />Use this style in text chat too</label>
              <label style="min-width:200px"><span>Style check</span><select @change=${(e: Event) => this.setOption({ rewrite: (e.target as HTMLSelectElement).value })}>
                <option value="filter" ?selected=${v.rewrite === "filter"}>Fast filter (no delay)</option>
                <option value="llm" ?selected=${v.rewrite === "llm"}>AI rewrite (adds a moment)</option>
                <option value="off" ?selected=${v.rewrite === "off"}>Off</option>
              </select></label>
              <span class="spacer"></span>
              ${p ? html`<button class="btn ghost" @click=${() => this.removeActive()} aria-label="Remove ${p.name}">${I.trash}<span>Remove</span></button>` : nothing}
              <button class="btn primary" data-testid="persona-save" @click=${() => this.save()} ?disabled=${this.busy === "save" || (!this.dirty && v.source === "config")}>
                ${I.check}<span>${v.source === "suggested" && !this.dirty ? "Keep these personas" : "Save personas"}</span></button>
            </div>`
        : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-persona-panel": VoicePersonaPanel;
  }
}
