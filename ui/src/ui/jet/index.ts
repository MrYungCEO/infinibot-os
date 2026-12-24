/**
 * Jet — the flying InfiniBot guide. Light entry point (eagerly imported):
 * persisted prefs, the public API (summon / dismiss / ask / lesson) and a
 * lazy mount of the heavy <ib-jet-layer> (character, flight, trail, bubble).
 *
 * Reuses: guide runner + overlay (ui/src/ui/guide) for navigate → reveal →
 * spotlight; the UI target registry (ui.targets.*) for places; infinibot_help
 * for answers; ui_find/ui_do for "Do it for me"; tts.convert (controllers/tts)
 * for speech; the voice-call path (startVoiceCall) for voice mode.
 */

import type { GatewayBrowserClient } from "../gateway";
import type { LessonContext } from "./jet-lesson";

import { setVoiceChoice } from "./jet-voice";

export type JetPrefs = { open: boolean; tts: boolean; voice: boolean };
export const JET_PREFS_KEY = "infinibot.jet.v1";
export const JET_CHANGED = "infinibot:jet-changed";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export function loadJetPrefs(storage: Storage | null | undefined = globalThis.localStorage): JetPrefs {
  try {
    const raw = storage?.getItem(JET_PREFS_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<JetPrefs>) : {};
    return { open: v.open === true, tts: v.tts === true, voice: v.voice === true };
  } catch {
    return { open: false, tts: false, voice: false };
  }
}

export function saveJetPrefs(patch: Partial<JetPrefs>, storage: Storage | null | undefined = globalThis.localStorage): JetPrefs {
  const next = { ...loadJetPrefs(storage), ...patch };
  try {
    storage?.setItem(JET_PREFS_KEY, JSON.stringify(next));
  } catch {
    /* private mode */
  }
  try {
    window.dispatchEvent(new CustomEvent(JET_CHANGED, { detail: next }));
  } catch {
    /* no window (tests) */
  }
  return next;
}

export type JetHost = {
  client?: GatewayBrowserClient | null;
  assistantAgentId?: string | null;
  requestUpdate?: () => void;
};

/** What the layer implements (kept tiny so callers never import the layer). */
export interface JetLayerApi {
  setHost(host: JetHost): void;
  summon(opts?: { openPanel?: boolean; greet?: boolean }): void;
  dismiss(): void;
  ask(question: string): Promise<void>;
  lesson(ctx: LessonContext): Promise<void>;
  setEmbedded(on: boolean): void;
  syncLessonStep(lessonId: string, index: number, doneIds: string[]): void;
  onChatEvent(payload: unknown): void;
  onAgentEvent(payload: unknown): void;
  snapshot(): Record<string, unknown>;
}

let host: JetHost | null = null;
let layer: JetLayerApi | null = null;
let mounting: Promise<JetLayerApi> | null = null;
let embeddedWanted = false;

function mount(): Promise<JetLayerApi> {
  if (layer) return Promise.resolve(layer);
  if (mounting) return mounting;
  mounting = import("./jet-layer")
    .then(() => {
      let el = document.querySelector("ib-jet-layer");
      if (!el) {
        el = document.createElement("ib-jet-layer");
        // Outside the zoomed <body>, like ib-guide-layer: fixed coords == getBoundingClientRect().
        document.documentElement.appendChild(el);
      }
      layer = el as unknown as JetLayerApi;
      if (host) layer.setHost(host);
      if (embeddedWanted) layer.setEmbedded(true);
      return layer;
    })
    .catch((err) => {
      mounting = null;
      throw err;
    });
  return mounting;
}

export function installJet(h: JetHost): void {
  if (typeof window === "undefined") return;
  host = h;
  layer?.setHost(h);
  const w = window as unknown as Record<string, unknown>;
  if (!w.__ibJet) {
    // QA / console hook (headless verification).
    w.__ibJet = {
      summon: (o?: { openPanel?: boolean }) => summonJet(o),
      dismiss: () => dismissJet(),
      ask: (q: string) => jetAsk(q),
      lesson: (c: LessonContext) => jetLesson(c),
      layer: () => layer,
      state: () => layer?.snapshot() ?? { status: "unmounted", prefs: loadJetPrefs() },
    };
    // Keep the control-bar button's pressed state in sync (bubble X, etc.).
    window.addEventListener(JET_CHANGED, () => {
      host?.requestUpdate?.();
      syncTopbarButtons();
    });
    window.addEventListener("infinibot:jet", (e) => {
      const d = ((e as CustomEvent).detail ?? {}) as { action?: string; question?: string; lesson?: LessonContext };
      if (d.action === "toggle") toggleJet();
      else if (d.action === "dismiss") dismissJet();
      else if (d.action === "ask" && d.question) void jetAsk(d.question);
      else if (d.action === "lesson" && d.lesson) void jetLesson(d.lesson);
      else summonJet({ openPanel: true });
    });
  }
  if (loadJetPrefs().open) void mount().then((l) => l.summon({ openPanel: false, greet: false }));
}

/** The top-bar button can live inside a separately-rendered bar component, so
 *  besides re-rendering the app, reflect the open state on it directly. */
function syncTopbarButtons(): void {
  const open = loadJetPrefs().open;
  const walk = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      if (el.classList.contains("topbar-glass-btn") && el.dataset.cbItem === "jet") {
        el.classList.toggle("active", open);
        el.setAttribute("aria-pressed", open ? "true" : "false");
      }
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  requestAnimationFrame(() => walk(document));
}

export function isJetOpen(): boolean {
  return loadJetPrefs().open;
}

export function summonJet(opts: { openPanel?: boolean } = {}): void {
  saveJetPrefs({ open: true });
  void mount().then((l) => l.summon({ openPanel: opts.openPanel ?? true, greet: true }));
}

export function dismissJet(): void {
  saveJetPrefs({ open: false });
  layer?.dismiss();
}

export function toggleJet(): void {
  if (isJetOpen()) dismissJet();
  else summonJet({ openPanel: true });
}

export async function jetAsk(question: string): Promise<void> {
  saveJetPrefs({ open: true });
  const l = await mount();
  await l.ask(question);
}

/** Learn "Do it with InfiniBot": summon Jet with the full lesson context. */
export async function jetLesson(ctx: LessonContext): Promise<void> {
  saveJetPrefs({ open: true });
  const l = await mount();
  await l.lesson(ctx);
}

/** Learn Build Companion hosts Jet's chat while it is open (Jet's own bubble stays closed). */
export function setJetEmbedded(on: boolean): void {
  embeddedWanted = on;
  layer?.setEmbedded(on);
}

/** The Build Companion tells Jet which step the learner is on (no chatter, no flight). */
export function syncJetLessonStep(lessonId: string, index: number, doneIds: string[]): void {
  layer?.syncLessonStep(lessonId, index, doneIds);
}

/** Gateway chat events (wired from app-gateway) — only forwarded once Jet exists. */
export function notifyJetChat(payload: unknown): void {
  layer?.onChatEvent(payload);
}

/** Gateway agent events (tool calls) — only forwarded once Jet exists. */
export function notifyJetAgent(payload: unknown): void {
  layer?.onAgentEvent(payload);
}

/** The voice toggle in the Build Companion: the user's own choice, respected for this session. */
export function setJetVoice(on: boolean): void {
  setVoiceChoice(on);
  saveJetPrefs({ tts: on });
  if (!on) void import("../controllers/tts").then((m) => m.stopTTS("jet"));
}
