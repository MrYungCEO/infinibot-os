/**
 * Voice persona library (Voice page › Personas): every persona that exists in
 * one list, and the edits the library makes to the config.
 *
 *   built-in  the presets (persona-presets.ts); editable, stored as
 *             voice.personaLibrary.overrides[id]; "Reset to default" drops it
 *   custom    the user's own (voice.personaLibrary.custom); any agent can use
 *   agent     a non-preset persona saved in one agent's own set
 *             (agents.list[].voice.personas), edited in place
 *
 * Defaults: voice.personaLibrary.channelDefaults (voice provider id → persona)
 * and defaultPersonaId (agents with no choice of their own); per-agent
 * defaults are each agent's activePersonaId. resolveVoicePersona() reads all
 * of it, so a live call speaks the edited persona.
 *
 * Everything here works on a plain config object (the raw file) and never
 * throws on odd input; the RPC layer writes the result.
 */

import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import { isPrivateOnlyPersona } from "./persona-audience.js";
import {
  VOICE_PERSONA_PRESETS,
  getVoicePersonaPreset,
  suggestedPersonasFor,
} from "./persona-presets.js";
import {
  effectiveBuiltin,
  libraryPersona,
  listAgentVoicePersonas,
  normalizeVoicePersona,
  readPersonaLibrary,
  resolveVoicePersona,
  slugifyPersonaId,
} from "./persona-resolve.js";
import type { VoicePersona, VoicePersonaLibrary } from "./persona-types.js";

export const MAX_LIBRARY_CUSTOM = 48;
export const MAX_AGENT_PERSONAS = 16;

/** Channels (voice provider ids) the Defaults section offers out of the box. */
export const KNOWN_VOICE_CHANNELS: Array<{ id: string; label: string }> = [
  { id: "local", label: "In-app calls (Voice page)" },
  { id: "robovoice", label: "Phone line (Robovoice)" },
];

export type LibraryEntryKind = "builtin" | "custom" | "agent";

export type LibraryEntry = {
  id: string;
  kind: LibraryEntryKind;
  persona: VoicePersona;
  /** Built-in only: one-line picker blurb and the stock sample line. */
  blurb?: string;
  sample: string;
  /** Built-in only: the user edited it (Reset to default is available). */
  modified?: boolean;
  /** Agent-owned persona: which agent's set it lives in. */
  ownerAgentId?: string;
  ownerAgentName?: string;
  /** Agents whose call currently speaks this persona (no channel default applied). */
  activeFor: string[];
  /** Channels whose default is this persona. */
  channels: string[];
  /** It is the library's default persona. */
  isDefault: boolean;
  /** 18+ / private-only: speaks only to the owner (persona-audience.ts). */
  privateOnly: boolean;
};

type AgentEntry = {
  id: string;
  name?: string;
  identity?: { name?: string };
  voice?: Record<string, unknown>;
};

export class PersonaLibraryError extends Error {
  constructor(
    message: string,
    readonly code: "INVALID_REQUEST" | "NOT_FOUND" = "INVALID_REQUEST",
  ) {
    super(message);
  }
}

function agentsOf(cfg: InfinibotConfig): AgentEntry[] {
  const list = (cfg.agents as { list?: unknown } | undefined)?.list;
  return Array.isArray(list)
    ? (list as AgentEntry[]).filter((a) => a && typeof a.id === "string")
    : [];
}

export const agentDisplayName = (a: AgentEntry | undefined) =>
  a?.identity?.name?.trim() || a?.name?.trim() || a?.id || "";

const isBuiltinId = (id: string) => Boolean(getVoicePersonaPreset(id));

/** The library block of a raw config, created when missing (mutates). */
function libraryBlock(cfg: InfinibotConfig): VoicePersonaLibrary {
  const c = cfg as { voice?: Record<string, unknown> };
  c.voice = c.voice && typeof c.voice === "object" ? c.voice : {};
  const raw = c.voice.personaLibrary;
  const lib = (raw && typeof raw === "object" ? raw : {}) as VoicePersonaLibrary;
  c.voice.personaLibrary = lib;
  return lib;
}

/** Drop empty containers so the config file stays tidy. */
function tidy(cfg: InfinibotConfig): void {
  const c = cfg as { voice?: Record<string, unknown> };
  const lib = c.voice?.personaLibrary as VoicePersonaLibrary | undefined;
  if (!lib) return;
  if (lib.custom && !lib.custom.length) delete lib.custom;
  if (lib.overrides && !Object.keys(lib.overrides).length) delete lib.overrides;
  if (lib.channelDefaults && !Object.keys(lib.channelDefaults).length) delete lib.channelDefaults;
  if (!lib.defaultPersonaId) delete lib.defaultPersonaId;
  if (!Object.keys(lib).length) delete c.voice!.personaLibrary;
}

/** Every persona id in use anywhere (library + every agent set). */
function allIds(cfg: InfinibotConfig): Set<string> {
  const ids = new Set<string>(VOICE_PERSONA_PRESETS.map((p) => p.id));
  for (const p of readPersonaLibrary(cfg).custom) ids.add(p.id);
  for (const a of agentsOf(cfg)) {
    const ps = a.voice?.personas;
    if (Array.isArray(ps))
      for (const p of ps)
        if (p && typeof (p as VoicePersona).id === "string") ids.add((p as VoicePersona).id);
  }
  return ids;
}

function uniqueId(cfg: InfinibotConfig, base: string): string {
  const ids = allIds(cfg);
  const root = slugifyPersonaId(base).slice(0, 34) || "persona";
  let id = root;
  for (let n = 2; ids.has(id); n++) id = `${root}-${n}`;
  return id;
}

/** Is `id` a persona any agent could speak (agent set of `agentId`, or the library)? */
export function personaExists(cfg: InfinibotConfig, id: string, agentId?: string): boolean {
  if (libraryPersona(cfg, id)) return true;
  if (agentId) return listAgentVoicePersonas(cfg, agentId).personas.some((p) => p.id === id);
  return false;
}

// ── listing ──────────────────────────────────────────────────────────────────

/** Every persona that exists: built-ins (as edited), custom, then agent-owned. */
export function listPersonaLibrary(cfg: InfinibotConfig): {
  entries: LibraryEntry[];
  defaultPersonaId: string | null;
  channelDefaults: Record<string, string>;
  channels: Array<{ id: string; label: string }>;
  agents: Array<{
    agentId: string;
    agentName: string;
    activePersonaId: string | null;
    source: "config" | "suggested" | "none";
    enabled: boolean;
    personaIds: string[];
  }>;
} {
  const lib = readPersonaLibrary(cfg);
  const agents = agentsOf(cfg).map((a) => {
    const set = listAgentVoicePersonas(cfg, a.id);
    const active = resolveVoicePersona(cfg, a.id);
    return {
      agentId: a.id,
      agentName: agentDisplayName(a),
      activePersonaId: active?.persona.id ?? null,
      source: set.source,
      enabled: a.voice?.personaEnabled !== false,
      personaIds: set.personas.map((p) => p.id),
    };
  });
  const usage = (id: string) => ({
    activeFor: agents.filter((a) => a.activePersonaId === id).map((a) => a.agentId),
    channels: Object.entries(lib.channelDefaults)
      .filter(([, v]) => v === id)
      .map(([k]) => k),
    isDefault: lib.defaultPersonaId === id,
  });
  const flags = (p: VoicePersona) => ({
    privateOnly: isPrivateOnlyPersona(p),
  });

  const entries: LibraryEntry[] = [];
  for (const preset of VOICE_PERSONA_PRESETS) {
    const persona = effectiveBuiltin(lib, preset.id)!;
    entries.push({
      id: preset.id,
      kind: "builtin",
      persona,
      blurb: preset.blurb,
      sample: preset.sample,
      modified: Boolean(lib.overrides[preset.id]),
      ...usage(preset.id),
      ...flags(persona),
    });
  }
  for (const persona of lib.custom) {
    entries.push({
      id: persona.id,
      kind: "custom",
      persona,
      sample: sampleLine(persona),
      ...usage(persona.id),
      ...flags(persona),
    });
  }
  const seen = new Set(entries.map((e) => e.id));
  for (const a of agentsOf(cfg)) {
    const ps = a.voice?.personas;
    if (!Array.isArray(ps)) continue;
    ps.forEach((raw, i) => {
      const persona = normalizeVoicePersona(raw, `persona-${i + 1}`);
      if (seen.has(persona.id)) return;
      seen.add(persona.id);
      entries.push({
        id: persona.id,
        kind: "agent",
        persona,
        sample: sampleLine(persona),
        ownerAgentId: a.id,
        ownerAgentName: agentDisplayName(a),
        ...usage(persona.id),
        ...flags(persona),
      });
    });
  }
  const channels = [...KNOWN_VOICE_CHANNELS];
  for (const k of Object.keys(lib.channelDefaults))
    if (!channels.some((c) => c.id === k)) channels.push({ id: k, label: k });
  return {
    entries,
    defaultPersonaId: lib.defaultPersonaId ?? null,
    channelDefaults: lib.channelDefaults,
    channels,
    agents,
  };
}

/** A line the persona says for "Speak a sample line" (built-ins have their own). */
export function sampleLine(p: VoicePersona): string {
  const preset = p.presetId ? getVoicePersonaPreset(p.presetId) : undefined;
  if (preset && p.id === preset.id && !p.greeting) return preset.sample;
  const hello = p.greeting || `Hi, this is ${p.name}.`;
  const phrase = p.catchphrases[0] ? ` ${p.catchphrases[0]}` : "";
  return `${hello} Two tasks are done and one is still running, I will tell you when it lands.${phrase}`.slice(
    0,
    260,
  );
}

// ── edits ────────────────────────────────────────────────────────────────────

/**
 * Create or update a persona.
 *   kind "builtin": `id` must be a preset; saves an override (id stays).
 *   kind "custom" : with `id` = update that custom persona, else create one.
 *   kind "agent"  : update the persona `id` in agent `agentId`'s set.
 * Ids never change after creation, so renames keep every default working.
 */
export function saveLibraryPersona(
  cfg: InfinibotConfig,
  input: { kind: LibraryEntryKind; id?: string; agentId?: string; persona: unknown },
): VoicePersona {
  const lib = libraryBlock(cfg);
  const id = input.id?.trim();
  if (input.kind === "builtin") {
    if (!id || !isBuiltinId(id))
      throw new PersonaLibraryError(`unknown built-in persona "${id ?? ""}"`, "NOT_FOUND");
    const p = { ...normalizeVoicePersona(input.persona, id), id, presetId: id };
    lib.overrides = { ...lib.overrides, [id]: p };
    return p;
  }
  if (input.kind === "custom") {
    const list = [...(lib.custom ?? [])].map((p, i) => normalizeVoicePersona(p, `custom-${i + 1}`));
    if (id) {
      const at = list.findIndex((p) => p.id === id);
      if (at < 0) throw new PersonaLibraryError(`unknown custom persona "${id}"`, "NOT_FOUND");
      const p = { ...normalizeVoicePersona(input.persona, id), id };
      if (p.presetId && p.presetId === p.id) delete p.presetId;
      list[at] = p;
      lib.custom = list;
      return p;
    }
    if (list.length >= MAX_LIBRARY_CUSTOM)
      throw new PersonaLibraryError(`at most ${MAX_LIBRARY_CUSTOM} custom personas`);
    const draft = normalizeVoicePersona(input.persona, "persona");
    const p = { ...draft, id: uniqueId(cfg, draft.name) };
    lib.custom = [...list, p];
    return p;
  }
  // agent-owned
  const agent = agentsOf(cfg).find((a) => a.id === input.agentId);
  if (!agent) throw new PersonaLibraryError(`unknown agent "${input.agentId ?? ""}"`, "NOT_FOUND");
  const ps = Array.isArray(agent.voice?.personas) ? [...(agent.voice!.personas as unknown[])] : [];
  const at = ps.findIndex((p) => (p as VoicePersona | null)?.id === id);
  if (!id || at < 0)
    throw new PersonaLibraryError(`persona "${id ?? ""}" is not in ${agent.id}'s set`, "NOT_FOUND");
  const p = { ...normalizeVoicePersona(input.persona, id), id };
  ps[at] = p;
  agent.voice = { ...agent.voice, personas: ps };
  return p;
}

/** A custom copy of any persona ("Street (copy)"). */
export function duplicateLibraryPersona(
  cfg: InfinibotConfig,
  id: string,
  name?: string,
): VoicePersona {
  const src = findAnyPersona(cfg, id);
  if (!src) throw new PersonaLibraryError(`unknown persona "${id}"`, "NOT_FOUND");
  const copyName = (name?.trim() || `${src.name} (copy)`).slice(0, 60);
  const { presetId: _p, ...rest } = src;
  return saveLibraryPersona(cfg, {
    kind: "custom",
    persona: { ...rest, name: copyName, icon: src.icon ?? src.presetId ?? "custom" },
  });
}

/** Delete a custom or agent-owned persona (built-ins cannot be deleted; reset them). */
export function deleteLibraryPersona(cfg: InfinibotConfig, id: string): { removedFrom: string[] } {
  if (isBuiltinId(id))
    throw new PersonaLibraryError("built-in personas cannot be deleted; use Reset to default");
  const lib = libraryBlock(cfg);
  const removedFrom: string[] = [];
  const before = lib.custom?.length ?? 0;
  lib.custom = (lib.custom ?? []).filter((p) => p?.id !== id);
  if (lib.custom.length !== before) removedFrom.push("library");
  for (const a of agentsOf(cfg)) {
    const v = a.voice;
    if (!v) continue;
    if (Array.isArray(v.personas)) {
      const next = (v.personas as VoicePersona[]).filter((p) => p?.id !== id);
      if (next.length !== v.personas.length) {
        v.personas = next;
        removedFrom.push(a.id);
      }
    }
    if (v.activePersonaId === id) delete v.activePersonaId;
  }
  if (!removedFrom.length) throw new PersonaLibraryError(`unknown persona "${id}"`, "NOT_FOUND");
  clearReferences(lib, id);
  tidy(cfg);
  return { removedFrom };
}

/** Drop the user's edits of a built-in. */
export function resetBuiltinPersona(cfg: InfinibotConfig, id: string): VoicePersona {
  if (!isBuiltinId(id))
    throw new PersonaLibraryError(`"${id}" is not a built-in persona`, "NOT_FOUND");
  const lib = libraryBlock(cfg);
  if (lib.overrides) delete lib.overrides[id];
  tidy(cfg);
  return effectiveBuiltin(readPersonaLibrary(cfg), id)!;
}

function clearReferences(lib: VoicePersonaLibrary, id: string) {
  if (lib.defaultPersonaId === id) delete lib.defaultPersonaId;
  if (lib.channelDefaults)
    for (const [k, v] of Object.entries(lib.channelDefaults))
      if (v === id) delete lib.channelDefaults[k];
}

/** Any persona by id: library first, then the first agent set that has it. */
export function findAnyPersona(cfg: InfinibotConfig, id: string): VoicePersona | undefined {
  const fromLib = libraryPersona(cfg, id);
  if (fromLib) return fromLib;
  for (const a of agentsOf(cfg)) {
    const hit = listAgentVoicePersonas(cfg, a.id).personas.find((p) => p.id === id);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Defaults: `channelDefaults` (provider id → persona id, null clears),
 * `defaultPersonaId` (null clears) and `agentActive` (agent id → persona id:
 * that agent's active persona; an agent on suggested seeds gets them saved
 * first so the choice sticks).
 */
export function setLibraryDefaults(
  cfg: InfinibotConfig,
  input: {
    channelDefaults?: Record<string, string | null>;
    defaultPersonaId?: string | null;
    agentActive?: Record<string, string>;
  },
): void {
  const lib = libraryBlock(cfg);
  if (input.channelDefaults) {
    const next = { ...lib.channelDefaults };
    for (const [rawKey, v] of Object.entries(input.channelDefaults)) {
      const key = rawKey.trim().slice(0, 40);
      if (!/^[\w.:-]+$/.test(key)) throw new PersonaLibraryError(`bad channel id "${rawKey}"`);
      if (v === null || v === "") delete next[key];
      else {
        const found = findAnyPersona(cfg, v);
        if (!found) throw new PersonaLibraryError(`unknown persona "${v}"`, "NOT_FOUND");
        next[key] = v;
      }
    }
    lib.channelDefaults = next;
  }
  if (input.defaultPersonaId !== undefined) {
    if (!input.defaultPersonaId) delete lib.defaultPersonaId;
    else if (!libraryPersona(cfg, input.defaultPersonaId))
      throw new PersonaLibraryError(
        "the default persona must be a built-in or custom persona",
        "NOT_FOUND",
      );
    else lib.defaultPersonaId = input.defaultPersonaId;
  }
  for (const [agentId, personaId] of Object.entries(input.agentActive ?? {})) {
    const agent = agentsOf(cfg).find((a) => a.id === agentId);
    if (!agent) throw new PersonaLibraryError(`unknown agent "${agentId}"`, "NOT_FOUND");
    const set = listAgentVoicePersonas(cfg, agentId);
    const inSet = set.personas.some((p) => p.id === personaId);
    if (!inSet && !libraryPersona(cfg, personaId))
      throw new PersonaLibraryError(`unknown persona "${personaId}"`, "NOT_FOUND");
    const v = { ...agent.voice } as Record<string, unknown>;
    if (!Array.isArray(v.personas)) {
      v.personas =
        set.source === "suggested"
          ? set.personas
          : suggestedPersonasFor(agentId, agentDisplayName(agent));
    }
    v.activePersonaId = personaId;
    agent.voice = v;
  }
  tidy(cfg);
}
