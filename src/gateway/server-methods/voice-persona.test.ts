import { afterEach, describe, expect, it } from "vitest";

import type { InfinibotConfig } from "../../config/types.infinibot.js";
import { VOICE_PERSONA_PRESETS, personaFromPreset } from "../voice/persona/persona-presets.js";
import {
  PRIVATE_TEST_PERSONA_ID,
  privateTestPersona,
} from "../voice/persona/persona.test-helpers.js";
import { resolvePersonaVoice } from "../voice/persona/persona-resolve.js";
import { __setVoicePersonaDepsForTests, voicePersonaHandlers } from "./voice-persona.js";

type Resp = { ok: boolean; payload?: any; error?: any };

function harness(initial: unknown) {
  let cfg = structuredClone(initial) as InfinibotConfig;
  const writes: InfinibotConfig[] = [];
  __setVoicePersonaDepsForTests({
    readConfig: async () => structuredClone(cfg),
    writeConfig: async (c) => {
      cfg = structuredClone(c);
      writes.push(structuredClone(c));
    },
    loadConfig: () => structuredClone(cfg),
    voices: async () => ({ chatterbox: { ok: true, voices: ["default"] }, kokoro: [] }),
    speak: async (text, persona, opts) => {
      const v = resolvePersonaVoice(opts?.cfg, persona);
      return {
        audio: Buffer.from(`AUDIO:${persona?.id}:${text}`),
        mime: "audio/mpeg",
        engine: v.binding.engine,
        voice: v.binding.voice,
        voiceMode: v.mode,
        fellBack: false,
        errors: [],
      };
    },
    complete: async () => async () => {
      throw new Error("no model");
    },
  });
  const call = async (method: string, params: unknown): Promise<Resp> => {
    let out: Resp = { ok: false };
    await (voicePersonaHandlers as any)[method]({
      params,
      respond: (ok: boolean, payload?: unknown, error?: unknown) => (out = { ok, payload, error }),
      context: {},
      client: null,
      req: { id: "1", method, params },
      isWebchatConnect: () => false,
    });
    return out;
  };
  return { call, cfg: () => cfg, writes };
}

afterEach(() => __setVoicePersonaDepsForTests(null));

describe("voice.persona RPCs", () => {
  it("get shows suggested seeds without writing; seed saves them and never overwrites", async () => {
    const mine = personaFromPreset("dry", { id: "mine", name: "Mine" });
    const h = harness({
      agents: {
        list: [
          { id: "cdo" },
          { id: "flypic-manager", voice: { personas: [mine] } },
          { id: "coder" },
        ],
      },
    });
    const g = await h.call("voice.persona.get", { agentId: "cdo" });
    expect(g.payload).toMatchObject({
      source: "suggested",
      activePersonaId: "executive",
      enabled: true,
    });
    expect(h.writes).toHaveLength(0);
    const s = await h.call("voice.persona.seed", {});
    expect(s.payload.seeded.map((x: any) => x.agentId)).toEqual(["cdo"]);
    expect(s.payload.skipped).toEqual(["flypic-manager"]);
    const list = (h.cfg().agents as any).list;
    expect(list[1].voice.personas).toEqual([mine]); // untouched
    expect(list[2].voice).toBeUndefined(); // no matching role
    expect(list[0].voice.activePersonaId).toBe("executive");
  });

  it("set validates + saves; setActive switches in one tap (adding a preset if needed)", async () => {
    const h = harness({ agents: { list: [{ id: "helper", voice: { voiceId: "af_heart" } }] } });
    const bad = await h.call("voice.persona.set", { agentId: "helper", personas: "nope" });
    expect(bad.ok).toBe(false);
    const ok = await h.call("voice.persona.set", {
      agentId: "helper",
      personas: [
        personaFromPreset("butler"),
        { name: "Night DJ", card: "Smooth late-night radio host." },
      ],
      rewrite: "llm",
    });
    expect(ok.ok).toBe(true);
    const voice = (h.cfg().agents as any).list[0].voice;
    expect(voice.voiceId).toBe("af_heart"); // existing fields kept
    expect(voice.personas.map((p: any) => p.id)).toEqual(["butler", "night-dj"]);
    expect(voice.personaRewrite).toBe("llm");
    const sw = await h.call("voice.persona.setActive", { agentId: "helper", personaId: "street" });
    expect(sw.payload.activePersonaId).toBe("street");
    expect((h.cfg().agents as any).list[0].voice.personas.map((p: any) => p.id)).toEqual([
      "butler",
      "night-dj",
      "street",
    ]);
    const unknown = await h.call("voice.persona.setActive", {
      agentId: "helper",
      personaId: "zzz",
    });
    expect(unknown.ok).toBe(false);
  });

  it("preview speaks the preset sample with the USER's voice; draft falls back to the closest preset offline", async () => {
    const h = harness({
      agents: { list: [] },
      voice: { native: { tts: "chatterbox", ttsVoice: "jarvis-bm_george" } },
      messages: { tts: { chatterbox: { voice: "jarvis-bm_george" } } },
    } as any);
    const pv = await h.call("voice.persona.preview", { presetId: "sidekick" });
    expect(pv.payload).toMatchObject({
      engine: "chatterbox",
      voice: "jarvis-bm_george",
      voiceMode: "user",
    });
    expect(Buffer.from(pv.payload.audioBase64, "base64").toString()).toContain("AUDIO:sidekick:");
    const pb = await h.call("voice.persona.preview", { presetId: "butler" });
    expect(Buffer.from(pb.payload.audioBase64, "base64").toString()).toContain(
      "AUDIO:butler:Very good.",
    );
    const d = await h.call("voice.persona.draft", {
      description: "a chill hood homie who keeps it real",
    });
    expect(d.payload.source).toBe("preset");
    expect(d.payload.persona.presetId).toBe("street");
    expect(d.payload.persona.card).toContain("chill hood homie");
    expect(d.payload.persona.tts).toBeUndefined();
  });
});

describe("voice.persona.library RPCs", () => {
  const initial = {
    agents: {
      list: [
        { id: "main" },
        {
          id: "acme-ceo",
          voice: { personas: [personaFromPreset("street")], activePersonaId: "street" },
        },
      ],
    },
  };

  it("lists everything, saves / duplicates / resets / deletes through the config", async () => {
    const h = harness(initial);
    const list = await h.call("voice.persona.library", { voices: false });
    expect(list.ok).toBe(true);
    expect(list.payload.entries.filter((e: any) => e.kind === "builtin")).toHaveLength(
      VOICE_PERSONA_PRESETS.length,
    );

    const created = await h.call("voice.persona.library.save", {
      kind: "custom",
      persona: { name: "Night Shift", prompt: "Up all night.", speechSpeed: 0.9, icon: "wave" },
    });
    expect(created.ok).toBe(true);
    expect(created.payload.saved.id).toBe("night-shift");
    expect((h.cfg() as any).voice.personaLibrary.custom[0].speechSpeed).toBe(0.9);

    const bad = await h.call("voice.persona.library.save", { kind: "nope", persona: {} });
    expect(bad.ok).toBe(false);

    const edited = await h.call("voice.persona.library.save", {
      kind: "builtin",
      id: "street",
      persona: { ...personaFromPreset("street"), greeting: "Wassup fam." },
    });
    expect(edited.payload.entries.find((e: any) => e.id === "street").modified).toBe(true);

    const dup = await h.call("voice.persona.library.duplicate", { id: "street" });
    expect(dup.payload.saved.greeting).toBe("Wassup fam.");

    const reset = await h.call("voice.persona.library.reset", { id: "street" });
    expect(reset.payload.saved.greeting).not.toBe("Wassup fam.");

    expect((await h.call("voice.persona.library.delete", { id: "butler" })).ok).toBe(false);
    expect((await h.call("voice.persona.library.delete", { id: dup.payload.saved.id })).ok).toBe(
      true,
    );
  });

  it("defaults + setActive on a channel + promptPreview show what a live call gets", async () => {
    const h = harness(initial);
    const r = await h.call("voice.persona.library.defaults", {
      channelDefaults: { robovoice: "operator" },
      agentActive: { main: "hype" },
    });
    expect(r.ok).toBe(true);
    // main's seed set got saved so the choice sticks.
    expect((h.cfg() as any).agents.list[0].voice.activePersonaId).toBe("hype");

    const phone = await h.call("voice.persona.promptPreview", {
      agentId: "main",
      channel: "robovoice",
    });
    expect(phone.payload.persona.id).toBe("operator");
    expect(phone.payload.systemPrompt).toContain("[Voice persona: Calm Operator]");
    const app = await h.call("voice.persona.promptPreview", { agentId: "main", channel: "local" });
    expect(app.payload.persona.id).toBe("hype");

    // A mid-call switch on the phone line moves that channel's default too.
    await h.call("voice.persona.setActive", {
      agentId: "main",
      personaId: "dry",
      channel: "robovoice",
    });
    expect((h.cfg() as any).voice.personaLibrary.channelDefaults.robovoice).toBe("dry");
    // No channel default for "local": the switch only changes the agent's active persona.
    await h.call("voice.persona.setActive", {
      agentId: "main",
      personaId: "butler",
      channel: "local",
    });
    expect((h.cfg() as any).voice.personaLibrary.channelDefaults.local).toBeUndefined();
    expect((h.cfg() as any).agents.list[0].voice.activePersonaId).toBe("butler");

    // A custom library persona is used by reference (not copied into the set).
    const c = await h.call("voice.persona.library.save", {
      kind: "custom",
      persona: { name: "Ref Only" },
    });
    await h.call("voice.persona.setActive", { agentId: "main", personaId: c.payload.saved.id });
    const main = (h.cfg() as any).agents.list[0].voice;
    expect(main.activePersonaId).toBe("ref-only");
    expect(main.personas.some((p: any) => p.id === "ref-only")).toBe(false);
  });

  it("promptPreview applies the live audience gate to 18+ / private personas", async () => {
    const h = harness(initial);
    const saved = await h.call("voice.persona.library.save", {
      kind: "custom",
      persona: privateTestPersona(),
    });
    const id = saved.payload.saved.id;
    await h.call("voice.persona.library.defaults", { agentActive: { main: id } });
    const own = await h.call("voice.persona.promptPreview", { agentId: "main", channel: "local" });
    expect(own.payload.persona.id).toBe(id);
    // A shared room provider never gets the private persona.
    const room = await h.call("voice.persona.promptPreview", {
      agentId: "main",
      channel: "discord",
    });
    expect(room.payload.persona).toBeNull();
    expect(room.payload.personaBlock).toBe("");
    // The editor previews the persona it is editing (a mid-call pick, same resolver).
    const edited = await h.call("voice.persona.promptPreview", {
      agentId: "main",
      channel: "local",
      personaId: "mentor",
    });
    expect(edited.payload.persona.id).toBe("mentor");
    expect(edited.payload.systemPrompt).toContain("[Voice persona: Warm Mentor]");
  });
});

describe("voice.persona.rewriter RPCs", () => {
  const cfg = {
    agents: {
      list: [
        {
          id: "main",
          voice: { personas: [privateTestPersona(), personaFromPreset("butler")] },
        },
      ],
    },
  };

  it("test: original vs rewritten with timings, only for 18+ / private personas; no config write", async () => {
    const h = harness(cfg);
    const seen: string[] = [];
    __setVoicePersonaDepsForTests({
      loadConfig: () => structuredClone(cfg) as unknown as InfinibotConfig,
      styleRewrite: async (settings) => {
        seen.push(`${settings.mode}:${settings.model}`);
        return async (messages) => `Aight, ${messages.at(-1)!.content.toLowerCase()}`;
      },
    });
    const ok = await h.call("voice.persona.rewriter.test", {
      agentId: "main",
      personaId: PRIVATE_TEST_PERSONA_ID,
      text: "The deploy finished. All 42 tests passed.",
    });
    expect(ok.ok).toBe(true);
    expect(ok.payload).toMatchObject({
      original: "The deploy finished. All 42 tests passed.",
      rewritten: "Aight, the deploy finished. Aight, all 42 tests passed.",
      mode: "local",
    });
    expect(typeof ok.payload.firstSentenceAddedMs).toBe("number");
    expect(ok.payload.sentences.map((s: { path: string }) => s.path)).toEqual([
      "rewritten",
      "rewritten",
    ]);
    expect(seen).toEqual(["local:huihui_ai/qwen2.5-abliterate:1.5b"]);
    const butler = await h.call("voice.persona.rewriter.test", {
      agentId: "main",
      personaId: "butler",
      text: "Very good.",
    });
    expect(butler.ok).toBe(false);
    expect(butler.error.message).toMatch(/only for 18\+ \/ private personas/);
    expect(h.writes).toEqual([]);
  });

  it("status: eligible + settings for an 18+ persona, ineligible (off) for others", async () => {
    harness(cfg);
    __setVoicePersonaDepsForTests({
      loadConfig: () => structuredClone(cfg) as unknown as InfinibotConfig,
      fetch: (async () => {
        throw new Error("ollama down");
      }) as unknown as typeof fetch,
    });
    const call = async (personaId: string) => {
      let out: Resp = { ok: false };
      await (voicePersonaHandlers as any)["voice.persona.rewriter.status"]({
        params: { agentId: "main", personaId },
        respond: (ok: boolean, payload?: unknown) => (out = { ok, payload }),
      });
      return out;
    };
    const salty = await call(PRIVATE_TEST_PERSONA_ID);
    expect(salty.payload).toMatchObject({
      eligible: true,
      ollamaUp: false,
      settings: { mode: "local" },
    });
    const butler = await call("butler");
    expect(butler.payload).toMatchObject({ eligible: false, settings: { mode: "off" } });
  });
});
