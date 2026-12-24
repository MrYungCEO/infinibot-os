/**
 * <voice-robovoice-console> — the Voice page (the folder/tag name is
 * historical). Voice runs through this gateway: speech-to-text and
 * text-to-speech on local engines or on provider keys set in Setup › Voice,
 * the turn answered by an InfiniBot agent or a routed CLI session
 * (local-call-session.ts). Tabs:
 *
 *   Session   the Voice Terminal (blob, transcript, HUD mode) on the call, plus
 *             the routed CLI session's live terminal under it
 *   Settings  where speech runs (link to Setup › Voice) and the wake word
 *
 * The routing switch in the sub-tab bar (and in the call view) picks what
 * answers the owner's voice turns: the InfiniBot voice agent or a selected CLI
 * session (<voice-cli-route-control>, decided gateway-side by voice.cliRoute.*).
 * The wake word is an on-device keyword spotter that only starts calls.
 */

import "../../components/tts-wizard.js";
import "../../components/stt-settings.js";
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../../gateway.js";
import { awaitGatewayClient, getGatewayClient } from "../../gateway-client.js";
import "./session-view.js";
import "../voice-persona-library.js";
import type { CallPipelineInfo } from "./live-state.js";
import { voiceCall } from "./call-store.js";
import { resolveCallTarget } from "./call-target.js";
import "./call-picker.js";
import {
  agentOfKey,
  agentPick,
  buildCallContacts,
  readSavedPick,
  resolvePick,
  writeSavedPick,
  type CallContact,
  type ContactRowIn,
} from "./call-contacts.js";
import { fetchChatSessionsPage, webchatPathForKey } from "../../chat/chat-sessions.js";
import { inferBasePathFromPathname, pathForTab } from "../../navigation.js";
import { icons } from "../../icons.js";
import "../../components/voice-terminal-stream.js";
import { adoptSkin, voiceConsoleGlass, voicePersonaSkin, voiceStreamSkin } from "./voice-glass-styles.js";
import "./cli-route-control.js";
import { onVoiceCliRoutePayload } from "./cli-route-control.js";
import { cliName, loadCachedRoute } from "./cli-route-state.js";
import {
  getWakeWordStatus,
  listRegisteredWakePhrases,
  onStatusChange as onWakeStatusChange,
  resetWakeErrors,
  setWakeWordLanguage,
  setWakeWordOptIn,
} from "../../controllers/wake-word.js";
import { IDLE_CALL, VOICE_INTENT_EVENT, callInProgress, takeVoiceIntent, type CallState } from "./console-state.js";

type Section = "session" | "personas" | "settings";
const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: "session", label: "Session" },
  { id: "personas", label: "Personas" },
  { id: "settings", label: "Settings" },
];

/** What voice.runtime.status says runs each speech step (secret-free). */
type RuntimeSide = { kind?: "cloud" | "native" | "docker" | "unconfigured"; provider?: string | null; reachable?: boolean; detail?: string };
type RuntimeStatus = { stt?: RuntimeSide; tts?: RuntimeSide };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Speech runs on this machine (built-in engine or local containers). */
const isLocal = (s: RuntimeSide | undefined) => s?.kind === "native" || s?.kind === "docker";

@customElement("voice-robovoice-console")
export class VoiceRobovoiceConsole extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  /** Sub-tab (e.g. from a deep link); the voice session is the default. */
  @property({ reflect: true }) section: Section = "session";

  @state() private call: CallState = IDLE_CALL;
  @state() private callAgent: string | null = null;
  /**
   * The chat the next call runs on (a pinned contact or a recent chat, or the
   * Voice-routing CLI session = key ""). Remembered across reloads; its turns
   * and transcript land in that chat.
   */
  @state() private target: CallContact | null = null;
  /** The remembered chat can't be called (its agent is gone): shown, never swapped for another. */
  @state() private targetMissing: { label: string; reason: string } | null = null;
  @state() private contacts: CallContact[] = [];
  @state() private contactsLoading = true;
  @state() private contactsError = "";
  private contactRows: ContactRowIn[] = [];
  private recentRows: Array<{ key: string; updatedAt?: number | null }> = [];
  @state() private muted = false;
  @state() private note: { text: string; error?: boolean } | null = null;
  /** Voice turns go to a CLI session (the terminal panel then opens on it). */
  @state() private cliRouting = loadCachedRoute().mode === "cli";
  /** What the routed CLI session is (HUD terminal label), "gateway_agent" when routing to the agent. */
  @state() private cliRouteName = "gateway_agent";
  /** InfiniBot agents a voice session can talk to (agents.list); null = not loaded. */
  @state() private agents: Array<{ id: string; name: string }> | null = null;
  @state() private agentsError: string | null = null;
  /** Which providers run speech-to-text / text-to-speech (voice.runtime.status). */
  @state() private runtime: RuntimeStatus | null = null;
  @state() private runtimeLoaded = false;

  /** Chat session the next call is bound to; null = unbound (the CLI session route). */
  private get callSessionKey(): string | null {
    return this.target?.key ? this.target.key : null;
  }

  private unsubscribeCliRoute: (() => void) | null = null;
  private unsubscribeCall: (() => void) | null = null;
  private unsubscribeWake: (() => void) | null = null;
  private readonly onIntent = () => void this.consumeIntent();
  private frameTopObserver: ResizeObserver | null = null;

  /** The shell's <main> (crossing shadow roots): its offsetTop is where the content area starts, in CSS px. */
  private shellMain(): HTMLElement | null {
    let node: Node | null = this;
    while (node) {
      if (node instanceof HTMLElement && node.tagName === "MAIN") return node;
      node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
    }
    return null;
  }

  /**
   * Keep --rv-frame-top at the content area's top so the fixed frame never
   * covers the narrow-screen nav strip, and lay the frame exactly over the
   * app's glass window (<main>'s box + radius) so the page reads as that
   * window — the glass behind it is the window's own frosted pane.
   */
  private trackFrameTop() {
    const main = this.shellMain();
    if (!main || typeof ResizeObserver === "undefined") return;
    const apply = () => {
      const top = main.offsetTop;
      if (top > 0) this.style.setProperty("--rv-frame-top", `${top}px`);
      else this.style.removeProperty("--rv-frame-top");
      const r = main.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        // gBCR → this element's CSS px (body zoom cancels out).
        const k = main.offsetWidth / r.width || 1;
        const vh = (window.innerHeight || r.bottom) * k;
        this.style.setProperty("--rv-win-top", `${Math.round(r.top * k)}px`);
        this.style.setProperty("--rv-win-left", `${Math.round(r.left * k)}px`);
        this.style.setProperty("--rv-win-width", `${Math.round(r.width * k)}px`);
        this.style.setProperty("--rv-win-height", `${Math.round(Math.min(r.height * k, vh - r.top * k))}px`);
        this.style.setProperty("--rv-win-radius", getComputedStyle(main).borderTopLeftRadius || "0px");
        this.toggleAttribute("data-win", true);
      } else {
        this.toggleAttribute("data-win", false);
      }
    };
    this.frameTopObserver?.disconnect();
    this.frameTopObserver = new ResizeObserver(apply);
    const shell = main.parentElement;
    if (shell) this.frameTopObserver.observe(shell);
    for (const el of shell ? Array.from(shell.children) : [main]) this.frameTopObserver.observe(el);
    apply();
  }

  static styles = [css`
    /* The page is a full-bleed frame over the content area, as the original
       Voice Terminal was: sub-tab bar on top, the session (or a scrolling
       settings tab) underneath. */
    :host {
      position: fixed; z-index: 50; box-sizing: border-box;
      top: var(--shell-topbar-height, 60px); left: var(--shell-nav-width, 260px);
      right: var(--chat-dock-reserve, 0px); bottom: 0;
      padding: 14px; display: flex; flex-direction: column;
      transition: left 360ms cubic-bezier(0.22, 1, 0.36, 1);
      font-size: 13px; color: var(--text, #e4e4e7);
      --rv-line: var(--border, #27272a); --rv-card: var(--card, #0f0f0f); --rv-muted: var(--muted, #a1a1aa);
      --rv-accent: var(--accent, #d4af37); --rv-on-accent: var(--accent-foreground, #000);
      --rv-ok: var(--ok, #22c55e); --rv-warn: var(--warn, #f59e0b); --rv-bad: var(--danger, #ef4444);
    }
    :host-context(.shell--nav-collapsed) { left: var(--shell-nav-slim-width, 64px); }
    /* <=1100px the shell puts its nav strip under the topbar: start below it (top of <main>, measured). */
    @media (max-width: 1100px) {
      :host, :host-context(.shell--nav-collapsed) { left: 0; top: var(--rv-frame-top, var(--shell-topbar-height, 60px)); }
    }
    * { box-sizing: border-box; }
    .bar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 10px; min-width: 0; }
    /* Voice brain switch (API LLM | CLI session): right end of the sub-tab bar; own row on phones. */
    .route-bar { flex: none; margin-left: auto; min-width: 0; }
    @media (max-width: 640px) { .bar { flex-wrap: wrap; row-gap: 8px; } .route-bar { width: 100%; justify-content: flex-end; } }
    /* Holographic Voice Terminal (REDESIGN_BRIEF.md): the nav floats on the
       near-black canvas — text tabs with a lit capsule for the current one. */
    :host([section="session"]) {
      background:
        radial-gradient(70% 50% at 50% 0%, rgba(214, 166, 42, 0.05), transparent 70%),
        linear-gradient(180deg, #050608 0%, #020304 60%, #08090b 100%);
    }
    .subtabs {
      display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 999px; overflow-x: auto; scrollbar-width: none; min-width: 0;
      background: linear-gradient(180deg, rgba(255, 243, 207, 0.03), rgba(4, 5, 7, 0.5));
      border: 1px solid rgba(214, 166, 42, 0.12);
      box-shadow: inset 0 1px 0 rgba(255, 243, 207, 0.05);
    }
    .subtabs::-webkit-scrollbar { display: none; }
    /* Narrow screens: the strip scrolls — fade its right edge so that reads. */
    @media (max-width: 640px) {
      .subtabs { -webkit-mask-image: linear-gradient(90deg, #000 82%, transparent); mask-image: linear-gradient(90deg, #000 82%, transparent); }
    }
    .subtabs button {
      font: 600 12px/1 "Rajdhani", "Barlow Condensed", "Oswald", "Roboto Condensed", "Arial Narrow", ui-sans-serif, system-ui, sans-serif;
      letter-spacing: 0.16em; text-transform: uppercase; padding: 8px 15px; min-height: 0; border-radius: 999px;
      color: rgba(226, 222, 212, 0.5); background: transparent; border: 1px solid transparent; position: relative;
      transition: color 140ms ease, background 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
    }
    .subtabs button:hover:not(:disabled) { color: #ffe49a; background: rgba(245, 200, 75, 0.05); }
    .subtabs button.on {
      color: #fff3cf; border-color: rgba(245, 200, 75, 0.55);
      background: linear-gradient(180deg, rgba(255, 228, 154, 0.16), rgba(122, 88, 22, 0.14));
      box-shadow: inset 0 1px 0 rgba(255, 243, 207, 0.18), 0 0 18px -6px rgba(245, 200, 75, 0.8);
      text-shadow: 0 0 10px rgba(245, 200, 75, 0.6);
    }
    .subtabs button:focus-visible { outline: 1px solid #ffe49a; outline-offset: 2px; }
    @media (max-width: 640px) { :host { padding: 8px; } }
    .body { flex: 1 1 auto; min-height: 0; }
    .body.scroll { overflow-y: auto; padding: 8px clamp(0px, 2vw, 18px) 56px; }
    voice-session-view { display: block; height: 100%; }
    /* Session + the live terminal stream underneath (collapsed = one line). */
    .session-stack { display: flex; flex-direction: column; gap: 8px; height: 100%; min-height: 0; }
    .session-stack voice-session-view { flex: 1 1 auto; min-height: 0; height: auto; }
    .session-stack voice-terminal-stream { flex: none; }
    .bound-chip {
      flex: none; display: inline-flex; align-items: center; gap: 8px; padding: 5px 6px 5px 12px; border-radius: 999px; max-width: 46vw; min-width: 0;
      font: 500 11px/1 var(--mono, "JetBrains Mono", ui-monospace, monospace); color: rgba(226, 222, 212, 0.8);
      border: 1px solid rgba(214, 166, 42, 0.3); background: linear-gradient(180deg, rgba(255, 243, 207, 0.05), rgba(4, 5, 7, 0.75));
    }
    .bound-chip .muted { color: rgba(226, 222, 212, 0.42); text-transform: uppercase; letter-spacing: 0.18em; font-size: 9.5px; }
    .bound-chip b { color: #ffe49a; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .bound-chip button { min-width: 28px; min-height: 28px; border-radius: 999px; border: 0; background: transparent; color: inherit; cursor: pointer; font: inherit; font-size: 14px; }
    @media (max-width: 640px) { .bound-chip { max-width: 40vw; } .bound-chip .muted { display: none; } }
    /* Connect / plugin-off / error inside the session stage: same glass as the terminal. */
    .hero.compact {
      grid-template-columns: 1fr; gap: 0; max-width: 620px; width: 100%; padding: 22px 24px; border-radius: 16px;
      background: linear-gradient(to bottom, rgba(255,255,255,0.07), rgba(0,0,0,0.3)), color-mix(in srgb, var(--g-surface, #111) 88%, transparent);
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 30%, var(--g-border, #2a2a2a));
      box-shadow: 0 24px 60px -24px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255,255,255,0.06);
      -webkit-backdrop-filter: blur(16px) saturate(140%); backdrop-filter: blur(16px) saturate(140%);
    }
    .hero.compact h1 { font-size: 20px; }
    .hero.compact p.lead { font-size: 13px; margin-bottom: 14px; }
    .hero.compact .orb { display: none; }
    .hero.compact .steps { margin-bottom: 16px; font-size: 12.5px; }
    a:not(.btn) { color: var(--rv-accent); text-decoration: none; }
    a:not(.btn):hover { text-decoration: underline; }
    .wrap { max-width: 1120px; margin: 0 auto; display: grid; gap: 16px; }
    .wrap.wide { max-width: 1440px; }
    .muted { color: var(--rv-muted); }
    .ok { color: var(--rv-ok); } .warn { color: var(--rv-warn); } .bad { color: var(--rv-bad); }
    .mono { font-family: var(--mono, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; }
    .kicker { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--rv-muted); font-weight: 600; }
    .card { border: 1px solid var(--rv-line); border-radius: 14px; background: var(--rv-card); padding: 18px 20px; min-width: 0; }
    .card h2 { margin: 0 0 12px; font-size: 15px; font-weight: 650; color: var(--text-strong, inherit); }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .between { justify-content: space-between; }
    button, a.btn {
      font: inherit; font-size: 12.5px; font-weight: 650; cursor: pointer; border-radius: 10px; padding: 8px 16px; min-height: 36px;
      border: 1px solid var(--rv-accent); background: var(--rv-accent); color: var(--rv-on-accent); text-decoration: none;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap;
    }
    button.ghost, a.btn.ghost { background: transparent; color: var(--rv-accent); }
    button.quiet, a.btn.quiet { background: transparent; border-color: var(--rv-line); color: var(--text, inherit); }
    button.danger { background: transparent; border-color: color-mix(in srgb, var(--rv-bad) 60%, transparent); color: var(--rv-bad); }
    button.end { background: var(--rv-bad); border-color: var(--rv-bad); color: #fff; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.lg, a.btn.lg { min-height: 46px; padding: 10px 22px; font-size: 14px; border-radius: 12px; }
    input, select {
      font: inherit; color: inherit; background: color-mix(in srgb, var(--bg, #050505) 60%, transparent);
      border: 1px solid var(--rv-line); border-radius: 10px; padding: 8px 10px; min-height: 38px; width: 100%;
    }
    .field { display: grid; gap: 5px; margin-bottom: 12px; }
    .field label { font-size: 12px; color: var(--rv-muted); }
    .note { margin-top: 10px; font-size: 12.5px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--rv-line); vertical-align: middle; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--rv-muted); font-weight: 550; }

    .tabs { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; border-bottom: 1px solid var(--rv-line); }
    .tabs::-webkit-scrollbar { display: none; }
    @media (max-width: 640px) { .tabs { -webkit-mask-image: linear-gradient(90deg, #000 85%, transparent); mask-image: linear-gradient(90deg, #000 85%, transparent); padding-right: 24px; } }
    .tabs button { background: transparent; border: 0; border-bottom: 2px solid transparent; border-radius: 0; color: var(--rv-muted); min-height: 40px; padding: 8px 12px; }
    .tabs button.on { color: var(--text-strong, inherit); border-bottom-color: var(--rv-accent); }

    /* ── Call ───────────────────────────────────────────────────── */
    .callgrid { display: grid; gap: 16px; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }
    @media (max-width: 900px) { .callgrid { grid-template-columns: 1fr; } }
    .stage { display: grid; gap: 14px; }
    .phase { display: inline-flex; gap: 8px; align-items: center; font-weight: 650; font-size: 12px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--rv-line); }
    .phase.live { border-color: color-mix(in srgb, var(--rv-ok) 60%, transparent); color: var(--rv-ok); }
    .phase.live .dot { animation: blink 1.4s ease-in-out infinite; }
    @keyframes blink { 50% { opacity: 0.35; } }
    .timer { font-family: var(--mono, ui-monospace, monospace); font-size: 30px; font-weight: 700; color: var(--text-strong, inherit); }
    .transcript { display: grid; gap: 8px; max-height: 360px; overflow-y: auto; padding-right: 4px; }
    .line { max-width: 88%; padding: 8px 12px; border-radius: 12px; line-height: 1.45; border: 1px solid var(--rv-line); }
    .line.you { justify-self: end; background: color-mix(in srgb, var(--rv-accent) 12%, transparent); border-color: color-mix(in srgb, var(--rv-accent) 30%, transparent); }
    .line.interim { opacity: 0.65; }
    .line small { display: block; font-size: 10.5px; color: var(--rv-muted); margin-bottom: 2px; text-transform: uppercase; letter-spacing: 0.06em; }
    .stats { display: grid; gap: 10px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .stat { border: 1px solid var(--rv-line); border-radius: 12px; padding: 10px 12px; }
    .stat .v { font-size: 20px; font-weight: 700; color: var(--text-strong, inherit); }
    .skel { display: block; border-radius: 10px; background: linear-gradient(90deg, color-mix(in srgb, var(--rv-line) 55%, transparent) 0%, color-mix(in srgb, var(--rv-line) 100%, transparent) 50%, color-mix(in srgb, var(--rv-line) 55%, transparent) 100%); background-size: 200% 100%; animation: skel 1.4s ease-in-out infinite; max-width: 100%; }
    @keyframes skel { 0% { background-position: 100% 0; } 100% { background-position: -100% 0; } }
    @media (prefers-reduced-motion: reduce) { .skel { animation: none; } }
    .skel-page { display: grid; gap: 16px; }
    .skel-list { display: grid; gap: 10px; }
    .failed { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; padding: 12px 14px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--rv-bad) 45%, transparent); background: color-mix(in srgb, var(--rv-bad) 7%, transparent); }
    .empty { padding: 26px 12px; text-align: center; color: var(--rv-muted); border: 1px dashed var(--rv-line); border-radius: 12px; }

    .agents-head { display: grid; grid-template-columns: minmax(120px, 1.1fr) auto minmax(150px, 1fr) minmax(150px, 1.2fr) minmax(110px, 0.8fr); gap: 10px; padding-bottom: 6px; border-bottom: 1px solid var(--rv-line); }
    .agents-head span { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--rv-muted); }
    @media (max-width: 760px) { .agents-head { display: none; } }
    .kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 7px 16px; align-items: baseline; }
    .chip { font-size: 11px; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--rv-line); white-space: nowrap; }
    .chip.good { border-color: color-mix(in srgb, var(--rv-ok) 55%, transparent); color: var(--rv-ok); }
    .chip.flag { border-color: color-mix(in srgb, var(--rv-warn) 55%, transparent); color: var(--rv-warn); }
    .two { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); }
    @media (max-width: 640px) { .hide-sm { display: none; } th, td { padding: 8px 4px; } }
  `,
    // Clear glass over the app window (voice-glass-styles.ts).
    voiceConsoleGlass,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    this.trackFrameTop();
    this.unsubscribeCliRoute = onVoiceCliRoutePayload((p) => {
      const was = this.cliRouting;
      this.cliRouting = p.route.mode === "cli";
      this.cliRouteName = p.route.mode === "cli" && p.route.target ? cliName(p.route.target.cliType) : "gateway_agent";
      if (was !== this.cliRouting) this.rebuildContacts();
    });
    void this.loadAgents();
    void this.loadContacts();
    void this.loadRuntime();
    this.unsubscribeWake = onWakeStatusChange(() => this.requestUpdate());
    window.addEventListener(VOICE_INTENT_EVENT, this.onIntent);
    // Have the voice detector in memory before Connect is tapped (the tap must unlock audio synchronously).
    voiceCall.preload();
    this.unsubscribeCall = voiceCall.subscribe((s) => {
      this.call = s;
      if (s.agentId) this.callAgent = s.agentId;
      // A call started elsewhere (a chat's Call button): show the chat it runs in.
      if (callInProgress(s) && s.sessionKey && s.sessionKey !== this.target?.key) {
        this.target = this.contacts.find((c) => c.key === s.sessionKey) ?? resolvePickOk({ key: s.sessionKey }, this.contacts, this.agents);
        this.targetMissing = null;
      }
    });
    void this.consumeIntent();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.frameTopObserver?.disconnect();
    this.frameTopObserver = null;
    window.removeEventListener(VOICE_INTENT_EVENT, this.onIntent);
    this.unsubscribeCliRoute?.();
    this.unsubscribeCliRoute = null;
    this.unsubscribeCall?.();
    this.unsubscribeCall = null;
    this.unsubscribeWake?.();
    this.unsubscribeWake = null;
  }

  private async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    // The live global client first: a client handed down at render time can be
    // a stopped one after a reconnect (its requests never leave the browser).
    const client = getGatewayClient() ?? this.client ?? (await awaitGatewayClient(15_000));
    if (!client) throw new Error("gateway not connected");
    return client.request<T>(method, params);
  }

  /** A voice session talks to any InfiniBot agent. */
  private async loadAgents(attempt = 0): Promise<void> {
    try {
      const res = await this.rpc<{ agents?: Array<{ id: string; name?: string; identity?: { name?: string } }>; defaultId?: string }>("agents.list");
      const list = (res.agents ?? []).map((a) => ({ id: a.id, name: a.identity?.name || a.name || a.id }));
      const def = res.defaultId;
      this.agents = def ? [...list.filter((a) => a.id === def), ...list.filter((a) => a.id !== def)] : list;
      this.agentsError = null;
      this.rebuildContacts();
      void this.consumeIntent();
    } catch (err) {
      this.agentsError = errText(err);
      if (attempt < 5 && this.isConnected) setTimeout(() => void this.loadAgents(attempt + 1), 2000);
    }
  }

  /** Which providers run the speech steps (read-only; chosen in Setup › Voice). */
  private async loadRuntime(attempt = 0): Promise<void> {
    try {
      this.runtime = await this.rpc<RuntimeStatus>("voice.runtime.status");
      this.runtimeLoaded = true;
    } catch {
      if (attempt < 3 && this.isConnected) setTimeout(() => void this.loadRuntime(attempt + 1), 2000 * (attempt + 1));
      else this.runtimeLoaded = true;
    }
  }

  /** What a session runs: the configured STT → the agent or the routed CLI → the configured TTS. */
  private pipeline(): CallPipelineInfo | null {
    if (!this.runtime) return null;
    const agent = (this.agents ?? []).find((a) => a.id === (this.call.agentId ?? this.callAgent))?.name ?? "agent";
    const side = (s: RuntimeSide | undefined) => {
      const p = (s?.provider ?? "").toLowerCase();
      return { provider: p || "unset", model: isLocal(s) ? "local" : p ? "cloud key" : "" };
    };
    return {
      stt: side(this.runtime.stt),
      llm: { provider: "infinibot", model: this.cliRouting ? `CLI · ${this.cliRouteName}` : agent },
      tts: side(this.runtime.tts),
    };
  }

  /** Wake word / voice button asked for a call. */
  private async consumeIntent(): Promise<void> {
    if (voiceCall.inProgress()) return;
    const intent = takeVoiceIntent();
    if (!intent) return;
    this.section = "session";
    const t = resolveCallTarget({ agentId: intent.agentId, sessionKey: intent.sessionKey }, this.callAgent ?? "main");
    // A chat's session, else the named agent's contact chat; never a different agent.
    const key = t.sessionKey ?? (intent.agentId || intent.sessionKey ? `agent:${t.agentId}:contact` : this.target?.key);
    if (key !== undefined && key !== this.target?.key) {
      const res = resolvePick({ key }, this.contacts, this.agents);
      if (res.kind !== "ok") {
        this.note = { text: res.kind === "missing" ? res.reason : "Pick who to call.", error: true };
        return;
      }
      this.selectTarget(res.contact, false);
    }
    await this.startCall();
  }

  private async startCall(): Promise<void> {
    const t = this.target;
    const agent = t?.kind === "cli" ? (this.callAgent ?? this.agents?.[0]?.id ?? null) : (t?.agentId ?? null);
    const why = callInProgress(this.call)
      ? "A call is already in progress."
      : this.targetMissing
        ? `${this.targetMissing.label} can't be called: ${this.targetMissing.reason}. Pick another chat.`
        : agent
          ? null
          : "Pick who to call.";
    if (why || !agent) {
      this.note = { text: why ?? "Pick who to call.", error: true };
      return;
    }
    this.muted = false;
    this.note = null;
    // Still inside the Connect tap here: the only moment the browser lets us unlock agent audio.
    voiceCall.primeAudio();
    await voiceCall.begin(agent, {
      sessionKey: resolveCallTarget({ agentId: agent, sessionKey: this.callSessionKey }).sessionKey,
      // Only the "CLI session" contact reaches the CLI route; any agent contact lands in that agent's chat.
      useCliRoute: t?.kind === "cli",
    });
  }

  // ── who to call (call-contacts.ts) ────────────────────────────────────────

  /** Pinned contacts (agentContacts.list) + recent chats (sessions.list); retried while the gateway comes up. */
  private async loadContacts(attempt = 0): Promise<void> {
    this.contactsLoading = true;
    try {
      const client = getGatewayClient() ?? this.client ?? (await awaitGatewayClient(15_000));
      if (!client) throw new Error("gateway not connected");
      const [contacts, recent] = await Promise.all([
        client
          .request<{ contacts?: ContactRowIn[] }>("agentContacts.list", {})
          .then((r) => (Array.isArray(r?.contacts) ? r.contacts : []))
          .catch(() => [] as ContactRowIn[]),
        fetchChatSessionsPage(client, { limit: 20, includeLastMessage: false })
          .then((p) => p.sessions)
          .catch(() => []),
      ]);
      this.contactRows = contacts;
      this.recentRows = recent;
      this.contactsError = "";
      this.contactsLoading = false;
      this.rebuildContacts();
    } catch (err) {
      this.contactsError = `Couldn't load contacts: ${errText(err)}`;
      if (attempt < 5 && this.isConnected) setTimeout(() => void this.loadContacts(attempt + 1), 2000 * (attempt + 1));
      else this.contactsLoading = false;
    }
  }

  /** Rebuild the list and re-resolve the remembered pick (after contacts, agents or the CLI route change). */
  private rebuildContacts(): void {
    const list = buildCallContacts({ contacts: this.contactRows, recent: this.recentRows as never, agents: this.agents ?? [] });
    if (this.cliRouting) {
      list.unshift({ key: "", agentId: this.callAgent ?? "main", label: `CLI session · ${this.cliRouteName}`, sub: "Voice routing — not saved to a chat", kind: "cli", pinned: false, lastAt: null, available: true });
    }
    this.contacts = list;
    if (callInProgress(this.call)) return;
    if (this.contactsLoading && !readSavedPick()) return;
    const saved = this.target ? { key: this.target.key, label: this.target.label } : readSavedPick();
    const res = resolvePick(saved, list, this.agents);
    if (res.kind === "ok") {
      this.target = res.contact;
      this.targetMissing = null;
      if (res.contact.kind !== "cli") this.callAgent = res.contact.agentId;
    } else if (res.kind === "missing") {
      this.target = null;
      this.targetMissing = { label: res.saved.label || res.saved.key || "CLI session", reason: res.reason };
    } else {
      this.target = null;
      this.targetMissing = null;
    }
  }

  private selectTarget(c: CallContact, remember = true): void {
    this.target = c;
    this.targetMissing = null;
    this.note = null;
    if (c.kind !== "cli") this.callAgent = c.agentId;
    if (remember) writeSavedPick(c);
  }

  private async togglePin(agentId: string, pinned: boolean): Promise<void> {
    try {
      await this.rpc(pinned ? "agentContacts.pin" : "agentContacts.unpin", { agentIds: [agentId] });
      await this.loadContacts();
    } catch (err) {
      this.contactsError = `Couldn't ${pinned ? "pin" : "unpin"}: ${errText(err)}`;
    }
  }

  private openChat(key: string): void {
    if (!key) return;
    const base = inferBasePathFromPathname(window.location.pathname);
    // The chat page (/webchat/<key>) — the same thread its own Call button binds to.
    window.history.pushState({}, "", webchatPathForKey(key, base));
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  private async toggleMute(): Promise<void> {
    this.muted = !this.muted;
    await voiceCall.setMuted(this.muted);
  }

  protected updated(): void {
    // The live terminal bar under the session wears the same thin glass.
    adoptSkin(this.renderRoot.querySelector("voice-terminal-stream"), voiceStreamSkin.styleSheet);
    adoptSkin(this.renderRoot.querySelector("voice-persona-library"), voicePersonaSkin.styleSheet);
  }

  // ── render ────────────────────────────────────────────────────────────────

  render() {
    const section: Section = SECTIONS.some((x) => x.id === this.section) ? this.section : "session";
    return html`<div class="bar">
        <nav class="subtabs" role="tablist" aria-label="Voice sections" data-testid="voice-subtabs">
          ${SECTIONS.map(
            (x) => html`<button role="tab" data-section=${x.id} aria-selected=${x.id === section ? "true" : "false"} class=${x.id === section ? "on" : ""}
              @click=${() => (this.section = x.id)}>${x.label}</button>`,
          )}
        </nav>
        ${this.renderBoundSession()}
        <voice-cli-route-control class="route-bar" .client=${this.client} variant="bar"></voice-cli-route-control>
      </div>
      <div class="body ${section === "session" ? "" : "scroll"}" data-testid="voice-console" data-section=${section}
        data-route=${this.cliRouting ? "cli" : "api"}>
        ${section === "session"
          ? this.renderSession()
          : section === "personas"
            ? html`<div class="wrap wide" data-testid="voice-personas"><voice-persona-library .client=${getGatewayClient() ?? this.client}
                .agentId=${this.call.agentId ?? this.callAgent ?? "main"}></voice-persona-library></div>`
            : html`<div class="wrap">${this.renderSettings()}</div>`}
      </div>`;
  }

  /** Who the next call goes to — its chat gets the call's whole transcript. */
  private renderBoundSession() {
    return html`<voice-call-picker
      .contacts=${this.contacts}
      .selected=${this.target}
      .missing=${this.targetMissing}
      ?loading=${this.contactsLoading}
      .error=${this.contactsError}
      ?busy=${callInProgress(this.call)}
      @refresh=${() => void this.loadContacts()}
      @pick=${(e: CustomEvent<{ contact: CallContact }>) => this.selectTarget(e.detail.contact)}
      @call=${(e: CustomEvent<{ contact: CallContact }>) => {
        this.selectTarget(e.detail.contact);
        void this.startCall();
      }}
      @pin=${(e: CustomEvent<{ agentId: string; pinned: boolean }>) => void this.togglePin(e.detail.agentId, e.detail.pinned)}
      @open-chat=${(e: CustomEvent<{ key: string }>) => this.openChat(e.detail.key)}
    ></voice-call-picker>`;
  }

  private renderSession() {
    const agents = this.agents ?? [];
    const blocked = this.agents === null ? (this.agentsError ?? "Loading agents…") : agents.length === 0 ? "No agents configured." : null;
    return html`<div class="session-stack">
      <voice-session-view
        .voiceRoute=${this.cliRouting ? this.cliRouteName : "gateway_agent"}
        .client=${this.client}
        .call=${this.call}
        .agents=${agents}
        .agentId=${this.callAgent}
        .muted=${this.muted}
        .blockedReason=${callInProgress(this.call) ? null : blocked}
        .pipeline=${this.pipeline()}
        .pipelineLoaded=${this.runtimeLoaded}
        .levels=${() => voiceCall.levels()}
        @session-output=${(e: CustomEvent<{ deviceId: string; volume: number }>) => void voiceCall.setOutput(e.detail.deviceId, e.detail.volume)}
        @session-mic-device=${(e: CustomEvent<{ deviceId: string }>) => void voiceCall.setMicDevice(e.detail.deviceId).catch(() => undefined)}
        @session-connect=${() => void this.startCall()}
        @session-disconnect=${() => void voiceCall.end()}
        @session-mute=${() => void this.toggleMute()}
        @session-enable-audio=${() => void voiceCall.enableAudio()}
        @session-agent=${(e: CustomEvent<{ id?: string }>) => {
          if (!e.detail?.id) return;
          const agent = (this.agents ?? []).find((a) => a.id === e.detail.id);
          if (!agent) return;
          // Picking an agent = calling its contact chat (unless the current pick already is one of its chats).
          if (agentOfKey(this.target?.key) !== agent.id || this.target?.kind === "cli") this.selectTarget(agentPick(agent));
        }}
        @session-settings=${() => (this.section = "settings")}
        @voice-open-personas=${() => (this.section = "personas")}
      >
        <voice-cli-route-control slot="route" .client=${this.client} variant="pill"></voice-cli-route-control>
      </voice-session-view>
      <!-- Direct CLI mode: the routed CLI session's live terminal (voice.cliRoute → setVoiceCliSelection). -->
      <voice-terminal-stream .client=${this.client} surface=${this.cliRouting ? "voice-cli" : "voice"} ?default-open=${this.cliRouting}
        data-testid="voice-cli-terminal-stream"></voice-terminal-stream>
    </div>`;
  }

  private renderNote() {
    return this.note ? html`<div class="note ${this.note.error ? "bad" : "ok"}" role="status" data-testid="voice-note">${this.note.text}</div>` : nothing;
  }

  private renderSettings() {
    const client = getGatewayClient() ?? this.client;
    return html`${this.renderNote()}
      <section class="card" data-testid="voice-tts-wizard"><ib-tts-wizard compact .client=${client}></ib-tts-wizard></section>
      <section class="card" data-testid="voice-stt-settings"><ib-stt-settings .client=${client}></ib-stt-settings></section>
      ${this.renderSpeech()}${this.renderWakeWord()}`;
  }

  /** Where speech runs: read-only here, chosen (local engines or provider keys) in Setup › Voice. */
  private renderSpeech() {
    const row = (label: string, s: RuntimeSide | undefined) => {
      const p = s?.provider ?? "";
      const where = !p || s?.kind === "unconfigured" ? "not set up" : isLocal(s) ? "on this machine" : "with your API key";
      return html`<span class="muted">${label}</span>
        <span>${p || "—"} <span class="muted">· ${where}</span>
          ${s && s.reachable === false ? html`<span class="chip flag" title=${s.detail ?? ""}>not answering</span>` : s?.reachable ? html`<span class="chip good">ready</span>` : nothing}</span>`;
    };
    return html`<section class="card" data-testid="voice-speech">
      <div class="kicker">Speech</div>
      <div class="muted" style="margin:4px 0 10px;max-width:46rem;">Speech-to-text and text-to-speech for the Voice page, chat read-aloud and wake words. Run them on this machine, or with your own OpenAI, Groq, Deepgram, ElevenLabs or Cartesia key.</div>
      ${this.runtime
        ? html`<div class="kv">${row("Listens with", this.runtime.stt)}${row("Speaks with", this.runtime.tts)}</div>`
        : html`<div class="muted">${this.runtimeLoaded ? "Couldn't read the voice status." : "Loading…"}</div>`}
      <div class="row" style="margin-top:12px;">
        <button class="ghost" data-testid="voice-open-setup" @click=${(e: Event) => this.navigate(e, "/setup#voice")}>Open Setup › Voice</button>
        <button class="quiet" @click=${() => void this.loadRuntime()}>Refresh</button>
      </div>
    </section>`;
  }

  /**
   * Wake word: an on-device keyword spotter in this browser (Web Speech with
   * processLocally) — it only listens for the phrases and starts a voice call;
   * no audio leaves the machine for it.
   */
  private renderWakeWord() {
    const st = getWakeWordStatus();
    const phrases = listRegisteredWakePhrases();
    const state = !st.optedIn ? "Off" : st.blocked ? "Unavailable" : st.listening ? "Listening" : "Starting…";
    return html`<section class="card" data-testid="voice-wake-word">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <div>
          <div class="kicker">Wake word</div>
          <div class="muted" style="margin-top:4px;max-width:46rem;">Say “hey infinibot” (or “hey &lt;agent&gt;”) to start a voice call. Detection runs on this device's own speech recognizer — no audio is sent anywhere.</div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;">
          <input type="checkbox" data-testid="voice-wake-toggle" .checked=${st.optedIn}
            @change=${(e: Event) => { setWakeWordOptIn((e.target as HTMLInputElement).checked); this.requestUpdate(); }} />
          <span>${st.optedIn ? "On" : "Off"}</span>
        </label>
      </div>
      <div class="kv" style="margin-top:12px;">
        <span class="muted">Status</span>
        <span data-testid="voice-wake-status">${state}${st.blocked ? html` — <span class="muted">${st.blocked}</span>` : nothing}
          ${st.blocked ? html` <button class="quiet" style="min-height:28px;padding:2px 10px;" @click=${() => { resetWakeErrors(); this.requestUpdate(); }}>Retry</button>` : nothing}</span>
        <span class="muted">Language</span>
        <span><input type="text" aria-label="Wake word language" style="max-width:120px;" .value=${st.language}
          @change=${(e: Event) => { setWakeWordLanguage((e.target as HTMLInputElement).value); this.requestUpdate(); }} /></span>
        <span class="muted">Phrases</span>
        <span>${phrases.length ? phrases.slice(0, 8).join(" · ") + (phrases.length > 8 ? ` · +${phrases.length - 8}` : "") : "—"}</span>
      </div>
    </section>`;
  }

  private navigate(e: Event, path: string): void {
    e.preventDefault();
    this.dispatchEvent(new CustomEvent("voice-navigate", { detail: { path }, bubbles: true, composed: true }));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-robovoice-console": VoiceRobovoiceConsole;
  }
}

/** resolvePick for a key the console must show (a live call's chat): falls back to a bare entry. */
function resolvePickOk(saved: { key: string }, list: CallContact[], agents: Array<{ id: string; name: string }> | null): CallContact {
  const res = resolvePick(saved, list, agents);
  if (res.kind === "ok") return res.contact;
  return { key: saved.key, agentId: agentOfKey(saved.key) ?? "main", label: saved.key, kind: "recent", pinned: false, lastAt: null, available: true };
}
