import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import { VoicePersonaSchema } from "../../../config/zod-schema.agent-runtime.js";
import { fastVoiceSystemPrompt } from "../voice-fast-turn.js";
import { withPersonaCliNote } from "../voice-cli-turn.js";
import {
  clearVoiceCliSessionsForTests,
  cliBinEnvName,
  runVoiceLlmTurn,
  voiceTurnNote,
  voiceTurnSystemPrompt,
  withPersonaEnforcement,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
} from "../voice-llm-turn.js";
import {
  applyPersonaFilter,
  createPersonaSpeechFilter,
  rewriteInPersona,
} from "./persona-enforce.js";
import {
  VOICE_PERSONA_PRESETS,
  personaFromPreset,
  suggestedPersonasFor,
} from "./persona-presets.js";
import {
  chatVoicePersonaNote,
  listAgentVoicePersonas,
  renderVoicePersonaBlock,
  resolveVoicePersona,
} from "./persona-resolve.js";
import { synthesizePersonaSpeech } from "./persona-tts.js";
import type { ResolvedVoicePersona } from "./persona-types.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "voice-persona-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => clearVoiceCliSessionsForTests());

const cfgWith = (agents: unknown[]): InfinibotConfig =>
  ({ agents: { list: agents } }) as unknown as InfinibotConfig;

const resolved = (
  presetId: string,
  over: Partial<ResolvedVoicePersona> = {},
): ResolvedVoicePersona => ({
  agentId: "main",
  persona: personaFromPreset(presetId),
  source: "config",
  rewrite: "filter",
  inChat: false,
  ...over,
});

const base = (over: Partial<VoiceLlmTurnRequest> = {}): VoiceLlmTurnRequest => ({
  agentId: "helper",
  backend: "gateway",
  message: "what's on my plate today",
  callKey: "call-1",
  provider: "local",
  callerIsOwner: false,
  onDelta: () => {},
  ...over,
});

/** Fake CLI: logs argv (one JSON line per run) and answers like Claude Code's stream-json. */
function fakeCli(name: string, reply: string): { bin: string; argv: () => string[][] } {
  const log = path.join(tmp, `${name}.argv.log`);
  const bin = path.join(tmp, `${name}.mjs`);
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "s-1" });
out({ type: "result", result: ${JSON.stringify(reply)}, session_id: "s-1" });
`,
    { mode: 0o755 },
  );
  return {
    bin,
    argv: () =>
      fs.existsSync(log)
        ? fs
            .readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l) as string[])
        : [],
  };
}

function gatewayDeps(reply: string, seen: Array<Record<string, unknown>>): GatewayTurnDeps {
  let listener:
    | ((e: { runId?: string; stream?: string; data?: Record<string, unknown> }) => void)
    | null = null;
  return {
    onAgentEvent: (l) => {
      listener = l;
      return () => (listener = null);
    },
    runAgent: async (o) => {
      seen.push(o as unknown as Record<string, unknown>);
      listener?.({ runId: o.runId, stream: "assistant", data: { delta: reply } });
      return { payloads: [{ text: reply }] };
    },
  };
}

// ── resolution ─────────────────────────────────────────────────────────────────

describe("persona resolution", () => {
  it("every preset is a valid persona (config schema), uses the user's voice, and only SUGGESTS a Chatterbox voice + Kokoro fallback", () => {
    expect(VOICE_PERSONA_PRESETS.map((p) => p.id)).toEqual([
      "street",
      "butler",
      "hype",
      "dry",
      "mentor",
      "operator",
      "sidekick",
      "executive",
    ]);
    for (const p of VOICE_PERSONA_PRESETS) {
      const persona = personaFromPreset(p.id);
      expect(VoicePersonaSchema.safeParse(persona).success).toBe(true);
      expect(persona.tts).toBeUndefined();
      expect(persona.voiceMode).toBeUndefined();
      expect(persona.suggestedTts?.engine).toBe("chatterbox");
      expect(persona.suggestedTts?.fallback?.engine).toBe("kokoro");
    }
  });

  it("saved personas win; the active id picks one; a mid-call override beats the saved one", () => {
    const cfg = cfgWith([
      {
        id: "helper",
        voice: {
          personas: [personaFromPreset("butler"), personaFromPreset("street")],
          activePersonaId: "street",
        },
      },
    ]);
    expect(resolveVoicePersona(cfg, "helper")?.persona.id).toBe("street");
    expect(resolveVoicePersona(cfg, "helper", "butler")?.persona.id).toBe("butler");
    // An unknown override falls back to the saved active persona (not just the first).
    expect(resolveVoicePersona(cfg, "helper", "nope")?.persona.id).toBe("street");
    expect(resolveVoicePersona(cfg, "helper")?.source).toBe("config");
    expect(resolveVoicePersona(cfg, "helper")?.rewrite).toBe("filter");
  });

  it("no persona: unknown roles and personaEnabled=false resolve to null; an empty saved set stays empty", () => {
    expect(resolveVoicePersona(cfgWith([{ id: "helper" }]), "helper")).toBeNull();
    expect(resolveVoicePersona(cfgWith([]), "qa")).toBeNull();
    const off = cfgWith([{ id: "main", voice: { personaEnabled: false } }]);
    expect(resolveVoicePersona(off, "main")).toBeNull();
    // The user cleared the suggestions: an empty saved list is respected (no seeds come back).
    expect(
      resolveVoicePersona(cfgWith([{ id: "main", voice: { personas: [] } }]), "main"),
    ).toBeNull();
  });

  it("suggests editable seeds for common roles without saving them", () => {
    const cfg = cfgWith([{ id: "cdo" }, { id: "flypic-manager" }, { id: "main" }, { id: "pm" }]);
    expect(resolveVoicePersona(cfg, "cdo")).toMatchObject({
      source: "suggested",
      persona: { presetId: "executive" },
    });
    expect(resolveVoicePersona(cfg, "flypic-manager")?.persona.presetId).toBe("sidekick");
    expect(resolveVoicePersona(cfg, "main")?.persona.presetId).toBe("butler");
    expect(resolveVoicePersona(cfg, "pm")?.persona.presetId).toBe("operator");
    expect(listAgentVoicePersonas(cfg, "cdo").personas.length).toBeGreaterThan(1); // quick-switch set
    expect(suggestedPersonasFor("kinglyvault-manager")[0].presetId).toBe("mentor");
    expect(suggestedPersonasFor("coder")).toEqual([]);
  });
});

// ── prompt injection, per brain ───────────────────────────────────────────────

describe("brain-agnostic persona injection", () => {
  const cfg = cfgWith([
    { id: "helper", voice: { personas: [personaFromPreset("street")], activePersonaId: "street" } },
  ]);
  const street = resolveVoicePersona(cfg, "helper");

  it("the persona block sits AFTER the voice + safety rules and keeps them winning", () => {
    const sys = voiceTurnSystemPrompt({ ...base(), voicePersona: street });
    const iSafety = sys.indexOf("NOT the owner");
    const iPersona = sys.indexOf("[Voice persona: Street]");
    expect(iSafety).toBeGreaterThan(0);
    expect(iPersona).toBeGreaterThan(iSafety);
    expect(sys).toContain("never reading passwords, keys or tokens aloud");
    expect(sys).toContain("Never use slurs");
  });

  it("gateway agent brain: system prompt + turn note carry the persona", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const r = await runVoiceLlmTurn(base({ mode: "agent" }), {
      gateway: gatewayDeps("Bet. Two tasks left.", seen),
      cliRoute: null,
      voiceModel: null,
      persona: street,
    });
    expect(r.text).toBe("Bet. Two tasks left.");
    expect(String(seen[0].extraSystemPrompt)).toContain("[Voice persona: Street]");
    expect(String(seen[0].message)).toContain("stay in character as Street");
  });

  it("Claude Code brain (per-turn CLI): --append-system-prompt and the message carry the persona", async () => {
    const cli = fakeCli("claude", "Very good. Two tasks remain.");
    const butler = resolved("butler");
    const r = await runVoiceLlmTurn(base({ backend: "claude-code" }), {
      cli: { env: { ...process.env, [cliBinEnvName("claude-code")]: cli.bin }, cwd: tmp },
      cliRoute: null,
      voiceModel: null,
      persona: butler,
    });
    expect(r.text).toBe("Very good. Two tasks remain.");
    const argv = cli.argv()[0];
    const sys = argv[argv.indexOf("--append-system-prompt") + 1];
    expect(sys).toContain("[Voice persona: Formal Butler]");
    expect(argv[argv.indexOf("-p") + 1]).toContain("stay in character as Formal Butler");
  });

  it("Codex brain (per-turn CLI): the prompt carries the persona", async () => {
    const cli = fakeCli("codex", "");
    await runVoiceLlmTurn(base({ backend: "codex" }), {
      cli: { env: { ...process.env, [cliBinEnvName("codex")]: cli.bin }, cwd: tmp },
      cliRoute: null,
      voiceModel: null,
      persona: resolved("dry"),
    });
    const argv = cli.argv()[0];
    expect(argv.join("\n")).toContain("[Voice persona: Dry Humor]");
  });

  it("fast step (API models: OpenAI, Grok, Ollama...) and routed CLI sessions get the same persona", () => {
    const fast = fastVoiceSystemPrompt({ ...base(), voicePersona: street }, "Your name is Helper.");
    expect(fast).toContain("[Voice persona: Street]");
    expect(fast.indexOf("[Voice persona: Street]")).toBeGreaterThan(
      fast.indexOf("Never read out passwords"),
    );
    const typed = withPersonaCliNote({ voicePersona: street }, "status?");
    expect(typed).toMatch(/^\[Voice call persona Street: .+\] status\?$/);
    expect(typed).not.toContain("\n"); // one typed line, no early submit
  });

  it("the same persona reaches every brain: identical persona block for gateway, CLI and fast prompts", () => {
    const block = renderVoicePersonaBlock(street);
    expect(voiceTurnSystemPrompt({ ...base(), voicePersona: street })).toContain(block);
    expect(fastVoiceSystemPrompt({ ...base(), voicePersona: street }, "")).toContain(block);
  });
});

describe("no persona = unchanged", () => {
  it("voice prompts, turn notes, CLI lines and chat are byte-identical without a persona", () => {
    const req = base();
    expect(voiceTurnSystemPrompt({ ...req, voicePersona: null })).toBe(voiceTurnSystemPrompt(req));
    expect(voiceTurnNote({ ...req, voicePersona: null })).toBe(voiceTurnNote(req));
    expect(voiceTurnNote(req)).toBe(
      "[Live voice call, the caller is not verified as the owner. Reply in one to three short spoken sentences.]",
    );
    expect(fastVoiceSystemPrompt({ ...req, voicePersona: null }, "P")).toBe(
      fastVoiceSystemPrompt(req, "P"),
    );
    expect(withPersonaCliNote({ voicePersona: null }, "hi")).toBe("hi");
    expect(voiceTurnSystemPrompt(req)).not.toContain("persona");
    // Chat only with the opt-in.
    const cfg = cfgWith([{ id: "main", voice: { personas: [personaFromPreset("hype")] } }]);
    expect(chatVoicePersonaNote(cfg, "main")).toBeUndefined();
    const optIn = cfgWith([
      { id: "main", voice: { personas: [personaFromPreset("hype")], personaInChat: true } },
    ]);
    expect(chatVoicePersonaNote(optIn, "main")).toContain("Write as this character in chat.");
  });

  it("a gateway turn with no persona sends the original message and prompt", async () => {
    // A fresh call: no openers heard yet, so no variety note either.
    const { clearVoiceRepliesForTests } = await import("../voice-reply-variety.js");
    clearVoiceRepliesForTests();
    const seen: Array<Record<string, unknown>> = [];
    const deltas: string[] = [];
    await runVoiceLlmTurn(base({ mode: "agent", onDelta: (t) => deltas.push(t) }), {
      gateway: gatewayDeps("Certainly! Two tasks.", seen),
      cliRoute: null,
      voiceModel: null,
      persona: null,
    });
    expect(seen[0].message).toBe(`${voiceTurnNote(base())}\n${base().message}`);
    expect(seen[0].extraSystemPrompt).toBe(voiceTurnSystemPrompt(base()));
    expect(deltas.join("").trim()).toBe("Certainly! Two tasks."); // no post-check without a persona
  });
});

// ── post-check ─────────────────────────────────────────────────────────────────

describe("persona post-check", () => {
  it("filter drops never-say phrases, emoji and markdown, across streamed deltas", () => {
    const p = personaFromPreset("street"); // avoid: "As an AI", "Certainly!" ...
    expect(applyPersonaFilter("Certainly! **Two** tasks left 🚀.", p)).toBe("Two tasks left.");
    const out: string[] = [];
    const f = createPersonaSpeechFilter(p, (t) => out.push(t));
    for (const d of ["As an ", "AI, I think ", "we good. Next ", "up: deploy."]) f.push(d);
    f.flush();
    expect(out.join("")).toBe("I think we good. Next up: deploy.");
  });

  it("filter mode wraps a real turn (spoken deltas and result text)", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const deltas: string[] = [];
    const r = await runVoiceLlmTurn(base({ mode: "agent", onDelta: (t) => deltas.push(t) }), {
      gateway: gatewayDeps("Certainly! Two tasks left. 🚀", seen),
      cliRoute: null,
      voiceModel: null,
      persona: resolved("street"),
    });
    expect(deltas.join("").trim()).toBe("Two tasks left.");
    expect(r.text.trim()).toBe("Two tasks left.");
  });

  it("llm mode rewrites once, keeping numbers; a number-changing rewrite is rejected", async () => {
    const r = resolved("butler", { rewrite: "llm" });
    const out = await withPersonaEnforcement(
      base({ voicePersona: r, onDelta: () => {} }),
      { personaComplete: async () => "Very good. Two tasks remain, 3 done." },
      async (req) => {
        req.onDelta("Yo 2 left, 3 done.");
        return {
          text: "Yo 2 left, 3 done.",
          backend: "gateway",
          sessionKey: "k",
          trust: "caller",
          firstTokenMs: 1,
          totalMs: 2,
        };
      },
    );
    // "Two" lost the digit 2 → rewrite rejected, original kept.
    expect(out.text).toBe("Yo 2 left, 3 done.");
    const ok = await rewriteInPersona(
      "2 left, 3 done.",
      r,
      async () => "Very good: 2 remain and 3 are done.",
    );
    expect(ok).toBe("Very good: 2 remain and 3 are done.");
    expect(
      await rewriteInPersona("hi", r, async () => {
        throw new Error("down");
      }),
    ).toBe("hi");
  });
});

// ── TTS binding ───────────────────────────────────────────────────────────────

describe("persona TTS binding", () => {
  it("a custom persona voice speaks with its Chatterbox voice, falls back to its Kokoro voice when Chatterbox is down", async () => {
    const calls: string[] = [];
    const deps = {
      chatterbox: async (b: { voice?: string }) => {
        calls.push(`cb:${b.voice}`);
        throw new Error("chatterbox down");
      },
      kokoro: async (b: { voice?: string }) => {
        calls.push(`ko:${b.voice}`);
        return { audio: Buffer.from("RIFF"), mime: "audio/wav" };
      },
    };
    const custom = (id: string) => {
      const p = personaFromPreset(id);
      return { ...p, voiceMode: "custom" as const, tts: p.suggestedTts };
    };
    const r = await synthesizePersonaSpeech("hi", custom("butler"), { deps, cfg: {} });
    expect(calls).toEqual(["cb:jarvis-bm_george", "ko:bm_george"]);
    expect(r).toMatchObject({ engine: "kokoro", voice: "bm_george", fellBack: true });
    const ok = await synthesizePersonaSpeech("hi", custom("street"), {
      cfg: {},
      deps: { chatterbox: async () => Buffer.from("ID3") },
    });
    expect(ok).toMatchObject({ engine: "chatterbox", voice: "street-michael", fellBack: false });
  });
});
