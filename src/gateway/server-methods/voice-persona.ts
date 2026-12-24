/**
 * Voice Persona RPCs (Agents › Voice tab, Voice page call settings):
 *
 *   voice.persona.presets   the one-click presets library (+ sample lines)
 *   voice.persona.get       an agent's persona set, active persona, options,
 *                           and the voices it can bind (Chatterbox + Kokoro)
 *   voice.persona.set       save the set / active persona / options
 *   voice.persona.setActive one-tap switch (mid-call too); saves a suggested
 *                           set the first time so the switch sticks
 *   voice.persona.preview   speak a sample line in the persona's voice
 *   voice.persona.draft     "Generate with AI": a persona from plain words
 *   voice.persona.test      answer one question as the persona on a chosen
 *                           brain (gateway model or CLI backend)
 *   voice.persona.seed      save suggested personas for agents that have none
 *                           (never overwrites one the user set)
 *
 * Persona library (Voice page › Personas, persona-library.ts):
 *
 *   voice.persona.library            every persona (built-in, custom, agent-
 *                                    owned) + defaults, agents, channels, voices
 *   voice.persona.library.save       create / edit / rename (ids never change)
 *   voice.persona.library.duplicate  a custom copy of any persona
 *   voice.persona.library.delete     custom / agent-owned only
 *   voice.persona.library.reset      a built-in back to its stock version
 *   voice.persona.library.defaults   active persona per agent, per-channel
 *                                    defaults, the library default
 *   voice.persona.promptPreview      the exact persona text a live call's
 *                                    voice prompt gets (same resolver)
 *
 * Personas live in each agent's config entry (agents.list[].voice); writes go
 * through writeConfigFile (agents.* hot-reloads). Nothing here reads keys.
 */

import { randomUUID } from "node:crypto";

import {
  loadConfig,
  parseConfigJson5,
  readConfigFileSnapshot,
  writeConfigFile,
} from "../../config/config.js";
import type { InfinibotConfig } from "../../config/types.infinibot.js";
import { VoicePersonaSchema } from "../../config/zod-schema.agent-runtime.js";
import { proxyMethodsToMaster } from "../../federation/satellite-context.js";
import {
  defaultPersonaComplete,
  type PersonaRewriteComplete,
} from "../voice/persona/persona-enforce.js";
import {
  VOICE_PERSONA_PRESETS,
  getVoicePersonaPreset,
  personaFromPreset,
  suggestedPersonasFor,
} from "../voice/persona/persona-presets.js";
import {
  gatePersonaForAudience,
  isPrivateOnlyPersona,
  PRIVATE_PERSONA_LABEL,
} from "../voice/persona/persona-audience.js";
import {
  libraryPersona,
  listAgentVoicePersonas,
  normalizeVoicePersona,
  readPersonaLibrary,
  resolvePersonaVoice,
  renderVoicePersonaBlock,
  resolveVoicePersona,
  slugifyPersonaId,
} from "../voice/persona/persona-resolve.js";
import {
  PersonaLibraryError,
  deleteLibraryPersona,
  duplicateLibraryPersona,
  listPersonaLibrary,
  resetBuiltinPersona,
  saveLibraryPersona,
  setLibraryDefaults,
  type LibraryEntryKind,
} from "../voice/persona/persona-library.js";
import { listPersonaVoices, synthesizePersonaSpeech } from "../voice/persona/persona-tts.js";
import type {
  ResolvedVoicePersona,
  VoicePersona,
  VoicePersonaRewriteMode,
} from "../voice/persona/persona-types.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";

export const VOICE_PERSONA_READ_METHODS = [
  "voice.persona.presets",
  "voice.persona.get",
  "voice.persona.library",
  "voice.persona.promptPreview",
  "voice.persona.rewriter.status",
] as const;
export const VOICE_PERSONA_WRITE_METHODS = [
  "voice.persona.set",
  "voice.persona.setActive",
  "voice.persona.preview",
  "voice.persona.draft",
  "voice.persona.test",
  "voice.persona.seed",
  "voice.persona.library.save",
  "voice.persona.library.duplicate",
  "voice.persona.library.delete",
  "voice.persona.library.reset",
  "voice.persona.library.defaults",
  "voice.persona.rewriter.test",
  "voice.persona.rewriter.pull",
  "voice.persona.rewriter.warm",
] as const;

const MAX_PERSONAS = 16;
const PREVIEW_MAX_CHARS = 260;

type AgentEntry = {
  id: string;
  name?: string;
  identity?: { name?: string };
  voice?: Record<string, unknown>;
};

// ── deps (tests swap them) ─────────────────────────────────────────────────────

export type VoicePersonaRpcDeps = {
  readConfig: () => Promise<InfinibotConfig>;
  writeConfig: (cfg: InfinibotConfig) => Promise<void>;
  loadConfig: () => InfinibotConfig;
  complete: (agentId: string) => Promise<PersonaRewriteComplete>;
  speak: typeof synthesizePersonaSpeech;
  voices: typeof listPersonaVoices;
  runTurn: (
    req: import("../voice/voice-llm-turn.js").VoiceLlmTurnRequest,
  ) => Promise<import("../voice/voice-llm-turn.js").VoiceLlmTurnResult>;
  /** Per-sentence style rewrite call for these settings (rewriter RPCs). */
  styleRewrite: (
    settings: import("../voice/persona/persona-types.js").VoicePersonaRewriter,
    agentId: string,
  ) => Promise<import("../voice/persona/persona-rewriter.js").RewriteSentenceFn>;
  fetch: typeof fetch;
};

async function readRawConfig(): Promise<InfinibotConfig> {
  const snapshot = await readConfigFileSnapshot();
  const parsed = parseConfigJson5(snapshot.raw ?? "{}");
  return parsed.ok && parsed.parsed && typeof parsed.parsed === "object"
    ? (parsed.parsed as InfinibotConfig)
    : ({} as InfinibotConfig);
}

const defaults: VoicePersonaRpcDeps = {
  readConfig: readRawConfig,
  writeConfig: (cfg) => writeConfigFile(cfg),
  loadConfig: () => loadConfig(),
  complete: (agentId) => defaultPersonaComplete(agentId),
  speak: synthesizePersonaSpeech,
  voices: listPersonaVoices,
  runTurn: async (req) => (await import("../voice/voice-llm-turn.js")).runVoiceLlmTurn(req),
  styleRewrite: async (settings, agentId) =>
    (await import("../voice/persona/persona-rewriter.js")).rewriteFnFor(settings, agentId),
  fetch: (...a) => fetch(...a),
};
let deps: VoicePersonaRpcDeps = defaults;
export function __setVoicePersonaDepsForTests(d: Partial<VoicePersonaRpcDeps> | null): void {
  deps = d ? { ...defaults, ...d } : defaults;
}

// ── helpers ────────────────────────────────────────────────────────────────────

function bad(respond: RespondFn, message: string, code = "INVALID_REQUEST") {
  respond(false, undefined, { code, message });
}

function agentsOf(cfg: InfinibotConfig): AgentEntry[] {
  const list = (cfg.agents as { list?: unknown } | undefined)?.list;
  return Array.isArray(list) ? (list as AgentEntry[]) : [];
}

function findAgent(cfg: InfinibotConfig, id: string): AgentEntry | undefined {
  return agentsOf(cfg).find((a) => a?.id === id);
}

const agentName = (a: AgentEntry | undefined) =>
  a?.identity?.name?.trim() || a?.name?.trim() || a?.id;

/** Validate + normalize a persona list (unique ids). Returns an error string on failure. */
export function cleanPersonaList(raw: unknown): VoicePersona[] | string {
  if (!Array.isArray(raw)) return "personas must be a list";
  if (raw.length > MAX_PERSONAS) return `at most ${MAX_PERSONAS} personas per agent`;
  const seen = new Set<string>();
  const out: VoicePersona[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = normalizeVoicePersona(raw[i], `persona-${i + 1}`);
    let id = p.id;
    for (let n = 2; seen.has(id); n++) id = `${p.id}-${n}`;
    seen.add(id);
    const persona = { ...p, id };
    const check = VoicePersonaSchema.safeParse(persona);
    if (!check.success) {
      return `persona "${persona.name}": ${check.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`;
    }
    out.push(persona);
  }
  return out;
}

function stripUndefined<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

async function saveAgentVoice(
  agentId: string,
  patch: {
    personas?: VoicePersona[];
    activePersonaId?: string;
    personaEnabled?: boolean;
    personaInChat?: boolean;
    personaRewrite?: VoicePersonaRewriteMode;
  },
): Promise<AgentEntry["voice"]> {
  const cfg = await deps.readConfig();
  const entry = findAgent(cfg, agentId);
  if (!entry) throw Object.assign(new Error(`unknown agent "${agentId}"`), { code: "NOT_FOUND" });
  const voice = { ...entry.voice, ...stripUndefined({ ...patch }) } as Record<string, unknown>;
  const personas = (voice.personas as VoicePersona[] | undefined) ?? [];
  if (
    voice.activePersonaId &&
    !personas.some((p) => p.id === voice.activePersonaId) &&
    !libraryPersona(cfg, String(voice.activePersonaId))
  ) {
    voice.activePersonaId = personas[0]?.id;
    if (!voice.activePersonaId) delete voice.activePersonaId;
  }
  entry.voice = voice;
  await deps.writeConfig(cfg);
  return voice;
}

function viewOf(cfg: InfinibotConfig, agentId: string) {
  const entry = findAgent(cfg, agentId);
  const set = listAgentVoicePersonas(cfg, agentId);
  const v = (entry?.voice ?? {}) as Record<string, unknown>;
  const active = resolveVoicePersona(cfg, agentId);
  return {
    agentId,
    agentName: agentName(entry) ?? agentId,
    exists: Boolean(entry),
    personas: set.personas,
    activePersonaId: active?.persona.id ?? set.activePersonaId ?? set.personas[0]?.id ?? null,
    source: set.source,
    enabled: v.personaEnabled !== false,
    inChat: v.personaInChat === true,
    rewrite: (v.personaRewrite as VoicePersonaRewriteMode | undefined) ?? "filter",
    /** The user's own voice (Setup › Voice): what every persona uses by default. */
    userVoice: resolvePersonaVoice(cfg, undefined),
    /** The voice each persona really speaks with (own voice only in custom mode). */
    resolvedVoices: Object.fromEntries(
      set.personas.map((p) => [p.id, resolvePersonaVoice(cfg, p)]),
    ),

    /** Private-only (18+) personas: owner's private voice + app chat only. */
    privatePersonaIds: set.personas.filter((p) => isPrivateOnlyPersona(p)).map((p) => p.id),
    privateLabel: PRIVATE_PERSONA_LABEL,
  };
}

/** Pull the first JSON object out of a model reply. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const PRESET_HINTS: Array<[RegExp, string]> = [
  [/\b(?:hood|street|homie|block|slang|urban|gangsta|g\b|bro)\b/i, "street"],
  [/\b(?:butler|jarvis|formal|british|alfred|polite|sir)\b/i, "butler"],
  [/\b(?:hype|coach|motivat|energy|pump)\b/i, "hype"],
  [/\b(?:dry|deadpan|sarcas|witty)\b/i, "dry"],
  [/\b(?:mentor|teacher|patient|warm|kind)\b/i, "mentor"],
  [/\b(?:calm|operator|mission|control|steady|pilot)\b/i, "operator"],
  [/\b(?:funny|goofy|joke|sidekick|silly|playful)\b/i, "sidekick"],
  [/\b(?:executive|ceo|business|boardroom|corporate)\b/i, "executive"],
];

/** No model available: the closest preset with the description as its card. */
export function heuristicDraft(description: string): VoicePersona {
  const hit = PRESET_HINTS.find(([re]) => re.test(description));
  const base = personaFromPreset(hit?.[1] ?? "mentor");
  const name =
    description
      .split(/[.,;\n]/)[0]
      .trim()
      .slice(0, 40) || base.name;
  return {
    ...base,
    id: slugifyPersonaId(name),
    name,
    presetId: base.presetId,
    card: description.slice(0, 900),
  };
}

export const DRAFT_SYSTEM = [
  "You design voice personas for a voice assistant. Given a plain-words description, output ONE JSON object only (no prose) with:",
  '{"name": string (2-4 words), "card": string (2-3 sentences: who the character is and how they talk),',
  ' "style": {"casual": 0-100, "humor": 0-100, "chatty": 0-100, "slang": 0-100, "pacing": "slow"|"steady"|"quick", "sentenceLength": "short"|"medium"},',
  ' "rules": [up to 5 short speaking rules], "catchphrases": [up to 4], "avoid": [up to 6 words or phrases],',
  ' "greeting": string, "signOff": string, "language": string, "accent": string,',
  ' "tone": one of "neutral","street","formal","hype","dry","warm","calm","funny","exec"}',
  "Respectful always: no slurs, no mocking stereotypes, no profanity aimed at anyone. The persona only changes wording; it never overrides safety rules.",
].join("\n");

/** Read the raw config, apply a library edit, write it, answer with the new library. */
async function libraryWrite(
  respond: RespondFn,
  edit: (cfg: InfinibotConfig) => Record<string, unknown>,
): Promise<void> {
  try {
    const cfg = await deps.readConfig();
    const extra = edit(cfg);
    await deps.writeConfig(cfg);
    respond(true, { ...extra, ...listPersonaLibrary(cfg) });
  } catch (err) {
    const code =
      err instanceof PersonaLibraryError
        ? err.code
        : ((err as { code?: string }).code ?? "UNAVAILABLE");
    bad(respond, (err as Error).message, code);
  }
}

// ── handlers ───────────────────────────────────────────────────────────────────

const handlers: GatewayRequestHandlers = {
  "voice.persona.presets": async ({ respond }) => {
    respond(true, {
      presets: VOICE_PERSONA_PRESETS.map((p) => ({ ...p })),
    });
  },

  "voice.persona.get": async ({ params, respond }) => {
    const agentId = String((params as { agentId?: unknown })?.agentId ?? "").trim();
    if (!agentId) return bad(respond, "agentId required");
    const cfg = deps.loadConfig();
    const view = viewOf(cfg, agentId);
    const voices =
      (params as { voices?: unknown })?.voices === false ? undefined : await deps.voices();
    respond(true, { ...view, ...(voices ? { voices } : {}) });
  },

  "voice.persona.set": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const agentId = String(p.agentId ?? "").trim();
    if (!agentId) return bad(respond, "agentId required");
    let personas: VoicePersona[] | undefined;
    if (p.personas !== undefined) {
      const cleaned = cleanPersonaList(p.personas);
      if (typeof cleaned === "string") return bad(respond, cleaned);
      personas = cleaned;
    }
    const rewrite =
      p.rewrite === "off" || p.rewrite === "filter" || p.rewrite === "llm"
        ? (p.rewrite as VoicePersonaRewriteMode)
        : undefined;
    try {
      // Options changed on a suggested (unsaved) set: save the set with them.
      let set = personas;
      if (!set) {
        const cur = listAgentVoicePersonas(deps.loadConfig(), agentId);
        if (cur.source === "suggested") set = cur.personas;
      }
      await saveAgentVoice(agentId, {
        ...(set ? { personas: set } : {}),
        activePersonaId: typeof p.activePersonaId === "string" ? p.activePersonaId : undefined,
        personaEnabled: typeof p.enabled === "boolean" ? p.enabled : undefined,
        personaInChat: typeof p.inChat === "boolean" ? p.inChat : undefined,
        personaRewrite: rewrite,
      });
      respond(true, viewOf(await deps.readConfig(), agentId));
    } catch (err) {
      bad(respond, (err as Error).message, (err as { code?: string }).code ?? "UNAVAILABLE");
    }
  },

  "voice.persona.setActive": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const agentId = String(p.agentId ?? "").trim();
    const personaId = String(p.personaId ?? "").trim();
    if (!agentId || !personaId) return bad(respond, "agentId and personaId required");
    const live = deps.loadConfig();
    const cur = listAgentVoicePersonas(live, agentId);
    let personas = cur.personas;
    const libCustom = readPersonaLibrary(live).custom.some((x) => x.id === personaId);
    // A preset not in the set yet: one tap adds it. A custom library persona
    // is used by reference (edits in the library keep applying).
    if (!personas.some((x) => x.id === personaId) && !libCustom) {
      if (!getVoicePersonaPreset(personaId))
        return bad(respond, `unknown persona "${personaId}"`, "NOT_FOUND");
      personas = [...personas, personaFromPreset(personaId)];
    }
    try {
      await saveAgentVoice(agentId, {
        ...(cur.source !== "config" || personas !== cur.personas ? { personas } : {}),
        activePersonaId: personaId,
      });
      // A mid-call switch on a channel that has its own default moves that
      // default too, so the switch is what the next reply speaks.
      const channel = typeof p.channel === "string" ? p.channel.trim() : "";
      if (channel) {
        const cfg = await deps.readConfig();
        if (readPersonaLibrary(cfg).channelDefaults[channel]) {
          setLibraryDefaults(cfg, { channelDefaults: { [channel]: personaId } });
          await deps.writeConfig(cfg);
        }
      }
      respond(true, viewOf(await deps.readConfig(), agentId));
    } catch (err) {
      bad(respond, (err as Error).message, (err as { code?: string }).code ?? "UNAVAILABLE");
    }
  },

  "voice.persona.preview": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    let persona: VoicePersona | undefined;
    if (p.persona && typeof p.persona === "object") persona = normalizeVoicePersona(p.persona);
    else if (typeof p.presetId === "string") persona = getVoicePersonaPreset(p.presetId);
    else if (typeof p.agentId === "string") {
      persona = resolveVoicePersona(
        deps.loadConfig(),
        p.agentId,
        typeof p.personaId === "string" ? p.personaId : undefined,
      )?.persona;
    }
    const preset = persona?.presetId ? getVoicePersonaPreset(persona.presetId) : undefined;
    const text = (
      typeof p.text === "string" && p.text.trim()
        ? p.text.trim()
        : (preset?.sample ?? persona?.greeting ?? "Hi, this is how I sound on a call.")
    ).slice(0, PREVIEW_MAX_CHARS);
    try {
      const r = await deps.speak(text, persona, {
        format: p.format === "wav" ? "wav" : "mp3",
        cfg: deps.loadConfig(),
      });
      respond(true, {
        text,
        mime: r.mime,
        engine: r.engine,
        voice: r.voice ?? null,
        voiceMode: r.voiceMode ?? "user",
        fellBack: r.fellBack,
        notes: r.errors,
        audioBase64: r.audio.toString("base64"),
      });
    } catch (err) {
      bad(respond, (err as Error).message, "UNAVAILABLE");
    }
  },

  "voice.persona.draft": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const description = String(p.description ?? "")
      .trim()
      .slice(0, 1200);
    if (description.length < 3) return bad(respond, "describe the character in a few words");
    const agentId = typeof p.agentId === "string" && p.agentId ? p.agentId : "main";
    let source: "ai" | "preset" = "preset";
    let persona = heuristicDraft(description);
    let note: string | undefined;
    try {
      const complete = await deps.complete(agentId);
      const out = await complete(DRAFT_SYSTEM, description);
      const obj = parseJsonObject(out);
      if (obj) {
        const drafted = normalizeVoicePersona({ ...obj, id: obj.name }, "persona");
        // The closest preset's voice is only a suggestion; the draft speaks
        // with the user's voice until they choose a custom one.
        const { tts: _ownVoice, ...style } = drafted;
        persona = {
          ...style,
          voiceMode: "user",
          ...(persona.suggestedTts ? { suggestedTts: persona.suggestedTts } : {}),
          presetId: persona.presetId,
        };
        source = "ai";
      } else note = "The model did not return a persona; started from the closest preset.";
    } catch (err) {
      note = `No model available (${(err as Error).message}); started from the closest preset.`;
    }
    respond(true, { persona, source, ...(note ? { note } : {}) });
  },

  "voice.persona.test": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const agentId = String(p.agentId ?? "main").trim() || "main";
    const message = String(p.message ?? "")
      .trim()
      .slice(0, 500);
    if (!message) return bad(respond, "message required");
    const cfg = deps.loadConfig();
    let persona: ResolvedVoicePersona | null;
    if (p.persona && typeof p.persona === "object") {
      persona = {
        agentId,
        persona: normalizeVoicePersona(p.persona),
        source: "config",
        rewrite: "filter",
        inChat: false,
      };
    } else if (typeof p.presetId === "string" && getVoicePersonaPreset(p.presetId)) {
      persona = {
        agentId,
        persona: personaFromPreset(p.presetId),
        source: "config",
        rewrite: "filter",
        inChat: false,
      };
    } else {
      persona = resolveVoicePersona(
        cfg,
        agentId,
        typeof p.personaId === "string" ? p.personaId : undefined,
      );
    }
    if (persona && (p.rewrite === "off" || p.rewrite === "llm" || p.rewrite === "filter")) {
      persona = { ...persona, rewrite: p.rewrite };
    }
    const { isVoiceLlmBackend, withVoiceModel } = await import("../voice/voice-llm-turn.js");
    const backend = isVoiceLlmBackend(p.backend) ? p.backend : "gateway";
    const model = typeof p.model === "string" && p.model.trim() ? p.model.trim() : undefined;
    let text = "";
    try {
      const base: import("../voice/voice-llm-turn.js").VoiceLlmTurnRequest = {
        agentId,
        backend,
        message,
        callKey: `persona-test-${randomUUID().slice(0, 8)}`,
        provider: "persona-test",
        // A test call is a guest call unless asked otherwise: no owner tools.
        callerIsOwner: p.asOwner === true,
        mode: backend === "gateway" ? "auto" : undefined,
        voicePersona: persona,
        onDelta: (t) => (text += t),
      };
      // A picked brain answers like the Voice page picker (CLI models via the agent).
      const res = await deps.runTurn(
        model && backend === "gateway" ? withVoiceModel(base, model) : base,
      );
      respond(true, {
        agentId,
        backend,
        model: res.timings?.model ?? model ?? null,
        persona: persona ? { id: persona.persona.id, name: persona.persona.name } : null,
        question: message,
        reply: res.text || text,
        firstTokenMs: res.firstTokenMs,
        totalMs: res.totalMs,
        path: res.timings?.path ?? null,
      });
    } catch (err) {
      bad(respond, (err as Error).message, "UNAVAILABLE");
    }
  },

  "voice.persona.library": async ({ params, respond }) => {
    const cfg = deps.loadConfig();
    const voices =
      (params as { voices?: unknown })?.voices === false ? undefined : await deps.voices();
    respond(true, {
      ...listPersonaLibrary(cfg),
      userVoice: resolvePersonaVoice(cfg, undefined),
      ...(voices ? { voices } : {}),
    });
  },

  "voice.persona.library.save": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const kind = p.kind as LibraryEntryKind;
    if (kind !== "builtin" && kind !== "custom" && kind !== "agent")
      return bad(respond, 'kind must be "builtin", "custom" or "agent"');
    if (!p.persona || typeof p.persona !== "object") return bad(respond, "persona required");
    await libraryWrite(respond, (cfg) => {
      const saved = saveLibraryPersona(cfg, {
        kind,
        id: typeof p.id === "string" ? p.id : undefined,
        agentId: typeof p.agentId === "string" ? p.agentId : undefined,
        persona: p.persona,
      });
      const check = VoicePersonaSchema.safeParse(saved);
      if (!check.success) {
        throw new PersonaLibraryError(
          check.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; "),
        );
      }
      return { saved };
    });
  },

  "voice.persona.library.duplicate": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const id = String(p.id ?? "").trim();
    if (!id) return bad(respond, "id required");
    await libraryWrite(respond, (cfg) => ({
      saved: duplicateLibraryPersona(cfg, id, typeof p.name === "string" ? p.name : undefined),
    }));
  },

  "voice.persona.library.delete": async ({ params, respond }) => {
    const id = String((params as { id?: unknown })?.id ?? "").trim();
    if (!id) return bad(respond, "id required");
    await libraryWrite(respond, (cfg) => deleteLibraryPersona(cfg, id));
  },

  "voice.persona.library.reset": async ({ params, respond }) => {
    const id = String((params as { id?: unknown })?.id ?? "").trim();
    if (!id) return bad(respond, "id required");
    await libraryWrite(respond, (cfg) => ({ saved: resetBuiltinPersona(cfg, id) }));
  },

  "voice.persona.library.defaults": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const rec = (v: unknown) =>
      v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    const channelDefaults = rec(p.channelDefaults);
    const agentActive = rec(p.agentActive);
    await libraryWrite(respond, (cfg) => {
      setLibraryDefaults(cfg, {
        ...(channelDefaults
          ? {
              channelDefaults: Object.fromEntries(
                Object.entries(channelDefaults).map(([k, v]) => [
                  k,
                  typeof v === "string" ? v : null,
                ]),
              ),
            }
          : {}),
        ...(p.defaultPersonaId === null || typeof p.defaultPersonaId === "string"
          ? { defaultPersonaId: p.defaultPersonaId as string | null }
          : {}),
        ...(agentActive
          ? {
              agentActive: Object.fromEntries(
                Object.entries(agentActive).filter(([, v]) => typeof v === "string"),
              ) as Record<string, string>,
            }
          : {}),
      });
      return {};
    });
  },

  "voice.persona.promptPreview": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const agentId = String(p.agentId ?? "main").trim() || "main";
    const channel = typeof p.channel === "string" && p.channel.trim() ? p.channel.trim() : "local";
    const { voiceTurnSystemPrompt, voiceTurnNote } = await import("../voice/voice-llm-turn.js");
    // The same call a live turn makes (resolveTurnPersona in voice-llm-turn.ts:
    // agent, mid-call pick, channel = voice provider id) and the same prompt
    // builder, so this is exactly the persona text the voice model gets.
    // Owner on a one-to-one call: the same audience gate a live turn applies
    // (private-only personas drop on shared providers such as Discord rooms).
    const persona = gatePersonaForAudience(
      resolveVoicePersona(
        deps.loadConfig(),
        agentId,
        typeof p.personaId === "string" && p.personaId ? p.personaId : undefined,
        channel,
      ),
      { surface: "voice", callerIsOwner: true, provider: channel },
    );
    const req = { callerIsOwner: true, provider: channel, voicePersona: persona };
    respond(true, {
      agentId,
      channel,
      persona: persona
        ? { id: persona.persona.id, name: persona.persona.name, source: persona.source }
        : null,
      systemPrompt: voiceTurnSystemPrompt(req),
      turnNote: voiceTurnNote(req),
      personaBlock: renderVoicePersonaBlock(persona),
    });
  },

  "voice.persona.seed": async ({ params, respond }) => {
    const only = (params as { agentIds?: unknown })?.agentIds;
    const wanted = Array.isArray(only) ? new Set(only.map(String)) : null;
    const cfg = await deps.readConfig();
    const seeded: Array<{ agentId: string; personas: string[] }> = [];
    const skipped: string[] = [];
    for (const a of agentsOf(cfg)) {
      if (!a?.id || (wanted && !wanted.has(a.id))) continue;
      const v = (a.voice ?? {}) as Record<string, unknown>;
      // Never overwrite: an agent with any saved persona set (even empty) keeps it.
      if (Array.isArray(v.personas)) {
        skipped.push(a.id);
        continue;
      }
      const set = suggestedPersonasFor(a.id, agentName(a));
      if (!set.length) continue;
      a.voice = { ...v, personas: set, activePersonaId: set[0].id };
      seeded.push({ agentId: a.id, personas: set.map((x) => x.id) });
    }
    if (seeded.length && (params as { dryRun?: unknown })?.dryRun !== true)
      await deps.writeConfig(cfg);
    respond(true, { seeded, skipped, dryRun: (params as { dryRun?: unknown })?.dryRun === true });
  },
};

// ── local style rewriter (18+ / private personas) ───────────────────────────

type PullState = {
  model: string;
  status: string;
  completed?: number;
  total?: number;
  error?: string;
  done: boolean;
  at: number;
};
let pullState: PullState | null = null;

/** The persona a rewriter RPC is about: an unsaved draft from the editor, or a saved one by id. */
function rewriterPersona(p: Record<string, unknown>): VoicePersona | undefined {
  if (p.persona && typeof p.persona === "object") return normalizeVoicePersona(p.persona);
  const id = typeof p.personaId === "string" ? p.personaId : "";
  const agentId = String(p.agentId ?? "main");
  const cfg = deps.loadConfig();
  return (
    listAgentVoicePersonas(cfg, agentId).personas.find((x) => x.id === id) ??
    libraryPersona(cfg, id)
  );
}

Object.assign(handlers, {
  "voice.persona.rewriter.status": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const rw = await import("../voice/persona/persona-rewriter.js");
    const { DEFAULT_REWRITER_MODEL } = await import("../voice/persona/persona-presets.js");
    const [ollama, registry] = await Promise.all([
      rw.ollamaInstalled(undefined, deps.fetch),
      rw.listRewriterModels(),
    ]);
    // Ollama rows carry sizes; the registry adds llama.cpp / vLLM runtimes.
    const models = [
      ...ollama.models,
      ...registry.models.filter(
        (m) => !ollama.models.some((o) => o.model === m.model) && m.runtime !== "ollama",
      ),
    ];
    const persona = rewriterPersona(p);
    respond(true, {
      runtimeUp: ollama.up || registry.runtimeUp,
      ollamaUp: ollama.up,
      models,
      defaultModel: DEFAULT_REWRITER_MODEL,
      defaultInstalled: ollama.models.some((m) => m.model === DEFAULT_REWRITER_MODEL),
      chatterboxOnGpu: rw.chatterboxOnGpu(deps.loadConfig()),
      eligible: persona ? isPrivateOnlyPersona(persona) : false,
      settings: persona ? rw.personaRewriterSettings(persona) : null,
      last: persona ? (rw.rewriterLastStats(persona.id)[0] ?? null) : null,
      pull: pullState,
    });
  },

  "voice.persona.rewriter.test": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const text = typeof p.text === "string" ? p.text.trim().slice(0, 600) : "";
    if (!text) return bad(respond, "type a sentence to test");
    const persona = rewriterPersona(p);
    if (!persona) return bad(respond, "persona not found", "NOT_FOUND");
    if (!isPrivateOnlyPersona(persona)) {
      return bad(respond, "The style rewriter is only for 18+ / private personas.");
    }
    const rw = await import("../voice/persona/persona-rewriter.js");
    const { normalizePersonaRewriter } = await import("../voice/persona/persona-resolve.js");
    const base = normalizePersonaRewriter(p.rewriter) ?? rw.personaRewriterSettings(persona);
    // Testing a rewriter that is off tries the local model with these settings.
    const settings = { ...base, mode: base.mode === "off" ? ("local" as const) : base.mode };
    const agentId = String(p.agentId ?? "main");
    const log: string[] = [];
    try {
      const fn = await deps.styleRewrite(settings, agentId);
      const r = await rw.rewriteReply(text, persona, settings, fn, (l) => {
        log.push(l);
        console.log(l);
      });
      respond(true, {
        original: text,
        rewritten: r.text,
        mode: settings.mode,
        model: settings.mode === "local" ? settings.model : "voice brain",
        device: settings.device,
        budgetMs: settings.budgetMs,
        firstSentenceAddedMs: r.firstSentenceAddedMs,
        totalMs: r.totalMs,
        sentences: r.sentences,
        log,
      });
    } catch (err) {
      bad(
        respond,
        `rewriter test failed: ${String((err as Error)?.message ?? err)}`,
        "UNAVAILABLE",
      );
    }
  },

  "voice.persona.rewriter.warm": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const persona = rewriterPersona(p);
    if (!persona || !isPrivateOnlyPersona(persona)) {
      return bad(respond, "The style rewriter is only for 18+ / private personas.");
    }
    const rw = await import("../voice/persona/persona-rewriter.js");
    const settings = rw.personaRewriterSettings(persona);
    const started = Date.now();
    const target = await rw.resolveLocalRewriterTarget(settings);
    const ok = await rw.prewarmLocalRewriter(target, deps.fetch);
    respond(true, { ok, model: target.model, ms: Date.now() - started });
  },

  "voice.persona.rewriter.pull": async ({ params, respond }) => {
    const { DEFAULT_REWRITER_MODEL } = await import("../voice/persona/persona-presets.js");
    const model = String((params as { model?: unknown })?.model ?? DEFAULT_REWRITER_MODEL).trim();
    if (!/^[\w.\-/:]{1,160}$/.test(model)) return bad(respond, "invalid model name");
    if (pullState && !pullState.done) {
      return respond(true, { started: false, pull: pullState });
    }
    // Disk guard: a pull never fills the disk (small rewriter models are ~1-2 GB).
    try {
      const { statfs } = await import("node:fs/promises");
      const st = await statfs("/");
      const freeGb = (st.bavail * st.bsize) / 1e9;
      if (freeGb < 4) {
        return bad(
          respond,
          `Not enough disk space to download a model (${freeGb.toFixed(1)} GB free).`,
        );
      }
    } catch {
      /* unknown: try anyway */
    }
    pullState = { model, status: "starting", done: false, at: Date.now() };
    const state = pullState;
    void (async () => {
      try {
        const res = await deps.fetch("http://127.0.0.1:11434/api/pull", {
          method: "POST",
          body: JSON.stringify({ model, stream: true }),
        });
        if (!res.ok || !res.body) throw new Error(`ollama ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            const ev = JSON.parse(line) as {
              status?: string;
              completed?: number;
              total?: number;
              error?: string;
            };
            if (ev.error) throw new Error(ev.error);
            Object.assign(state, {
              status: ev.status ?? state.status,
              ...(ev.total ? { total: ev.total, completed: ev.completed ?? 0 } : {}),
              at: Date.now(),
            });
          }
        }
        Object.assign(state, { status: "success", done: true, at: Date.now() });
      } catch (err) {
        Object.assign(state, {
          status: "failed",
          error: String((err as Error)?.message ?? err),
          done: true,
          at: Date.now(),
        });
      }
    })();
    respond(true, { started: true, pull: state });
  },
} satisfies GatewayRequestHandlers);

export const voicePersonaHandlers = proxyMethodsToMaster(handlers, [
  ...VOICE_PERSONA_READ_METHODS,
  ...VOICE_PERSONA_WRITE_METHODS,
]);
