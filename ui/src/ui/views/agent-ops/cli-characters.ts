/**
 * CLI agent characters — configurable looks for the coder sub-agents
 * (Claude Code / Codex / OpenCode / Grok / Gemini runs) on the Agent Mesh.
 *
 * Pure logic (no Pixi, no three.js, no DOM), shared by the 2D map
 * (activity-map.ts), the 3D world (mesh-world-3d/world-scene.ts), the 3D
 * office (office3d/agent-binding.ts) and the character editor.
 *
 * Storage: MeshMapCustomization.cliCharacters (mesh.customization.* RPCs). The
 * mesh customization object already persists server-side, broadcasts
 * "mesh.customization.changed" to every open mesh, has an offline fallback and
 * is followed by every renderer — so characters ride along instead of adding a
 * second store with its own sync. (The `characters` agent tool is a different
 * thing: saved reference images for consistent image generation.)
 *
 * Resolution (field by field, later wins):
 *   built-in default < backend default < pinned agent < label patterns
 *   (least → most specific) < this run
 * Any field left unset keeps the renderer's current default look.
 */

export const CLI_BACKENDS = ["claude-code", "codex", "opencode", "grok", "gemini"] as const;
export type CliBackend = (typeof CLI_BACKENDS)[number];

export const CLI_BACKEND_LABEL: Record<CliBackend, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  grok: "Grok",
  gemini: "Gemini",
};

/** 2D character models = the baked sprite slots (agent-sprites.ts). */
export const CHARACTER_SPRITES = ["claude", "opencode", "codex", "gemini", "default"] as const;
export type CharacterSprite = (typeof CHARACTER_SPRITES)[number];
export const CHARACTER_SPRITE_LABEL: Record<CharacterSprite, string> = {
  claude: "Ember ninja",
  opencode: "Circuit ninja",
  codex: "Shadow ninja",
  gemini: "Prism ninja",
  default: "House bot",
};

/** 3D avatar head presets (world-agents.ts headBot / headSession). */
export const CHARACTER_MODELS_3D = ["bot", "helmet"] as const;
export type CharacterModel3D = (typeof CHARACTER_MODELS_3D)[number];
export const CHARACTER_MODEL_LABEL: Record<CharacterModel3D, string> = { bot: "Screen-face bot", helmet: "Visor helmet" };

export const CHARACTER_OUTFITS = ["suit", "hoodie", "casual", "lab", "streetwear", "robe"] as const;
export type CharacterOutfit = (typeof CHARACTER_OUTFITS)[number];
export const CHARACTER_ACCESSORIES = ["none", "glasses", "headset", "cap", "chain", "watch"] as const;
export type CharacterAccessory = (typeof CHARACTER_ACCESSORIES)[number];
export const IDLE_ANIMS = ["breathe", "look", "still", "bounce"] as const;
export type IdleAnim = (typeof IDLE_ANIMS)[number];
export const WORK_ANIMS = ["type", "think", "pulse", "bounce"] as const;
export type WorkAnim = (typeof WORK_ANIMS)[number];

/** Home zones = the core station sectors (both maps share these ids). */
export const CHARACTER_ZONES: ReadonlyArray<{ id: string; name: string }> = [
  { id: "agent-quarters", name: "Agent Quarters" },
  { id: "engineering-bay", name: "Engineering Bay" },
  { id: "mission-control", name: "Mission Control" },
  { id: "command-atrium", name: "Command Atrium" },
  { id: "observatory", name: "Observatory" },
  { id: "comms-deck", name: "Comms Deck" },
  { id: "broadcast-studio", name: "Broadcast Studio" },
  { id: "the-vault", name: "The Vault" },
  { id: "canvas-atrium", name: "Canvas Atrium" },
];

export interface CliCharacterProfile {
  displayName?: string;
  title?: string;
  sprite?: CharacterSprite;
  model3d?: CharacterModel3D;
  bodyColor?: string;
  outfit?: CharacterOutfit;
  hair?: string;
  accessory?: CharacterAccessory;
  /** Visor / badge / work-flash glow. */
  glowColor?: string;
  /** Portrait (uploaded or FlyPic) — round portrait on the map, chip on the 3D tag. */
  imageUrl?: string;
  /** Provider logo badge on (default) / off. */
  badge?: boolean;
  tagColor?: string;
  idleAnim?: IdleAnim;
  workAnim?: WorkAnim;
  /** Preferred sector id (CHARACTER_ZONES) when no plugin room claims the agent. */
  homeZone?: string;
  /** Voice for calls (voice id from the voice list). */
  voiceId?: string;
}

export const PROFILE_FIELDS = [
  "displayName", "title", "sprite", "model3d", "bodyColor", "outfit", "hair", "accessory", "glowColor",
  "imageUrl", "badge", "tagColor", "idleAnim", "workAnim", "homeZone", "voiceId",
] as const satisfies ReadonlyArray<keyof CliCharacterProfile>;

export interface CliCharacters {
  backends: Partial<Record<CliBackend, CliCharacterProfile>>;
  /** runId (or sessionKey) → profile. */
  runs: Record<string, CliCharacterProfile>;
  /** label glob ("Office3D*") → profile. */
  labels: Record<string, CliCharacterProfile>;
  /** pinned / configured agent id → profile. */
  pinned: Record<string, CliCharacterProfile>;
}

export type ProfilePatch = { [K in keyof CliCharacterProfile]?: CliCharacterProfile[K] | null };
export interface CliCharactersPatch {
  backends?: Partial<Record<CliBackend, ProfilePatch | null>>;
  runs?: Record<string, ProfilePatch | null>;
  labels?: Record<string, ProfilePatch | null>;
  pinned?: Record<string, ProfilePatch | null>;
  /** Wipe every saved character first. */
  reset?: boolean;
}

export const MAX_RUN_PROFILES = 200;
export const MAX_LABEL_PROFILES = 50;
export const MAX_PINNED_PROFILES = 100;

export function emptyCliCharacters(): CliCharacters {
  return { backends: {}, runs: {}, labels: {}, pinned: {} };
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const has = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, max) : undefined);

function safeImage(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const u = v.trim();
  if (!u || u.length > 4_000_000) return undefined;
  if (u.startsWith("/") && !u.startsWith("//")) return u;
  if (/^https?:\/\//i.test(u)) return u;
  return /^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(u) ? u : undefined;
}

export function isCliBackend(v: unknown): v is CliBackend {
  return has(CLI_BACKENDS, v);
}

/** Loose backend names ("claude", "Claude Code", "codex_coder") → id. */
export function normalizeBackend(v: unknown): CliBackend | null {
  if (typeof v !== "string") return null;
  const k = v.trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/-coder$/, "");
  if (isCliBackend(k)) return k;
  if (k === "claude" || k === "claude-coder" || k === "claudecode") return "claude-code";
  if (k === "open-code") return "opencode";
  return null;
}

/** Coerce an untrusted profile; null when nothing valid is left. */
export function normalizeProfile(raw: unknown): CliCharacterProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const p: CliCharacterProfile = {};
  const dn = text(r.displayName, 40);
  if (dn) p.displayName = dn;
  const ti = text(r.title, 60);
  if (ti) p.title = ti;
  if (has(CHARACTER_SPRITES, r.sprite)) p.sprite = r.sprite;
  if (has(CHARACTER_MODELS_3D, r.model3d)) p.model3d = r.model3d;
  for (const k of ["bodyColor", "hair", "glowColor", "tagColor"] as const) {
    const v = r[k];
    if (typeof v === "string" && HEX.test(v.trim())) p[k] = v.trim().toLowerCase();
  }
  if (has(CHARACTER_OUTFITS, r.outfit)) p.outfit = r.outfit;
  if (has(CHARACTER_ACCESSORIES, r.accessory)) p.accessory = r.accessory;
  const img = safeImage(r.imageUrl);
  if (img) p.imageUrl = img;
  if (typeof r.badge === "boolean") p.badge = r.badge;
  if (has(IDLE_ANIMS, r.idleAnim)) p.idleAnim = r.idleAnim;
  if (has(WORK_ANIMS, r.workAnim)) p.workAnim = r.workAnim;
  const hz = text(r.homeZone, 80);
  if (hz && /^[a-z0-9:_-]+$/i.test(hz)) p.homeZone = hz;
  const vid = text(r.voiceId, 120);
  if (vid) p.voiceId = vid;
  return Object.keys(p).length ? p : null;
}

const KEY_RE = /^[^\0]{1,160}$/;
function normalizeMap(raw: unknown, max: number, keyOk: (k: string) => boolean = (k) => KEY_RE.test(k)): Record<string, CliCharacterProfile> {
  const out: Record<string, CliCharacterProfile> = {};
  if (!raw || typeof raw !== "object") return out;
  const entries = Object.entries(raw as Record<string, unknown>);
  // Keep the newest (last-inserted) entries when over the cap.
  for (const [k, v] of entries.slice(Math.max(0, entries.length - max))) {
    const key = k.trim();
    if (!key || !keyOk(key)) continue;
    const p = normalizeProfile(v);
    if (p) out[key] = p;
  }
  return out;
}

export function normalizeCliCharacters(raw: unknown): CliCharacters {
  const base = emptyCliCharacters();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  if (r.backends && typeof r.backends === "object") {
    for (const [k, v] of Object.entries(r.backends as Record<string, unknown>)) {
      const b = normalizeBackend(k);
      const p = normalizeProfile(v);
      if (b && p) base.backends[b] = p;
    }
  }
  base.runs = normalizeMap(r.runs, MAX_RUN_PROFILES);
  base.labels = normalizeMap(r.labels, MAX_LABEL_PROFILES, (k) => k.length <= 80);
  base.pinned = normalizeMap(r.pinned, MAX_PINNED_PROFILES, (k) => k.length <= 120);
  return base;
}

export function isEmptyCliCharacters(c: CliCharacters | null | undefined): boolean {
  return !c || (!Object.keys(c.backends).length && !Object.keys(c.runs).length && !Object.keys(c.labels).length && !Object.keys(c.pinned).length);
}

/** Merge a profile patch: fields set to null / "" are cleared; null entry removes it. */
export function mergeProfile(cur: CliCharacterProfile | undefined, patch: ProfilePatch | null): CliCharacterProfile | null {
  if (patch === null) return null;
  const next: Record<string, unknown> = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "" || v === undefined) delete next[k];
    else next[k] = v;
  }
  return normalizeProfile(next);
}

function mergeMap(cur: Record<string, CliCharacterProfile>, patch: Record<string, ProfilePatch | null> | undefined): Record<string, CliCharacterProfile> {
  if (!patch) return cur;
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    const key = k.trim();
    if (!key) continue;
    const m = mergeProfile(next[key], v);
    delete next[key]; // re-insert so the newest edits survive the cap
    if (m) next[key] = m;
  }
  return next;
}

export function mergeCliCharacters(cur: CliCharacters | null | undefined, patch: CliCharactersPatch): CliCharacters {
  const base = patch.reset ? emptyCliCharacters() : normalizeCliCharacters(cur);
  const backends: Record<string, CliCharacterProfile> = { ...base.backends };
  for (const [k, v] of Object.entries(patch.backends ?? {})) {
    const b = normalizeBackend(k);
    if (!b) continue;
    const m = mergeProfile(backends[b], v ?? null);
    if (m) backends[b] = m;
    else delete backends[b];
  }
  return normalizeCliCharacters({
    backends,
    runs: mergeMap(base.runs, patch.runs),
    labels: mergeMap(base.labels, patch.labels),
    pinned: mergeMap(base.pinned, patch.pinned),
  });
}

// ── Label patterns ─────────────────────────────────────────────────────────

const globCache = new Map<string, RegExp>();
/** Case-insensitive full-match glob: `*` any run, `?` one char. A pattern with no wildcard matches as a prefix. */
export function globToRegExp(pattern: string): RegExp {
  let re = globCache.get(pattern);
  if (re) return re;
  const p = pattern.trim();
  const body = p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  re = new RegExp(`^${body}${/[*?]/.test(p) ? "" : ".*"}$`, "i");
  if (globCache.size > 500) globCache.clear();
  globCache.set(pattern, re);
  return re;
}

export function matchesLabelPattern(pattern: string, label: string | undefined | null): boolean {
  if (!label || !pattern.trim()) return false;
  return globToRegExp(pattern).test(label.trim());
}

/** Literal characters = specificity (more literal text wins). */
export function patternSpecificity(pattern: string): number {
  return pattern.replace(/[*?]/g, "").length;
}

// ── Resolver ───────────────────────────────────────────────────────────────

export interface CharacterSubject {
  runId?: string;
  sessionKey?: string;
  label?: string;
  agentId?: string;
  coderBackend?: string | null;
  isBuild?: boolean;
  /** True for a pinned contact's own avatar. */
  pinned?: boolean;
}

export type CharacterSource = "backend" | "pinned" | "label" | "run";

export interface ResolvedCharacter extends CliCharacterProfile {
  /** Which levels contributed, lowest first (e.g. ["backend:codex", "label:Office3D*"]). */
  sources: string[];
  /** Stable signature of the resolved look ("" = nothing configured). */
  sig: string;
  backend: CliBackend | null;
}

export const NO_CHARACTER: ResolvedCharacter = Object.freeze({ sources: [], sig: "", backend: null }) as ResolvedCharacter;

/** The CLI backend a subject runs on (coder runs without a known backend count as Claude Code). */
export function subjectBackend(s: CharacterSubject): CliBackend | null {
  return normalizeBackend(s.coderBackend ?? "") ?? (s.isBuild ? "claude-code" : null);
}

export function isCliSubject(s: CharacterSubject): boolean {
  return !!(s.coderBackend || s.isBuild);
}

/** Merge order for a subject (lowest first). Exposed for the editor's "applies from" chips. */
export function characterLayers(c: CliCharacters | null | undefined, s: CharacterSubject): Array<{ source: string; level: CharacterSource; profile: CliCharacterProfile }> {
  const out: Array<{ source: string; level: CharacterSource; profile: CliCharacterProfile }> = [];
  if (!c) return out;
  const backend = subjectBackend(s);
  const cli = isCliSubject(s);
  if (backend && cli && c.backends[backend]) out.push({ source: `backend:${backend}`, level: "backend", profile: c.backends[backend]! });
  // A pinned profile styles that agent's own avatar (not every CLI run it spawned).
  if (s.agentId && (s.pinned || !cli) && c.pinned[s.agentId]) out.push({ source: `pinned:${s.agentId}`, level: "pinned", profile: c.pinned[s.agentId] });
  if (s.label) {
    const hits = Object.keys(c.labels)
      .filter((p) => matchesLabelPattern(p, s.label))
      .sort((a, b) => patternSpecificity(a) - patternSpecificity(b) || a.localeCompare(b));
    for (const p of hits) out.push({ source: `label:${p}`, level: "label", profile: c.labels[p] });
  }
  const run = (s.runId && c.runs[s.runId]) || (s.sessionKey && c.runs[s.sessionKey]);
  if (run) out.push({ source: `run:${s.runId && c.runs[s.runId] ? s.runId : s.sessionKey}`, level: "run", profile: run });
  return out;
}

export function resolveCliCharacter(c: CliCharacters | null | undefined, s: CharacterSubject): ResolvedCharacter {
  const layers = characterLayers(c, s);
  const backend = subjectBackend(s);
  if (!layers.length) return backend ? { sources: [], sig: "", backend } : NO_CHARACTER;
  const out: ResolvedCharacter = { sources: [], sig: "", backend };
  for (const l of layers) {
    Object.assign(out, l.profile);
    out.sources.push(l.source);
  }
  const parts: string[] = [];
  for (const k of PROFILE_FIELDS) if (out[k] !== undefined) parts.push(`${k}=${String(out[k]).slice(0, 120)}`);
  out.sig = parts.join(";");
  return out;
}

/**
 * Memoised resolver bound to one CliCharacters value. Renderers keep the
 * resolved object on their per-agent state and re-resolve only when `version`
 * moves or the agent's identity changes — never per frame.
 */
export class CharacterResolver {
  version = 0;
  private value: CliCharacters = emptyCliCharacters();
  private cache = new Map<string, ResolvedCharacter>();
  private valueSig = "";

  get characters(): CliCharacters {
    return this.value;
  }

  /** Swap the source value; bumps `version` only when something changed. */
  set(next: CliCharacters | null | undefined): boolean {
    const v = next ?? emptyCliCharacters();
    const sig = JSON.stringify(v);
    if (sig === this.valueSig) return false;
    this.valueSig = sig;
    this.value = v;
    this.cache.clear();
    this.version++;
    return true;
  }

  resolve(s: CharacterSubject): ResolvedCharacter {
    const key = `${s.runId ?? ""}\u0001${s.sessionKey ?? ""}\u0001${s.label ?? ""}\u0001${s.agentId ?? ""}\u0001${s.coderBackend ?? ""}\u0001${s.isBuild ? 1 : 0}${s.pinned ? 1 : 0}`;
    let r = this.cache.get(key);
    if (!r) {
      r = resolveCliCharacter(this.value, s);
      if (this.cache.size > 2000) this.cache.clear();
      this.cache.set(key, r);
    }
    return r;
  }
}

// ── Presets (editor shortcuts; also what agents can ask for by name) ───────

export interface CharacterPreset {
  id: string;
  name: string;
  profile: CliCharacterProfile;
}

export const CHARACTER_PRESETS: readonly CharacterPreset[] = [
  { id: "hacker", name: "Hacker hoodie", profile: { sprite: "codex", model3d: "bot", outfit: "hoodie", bodyColor: "#1f2a24", hair: "#2a2a33", accessory: "headset", glowColor: "#33ff99", tagColor: "#33ff99", idleAnim: "look", workAnim: "type" } },
  { id: "exec", name: "Exec suit", profile: { sprite: "default", model3d: "helmet", outfit: "suit", bodyColor: "#1b1d2a", hair: "#1b1410", accessory: "watch", glowColor: "#d4af37", tagColor: "#d4af37", idleAnim: "breathe", workAnim: "think" } },
  { id: "scientist", name: "Lab scientist", profile: { sprite: "gemini", model3d: "helmet", outfit: "lab", bodyColor: "#e8ecf2", hair: "#8a8a8a", accessory: "glasses", glowColor: "#7cc8ff", tagColor: "#7cc8ff", idleAnim: "look", workAnim: "think" } },
  { id: "street", name: "Streetwear", profile: { sprite: "opencode", model3d: "bot", outfit: "streetwear", bodyColor: "#5a3f8f", hair: "#d9c08a", accessory: "cap", glowColor: "#ff3ea5", tagColor: "#ff3ea5", idleAnim: "bounce", workAnim: "bounce" } },
  { id: "monk", name: "Zen robe", profile: { sprite: "claude", model3d: "helmet", outfit: "robe", bodyColor: "#c98a2e", hair: "#3b2416", accessory: "chain", glowColor: "#ffb15a", tagColor: "#ffb15a", idleAnim: "still", workAnim: "pulse" } },
];

export function presetById(id: string | undefined | null): CharacterPreset | null {
  if (!id) return null;
  const k = id.trim().toLowerCase();
  return CHARACTER_PRESETS.find((p) => p.id === k || p.name.toLowerCase() === k) ?? null;
}

/** "#33ff99" → 0x33ff99; invalid → null. */
export function hexInt(hex: string | undefined | null): number | null {
  if (!hex || !HEX.test(hex)) return null;
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((ch) => ch + ch).join("");
  return parseInt(h, 16);
}

/** Display name for a subject: configured name, else its label. */
export function characterName(r: ResolvedCharacter, fallback: string): string {
  return r.displayName || fallback;
}
