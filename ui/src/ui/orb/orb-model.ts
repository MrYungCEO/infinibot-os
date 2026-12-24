/**
 * Desktop orb — pure model (no DOM): what the orb shows and what it sends.
 * The view is orb-app.ts; the host (Hyprland layer-shell / Electron window /
 * a plain browser tab) is abstracted by orb-host.ts.
 */

import { DEFAULT_VOICE_AGENT_KEY, defaultVoiceSessionKey, getDefaultVoiceAgentId, setDefaultVoiceAgentId } from "../voice-default-agent.js";

export type QuickKind = "note" | "task" | "idea" | "project" | "log";

export const QUICK_ACTIONS: Record<QuickKind, { label: string; prompt: string; saved: string }> = {
  note: { label: "New note", prompt: "Say the note…", saved: "Note saved" },
  task: { label: "New task", prompt: "What needs doing — and by when?", saved: "Task added to the board" },
  idea: { label: "New idea", prompt: "What’s the idea?", saved: "Idea saved" },
  project: { label: "New project", prompt: "Name the project and what it’s for", saved: "Project created" },
  log: { label: "Log", prompt: "What happened?", saved: "Logged" },
};

export const DEFAULT_QUICK: QuickKind[] = ["note", "task", "idea", "project", "log"];

/** agentContacts.list → contacts (enriched). Only the fields the orb uses. */
export interface OrbContactRow {
  agentId: string;
  name?: string;
  label?: string;
  avatarUrl?: string;
  emoji?: string;
  sessionKey?: string;
  description?: string;
  available?: boolean;
  working?: boolean;
  unread?: number;
}

/**
 * agentContacts.list → catalog. The pinned rows carry NO avatar: the photo,
 * role and category live on the catalog entry (the chat sidebar joins them the
 * same way, chat/agent-contacts.ts avatarAgents()).
 */
export interface OrbCatalogRow {
  id: string;
  name?: string;
  description?: string;
  category?: string;
  avatarUrl?: string;
  emoji?: string;
}

/** agents.list → agents: the brain/model per agent. */
export interface OrbAgentListRow {
  id: string;
  name?: string;
  model?: string;
  identity?: { avatarUrl?: string };
}

export type OrbAgentStatus = "working" | "ready" | "offline";

export interface OrbAgent {
  id: string;
  name: string;
  initials: string;
  avatarUrl: string | null;
  sessionKey: string | null;
  hint: string;
  /** Role line for the profile card ("Executive", catalog description…). */
  role: string;
  /** Brain/model id (agents.list), e.g. "grok-cli/default". */
  model: string | null;
  status: OrbAgentStatus;
  unread: number;
  /** The gateway's own agent: wears the Infini face like the chat sidebar. */
  infini: boolean;
}

export const CATEGORY_ROLE: Record<string, string> = {
  main: "Main agent",
  executive: "Executive",
  engineering: "Engineering",
  content: "Content & marketing",
  "client-relations": "Client relations",
  creative: "Creative",
  operations: "Operations",
  research: "Research",
  custom: "Your agent",
};

export function initialsOf(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** Only image URLs a page can load safely (no javascript:, no file paths). */
export function safeAvatarUrl(u: unknown): string | null {
  const s = typeof u === "string" ? u.trim() : "";
  if (!s) return null;
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml|avif);base64,/i.test(s)) return s;
  if (/^(https?:\/\/|\/(?!\/))/i.test(s)) return s;
  return null;
}

/** "grok-cli/default" → "Grok CLI · default"; "anthropic/claude-x" → "claude-x". */
export function modelLabel(model: string | null | undefined): string {
  const m = String(model ?? "").trim();
  if (!m) return "Default brain";
  const [prov, ...rest] = m.split("/");
  const id = rest.join("/");
  const cli = /^(.+)-cli$/i.exec(prov);
  if (cli) return `${cli[1][0].toUpperCase()}${cli[1].slice(1)} CLI${id && id !== "default" ? ` · ${id}` : ""}`;
  return id || prov;
}

export function statusLabel(s: OrbAgentStatus): string {
  return s === "working" ? "Working" : s === "offline" ? "Unavailable" : "Ready";
}

export interface OrbAgentSources {
  catalog?: unknown;
  agents?: unknown;
  /** Max circles; default all pinned (the chat sidebar shows all of them). */
  limit?: number;
}

/** Pinned agents as orb circles: the user's pinned order, joined with catalog + agents.list. */
export function toOrbAgents(rows: unknown, src: OrbAgentSources | number = {}): OrbAgent[] {
  const opts: OrbAgentSources = typeof src === "number" ? { limit: src } : src;
  const limit = opts.limit ?? 24;
  const list = Array.isArray(rows) ? (rows as OrbContactRow[]) : [];
  const catalog = new Map<string, OrbCatalogRow>();
  for (const c of Array.isArray(opts.catalog) ? (opts.catalog as OrbCatalogRow[]) : []) {
    if (c && typeof c.id === "string") catalog.set(c.id, c);
  }
  const agents = new Map<string, OrbAgentListRow>();
  for (const a of Array.isArray(opts.agents) ? (opts.agents as OrbAgentListRow[]) : []) {
    if (a && typeof a.id === "string") agents.set(a.id, a);
  }
  const seen = new Set<string>();
  const out: OrbAgent[] = [];
  for (const r of list) {
    const id = String(r?.agentId ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const cat = catalog.get(id);
    const ag = agents.get(id);
    const name = String(r.label || r.name || cat?.name || ag?.name || id).trim();
    const desc = String(r.description || cat?.description || "").trim();
    const catRole = cat?.category ? CATEGORY_ROLE[cat.category] ?? "" : "";
    out.push({
      id,
      name,
      initials: initialsOf(name),
      avatarUrl: safeAvatarUrl(r.avatarUrl) ?? safeAvatarUrl(cat?.avatarUrl) ?? safeAvatarUrl(ag?.identity?.avatarUrl),
      sessionKey: r.sessionKey ? String(r.sessionKey) : null,
      hint: desc.slice(0, 120),
      role: id === "main" ? "Main agent" : catRole || "Agent",
      model: ag?.model ? String(ag.model) : null,
      status: r.working ? "working" : r.available === false ? "offline" : "ready",
      unread: typeof r.unread === "number" && r.unread > 0 ? r.unread : 0,
      infini: id === "main",
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Quick actions from settings (unknown kinds dropped, order kept). */
export function toQuickActions(kinds: unknown): QuickKind[] {
  if (!Array.isArray(kinds)) return DEFAULT_QUICK;
  const ok = kinds.filter((k): k is QuickKind => typeof k === "string" && k in QUICK_ACTIONS);
  return ok.length ? [...new Set(ok)] : DEFAULT_QUICK;
}

/** "#token=…&host=orb-shell" → parts. Token is removed from the URL by the caller. */
export function parseOrbHash(hash: string): {
  token: string | null;
  password: string | null;
  host: string | null;
  mode: string | null;
} {
  const p = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  return {
    token: p.get("token") || null,
    // Password-auth gateways (gateway.auth.mode = "password") hand the password instead of a token.
    password: p.get("password") || null,
    host: p.get("host") || null,
    mode: p.get("mode") || null,
  };
}

/** Saved Control UI settings (same origin) — the page's credential when the URL carries none. */
export const CONTROL_SETTINGS_KEY = "infinibot.control.settings.v1";

/**
 * Credential for the orb/cards pages. The desktop shells pass it in the URL
 * fragment; opened in a browser tab (or a screenshot harness) the page falls
 * back to what the Control UI saved for this origin, so an owner who is signed
 * in to the Control UI can open /orb.html directly.
 */
export function orbCredentials(
  hash: { token: string | null; password: string | null },
  savedSettingsJson: string | null,
): { token?: string; password?: string } {
  if (hash.token || hash.password) {
    return { token: hash.token ?? undefined, password: hash.password ?? undefined };
  }
  try {
    const s = JSON.parse(savedSettingsJson || "{}") as { token?: unknown; password?: unknown };
    const token = typeof s.token === "string" && s.token.trim() ? s.token.trim() : undefined;
    const password = typeof s.password === "string" && s.password.trim() ? s.password.trim() : undefined;
    return { token, password };
  } catch {
    return {};
  }
}

export function readSavedControlSettings(): string | null {
  try {
    return localStorage.getItem(CONTROL_SETTINGS_KEY);
  } catch {
    return null;
  }
}

export interface LassoClip {
  dataUrl: string;
  width: number;
  height: number;
  bbox?: { x: number; y: number; width: number; height: number };
  source?: string;
  privateHidden?: number;
  capturedAt?: number;
  /**
   * The whole screen(s) under the selection with the lasso drawn on it as a
   * highlight, so the agent sees the context around the crop. `region` is the
   * selection's box in this image's pixels.
   */
  full?: {
    dataUrl: string;
    width: number;
    height: number;
    region?: { x: number; y: number; width: number; height: number };
    monitors?: string[];
  } | null;
}

type ImageAttachment = { type: "image"; mimeType: string; content: string; fileName: string };

function dataUrlAttachment(dataUrl: string | undefined, fileName: string): ImageAttachment | null {
  const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(dataUrl ?? "");
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1].replace(/\+.*/, "");
  return { type: "image", mimeType: mime, content: m[2], fileName: `${fileName}.${ext}` };
}

/** chat.send attachment for a lasso clip (same shape the chat composer sends). */
export function clipAttachment(clip: LassoClip): ImageAttachment | null {
  return dataUrlAttachment(clip?.dataUrl, `screen-selection-${clip?.capturedAt ?? Date.now()}`);
}

/** Crop first (what was selected), then the full screen with the selection marked. */
export function clipAttachments(clip: LassoClip): ImageAttachment[] {
  const out: ImageAttachment[] = [];
  const crop = clipAttachment(clip);
  if (crop) out.push(crop);
  const full = dataUrlAttachment(clip?.full?.dataUrl, `screen-full-marked-${clip?.capturedAt ?? Date.now()}`);
  if (full) out.push(full);
  return out;
}

/** The message that goes with a lasso clip. */
export function lassoMessage(prompt: string, clip: LassoClip, opts: { voice?: boolean } = {}): string {
  const ask =
    prompt.trim() ||
    (opts.voice
      ? "I just lassoed this part of my screen and I'm about to talk to you about it on a voice call. Look at it now; keep your first reply to one short sentence."
      : "Take a look at this part of my screen and tell me what matters / what I should do.");
  const where = clip.source && clip.source !== "lasso" ? ` (${clip.source})` : "";
  const hidden = clip.privateHidden ? ` ${clip.privateHidden} private window(s) were blacked out.` : "";
  const full = clip.full?.dataUrl
    ? ` Image 2: the whole screen (${clip.full.width}×${clip.full.height}px) with the selection outlined${
        clip.full.region ? ` at x=${clip.full.region.x}, y=${clip.full.region.y}, ${clip.full.region.width}×${clip.full.region.height}px` : ""
      } for context.`
    : "";
  return `${ask}\n\n[Screen selection${where}: image 1 is the selection (${clip.width}×${clip.height}px), sent with the lasso.${full}${hidden}]`;
}

/**
 * The default voice agent — ONE setting shared with hand control
 * (ui/src/ui/voice-default-agent.ts: key "infinibot.voice.defaultAgent.v1",
 * "main" = Infini). The orb also mirrors it into desktop-orb.json
 * (voiceAgentId) so the orb's own WebKit window and the InfiniBot app agree.
 */
export { DEFAULT_VOICE_AGENT_KEY };
export const LASSO_AUTO_LISTEN_KEY = "infinibot.orb.lassoAutoListen.v1";

export function readVoiceAgentId(storage: Pick<Storage, "getItem"> | null = safeStorage()): string {
  return getDefaultVoiceAgentId(storage);
}

export function writeVoiceAgentId(id: string, storage: Pick<Storage, "setItem" | "removeItem"> | null = safeStorage()): void {
  setDefaultVoiceAgentId(id, storage);
}

export function readLassoAutoListen(storage: Pick<Storage, "getItem"> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(LASSO_AUTO_LISTEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeLassoAutoListen(on: boolean, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(LASSO_AUTO_LISTEN_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Voice sessions run on the agent's main chat (same as hand control). */
export const voiceSessionKey = defaultVoiceSessionKey;

export type CallPhaseLike = "idle" | "starting" | "connecting" | "active" | "ending" | "ended" | "failed";

/** One short status line for the call view. */
export function callStatusText(phase: CallPhaseLike, agentState: string | null, error: string | null): string {
  if (phase === "failed") return error ? `Call failed — ${error}` : "Call failed";
  if (phase === "starting" || phase === "connecting") return "Connecting…";
  if (phase === "ending") return "Ending…";
  if (phase === "ended" || phase === "idle") return "Call ended";
  if (agentState === "speaking") return "Speaking";
  if (agentState === "thinking") return "Thinking…";
  return "Listening";
}

export function newRequestId(prefix = "orb"): string {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rnd}`;
}

/** chat.history messages → the last few readable lines for the orb's chat modal. */
export interface OrbChatLine {
  role: "user" | "assistant";
  text: string;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      const p = part as { type?: string; text?: unknown };
      return p && (p.type === "text" || p.type === undefined) && typeof p.text === "string" ? p.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

export function toChatLines(messages: unknown, limit = 6): OrbChatLine[] {
  const list = Array.isArray(messages) ? messages : [];
  const out: OrbChatLine[] = [];
  for (const m of list) {
    const row = m as { role?: unknown; content?: unknown; text?: unknown };
    if (row?.role !== "user" && row?.role !== "assistant") continue;
    const text = (messageText(row.content) || (typeof row.text === "string" ? row.text : ""))
      .replace(/\[\[[^\]]*\]\]/g, "")
      .trim();
    if (!text) continue;
    out.push({ role: row.role, text: text.length > 600 ? `${text.slice(0, 597)}…` : text });
  }
  return out.slice(-limit);
}

// ── voice call step read-out ────────────────────────────────────────────────

/** The call steps the orb shows, in order. */
export type OrbVoiceStage = "starting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "error";
export const ORB_VOICE_STEPS: ReadonlyArray<{ stage: Exclude<OrbVoiceStage, "error">; label: string }> = [
  { stage: "starting", label: "Mic" },
  { stage: "listening", label: "Listen" },
  { stage: "hearing", label: "Hear" },
  { stage: "transcribing", label: "Words" },
  { stage: "thinking", label: "Think" },
  { stage: "speaking", label: "Speak" },
];

/** Subset of the call session's mic health the orb reads (local-call-session MicHealth). */
export interface OrbMicHealth {
  ctxState: string;
  frames: number;
  lastFrameAt: number;
  lastSoundAt: number;
  trackLive: boolean;
  trackMuted: boolean;
  label: string;
  openedAt: number;
}

export interface OrbMicWarning {
  kind: "no-device" | "no-frames" | "suspended" | "track-ended" | "track-muted" | "silent";
  text: string;
  /** The call can't hear at all (Retry is the main action); otherwise a hint. */
  blocking: boolean;
}

/** After this long with the mic open, missing frames / sound become a warning. */
export const MIC_NO_FRAMES_MS = 3_000;
export const MIC_SILENT_MS = 8_000;

/**
 * What is wrong with the mic, if anything, for a call that should be listening.
 * `deviceCount` = audio inputs the browser lists (null = unknown).
 */
export function micWarning(
  h: OrbMicHealth | null,
  opts: { now: number; muted: boolean; deviceCount: number | null; stage: OrbVoiceStage | "idle" },
): OrbMicWarning | null {
  if (opts.deviceCount === 0) return { kind: "no-device", text: "No microphone found — plug one in, then Retry.", blocking: true };
  if (!h || opts.muted) return null;
  if (opts.stage === "starting" || opts.stage === "idle" || opts.stage === "error") return null;
  const openFor = opts.now - h.openedAt;
  if (!h.trackLive) return { kind: "track-ended", text: "The microphone stopped (unplugged or taken by another app). Pick a mic or Retry.", blocking: true };
  if (h.ctxState !== "running" && openFor > MIC_NO_FRAMES_MS)
    return { kind: "suspended", text: `Audio is ${h.ctxState || "stopped"} by the system — tap anywhere here (or Retry) to start the mic.`, blocking: true };
  if (openFor > MIC_NO_FRAMES_MS && (h.frames === 0 || opts.now - h.lastFrameAt > MIC_NO_FRAMES_MS))
    return { kind: "no-frames", text: "The microphone isn't delivering audio. Retry, or pick another mic.", blocking: true };
  if (h.trackMuted) return { kind: "track-muted", text: "Your system muted this microphone — unmute it in the sound settings.", blocking: false };
  // Silence only matters while we wait for the user (not while the agent talks).
  if (opts.stage === "listening") {
    const quietFor = opts.now - (h.lastSoundAt || h.openedAt);
    if (quietFor > MIC_SILENT_MS) return { kind: "silent", text: `Can't hear anything from ${h.label || "this mic"} — check it isn't muted, or pick another.`, blocking: false };
  }
  return null;
}

/** The headline for the call's current step. */
export function voiceStageText(stage: OrbVoiceStage | "idle", agentName: string, error: string | null): string {
  switch (stage) {
    case "starting":
      return "Starting mic…";
    case "listening":
      return "Listening — go ahead";
    case "hearing":
      return "Hearing you…";
    case "transcribing":
      return "Transcribing…";
    case "thinking":
      return `${agentName} is thinking…`;
    case "speaking":
      return `${agentName} is speaking`;
    case "error":
      return error ? `Error — ${error}` : "Error";
    default:
      return "Call ended";
  }
}

/** Mic level 0..100 (live-state AudioLevels) → 0..1 meter, with a soft knee so speech fills it. */
export function meterLevel(level0to100: number): number {
  const v = Math.max(0, Math.min(100, Number.isFinite(level0to100) ? level0to100 : 0)) / 100;
  return Math.min(1, Math.sqrt(v) * 1.15);
}
