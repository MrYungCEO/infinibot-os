/**
 * Persona library (Voice page › Personas): listing, create / duplicate /
 * rename / delete / reset, defaults (active per agent, per channel, library
 * default), and the end-to-end proof that a live voice turn's model prompt
 * carries the EDITED persona.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import { VoicePersonaSchema } from "../../../config/zod-schema.agent-runtime.js";
import { InfinibotSchema } from "../../../config/zod-schema.js";
import {
  deleteLibraryPersona,
  duplicateLibraryPersona,
  listPersonaLibrary,
  resetBuiltinPersona,
  saveLibraryPersona,
  setLibraryDefaults,
} from "./persona-library.js";
import { VOICE_PERSONA_PRESETS, personaFromPreset } from "./persona-presets.js";
import {
  renderVoicePersonaBlock,
  resolvePersonaVoice,
  resolveVoicePersona,
  voicePersonaCliNote,
} from "./persona-resolve.js";
import { privateTestPersona } from "./persona.test-helpers.js";
import { VOICE_PERSONA_ICONS } from "./persona-types.js";

let liveCfg: InfinibotConfig = {} as InfinibotConfig;
vi.mock("../../../config/config.js", async (orig) => ({
  ...(await orig<typeof import("../../../config/config.js")>()),
  loadConfig: () => liveCfg,
}));

function baseCfg(): InfinibotConfig {
  return {
    agents: {
      list: [
        { id: "main", name: "InfiniBot" },
        {
          id: "acme-ceo",
          name: "Acme CEO",
          voice: {
            personas: [personaFromPreset("mentor"), personaFromPreset("street")],
            activePersonaId: "street",
          },
        },
        {
          id: "writer",
          voice: {
            personas: [
              {
                ...personaFromPreset("dry"),
                id: "night-owl",
                name: "Night Owl",
                presetId: undefined,
              },
            ],
            activePersonaId: "night-owl",
          },
        },
      ],
    },
  } as unknown as InfinibotConfig;
}

const lib = (cfg: InfinibotConfig) =>
  (cfg.voice as { personaLibrary?: Record<string, unknown> } | undefined)?.personaLibrary;

describe("persona library listing", () => {
  it("shows every built-in, custom and agent-owned persona with usage", () => {
    const cfg = baseCfg();
    saveLibraryPersona(cfg, {
      kind: "custom",
      persona: { name: "Bay Area Uncle", card: "Wise uncle from Oakland.", tone: "warm" },
    });
    const l = listPersonaLibrary(cfg);
    const ids = l.entries.map((e) => `${e.kind}:${e.id}`);
    for (const p of VOICE_PERSONA_PRESETS) expect(ids).toContain(`builtin:${p.id}`);
    expect(ids).toContain("custom:bay-area-uncle");
    expect(ids).toContain("agent:night-owl");
    expect(l.entries.find((e) => e.id === "night-owl")?.ownerAgentId).toBe("writer");
    expect(l.entries.find((e) => e.id === "street")?.activeFor).toContain("acme-ceo");
    expect(l.entries.find((e) => e.id === "butler")?.activeFor).toContain("main"); // seed
    expect(l.channels.map((c) => c.id)).toEqual(["local", "robovoice"]);
    expect(l.agents.find((a) => a.agentId === "main")?.source).toBe("suggested");
  });

  it("built-ins carry real personality (prompt, speaking style, warmth, energy, speed, icon)", () => {
    for (const p of VOICE_PERSONA_PRESETS) {
      expect(p.prompt && p.prompt.length > 80).toBe(true);
      expect(p.speakingStyle).toBeTruthy();
      expect(typeof p.style.warmth).toBe("number");
      expect(typeof p.style.energy).toBe("number");
      expect(p.speechSpeed).toBeGreaterThan(0.5);
      expect(VOICE_PERSONA_ICONS as readonly string[]).toContain(p.icon);
      expect(VoicePersonaSchema.safeParse(personaFromPreset(p.id)).success).toBe(true);
    }
  });

  it("flags an 18+ / private persona; an edit and a copy of it stay private and valid", () => {
    const cfg = baseCfg();
    const saved = saveLibraryPersona(cfg, { kind: "custom", persona: privateTestPersona() });
    const l = listPersonaLibrary(cfg);
    expect(l.entries.find((e) => e.id === saved.id)?.privateOnly).toBe(true);
    expect(l.entries.find((e) => e.id === "street")?.privateOnly).toBe(false);
    expect(VoicePersonaSchema.safeParse(saved).success).toBe(true);
    saveLibraryPersona(cfg, {
      kind: "custom",
      id: saved.id,
      persona: { ...saved, greeting: "Ahoy." },
    });
    const copy = duplicateLibraryPersona(cfg, saved.id);
    const after = listPersonaLibrary(cfg);
    expect(after.entries.find((e) => e.id === saved.id)?.privateOnly).toBe(true);
    expect(after.entries.find((e) => e.id === copy.id)?.privateOnly).toBe(true);
    expect(InfinibotSchema.safeParse(cfg).success).toBe(true);
  });
});

describe("persona library edits", () => {
  it("editing a built-in saves an override, agents' copies speak it, reset restores it", () => {
    const cfg = baseCfg();
    const street = personaFromPreset("street");
    saveLibraryPersona(cfg, {
      kind: "builtin",
      id: "street",
      persona: {
        ...street,
        name: "Street (Oakland)",
        prompt: "Raised in East Oakland.\nRepresents the Town with pride.",
        speakingStyle: "Bay Area slang: hella, yadadamean, the Town.",
        catchphrases: ["Hella solid."],
        style: { ...street.style, warmth: 90, energy: 70 },
        speechSpeed: 1.2,
      },
    });
    expect(lib(cfg)?.overrides).toHaveProperty("street");
    const r = resolveVoicePersona(cfg, "acme-ceo");
    expect(r?.persona.name).toBe("Street (Oakland)");
    const block = renderVoicePersonaBlock(r);
    expect(block).toContain("[Voice persona: Street (Oakland)]");
    expect(block).toContain(
      "Personality: Raised in East Oakland.\nRepresents the Town with pride.",
    );
    expect(block).toContain("Speaking style and vernacular: Bay Area slang");
    expect(block).toContain('"Hella solid."');
    expect(block).toMatch(/Warmth: very warm and caring\./);
    expect(block).toMatch(/Energy: lively\./);
    expect(voicePersonaCliNote(r)).toContain("Speaking style: Bay Area slang");
    // Speech speed applies with the user's own voice.
    expect(resolvePersonaVoice(cfg, r?.persona).binding.speed).toBe(1.2);
    // The edit validates against the real config schema.
    expect(InfinibotSchema.safeParse(cfg).success).toBe(true);

    const back = resetBuiltinPersona(cfg, "street");
    expect(back.name).toBe("Street");
    expect(lib(cfg)).toBeUndefined(); // tidy: nothing left
    expect(resolveVoicePersona(cfg, "acme-ceo")?.persona.name).toBe("Street");
  });

  it("creates, renames (id stays) and duplicates custom personas", () => {
    const cfg = baseCfg();
    const a = saveLibraryPersona(cfg, { kind: "custom", persona: { name: "Street" } });
    expect(a.id).toBe("street-2"); // never collides with a built-in
    const renamed = saveLibraryPersona(cfg, {
      kind: "custom",
      id: a.id,
      persona: { ...a, name: "Corner Store Philosopher" },
    });
    expect(renamed.id).toBe("street-2");
    expect(renamed.name).toBe("Corner Store Philosopher");
    const copy = duplicateLibraryPersona(cfg, "butler");
    expect(copy.name).toBe("Formal Butler (copy)");
    expect(copy.presetId).toBeUndefined();
    expect(copy.icon).toBe("butler");
    expect(listPersonaLibrary(cfg).entries.filter((e) => e.kind === "custom")).toHaveLength(2);
  });

  it("deletes custom / agent-owned personas only, clearing every reference", () => {
    const cfg = baseCfg();
    const c = saveLibraryPersona(cfg, { kind: "custom", persona: { name: "Coach K" } });
    setLibraryDefaults(cfg, {
      channelDefaults: { robovoice: c.id },
      defaultPersonaId: c.id,
      agentActive: { main: c.id },
    });
    expect(() => deleteLibraryPersona(cfg, "butler")).toThrow(/cannot be deleted/);
    deleteLibraryPersona(cfg, c.id);
    expect(lib(cfg)?.channelDefaults).toBeUndefined();
    expect(lib(cfg)?.defaultPersonaId).toBeUndefined();
    const main = (cfg.agents as { list: Array<{ id: string; voice?: Record<string, unknown> }> })
      .list[0];
    expect(main.voice?.activePersonaId).toBeUndefined();
    deleteLibraryPersona(cfg, "night-owl");
    expect(listPersonaLibrary(cfg).entries.some((e) => e.id === "night-owl")).toBe(false);
  });

  it("edits an agent-owned persona in place", () => {
    const cfg = baseCfg();
    saveLibraryPersona(cfg, {
      kind: "agent",
      agentId: "writer",
      id: "night-owl",
      persona: { name: "Night Owl", card: "Writes at 3am.", greeting: "Still up?" },
    });
    expect(resolveVoicePersona(cfg, "writer")?.persona.greeting).toBe("Still up?");
  });
});

describe("persona defaults", () => {
  it("override > channel default > agent active > library default > seeds", () => {
    const cfg = baseCfg();
    const c = saveLibraryPersona(cfg, { kind: "custom", persona: { name: "Phone Pro" } });
    // Seeds (main has none saved) → butler.
    expect(resolveVoicePersona(cfg, "main")?.persona.id).toBe("butler");
    // Library default beats seeds, not an agent's own saved choice.
    setLibraryDefaults(cfg, { defaultPersonaId: "hype" });
    expect(resolveVoicePersona(cfg, "main")?.persona.id).toBe("hype");
    expect(resolveVoicePersona(cfg, "acme-ceo")?.persona.id).toBe("street");
    // Per-agent active (saves main's seed set first).
    setLibraryDefaults(cfg, { agentActive: { main: c.id } });
    expect(resolveVoicePersona(cfg, "main")?.persona.id).toBe(c.id);
    // Channel default beats the agent's active one, only on that channel.
    setLibraryDefaults(cfg, { channelDefaults: { robovoice: "operator" } });
    expect(resolveVoicePersona(cfg, "acme-ceo", undefined, "robovoice")?.persona.id).toBe(
      "operator",
    );
    expect(resolveVoicePersona(cfg, "acme-ceo", undefined, "local")?.persona.id).toBe("street");
    // A mid-call override beats everything.
    expect(resolveVoicePersona(cfg, "acme-ceo", "dry", "robovoice")?.persona.id).toBe("dry");
    // personaEnabled:false still means no persona at all.
    (
      cfg.agents as { list: Array<{ id: string; voice?: Record<string, unknown> }> }
    ).list[1].voice!.personaEnabled = false;
    expect(resolveVoicePersona(cfg, "acme-ceo", undefined, "robovoice")).toBeNull();
    expect(InfinibotSchema.safeParse(cfg).success).toBe(true);
  });

  it("rejects unknown personas and bad channel ids", () => {
    const cfg = baseCfg();
    expect(() => setLibraryDefaults(cfg, { channelDefaults: { local: "ghost" } })).toThrow(
      /unknown persona/,
    );
    expect(() => setLibraryDefaults(cfg, { channelDefaults: { "bad id!": "street" } })).toThrow(
      /bad channel/,
    );
    expect(() => setLibraryDefaults(cfg, { defaultPersonaId: "night-owl" })).toThrow(
      /built-in or custom/,
    );
  });
});

describe("live voice turn uses the edited persona (end to end)", () => {
  beforeEach(() => {
    liveCfg = baseCfg();
  });
  afterEach(() => {
    liveCfg = {} as InfinibotConfig;
  });

  it("the model's system prompt on a real runVoiceLlmTurn carries the library edit + channel default", async () => {
    const custom = saveLibraryPersona(liveCfg, {
      kind: "custom",
      persona: {
        name: "Gold Standard",
        card: "A calm luxury concierge.",
        prompt: "You treat every caller like a VIP.\nYou never rush.",
        speakingStyle: "Velvet-smooth, unhurried, precise.",
        catchphrases: ["Consider it handled."],
        greeting: "Welcome back. What can I handle for you?",
        tone: "calm",
      },
    });
    setLibraryDefaults(liveCfg, { channelDefaults: { robovoice: custom.id } });

    const { runVoiceLlmTurn } = await import("../voice-llm-turn.js");
    const seen: Array<{ extraSystemPrompt: string; message: string }> = [];
    const listeners = new Set<
      (e: { runId?: string; stream?: string; data?: Record<string, unknown> }) => void
    >();
    const gateway = {
      onAgentEvent: (
        l: (e: { runId?: string; stream?: string; data?: Record<string, unknown> }) => void,
      ) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      runAgent: async (o: { runId: string; extraSystemPrompt: string; message: string }) => {
        seen.push({ extraSystemPrompt: o.extraSystemPrompt, message: o.message });
        for (const l of listeners)
          l({
            runId: o.runId,
            stream: "assistant",
            data: { delta: "Consider it handled.", text: "Consider it handled." },
          });
        for (const l of listeners)
          l({ runId: o.runId, stream: "lifecycle", data: { phase: "end" } });
      },
    };
    const turn = (provider: string) =>
      runVoiceLlmTurn(
        {
          agentId: "acme-ceo",
          backend: "gateway",
          message: "How are the tests doing?",
          callKey: `e2e-${provider}`,
          provider,
          callerIsOwner: false,
          mode: "agent",
          onDelta: () => {},
        },
        {
          gateway,
          cliRoute: null,
          voiceModel: null,
          routesToCli: false,
          sessionHistory: async () => [],
          announce: () => {},
        },
      );

    await turn("robovoice");
    expect(seen).toHaveLength(1);
    const phone = seen[0].extraSystemPrompt;
    expect(phone).toContain("[Voice persona: Gold Standard]");
    expect(phone).toContain("Personality: You treat every caller like a VIP.\nYou never rush.");
    expect(phone).toContain("Speaking style and vernacular: Velvet-smooth");
    expect(phone).toContain('"Consider it handled."');
    expect(phone).toContain('greet like: "Welcome back. What can I handle for you?"');
    // The persona comes after the voice + safety rules.
    expect(phone.indexOf("[Voice persona:")).toBeGreaterThan(
      phone.indexOf("The caller is NOT the owner"),
    );

    // In-app calls on the same agent: no channel default → the agent's own (edited) Street.
    saveLibraryPersona(liveCfg, {
      kind: "builtin",
      id: "street",
      persona: { ...personaFromPreset("street"), speakingStyle: "Edited in the library editor." },
    });
    await turn("local");
    expect(seen[1].extraSystemPrompt).toContain("[Voice persona: Street]");
    expect(seen[1].extraSystemPrompt).toContain("Edited in the library editor.");
  });
});
