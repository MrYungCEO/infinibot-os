/**
 * Personas are a speaking STYLE: they never change the user's voice unless the
 * user turned on "Custom voice for this persona" for that persona.
 */
import { describe, expect, it } from "vitest";

import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import { VoicePersonaSchema } from "../../../config/zod-schema.agent-runtime.js";
import { VOICE_PERSONA_PRESETS, personaFromPreset } from "./persona-presets.js";
import {
  kokoroVoiceOf,
  migratePersonaVoiceModes,
  normalizeVoicePersona,
  personaTtsBinding,
  resolvePersonaVoice,
  resolveVoicePersona,
  userVoiceBinding,
} from "./persona-resolve.js";
import { synthesizePersonaSpeech } from "./persona-tts.js";

/** A sample setup: Chatterbox British male everywhere. */
const USER_VOICE = {
  voice: { provider: "native", native: { tts: "chatterbox", ttsVoice: "jarvis-bm_george" } },
  messages: { tts: { chatterbox: { voice: "jarvis-bm_george" } } },
};

/** Personas as they were saved before voiceMode existed (seeded preset voices). */
const legacy = (id: string) => {
  const { suggestedTts, ...p } = personaFromPreset(id);
  return { ...p, tts: suggestedTts };
};

const cfgWith = (personas: unknown[], active: string): InfinibotConfig =>
  ({
    ...USER_VOICE,
    agents: {
      list: [{ id: "infinibot-manager", voice: { personas, activePersonaId: active } }],
    },
  }) as unknown as InfinibotConfig;

describe("persona voice resolution order", () => {
  it("the user's voice comes from Setup › Voice (Chatterbox voice + matching Kokoro fallback)", () => {
    expect(userVoiceBinding(USER_VOICE as unknown as InfinibotConfig)).toEqual({
      engine: "chatterbox",
      voice: "jarvis-bm_george",
      fallback: { engine: "kokoro", voice: "bm_george" },
    });
    expect(
      userVoiceBinding({ voice: { native: { tts: "kokoro", ttsVoice: "am_michael" } } } as never),
    ).toEqual({ engine: "kokoro", voice: "am_michael" });
    expect(kokoroVoiceOf("jarvis-bm_lewis")).toBe("bm_lewis");
    expect(kokoroVoiceOf("street-michael")).toBeUndefined();
  });

  it("every preset (and every seeded persona) resolves to the user's voice", () => {
    const cfg = USER_VOICE as unknown as InfinibotConfig;
    for (const preset of VOICE_PERSONA_PRESETS) {
      const r = resolvePersonaVoice(cfg, personaFromPreset(preset.id));
      expect(r.mode).toBe("user");
      expect(r.binding.voice).toBe("jarvis-bm_george");
      expect(r.label).toBe("jarvis-bm_george (Chatterbox)");
      // The preset's own voice is only a suggestion.
      expect(preset.suggestedTts?.voice).toBeTruthy();
    }
  });

  it("a custom override (toggle on) wins; toggling back keeps the pick but uses the user's voice", () => {
    const cfg = USER_VOICE as unknown as InfinibotConfig;
    const p = personaFromPreset("sidekick");
    const custom = normalizeVoicePersona({
      ...p,
      voiceMode: "custom",
      tts: { engine: "chatterbox", voice: "sidekick-bella" },
    });
    expect(VoicePersonaSchema.safeParse(custom).success).toBe(true);
    expect(resolvePersonaVoice(cfg, custom)).toMatchObject({
      mode: "custom",
      binding: { engine: "chatterbox", voice: "sidekick-bella" },
    });
    const back = normalizeVoicePersona({ ...custom, voiceMode: "user" });
    expect(back.tts?.voice).toBe("sidekick-bella"); // remembered for next time
    expect(personaTtsBinding(back)).toBeUndefined();
    expect(resolvePersonaVoice(cfg, back).binding.voice).toBe("jarvis-bm_george");
    // "custom" with no voice picked = the user's voice.
    expect(normalizeVoicePersona({ ...p, voiceMode: "custom" }).voiceMode).toBe("user");
  });

  it("switching presets one tap (Funny Sidekick, Calm Operator, ...) keeps the global voice", () => {
    const cfg = cfgWith([legacy("butler"), legacy("operator"), legacy("sidekick")], "sidekick");
    for (const id of ["sidekick", "operator", "butler", "hype", "street"]) {
      const r = resolveVoicePersona(cfg, "infinibot-manager", id);
      expect(personaTtsBinding(r?.persona)).toBeUndefined();
      expect(resolvePersonaVoice(cfg, r?.persona).binding.voice).toBe("jarvis-bm_george");
    }
  });
});

describe("migration of saved personas", () => {
  it("seeded preset voices become 'use my voice'; a voice the user picked stays custom", () => {
    const picked = { ...legacy("hype"), tts: { engine: "kokoro", voice: "am_adam" } };
    const cfg = cfgWith(
      [legacy("butler"), legacy("operator"), legacy("sidekick"), picked],
      "sidekick",
    );
    const changes = migratePersonaVoiceModes(cfg);
    expect(changes.map((c) => [c.personaId, c.before.voice, c.after.voiceMode])).toEqual([
      ["butler", "jarvis-bm_george", "user"],
      ["operator", "operator-nicole", "user"],
      ["sidekick", "sidekick-bella", "user"],
      ["hype", "am_adam", "custom"],
    ]);
    const saved = (cfg.agents as any).list[0].voice.personas;
    expect(saved[2].tts).toBeUndefined();
    expect(saved[2].voiceMode).toBe("user");
    expect(saved[2].suggestedTts.voice).toBe("sidekick-bella");
    expect(saved[3]).toMatchObject({ voiceMode: "custom", tts: { voice: "am_adam" } });
    for (const p of saved) expect(VoicePersonaSchema.safeParse(p).success).toBe(true);
    // Idempotent.
    expect(migratePersonaVoiceModes(cfg)).toEqual([]);
  });

  it("legacy configs that were never migrated already resolve to the user's voice", () => {
    const cfg = cfgWith([legacy("sidekick")], "sidekick");
    const r = resolveVoicePersona(cfg, "infinibot-manager");
    expect(r?.persona.voiceMode).toBe("user");
    expect(resolvePersonaVoice(cfg, r?.persona).binding.voice).toBe("jarvis-bm_george");
  });
});

describe("speaking with the resolved voice", () => {
  it("Funny Sidekick speaks with the user's Chatterbox voice; Kokoro fallback uses the matching male voice", async () => {
    const calls: string[] = [];
    const sidekick = personaFromPreset("sidekick");
    const ok = await synthesizePersonaSpeech("hi", sidekick, {
      cfg: USER_VOICE as never,
      deps: {
        chatterbox: async (b) => {
          calls.push(`cb:${b.voice}`);
          return Buffer.from("ID3");
        },
      },
    });
    expect(ok).toMatchObject({
      engine: "chatterbox",
      voice: "jarvis-bm_george",
      voiceMode: "user",
    });
    const down = await synthesizePersonaSpeech("hi", sidekick, {
      cfg: USER_VOICE as never,
      deps: {
        chatterbox: async (b) => {
          calls.push(`cb:${b.voice}`);
          throw new Error("chatterbox down");
        },
        kokoro: async (b) => {
          calls.push(`ko:${b.voice}`);
          return { audio: Buffer.from("RIFF"), mime: "audio/wav" };
        },
      },
    });
    expect(down).toMatchObject({ engine: "kokoro", voice: "bm_george", fellBack: true });
    expect(calls).toEqual(["cb:jarvis-bm_george", "cb:jarvis-bm_george", "ko:bm_george"]);
  });
});
