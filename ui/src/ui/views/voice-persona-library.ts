/**
 * <voice-persona-library> — Voice page › Personas.
 *
 * Every persona that exists (built-in presets as edited, the user's custom
 * personas, and personas saved in one agent's own set) with search, filters
 * and a one-tap spoken preview; a full editor (identity + avatar, voice with
 * a sample play button and speech speed, speaking style and vernacular, tone
 * sliders, a rich personality prompt, catchphrases, do / don't rules,
 * greeting / sign-off); create, duplicate, rename, delete (custom only) and
 * reset-to-default (built-ins); a test reply; and Defaults: the active persona
 * per agent, per-channel defaults (in-app calls, phone line) and the library
 * default. "What the voice model gets" shows the exact persona text a live
 * call's prompt carries (voice.persona.promptPreview).
 *
 * RPCs: voice.persona.library(.save|.duplicate|.delete|.reset|.defaults),
 * voice.persona.preview, voice.persona.test, voice.persona.promptPreview.
 */

import { LitElement, css, html, nothing, svg, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  SLIDERS,
  TONE_PRESETS,
  activeTonePreset,
  applyTonePreset,
  entryMatches,
  looksPrivatePersona,
  sliderValue,
  withSlider,
  type Binding,
  type Filter,
  type LibAgent,
  type LibEntry,
  type LibPersona,
  type LibraryView,
} from "./voice-persona-library-model.js";
import "./voice-persona-rewriter.js";

export type { LibEntry, LibPersona, LibraryView } from "./voice-persona-library-model.js";

type Client = { request: (method: string, params?: unknown) => Promise<unknown> };

const P = (d: TemplateResult) =>
  html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** Avatar line icons (no emoji). Keys match VOICE_PERSONA_ICONS on the gateway. */
export const AVATARS: Record<string, TemplateResult> = {
  street: P(svg`<path d="M4 20h16M6 20V9l6-4 6 4v11"/><path d="M10 20v-5h4v5"/>`),
  butler: P(svg`<path d="M8 4h8l-1 4H9z"/><path d="M12 8v3M7 21l2-8h6l2 8"/><path d="M10 13l2 2 2-2"/>`),
  hype: P(svg`<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>`),
  dry: P(svg`<circle cx="12" cy="12" r="9"/><path d="M8 15h8M9 9.5h.01M15 9.5h.01"/>`),
  mentor: P(svg`<path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/>`),
  operator: P(svg`<path d="M3 12a9 9 0 0 1 18 0"/><rect x="2" y="12" width="4" height="6" rx="1.5"/><rect x="18" y="12" width="4" height="6" rx="1.5"/><path d="M20 18a4 4 0 0 1-4 3h-2"/>`),
  sidekick: P(svg`<circle cx="12" cy="12" r="9"/><path d="M8 14a4.5 4.5 0 0 0 8 0M9 9.5h.01M15 9.5h.01"/>`),
  executive: P(svg`<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>`),
  custom: P(svg`<path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z"/>`),
  crown: P(svg`<path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/><path d="M5 19h14"/>`),
  mic: P(svg`<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>`),
  spark: P(svg`<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>`),
  shield: P(svg`<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>`),
  book: P(svg`<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M8 7h7"/>`),
  wave: P(svg`<path d="M3 12h2l2-5 3 10 3-14 3 12 2-3h3"/>`),
  flame: P(svg`<path d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3-1-3 0-6 1-8.5z"/>`),
  compass: P(svg`<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>`),
  star: P(svg`<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>`),
};
const I = {
  play: P(svg`<path d="M8 5l11 7-11 7z"/>`),
  stop: P(svg`<rect x="7" y="7" width="10" height="10" rx="1.5"/>`),
  search: P(svg`<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>`),
  plus: P(svg`<path d="M12 5v14M5 12h14"/>`),
  copy: P(svg`<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>`),
  trash: P(svg`<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>`),
  reset: P(svg`<path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/>`),
  edit: P(svg`<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>`),
  check: P(svg`<path d="M5 12l5 5 9-10"/>`),
  close: P(svg`<path d="M6 6l12 12M18 6L6 18"/>`),
  chat: P(svg`<path d="M4 5h16v11H8l-4 4z"/>`),
  code: P(svg`<path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>`),
  phone: P(svg`<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>`),
  sliders: P(svg`<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>`),
};
export const avatarOf = (p: LibPersona) => AVATARS[p.icon ?? ""] ?? AVATARS[p.presetId ?? ""] ?? AVATARS.custom;

const TONES = ["neutral", "street", "formal", "hype", "dry", "warm", "calm", "funny", "exec"];
const ENGINES = ["chatterbox", "kokoro", "openai", "elevenlabs", "deepgram", "cartesia"];
const KIND_LABEL: Record<LibEntry["kind"], string> = { builtin: "Built-in", custom: "Custom", agent: "Agent" };

const lines = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const blankPersona = (): LibPersona => ({
  id: "",
  name: "New persona",
  card: "",
  icon: "custom",
  prompt: "",
  speakingStyle: "",
  style: { casual: 50, humor: 20, chatty: 30, slang: 0, pacing: "steady", sentenceLength: "short", warmth: 60, energy: 50 },
  rules: [],
  catchphrases: [],
  avoid: [],
  greeting: "",
  signOff: "",
  tone: "neutral",
  voiceMode: "user",
});

@customElement("voice-persona-library")
export class VoicePersonaLibrary extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  /** The agent the Voice page calls (its active persona is highlighted). */
  @property() agentId = "main";

  @state() private view: LibraryView | null = null;
  @state() private loadError = "";
  @state() private q = "";
  @state() private filter: Filter = "all";
  @state() private editing: { entry: LibEntry | null; draft: LibPersona; dirty: boolean } | null = null;
  @state() private busy = "";
  @state() private note: { text: string; bad?: boolean } | null = null;
  @state() private playing = "";
  @state() private testQ = "Give me a quick status update on today.";
  @state() private testReply = "";
  @state() private prompt: { text: string; persona: string; channel: string } | null = null;
  @state() private promptChannel = "local";
  @state() private confirmDelete = "";
  private audio: HTMLAudioElement | null = null;

  static styles = css`
    :host { display: block; min-width: 0; color: #ece6d6; font: 400 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    svg { width: 16px; height: 16px; flex: none; }
    button { font: inherit; }
    .glass {
      border: 1px solid rgba(214, 166, 42, 0.24); border-radius: 18px;
      background: linear-gradient(180deg, #15130e, #08080a 70%);
      box-shadow: inset 0 1px 0 rgba(255, 236, 180, 0.07), 0 18px 40px -24px rgba(0, 0, 0, 0.8);
      isolation: isolate;
    }
    .k { font: 600 9.5px/1 var(--mono, "JetBrains Mono", ui-monospace, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: rgba(236, 230, 214, 0.5); }
    .muted { color: rgba(236, 230, 214, 0.58); }
    .hero { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding: 4px 2px 16px; }
    .hero h2 { margin: 6px 0 2px; font-size: 22px; font-weight: 680; letter-spacing: -0.01em;
      background: linear-gradient(90deg, #fff4d2, #f5c84b 55%, #d6a62a); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .hero p { margin: 0; max-width: 44rem; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 0 16px; border-radius: 12px; cursor: pointer;
      border: 1px solid rgba(214, 166, 42, 0.32); background: rgba(10, 10, 12, 0.7); color: #f3e6c0; font-weight: 600; font-size: 12.5px;
      transition: border-color 0.15s, background 0.15s, transform 0.1s;
    }
    .btn:hover { border-color: rgba(245, 200, 75, 0.7); background: rgba(245, 200, 75, 0.08); }
    .btn:active { transform: translateY(1px); }
    .btn:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, .card:focus-visible { outline: 2px solid #f5c84b; outline-offset: 2px; }
    .btn.gold { color: #1a1405; border-color: transparent; background: linear-gradient(180deg, #ffe49a, #d6a62a); box-shadow: 0 8px 22px -12px rgba(245, 200, 75, 0.8); }
    .btn.gold:hover { background: linear-gradient(180deg, #fff0b8, #e2b23a); }
    .btn.danger { color: #ffb4a8; border-color: rgba(255, 120, 100, 0.35); }
    .btn.icon { width: 40px; padding: 0; }
    .btn[disabled] { opacity: 0.45; pointer-events: none; }
    .toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
    .search { flex: 1 1 260px; display: flex; align-items: center; gap: 8px; padding: 0 12px; min-height: 42px; border-radius: 12px;
      border: 1px solid rgba(214, 166, 42, 0.24); background: rgba(5, 5, 7, 0.7); }

    .seg { display: inline-flex; padding: 3px; gap: 2px; border-radius: 12px; border: 1px solid rgba(214, 166, 42, 0.2); background: rgba(5, 5, 7, 0.6); }
    .seg button { min-height: 34px; padding: 0 12px; border-radius: 9px; border: 0; background: transparent; color: rgba(236, 230, 214, 0.7); cursor: pointer; font-weight: 600; font-size: 12px; }
    .seg button.on { background: rgba(245, 200, 75, 0.14); color: #ffe49a; box-shadow: inset 0 0 0 1px rgba(245, 200, 75, 0.4); }
    .seg .n { opacity: 0.6; margin-left: 4px; font-variant-numeric: tabular-nums; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 14px; }
    .card { position: relative; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto auto 1fr auto; gap: 10px; padding: 16px; min-width: 0; overflow: hidden; cursor: pointer; transition: border-color 0.18s, transform 0.18s, box-shadow 0.18s; }
    .card:hover { border-color: rgba(245, 200, 75, 0.55); transform: translateY(-2px); box-shadow: 0 24px 40px -26px rgba(245, 200, 75, 0.35); }
    .card.active { border-color: rgba(245, 200, 75, 0.75); box-shadow: 0 0 0 1px rgba(245, 200, 75, 0.35), 0 24px 40px -26px rgba(245, 200, 75, 0.45); }
    .row { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .orb { width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; flex: none; color: #1a1405;
      background: radial-gradient(120% 120% at 30% 20%, #fff0b8, #d6a62a 60%, #7a5a12); box-shadow: 0 0 22px -6px rgba(245, 200, 75, 0.7); }
    .orb svg { width: 22px; height: 22px; }
    .orb.lg { width: 56px; height: 56px; border-radius: 18px; }
    .orb.lg svg { width: 28px; height: 28px; }
    .name { font-size: 14.5px; font-weight: 650; color: #fff4d2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .blurb { color: rgba(236, 230, 214, 0.66); font-size: 12.5px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.9em; }
    .badges { display: flex; flex-wrap: wrap; gap: 6px; }
    .badge { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: 999px; font: 600 9.5px/1.2 var(--mono, ui-monospace, monospace);
      letter-spacing: 0.08em; text-transform: uppercase; border: 1px solid rgba(214, 166, 42, 0.35); color: #ffe49a; background: rgba(245, 200, 75, 0.07); }
    .badge.dim { color: rgba(236, 230, 214, 0.62); border-color: rgba(236, 230, 214, 0.16); background: transparent; }
    .badge.private { color: #ffc9b8; border-color: rgba(255, 140, 110, 0.4); background: rgba(140, 50, 30, 0.14); }
    .badge.loud { color: #ffe9a8; border-color: rgba(255, 196, 64, 0.5); background: rgba(160, 110, 10, 0.18); }
    .radio.tones { flex-wrap: wrap; }
    .radio.tones button.loud.on { background: linear-gradient(180deg, #ffe49a, #d6a62a); color: #1a1405; }
    .badge.live { color: #1a1405; background: linear-gradient(180deg, #ffe49a, #d6a62a); border-color: transparent; }
    .meters { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
    .meter { display: grid; gap: 4px; }
    .meter { min-width: 0; }
    .meter span { overflow: hidden; text-overflow: clip; white-space: nowrap; font: 600 8.5px/1 var(--mono, ui-monospace, monospace); letter-spacing: 0.12em; text-transform: uppercase; color: rgba(236, 230, 214, 0.45); }
    .bar { height: 4px; border-radius: 4px; background: rgba(236, 230, 214, 0.1); overflow: hidden; }
    .bar i { display: block; height: 100%; background: linear-gradient(90deg, #a77d1c, #f5c84b); border-radius: 4px; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .acts .btn { min-height: 36px; padding: 0 12px; font-size: 12px; }
    .acts .btn.icon { width: 36px; }
    .note { margin: 0 0 12px; padding: 10px 14px; border-radius: 12px; border: 1px solid rgba(120, 220, 150, 0.35); color: #c8f5d4; background: rgba(40, 120, 70, 0.12); }
    .note.bad { border-color: rgba(255, 120, 100, 0.4); color: #ffd0c8; background: rgba(140, 40, 30, 0.14); }
    .empty { padding: 32px; text-align: center; }
    .section { margin-top: 22px; padding: 18px; }
    .section h3 { margin: 6px 0 4px; font-size: 15px; color: #fff4d2; }
    .defaults { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 12px; margin-top: 12px; align-items: start; }
    .field { display: grid; gap: 6px; min-width: 0; align-content: start; }
    .field > label, .lbl { font-size: 11.5px; font-weight: 600; color: rgba(236, 230, 214, 0.75); }
    input[type="text"], input[type="search"], textarea, select {
      width: 100%; min-height: 40px; padding: 9px 12px; border-radius: 11px; border: 1px solid rgba(214, 166, 42, 0.22);
      background: rgba(4, 4, 6, 0.75); color: #fff4d2; font: inherit; font-size: 13px;
    }
    /* after the shared input rule so the search field has one border (its container's) */
    .search input[type="search"] { flex: 1; min-width: 0; min-height: 40px; padding: 0; border: 0; border-radius: 0; background: transparent; color: #fff4d2; font-size: 13px; outline: none; }
    .search:focus-within { border-color: rgba(245, 200, 75, 0.7); }
    textarea { resize: vertical; min-height: 84px; line-height: 1.5; }
    textarea.tall { min-height: 150px; }
    select option { background: #0b0b0d; }
    .hint { font-size: 11px; color: rgba(236, 230, 214, 0.48); }
    /* editor */
    .scrim { position: fixed; inset: 0; z-index: 50; background: rgba(0, 0, 0, 0.6); backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
    .drawer { position: fixed; z-index: 51; top: 0; right: 0; bottom: 0; width: min(760px, 100vw); display: flex; flex-direction: column;
      background: linear-gradient(180deg, #0d0c0a, #060607); border-left: 1px solid rgba(214, 166, 42, 0.3); box-shadow: -30px 0 60px -20px rgba(0, 0, 0, 0.8); }
    .dhead { display: flex; align-items: center; gap: 12px; padding: 20px 20px 16px; border-bottom: 1px solid rgba(214, 166, 42, 0.18); }
    .dhead .t { flex: 1; min-width: 0; display: grid; gap: 6px; padding-top: 4px; }
    .dhead input.title { font-size: 17px; font-weight: 650; border-color: transparent; background: transparent; padding-left: 0; min-height: 36px; }
    .dhead input.title:hover, .dhead input.title:focus { border-color: rgba(214, 166, 42, 0.3); padding-left: 10px; }
    .dbody { flex: 1; overflow-y: auto; padding: 18px 20px 28px; display: grid; gap: 18px; align-content: start; }
    .dfoot { display: flex; gap: 10px; flex-wrap: wrap; padding: 14px 20px calc(14px + env(safe-area-inset-bottom)); border-top: 1px solid rgba(214, 166, 42, 0.18); background: #060607; }
    .dfoot .sp { flex: 1; }
    .group { padding: 16px; display: grid; gap: 14px; }
    .group > .k { margin-bottom: -4px; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .icons { display: grid; grid-template-columns: repeat(auto-fill, minmax(44px, 1fr)); gap: 8px; }
    .icons button { aspect-ratio: 1; border-radius: 12px; border: 1px solid rgba(214, 166, 42, 0.2); background: rgba(5, 5, 7, 0.7); color: #e9cf85; cursor: pointer; display: grid; place-items: center; min-height: 44px; }
    .icons button svg { width: 20px; height: 20px; }
    .icons button.on { color: #1a1405; background: radial-gradient(120% 120% at 30% 20%, #fff0b8, #d6a62a 60%, #7a5a12); border-color: transparent; }
    .slider { display: grid; grid-template-columns: 96px 1fr 38px; align-items: center; gap: 12px; }
    .slider .ends { grid-column: 2; display: flex; justify-content: space-between; font-size: 10.5px; color: rgba(236, 230, 214, 0.42); margin-top: -8px; }
    .slider output { font: 600 12px/1 var(--mono, ui-monospace, monospace); color: #ffe49a; text-align: right; font-variant-numeric: tabular-nums; }
    input[type="range"] { width: 100%; accent-color: #d6a62a; min-height: 28px; }
    .radio { display: inline-flex; gap: 6px; flex-wrap: wrap; }
    .radio button { min-height: 36px; padding: 0 12px; border-radius: 10px; border: 1px solid rgba(214, 166, 42, 0.22); background: rgba(5, 5, 7, 0.7); color: rgba(236, 230, 214, 0.75); cursor: pointer; font-weight: 600; font-size: 12px; }
    .radio button.on { color: #ffe49a; border-color: rgba(245, 200, 75, 0.6); background: rgba(245, 200, 75, 0.1); }
    pre.prompt { margin: 0; max-height: 320px; overflow: auto; white-space: pre-wrap; word-break: break-word; padding: 12px; border-radius: 12px;
      border: 1px solid rgba(214, 166, 42, 0.18); background: rgba(0, 0, 0, 0.55); color: #e9dfc2; font: 12px/1.55 var(--mono, ui-monospace, monospace); }
    .reply { padding: 12px 14px; border-radius: 12px; border: 1px solid rgba(214, 166, 42, 0.22); background: rgba(245, 200, 75, 0.05); color: #fff4d2; }
    .confirm { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 10px 12px; border-radius: 12px; border: 1px solid rgba(255, 120, 100, 0.35); background: rgba(140, 40, 30, 0.12); }
    @media (max-width: 640px) {
      /* Phones: the editor is its own page in the Voice view (the app's top
         and bottom bars stay usable), with a sticky action footer. */
      :host([editing]) .lib, :host([editing]) .scrim { display: none; }
      :host([editing]) .drawer { position: static; width: 100%; border: 1px solid rgba(214, 166, 42, 0.24); border-radius: 18px; box-shadow: none; }
      :host([editing]) .dbody { overflow: visible; padding-bottom: 24px; }
      :host([editing]) .dfoot { position: sticky; bottom: 0; z-index: 2; border-radius: 0 0 18px 18px; }
      .grid { grid-template-columns: 1fr; }
      .two { grid-template-columns: 1fr; }
      .hero h2 { font-size: 19px; }
      .slider { grid-template-columns: 78px 1fr 34px; gap: 8px; }
      .drawer { width: 100vw; border-left: 0; }
      .dbody { padding: 14px 14px 24px; }
      .dhead, .dfoot { padding-left: 14px; padding-right: 14px; }
      .dfoot .btn { flex: 1 1 calc(50% - 10px); }
      .dfoot .sp { display: none; }
      .seg { width: 100%; }
      .seg button { flex: 1; padding: 0 6px; }
    }
    @media (prefers-reduced-motion: reduce) { .card, .btn { transition: none; } .card:hover { transform: none; } }
  `;

  updated(): void {
    this.toggleAttribute("editing", Boolean(this.editing));
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopAudio();
  }

  private async rpc<T>(method: string, params?: unknown): Promise<T> {
    if (!this.client) throw new Error("not connected to the gateway");
    return (await this.client.request(method, params)) as T;
  }

  async load(): Promise<void> {
    try {
      this.view = await this.rpc<LibraryView>("voice.persona.library", {});
      this.loadError = "";
    } catch (err) {
      this.loadError = errText(err);
    }
  }

  private flash(text: string, bad = false) {
    this.note = { text, bad };
    window.setTimeout(() => {
      if (this.note?.text === text) this.note = null;
    }, 5000);
  }

  private apply(v: LibraryView & { saved?: LibPersona }) {
    const { saved: _s, ...rest } = v;
    this.view = { ...this.view, ...rest } as LibraryView;
  }

  // ── actions ────────────────────────────────────────────────────────────────

  private open(entry: LibEntry | null, draft?: LibPersona) {
    this.confirmDelete = "";
    this.testReply = "";
    this.prompt = null;
    this.editing = { entry, draft: structuredClone(draft ?? entry?.persona ?? blankPersona()), dirty: !entry };
    if (window.matchMedia?.("(max-width: 640px)").matches) void this.updateComplete.then(() => this.scrollIntoView({ block: "start" }));
  }

  private patch(p: Partial<LibPersona>) {
    if (!this.editing) return;
    this.editing = { ...this.editing, draft: { ...this.editing.draft, ...p }, dirty: true };
  }

  private async save(): Promise<void> {
    const ed = this.editing;
    if (!ed) return;
    if (!ed.draft.name.trim()) return this.flash("Give the persona a name.", true);
    this.busy = "save";
    try {
      const e = ed.entry;
      const params =
        e?.kind === "builtin"
          ? { kind: "builtin", id: e.id, persona: ed.draft }
          : e?.kind === "agent"
            ? { kind: "agent", id: e.id, agentId: e.ownerAgentId, persona: ed.draft }
            : { kind: "custom", ...(e ? { id: e.id } : {}), persona: ed.draft };
      const r = await this.rpc<LibraryView & { saved: LibPersona }>("voice.persona.library.save", params);
      this.apply(r);
      const entry = r.entries.find((x) => x.id === r.saved.id) ?? null;
      this.editing = { entry, draft: structuredClone(r.saved), dirty: false };
      this.flash(`Saved ${r.saved.name}. Live calls use it from the next reply.`);
    } catch (err) {
      this.flash(`Couldn't save: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  private async duplicate(entry: LibEntry): Promise<void> {
    this.busy = `dup:${entry.id}`;
    try {
      const r = await this.rpc<LibraryView & { saved: LibPersona }>("voice.persona.library.duplicate", { id: entry.id });
      this.apply(r);
      const copy = r.entries.find((x) => x.id === r.saved.id);
      if (copy) this.open(copy);
      this.flash(`Created ${r.saved.name}.`);
    } catch (err) {
      this.flash(`Couldn't duplicate: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  private async deletePersona(entry: LibEntry): Promise<void> {
    this.busy = `del:${entry.id}`;
    try {
      this.apply(await this.rpc<LibraryView>("voice.persona.library.delete", { id: entry.id }));
      this.editing = null;
      this.confirmDelete = "";
      this.flash(`Deleted ${entry.persona.name}.`);
    } catch (err) {
      this.flash(`Couldn't delete: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  private async reset(entry: LibEntry): Promise<void> {
    this.busy = `reset:${entry.id}`;
    try {
      const r = await this.rpc<LibraryView & { saved: LibPersona }>("voice.persona.library.reset", { id: entry.id });
      this.apply(r);
      const fresh = r.entries.find((x) => x.id === entry.id) ?? null;
      if (this.editing?.entry?.id === entry.id) this.editing = { entry: fresh, draft: structuredClone(r.saved), dirty: false };
      this.flash(`${r.saved.name} is back to its default.`);
    } catch (err) {
      this.flash(`Couldn't reset: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  private async setDefaults(params: Record<string, unknown>, done: string): Promise<void> {
    this.busy = "defaults";
    try {
      this.apply(await this.rpc<LibraryView>("voice.persona.library.defaults", params));
      this.flash(done);
    } catch (err) {
      this.flash(`Couldn't change the default: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  private stopAudio() {
    this.audio?.pause();
    this.audio = null;
    this.playing = "";
  }

  /** Speak `text` (or the persona's sample) in the persona's voice. */
  private async speak(key: string, persona: LibPersona, text?: string): Promise<void> {
    if (this.playing === key) return this.stopAudio();
    this.stopAudio();
    this.playing = key;
    try {
      const r = await this.rpc<{ audioBase64: string; mime: string; engine: string; voice?: string | null; fellBack: boolean; notes?: string[] }>(
        "voice.persona.preview",
        { persona, ...(text ? { text } : {}) },
      );
      const bytes = Uint8Array.from(atob(r.audioBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
      const a = new Audio(url);
      this.audio = a;
      a.onended = () => {
        URL.revokeObjectURL(url);
        if (this.audio === a) this.stopAudio();
      };
      if (r.fellBack) this.flash(`Spoke with the fallback voice (${r.engine}${r.voice ? ` ${r.voice}` : ""}).`, true);
      await a.play();
    } catch (err) {
      this.stopAudio();
      this.flash(`Couldn't play the sample: ${errText(err)}`, true);
    }
  }

  private async testReplyRun(): Promise<void> {
    const ed = this.editing;
    if (!ed || !this.testQ.trim()) return;
    this.busy = "test";
    this.testReply = "";
    try {
      const r = await this.rpc<{ reply: string }>("voice.persona.test", { agentId: this.agentId || "main", message: this.testQ, persona: ed.draft });
      this.testReply = r.reply || "(no reply)";
      if (r.reply) void this.speak("test", ed.draft, r.reply.slice(0, 260));
    } catch (err) {
      this.flash(`Test call failed: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  private async loadPrompt(): Promise<void> {
    this.busy = "prompt";
    try {
      // The persona being edited (saved version), as a live call of this
      // agent on that channel would get it; a new unsaved one shows who speaks now.
      const e = this.editing?.entry;
      const agentId = e?.kind === "agent" && e.ownerAgentId ? e.ownerAgentId : this.agentId || "main";
      const r = await this.rpc<{ personaBlock: string; persona: { name: string } | null; channel: string }>("voice.persona.promptPreview", {
        agentId,
        channel: this.promptChannel,
        ...(e ? { personaId: e.id } : {}),
      });
      this.prompt = { text: r.personaBlock || "(no persona on this call: plain voice rules only)", persona: r.persona?.name ?? "none", channel: r.channel };
    } catch (err) {
      this.flash(`Couldn't read the call prompt: ${errText(err)}`, true);
    } finally {
      this.busy = "";
    }
  }

  // ── render ─────────────────────────────────────────────────────────────────

  render() {
    const v = this.view;
    if (!v) {
      return html`<div class="glass empty">${this.loadError ? html`<div>Couldn't load personas: ${this.loadError}</div><button class="btn" style="margin-top:12px" @click=${() => void this.load()}>Retry</button>` : html`<span class="muted">Loading personas…</span>`}</div>`;
    }
    const counts = { all: v.entries.length, builtin: 0, custom: 0, agent: 0 } as Record<Filter, number>;
    for (const e of v.entries) counts[e.kind]++;
    const shown = v.entries.filter((e) => entryMatches(e, this.q, this.filter));
    const callAgent = v.agents.find((a) => a.agentId === this.agentId);
    return html`<div class="lib">
      <div class="hero">
        <div>
          <div class="k">Voice personas</div>
          <h2>Persona library</h2>
          <p class="muted">Every character your agents can speak as on a call. Edit any of them, make your own, and pick who answers each agent and channel. Changes apply from the next spoken reply.</p>
        </div>
        <button class="btn gold" data-testid="persona-new" @click=${() => this.open(null)}>${I.plus} New persona</button>
      </div>
      ${this.note ? html`<div class="note ${this.note.bad ? "bad" : ""}" role="status" data-testid="persona-note">${this.note.text}</div>` : nothing}
      <div class="toolbar">
        <label class="search">${I.search}<input type="search" aria-label="Search personas" placeholder="Search by name, style, catchphrase…" data-testid="persona-search"
          .value=${this.q} @input=${(e: Event) => (this.q = (e.target as HTMLInputElement).value)} /></label>
        <div class="seg" role="tablist" aria-label="Persona type">
          ${(["all", "builtin", "custom", "agent"] as Filter[]).map(
            (f) => html`<button role="tab" aria-selected=${f === this.filter ? "true" : "false"} class=${f === this.filter ? "on" : ""} data-filter=${f}
              @click=${() => (this.filter = f)}>${f === "all" ? "All" : KIND_LABEL[f]}<span class="n">${counts[f]}</span></button>`,
          )}
        </div>
      </div>
      ${shown.length
        ? html`<div class="grid" data-testid="persona-grid">${shown.map((e) => this.renderCard(e, callAgent))}</div>`
        : html`<div class="glass empty muted">No persona matches “${this.q}”.</div>`}
      ${this.renderDefaults(v)}
      </div>
      ${this.editing ? this.renderEditor(v) : nothing}
    `;
  }

  private renderCard(e: LibEntry, callAgent: LibAgent | undefined) {
    const p = e.persona;
    const live = callAgent?.activePersonaId === e.id;
    const agentName = (id: string) => this.view?.agents.find((a) => a.agentId === id)?.agentName ?? id;
    const chan = (id: string) => this.view?.channels.find((c) => c.id === id)?.label ?? id;
    const s = p.style;
    return html`<article class="glass card ${live ? "active" : ""}" tabindex="0" data-testid="persona-card" data-persona=${e.id} data-kind=${e.kind}
      aria-label=${`${p.name}, ${KIND_LABEL[e.kind]} persona`}
      @click=${() => this.open(e)} @keydown=${(ev: KeyboardEvent) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), this.open(e))}>
      <div class="row">
        <div class="orb">${avatarOf(p)}</div>
        <div style="min-width:0;flex:1">
          <div class="name">${p.name}</div>
          <div class="k" style="margin-top:4px">${KIND_LABEL[e.kind]}${e.kind === "agent" && e.ownerAgentName ? ` · ${e.ownerAgentName}` : ""}${e.modified ? " · edited" : ""}</div>
        </div>
      </div>
      <div class="blurb">${e.blurb ?? (p.card || p.prompt || "No description yet.")}</div>
      <div class="meters" aria-hidden="true">
        ${[["Warm", s.warmth ?? 50], ["Energy", s.energy ?? 50], ["Formal", 100 - s.casual], ["Humor", s.humor], ["Brief", 100 - s.chatty]].map(
          ([l, n]) => html`<div class="meter"><span>${l}</span><div class="bar"><i style="width:${n}%"></i></div></div>`,
        )}
      </div>
      <div class="badges">
        ${live ? html`<span class="badge live">Speaking for ${callAgent?.agentName}</span>` : nothing}
        ${e.activeFor.filter((id) => id !== callAgent?.agentId).slice(0, 2).map((id) => html`<span class="badge dim">${agentName(id)}</span>`)}
        ${e.channels.map((c) => html`<span class="badge">${chan(c)}</span>`)}
        ${e.isDefault ? html`<span class="badge">Library default</span>` : nothing}
        ${e.privateOnly ? html`<span class="badge private" title="Speaks only to you on a one-to-one call or in your own app chat">18+ / private</span>` : nothing}
        ${e.persona.delivery === "loud" ? html`<span class="badge loud">Energy: loud</span>` : nothing}
      </div>
      <div class="acts" @click=${(ev: Event) => ev.stopPropagation()}>
        <button class="btn" data-testid="persona-play" aria-label=${`Speak a sample line as ${p.name}`} @click=${() => void this.speak(`card:${e.id}`, p, e.sample)}>
          ${this.playing === `card:${e.id}` ? I.stop : I.play} ${this.playing === `card:${e.id}` ? "Stop" : "Preview"}</button>
        <button class="btn" aria-label=${`Edit ${p.name}`} @click=${() => this.open(e)}>${I.edit} Edit</button>
        <span style="flex:1"></span>
        ${callAgent && !live
          ? html`<button class="btn icon" title=${`Use for ${callAgent.agentName}`} aria-label=${`Use ${p.name} for ${callAgent.agentName}`} ?disabled=${this.busy === "defaults"}
              @click=${() => void this.setDefaults({ agentActive: { [callAgent.agentId]: e.id } }, `${callAgent.agentName} now speaks as ${p.name}.`)}>${I.check}</button>`
          : nothing}
        <button class="btn icon" title="Duplicate" aria-label=${`Duplicate ${p.name}`} @click=${() => void this.duplicate(e)}>${I.copy}</button>
      </div>
    </article>`;
  }

  private renderDefaults(v: LibraryView) {
    const options = (selected: string | null | undefined, none: string) => html`
      <option value="" ?selected=${!selected}>${none}</option>
      ${v.entries.map((e) => html`<option value=${e.id} ?selected=${selected === e.id}>${e.persona.name}${e.kind === "agent" ? ` (${e.ownerAgentName})` : ""}</option>`)}`;
    const libOnly = v.entries.filter((e) => e.kind !== "agent");
    return html`<section class="glass section" data-testid="persona-defaults">
      <div class="row" style="gap:12px"><div class="orb" style="width:36px;height:36px;border-radius:11px">${I.sliders}</div>
        <div><div class="k">Defaults</div><h3>Who speaks where</h3></div></div>
      <p class="muted" style="margin:6px 0 0;max-width:46rem">A channel default wins on that channel; otherwise each agent speaks its own active persona; agents with no choice use the library default. A mid-call switch always wins for that call.</p>
      <div class="defaults">
        ${v.channels.map(
          (c) => html`<div class="field"><label for=${`ch-${c.id}`}>${c.label}</label>
            <select id=${`ch-${c.id}`} data-testid=${`persona-channel-${c.id}`} ?disabled=${this.busy === "defaults"}
              @change=${(e: Event) => {
                const id = (e.target as HTMLSelectElement).value;
                void this.setDefaults({ channelDefaults: { [c.id]: id || null } }, id ? `${c.label}: ${v.entries.find((x) => x.id === id)?.persona.name}.` : `${c.label}: each agent's own persona.`);
              }}>${options(v.channelDefaults[c.id], "Each agent's own persona")}</select></div>`,
        )}
        <div class="field"><label for="lib-default">Library default</label>
          <select id="lib-default" ?disabled=${this.busy === "defaults"} @change=${(e: Event) => {
            const id = (e.target as HTMLSelectElement).value;
            void this.setDefaults({ defaultPersonaId: id || null }, id ? "Library default saved." : "Library default cleared.");
          }}>
            <option value="" ?selected=${!v.defaultPersonaId}>None (suggested per role)</option>
            ${libOnly.map((e) => html`<option value=${e.id} ?selected=${v.defaultPersonaId === e.id}>${e.persona.name}</option>`)}
          </select>
          <span class="hint">For agents that never picked one.</span></div>
      </div>
      <div class="k" style="margin-top:18px">Active persona per agent</div>
      <div class="defaults" data-testid="persona-agent-defaults">
        ${v.agents.map(
          (a) => html`<div class="field"><label for=${`ag-${a.agentId}`}>${a.agentName}${a.enabled ? "" : " (personas off)"}</label>
            <select id=${`ag-${a.agentId}`} ?disabled=${this.busy === "defaults" || !a.enabled} @change=${(e: Event) => {
              const id = (e.target as HTMLSelectElement).value;
              if (id) void this.setDefaults({ agentActive: { [a.agentId]: id } }, `${a.agentName} now speaks as ${v.entries.find((x) => x.id === id)?.persona.name ?? id}.`);
            }}>${options(a.activePersonaId, "No persona")}</select></div>`,
        )}
      </div>
    </section>`;
  }

  private renderEditor(v: LibraryView) {
    const ed = this.editing!;
    const d = ed.draft;
    const e = ed.entry;
    const custom = d.voiceMode === "custom";
    const tts = d.tts ?? d.suggestedTts ?? { engine: "kokoro", voice: "af_heart" };
    const voiceList =
      tts.engine === "chatterbox" ? (v.voices?.chatterbox.voices ?? []) : tts.engine === "kokoro" ? (v.voices?.kokoro ?? []).map((x) => x.id) : [];
    const setTts = (b: Partial<Binding>) => this.patch({ voiceMode: "custom", tts: { ...tts, ...b } });
    const kindLine = !e ? "New custom persona" : e.kind === "builtin" ? (e.modified ? "Built-in · edited" : "Built-in") : e.kind === "agent" ? `Agent persona · ${e.ownerAgentName}` : "Custom persona";
    return html`<div class="scrim" @click=${() => this.closeEditor()}></div>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label="Persona editor" data-testid="persona-editor"
        @keydown=${(ev: KeyboardEvent) => ev.key === "Escape" && this.closeEditor()}>
        <div class="dhead">
          <div class="orb lg">${avatarOf(d)}</div>
          <div class="t">
            <div class="k">${kindLine}${e?.privateOnly ? " · 18+ / private" : ""}</div>
            <input class="title" type="text" aria-label="Persona name" data-testid="persona-name" maxlength="60" .value=${d.name}
              @input=${(ev: Event) => this.patch({ name: (ev.target as HTMLInputElement).value })} />
          </div>
          <button class="btn icon" aria-label="Close editor" @click=${() => this.closeEditor()}>${I.close}</button>
        </div>
        <div class="dbody">
          ${this.note ? html`<div class="note ${this.note.bad ? "bad" : ""}" role="status">${this.note.text}</div>` : nothing}
          <section class="glass group">
            <div class="k">Identity</div>
            <div class="field"><span class="lbl">Avatar</span>
              <div class="icons" role="radiogroup" aria-label="Avatar icon">
                ${Object.entries(AVATARS).map(
                  ([k, icon]) => html`<button role="radio" aria-checked=${(d.icon ?? d.presetId ?? "custom") === k ? "true" : "false"} aria-label=${k}
                    class=${(d.icon ?? d.presetId ?? "custom") === k ? "on" : ""} @click=${() => this.patch({ icon: k })}>${icon}</button>`,
                )}
              </div></div>
            <div class="field"><label for="pe-card">Character card</label>
              <textarea id="pe-card" maxlength="900" placeholder="Who this character is, in two or three sentences." .value=${d.card}
                @input=${(ev: Event) => this.patch({ card: (ev.target as HTMLTextAreaElement).value })}></textarea></div>
            <div class="field"><label for="pe-prompt">Personality and system prompt</label>
              <textarea id="pe-prompt" class="tall" maxlength="4000" data-testid="persona-prompt"
                placeholder="Backstory, worldview, how they think, what they care about, how they react under pressure. This goes into the voice model's prompt."
                .value=${d.prompt ?? ""} @input=${(ev: Event) => this.patch({ prompt: (ev.target as HTMLTextAreaElement).value })}></textarea>
              <span class="hint">${(d.prompt ?? "").length} / 4000 · safety and approval rules always stay above it.</span></div>
          </section>

          <section class="glass group">
            <div class="k">Voice</div>
            <div class="radio" role="radiogroup" aria-label="Whose voice">
              <button role="radio" aria-checked=${!custom ? "true" : "false"} class=${!custom ? "on" : ""} @click=${() => this.patch({ voiceMode: "user" })}>My voice${v.userVoice ? ` · ${v.userVoice.label}` : ""}</button>
              <button role="radio" aria-checked=${custom ? "true" : "false"} class=${custom ? "on" : ""} @click=${() => this.patch({ voiceMode: "custom", tts })}>Custom voice for this persona</button>
            </div>
            ${custom
              ? html`<div class="two">
                  <div class="field"><label for="pe-engine">Provider</label>
                    <select id="pe-engine" data-testid="persona-engine" @change=${(ev: Event) => setTts({ engine: (ev.target as HTMLSelectElement).value, voice: undefined })}>
                      ${ENGINES.map((x) => html`<option value=${x} ?selected=${tts.engine === x}>${x[0].toUpperCase() + x.slice(1)}</option>`)}
                    </select></div>
                  <div class="field"><label for="pe-voice">Voice id</label>
                    <input id="pe-voice" type="text" list="pe-voices" maxlength="80" data-testid="persona-voice-id" placeholder=${tts.engine === "kokoro" ? "af_heart" : "voice id"}
                      .value=${tts.voice ?? ""} @change=${(ev: Event) => setTts({ voice: (ev.target as HTMLInputElement).value.trim() || undefined })} />
                    <datalist id="pe-voices">${voiceList.map((x) => html`<option value=${x}></option>`)}</datalist></div>
                </div>
                ${d.suggestedTts ? html`<span class="hint">Suggested for this character: ${d.suggestedTts.voice} (${d.suggestedTts.engine}).</span>` : nothing}`
              : html`<span class="hint">Speaks with your voice from Setup › Voice; the persona changes the wording, pace and speed.</span>`}
            <div class="slider"><span class="lbl">Speech speed</span>
              <input type="range" min="0.5" max="2" step="0.05" aria-label="Speech speed" data-testid="persona-speed" .value=${String(d.speechSpeed ?? 1)}
                @input=${(ev: Event) => this.patch({ speechSpeed: Number((ev.target as HTMLInputElement).value) })} />
              <output>${(d.speechSpeed ?? 1).toFixed(2)}x</output>
              <div class="ends"><span>Slower</span><span>Faster</span></div></div>
            <div class="row" style="flex-wrap:wrap">
              <button class="btn" data-testid="persona-sample" @click=${() => void this.speak("editor", d, e?.sample)}>${this.playing === "editor" ? I.stop : I.play} ${this.playing === "editor" ? "Stop" : "Speak a sample line"}</button>
              ${d.greeting ? html`<button class="btn" @click=${() => void this.speak("greet", d, d.greeting)}>${this.playing === "greet" ? I.stop : I.phone} Hear the greeting</button>` : nothing}
            </div>
          </section>

          <section class="glass group">
            <div class="k">Speaking style</div>
            <div class="field"><label for="pe-style">Speaking style and vernacular</label>
              <input id="pe-style" type="text" maxlength="300" placeholder="Bay Area slang, laid back, drops g's" .value=${d.speakingStyle ?? ""}
                @input=${(ev: Event) => this.patch({ speakingStyle: (ev.target as HTMLInputElement).value })} /></div>
            <div class="two">
              <div class="field"><label for="pe-lang">Language</label><input id="pe-lang" type="text" maxlength="40" placeholder="The caller's language" .value=${d.language ?? ""}
                @input=${(ev: Event) => this.patch({ language: (ev.target as HTMLInputElement).value })} /></div>
              <div class="field"><label for="pe-accent">Accent or dialect</label><input id="pe-accent" type="text" maxlength="40" placeholder="British, Southern US…" .value=${d.accent ?? ""}
                @input=${(ev: Event) => this.patch({ accent: (ev.target as HTMLInputElement).value })} /></div>
            </div>
            <div class="field"><span class="lbl">Tone presets <span class="hint">one click sets energy, pace and speed</span></span>
              <div class="radio tones" role="radiogroup" aria-label="Tone presets" data-testid="persona-tone-presets">
                ${TONE_PRESETS.map((t) => {
                  const on = activeTonePreset(d) === t.id;
                  return html`<button role="radio" aria-checked=${on ? "true" : "false"} class=${`${on ? "on" : ""} ${t.id === "loud" ? "loud" : ""}`} title=${t.hint}
                    data-tone-preset=${t.id} @click=${() => this.patch(applyTonePreset(d, t.id))}>${t.label}</button>`;
                })}
              </div>
              ${d.delivery === "loud" ? html`<span class="hint" data-testid="persona-loud-hint">Loud delivery: max energy wording, at least 1.2x speed and the most intense voice expression allowed. Playback never goes above your device volume.</span>` : nothing}</div>
            ${SLIDERS.map((sl) => {
              const n = sliderValue(d.style, sl.key);
              return html`<div class="slider"><span class="lbl">${sl.label}</span>
                <input type="range" min="0" max="100" step="5" aria-label=${sl.label} data-slider=${sl.key} .value=${String(n)}
                  @input=${(ev: Event) => this.patch({ style: withSlider(d.style, sl.key, Number((ev.target as HTMLInputElement).value)) })} />
                <output>${n}</output><div class="ends"><span>${sl.lo}</span><span>${sl.hi}</span></div></div>`;
            })}
            <div class="two">
              <div class="field"><span class="lbl">Pacing</span><div class="radio">
                ${(["slow", "steady", "quick"] as const).map((x) => html`<button class=${d.style.pacing === x ? "on" : ""} @click=${() => this.patch({ style: { ...d.style, pacing: x } })}>${x}</button>`)}</div></div>
              <div class="field"><label for="pe-tone">Tone family</label>
                <select id="pe-tone" @change=${(ev: Event) => this.patch({ tone: (ev.target as HTMLSelectElement).value })}>
                  ${TONES.map((t) => html`<option value=${t} ?selected=${d.tone === t}>${t}</option>`)}</select>
                <span class="hint">Shapes spoken progress updates.</span></div>
            </div>
          </section>

          <section class="glass group">
            <div class="k">Lines and rules</div>
            <div class="two">
              <div class="field"><label for="pe-greet">Greeting</label><input id="pe-greet" type="text" maxlength="200" .value=${d.greeting ?? ""}
                @input=${(ev: Event) => this.patch({ greeting: (ev.target as HTMLInputElement).value })} /></div>
              <div class="field"><label for="pe-bye">Sign-off</label><input id="pe-bye" type="text" maxlength="200" .value=${d.signOff ?? ""}
                @input=${(ev: Event) => this.patch({ signOff: (ev.target as HTMLInputElement).value })} /></div>
            </div>
            <div class="field"><label for="pe-catch">Catchphrases <span class="hint">one per line, used now and then</span></label>
              <textarea id="pe-catch" .value=${d.catchphrases.join("\n")} @input=${(ev: Event) => this.patch({ catchphrases: lines((ev.target as HTMLTextAreaElement).value).slice(0, 12) })}></textarea></div>
            <div class="two">
              <div class="field"><label for="pe-do">Do <span class="hint">one rule per line</span></label>
                <textarea id="pe-do" data-testid="persona-do" .value=${d.rules.join("\n")} @input=${(ev: Event) => this.patch({ rules: lines((ev.target as HTMLTextAreaElement).value).slice(0, 12) })}></textarea></div>
              <div class="field"><label for="pe-dont">Don't say <span class="hint">one per line</span></label>
                <textarea id="pe-dont" .value=${d.avoid.join("\n")} @input=${(ev: Event) => this.patch({ avoid: lines((ev.target as HTMLTextAreaElement).value).slice(0, 12) })}></textarea></div>
            </div>
            <div class="field"><label for="pe-vocab">Vocabulary <span class="hint">words and phrases this character may use, one per line (your own slang)</span></label>
              <textarea id="pe-vocab" data-testid="persona-vocabulary" .value=${(d.vocabulary ?? []).join("\n")} @input=${(ev: Event) => this.patch({ vocabulary: lines((ev.target as HTMLTextAreaElement).value).slice(0, 40) })}></textarea></div>
          </section>

          ${e?.privateOnly || looksPrivatePersona(d)
            ? html`<voice-persona-rewriter .client=${this.client} .agentId=${e?.kind === "agent" && e.ownerAgentId ? e.ownerAgentId : this.agentId} .persona=${d}
                @rewriter-change=${(ev: CustomEvent<{ rewriter: LibPersona["rewriter"] }>) => this.patch({ rewriter: ev.detail.rewriter })}></voice-persona-rewriter>`
            : nothing}

          <section class="glass group">
            <div class="k">Test call</div>
            <div class="field"><label for="pe-q">Ask this persona something (answers as a guest call, then speaks the reply)</label>
              <input id="pe-q" type="text" maxlength="500" .value=${this.testQ} @input=${(ev: Event) => (this.testQ = (ev.target as HTMLInputElement).value)} /></div>
            <div class="row"><button class="btn" data-testid="persona-test" ?disabled=${this.busy === "test"} @click=${() => void this.testReplyRun()}>${I.chat} ${this.busy === "test" ? "Thinking…" : "Run a test reply"}</button></div>
            ${this.testReply ? html`<div class="reply" data-testid="persona-test-reply">${this.testReply}</div>` : nothing}
          </section>

          <section class="glass group">
            <div class="k">What the voice model gets</div>
            <div class="row" style="flex-wrap:wrap">
              <select aria-label="Channel" style="max-width:260px" @change=${(ev: Event) => (this.promptChannel = (ev.target as HTMLSelectElement).value)}>
                ${v.channels.map((c) => html`<option value=${c.id} ?selected=${this.promptChannel === c.id}>${c.label}</option>`)}</select>
              <button class="btn" data-testid="persona-prompt-preview" ?disabled=${this.busy === "prompt"} @click=${() => void this.loadPrompt()}>${I.code} Show live call prompt</button>
            </div>
            <span class="hint">${e ? "The saved version of this persona" : "The persona"} as a live call to ${v.agents.find((a) => a.agentId === (e?.kind === "agent" && e.ownerAgentId ? e.ownerAgentId : this.agentId))?.agentName ?? this.agentId} gets it on that channel, from the same resolver and prompt builder the call uses.${ed.dirty ? " Save first to include your unsaved edits." : ""}</span>
            ${this.prompt ? html`<div class="k">${e ? "Call prompt as" : "Speaking now"}: ${this.prompt.persona}</div><pre class="prompt" data-testid="persona-prompt-text">${this.prompt.text}</pre>` : nothing}
          </section>

          ${this.confirmDelete === e?.id && e
            ? html`<div class="confirm"><span>Delete ${e.persona.name}? Agents and channels using it fall back to their defaults.</span>
                <button class="btn danger" data-testid="persona-delete-confirm" @click=${() => void this.deletePersona(e)}>${I.trash} Delete</button>
                <button class="btn" @click=${() => (this.confirmDelete = "")}>Keep</button></div>`
            : nothing}
        </div>
        <div class="dfoot">
          <button class="btn gold" data-testid="persona-save" ?disabled=${this.busy === "save" || !ed.dirty} @click=${() => void this.save()}>${I.check} ${this.busy === "save" ? "Saving…" : e ? "Save changes" : "Create persona"}</button>
          ${e ? html`<button class="btn" @click=${() => void this.duplicate(e)}>${I.copy} Duplicate</button>` : nothing}
          <span class="sp"></span>
          ${e?.kind === "builtin" && e.modified ? html`<button class="btn" data-testid="persona-reset" @click=${() => void this.reset(e)}>${I.reset} Reset to default</button>` : nothing}
          ${e && e.kind !== "builtin" ? html`<button class="btn danger" data-testid="persona-delete" @click=${() => (this.confirmDelete = e.id)}>${I.trash} Delete</button>` : nothing}
        </div>
      </aside>`;
  }

  private closeEditor() {
    this.editing = null;
    this.confirmDelete = "";
    this.stopAudio();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-persona-library": VoicePersonaLibrary;
  }
}
