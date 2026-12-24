/**
 * CLI agent characters — server side of MeshMapCustomization.cliCharacters.
 *
 * Mirrors ui/src/ui/views/agent-ops/cli-characters.ts (the UI tree is outside
 * this package's rootDir): the same profile fields, patch semantics and
 * resolution order, so `office set_cli_character` / `list_cli_characters` and
 * the mesh renderers always agree.
 *
 *   built-in default < backend < pinned agent < label patterns (least → most
 *   specific) < run
 *
 * Why mesh.customization (not the `characters` store): the mesh customization
 * object already persists under <stateDir>/office, broadcasts
 * "mesh.customization.changed" to every open mesh, and every renderer follows
 * it. The `characters` store holds reference images for image generation.
 */

import { z } from "zod";

export const CLI_BACKENDS = ["claude-code", "codex", "opencode", "grok", "gemini"] as const;
export type CliBackend = (typeof CLI_BACKENDS)[number];
export const CHARACTER_SPRITES = ["claude", "opencode", "codex", "gemini", "default"] as const;
export const CHARACTER_MODELS_3D = ["bot", "helmet"] as const;
export const CHARACTER_OUTFITS = ["suit", "hoodie", "casual", "lab", "streetwear", "robe"] as const;
export const CHARACTER_ACCESSORIES = [
  "none",
  "glasses",
  "headset",
  "cap",
  "chain",
  "watch",
] as const;
export const IDLE_ANIMS = ["breathe", "look", "still", "bounce"] as const;
export const WORK_ANIMS = ["type", "think", "pulse", "bounce"] as const;
export const CHARACTER_ZONES = [
  "agent-quarters",
  "engineering-bay",
  "mission-control",
  "command-atrium",
  "observatory",
  "comms-deck",
  "broadcast-studio",
  "the-vault",
  "canvas-atrium",
] as const;

export const MAX_RUN_PROFILES = 200;
export const MAX_LABEL_PROFILES = 50;
export const MAX_PINNED_PROFILES = 100;

const hex = z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, "must be a #rgb / #rrggbb colour");
const imageUrl = z
  .string()
  .max(2048)
  .refine(
    (s) => /^https?:\/\//i.test(s) || (s.startsWith("/") && !s.startsWith("//")),
    "image url must be http(s) or a same-origin path (/office-assets/…)",
  );

const profileShape = {
  displayName: z.string().max(40),
  title: z.string().max(60),
  sprite: z.enum(CHARACTER_SPRITES),
  model3d: z.enum(CHARACTER_MODELS_3D),
  bodyColor: hex,
  outfit: z.enum(CHARACTER_OUTFITS),
  hair: hex,
  accessory: z.enum(CHARACTER_ACCESSORIES),
  glowColor: hex,
  imageUrl,
  badge: z.boolean(),
  tagColor: hex,
  idleAnim: z.enum(IDLE_ANIMS),
  workAnim: z.enum(WORK_ANIMS),
  homeZone: z
    .string()
    .max(80)
    .regex(/^[a-z0-9:_-]+$/i),
  voiceId: z.string().max(120),
};
export type ProfileField = keyof typeof profileShape;
export const PROFILE_FIELDS = Object.keys(profileShape) as ProfileField[];

/** Stored profile: every field optional; unknown fields dropped. */
export const CliCharacterProfileSchema = z.object(
  Object.fromEntries(Object.entries(profileShape).map(([k, v]) => [k, v.optional()])) as {
    [K in ProfileField]: z.ZodOptional<(typeof profileShape)[K]>;
  },
);
export type CliCharacterProfile = z.infer<typeof CliCharacterProfileSchema>;

/** Patch profile: a field set to null / "" clears it. */
export const ProfilePatchSchema = z.object(
  Object.fromEntries(
    Object.entries(profileShape).map(([k, v]) => [
      k,
      z.union([v, z.literal(""), z.null()]).optional(),
    ]),
  ) as {
    [K in ProfileField]: z.ZodOptional<
      z.ZodUnion<[(typeof profileShape)[K], z.ZodLiteral<"">, z.ZodNull]>
    >;
  },
);
export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

const key = z.string().min(1).max(160);
export const CliCharactersSchema = z.object({
  backends: z.partialRecord(z.enum(CLI_BACKENDS), CliCharacterProfileSchema).default({}),
  runs: z.record(key, CliCharacterProfileSchema).default({}),
  labels: z.record(z.string().min(1).max(80), CliCharacterProfileSchema).default({}),
  pinned: z.record(z.string().min(1).max(120), CliCharacterProfileSchema).default({}),
});
export type CliCharacters = z.infer<typeof CliCharactersSchema>;

export const CliCharactersPatchSchema = z.object({
  backends: z.record(z.string().max(40), ProfilePatchSchema.nullable()).optional(),
  runs: z.record(key, ProfilePatchSchema.nullable()).optional(),
  labels: z.record(z.string().min(1).max(80), ProfilePatchSchema.nullable()).optional(),
  pinned: z.record(z.string().min(1).max(120), ProfilePatchSchema.nullable()).optional(),
  reset: z.boolean().optional(),
});
export type CliCharactersPatch = z.infer<typeof CliCharactersPatchSchema>;

export function emptyCliCharacters(): CliCharacters {
  return { backends: {}, runs: {}, labels: {}, pinned: {} };
}

/** Loose backend names ("claude", "Claude Code", "codex_coder") → id. */
export function normalizeBackend(v: unknown): CliBackend | null {
  if (typeof v !== "string") return null;
  const k = v
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-coder$/, "");
  if ((CLI_BACKENDS as readonly string[]).includes(k)) return k as CliBackend;
  if (k === "claude" || k === "claudecode") return "claude-code";
  if (k === "open-code") return "opencode";
  return null;
}

function mergeProfile(
  cur: CliCharacterProfile | undefined,
  patch: ProfilePatch | null,
): CliCharacterProfile | null {
  if (patch === null) return null;
  const next: Record<string, unknown> = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "" || v === undefined) delete next[k];
    else next[k] = typeof v === "string" ? v.trim() : v;
  }
  const parsed = CliCharacterProfileSchema.parse(next);
  return Object.keys(parsed).length ? parsed : null;
}

function mergeMap(
  cur: Record<string, CliCharacterProfile>,
  patch: Record<string, ProfilePatch | null> | undefined,
  max: number,
): Record<string, CliCharacterProfile> {
  if (!patch) return cur;
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    const id = k.trim();
    if (!id) continue;
    const m = mergeProfile(next[id], v);
    delete next[id]; // re-insert: newest edits survive the cap
    if (m) next[id] = m;
  }
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) delete next[k];
  return next;
}

export function mergeCliCharacters(
  cur: CliCharacters | undefined,
  patch: CliCharactersPatch,
): CliCharacters {
  const base = patch.reset ? emptyCliCharacters() : (cur ?? emptyCliCharacters());
  const backends: Record<string, CliCharacterProfile> = { ...base.backends };
  for (const [k, v] of Object.entries(patch.backends ?? {})) {
    const b = normalizeBackend(k);
    if (!b) throw new Error(`unknown CLI backend: ${k} (use ${CLI_BACKENDS.join(", ")})`);
    const m = mergeProfile(backends[b], v ?? null);
    if (m) backends[b] = m;
    else delete backends[b];
  }
  return {
    backends,
    runs: mergeMap(base.runs, patch.runs, MAX_RUN_PROFILES),
    labels: mergeMap(base.labels, patch.labels, MAX_LABEL_PROFILES),
    pinned: mergeMap(base.pinned, patch.pinned, MAX_PINNED_PROFILES),
  };
}

export function isEmptyCliCharacters(c: CliCharacters | undefined): boolean {
  return (
    !c ||
    (!Object.keys(c.backends).length &&
      !Object.keys(c.runs).length &&
      !Object.keys(c.labels).length &&
      !Object.keys(c.pinned).length)
  );
}

// ── Resolution (same order as the UI resolver) ─────────────────────────────

export function globToRegExp(pattern: string): RegExp {
  const p = pattern.trim();
  const body = p
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${body}${/[*?]/.test(p) ? "" : ".*"}$`, "i");
}

export interface CharacterSubject {
  runId?: string;
  sessionKey?: string;
  label?: string;
  agentId?: string;
  backend?: string;
  pinned?: boolean;
}

export function resolveCliCharacter(
  c: CliCharacters | undefined,
  s: CharacterSubject,
): CliCharacterProfile & { sources: string[] } {
  const out: CliCharacterProfile & { sources: string[] } = { sources: [] };
  if (!c) return out;
  const add = (source: string, p: CliCharacterProfile | undefined) => {
    if (!p) return;
    Object.assign(out, p);
    out.sources.push(source);
  };
  const backend = normalizeBackend(s.backend ?? "");
  const cli = !!backend;
  if (backend) add(`backend:${backend}`, c.backends[backend]);
  if (s.agentId && (s.pinned || !cli)) add(`pinned:${s.agentId}`, c.pinned[s.agentId]);
  if (s.label) {
    const label = s.label.trim();
    const hits = Object.keys(c.labels)
      .filter((p) => p.trim() && globToRegExp(p).test(label))
      .sort(
        (a, b) =>
          a.replace(/[*?]/g, "").length - b.replace(/[*?]/g, "").length || a.localeCompare(b),
      );
    for (const p of hits) add(`label:${p}`, c.labels[p]);
  }
  if (s.runId && c.runs[s.runId]) add(`run:${s.runId}`, c.runs[s.runId]);
  else if (s.sessionKey && c.runs[s.sessionKey]) add(`run:${s.sessionKey}`, c.runs[s.sessionKey]);
  return out;
}

/** Editor presets agents can ask for by name ("hacker", "exec suit"). Same as the UI list. */
export const CHARACTER_PRESETS: Record<string, CliCharacterProfile> = {
  hacker: {
    sprite: "codex",
    model3d: "bot",
    outfit: "hoodie",
    bodyColor: "#1f2a24",
    hair: "#2a2a33",
    accessory: "headset",
    glowColor: "#33ff99",
    tagColor: "#33ff99",
    idleAnim: "look",
    workAnim: "type",
  },
  exec: {
    sprite: "default",
    model3d: "helmet",
    outfit: "suit",
    bodyColor: "#1b1d2a",
    hair: "#1b1410",
    accessory: "watch",
    glowColor: "#d4af37",
    tagColor: "#d4af37",
    idleAnim: "breathe",
    workAnim: "think",
  },
  scientist: {
    sprite: "gemini",
    model3d: "helmet",
    outfit: "lab",
    bodyColor: "#e8ecf2",
    hair: "#8a8a8a",
    accessory: "glasses",
    glowColor: "#7cc8ff",
    tagColor: "#7cc8ff",
    idleAnim: "look",
    workAnim: "think",
  },
  street: {
    sprite: "opencode",
    model3d: "bot",
    outfit: "streetwear",
    bodyColor: "#5a3f8f",
    hair: "#d9c08a",
    accessory: "cap",
    glowColor: "#ff3ea5",
    tagColor: "#ff3ea5",
    idleAnim: "bounce",
    workAnim: "bounce",
  },
  monk: {
    sprite: "claude",
    model3d: "helmet",
    outfit: "robe",
    bodyColor: "#c98a2e",
    hair: "#3b2416",
    accessory: "chain",
    glowColor: "#ffb15a",
    tagColor: "#ffb15a",
    idleAnim: "still",
    workAnim: "pulse",
  },
};

/** Common colour words agents use ("green glow") → hex. */
export const NAMED_COLORS: Record<string, string> = {
  black: "#111111",
  white: "#f4f4f5",
  gray: "#8a8a8a",
  grey: "#8a8a8a",
  red: "#e05a5a",
  orange: "#ff8a3d",
  yellow: "#ffd23f",
  gold: "#d4af37",
  green: "#33ff66",
  emerald: "#3ed88e",
  teal: "#2ec4b6",
  cyan: "#3ec6d8",
  blue: "#3b82f6",
  navy: "#1b2a4a",
  purple: "#9a6cf0",
  violet: "#9a6cf0",
  pink: "#ff3ea5",
  magenta: "#ff3ea5",
  brown: "#6b4423",
  blonde: "#d9c08a",
  silver: "#b9bdc6",
};

/** Hex as given, or a named colour; null when neither. */
export function colorValue(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const s = v.trim().toLowerCase();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(s)) return s;
  return NAMED_COLORS[s] ?? null;
}
