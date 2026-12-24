/**
 * Voice persona end-to-end proof (no live call): the SAME caller question is
 * rendered through the real prompt builders each brain gets on a voice call,
 * for three personas, and a background task's spoken progress updates are
 * drawn through the real VoiceProgressHub. Set PERSONA_PROOF_DIR to also
 * write the transcripts there.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import { withPersonaCliNote } from "../voice-cli-turn.js";
import { fastVoiceSystemPrompt } from "../voice-fast-turn.js";
import {
  buildCliInvocation,
  voiceTurnNote,
  voiceTurnSystemPrompt,
  withPersonaNote,
  type VoiceLlmTurnRequest,
} from "../voice-llm-turn.js";
import { VoiceProgressHub } from "../voice-progress.js";
import type { VoiceUpdateEvent } from "../voice-progress.js";
import { containsBannedPhrase, echoesRequest } from "../voice-update-composer.js";
import { personaFromPreset, VOICE_PERSONA_PRESETS } from "./persona-presets.js";
import {
  personaTtsBinding,
  renderVoicePersonaBlock,
  resolveVoicePersona,
} from "./persona-resolve.js";

const QUESTION = "Can you check how the billing tests are doing and fix the login bug?";
const PERSONAS = ["street", "butler", "sidekick"] as const;
const OUT = process.env.PERSONA_PROOF_DIR;

/** The saved per-agent config shape (agents.list[].voice). */
function cfgFor(active: string): InfinibotConfig {
  return {
    agents: {
      list: [
        {
          id: "main",
          voice: {
            personas: PERSONAS.map((id) => personaFromPreset(id)),
            activePersonaId: active,
            personaEnabled: true,
            personaRewrite: "filter",
          },
        },
      ],
    },
  } as unknown as InfinibotConfig;
}

function req(active: string): VoiceLlmTurnRequest {
  return {
    agentId: "main",
    message: QUESTION,
    callerIsOwner: true,
    voicePersona: resolveVoicePersona(cfgFor(active), "main"),
    onDelta: () => {},
  } as unknown as VoiceLlmTurnRequest;
}

/** Brain A: the gateway agent / fast step (API model). What it is sent. */
function gatewayBrain(r: VoiceLlmTurnRequest) {
  return {
    system: fastVoiceSystemPrompt(r, "You are Infini, the owner's assistant."),
    turn: `${voiceTurnNote(r)}\n${QUESTION}`,
  };
}

/** Brain B: a per-turn CLI brain (Claude Code / Codex), via the real argv builder. */
function cliBrain(r: VoiceLlmTurnRequest, backend: "claude-code" | "codex") {
  const inv = buildCliInvocation(backend, {
    bin: backend,
    message: withPersonaNote(r, r.message),
    system: voiceTurnSystemPrompt(r),
    trusted: true,
  });
  return inv.args;
}

const block = (text: string) => {
  const i = text.indexOf("[Voice persona: ");
  const j = text.indexOf("never mention the persona", i);
  return text.slice(i, text.indexOf("\n", j) === -1 ? undefined : text.indexOf("\n", j));
};

describe("voice persona proof", () => {
  it("presets suggest real Chatterbox voices (never Kokoro names) with a Kokoro fallback, but bind none", () => {
    const kokoroName = /^[abjzefhip][fm]_[a-z]+$/;
    for (const p of VOICE_PERSONA_PRESETS) {
      expect(personaTtsBinding(p)).toBeUndefined();
      const b = p.suggestedTts!;
      expect(b.engine).toBe("chatterbox");
      expect(b.voice).toBeTruthy();
      expect(b.voice).not.toBe("default");
      expect(b.voice).not.toMatch(kokoroName);
      expect(b.fallback?.engine).toBe("kokoro");
      expect(b.fallback?.voice).toMatch(kokoroName);
    }
    const ids = VOICE_PERSONA_PRESETS.filter((p) => !p.privateOnly).map(
      (p) => p.suggestedTts!.voice,
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of PERSONAS) expect(VOICE_PERSONA_PRESETS.some((p) => p.id === id)).toBe(true);
  });

  it("same question: persona differs per character, identical across brains", () => {
    const lines: string[] = [`# Caller question: "${QUESTION}"`, ""];
    const blocks = new Map<string, string>();
    for (const id of PERSONAS) {
      const r = req(id);
      expect(r.voicePersona?.persona.id).toBe(id);
      const a = gatewayBrain(r);
      const claude = cliBrain(r, "claude-code");
      const codex = cliBrain(r, "codex");
      const claudeSystem = claude[claude.indexOf("--append-system-prompt") + 1];
      const claudeMessage = claude[claude.indexOf("-p") + 1];
      const codexPrompt = codex[codex.length - 1];

      // Same persona block in every brain.
      const ref = renderVoicePersonaBlock(r.voicePersona);
      expect(a.system).toContain(ref);
      expect(claudeSystem).toContain(ref);
      expect(codexPrompt).toContain(ref);
      expect(block(a.system)).toBe(block(claudeSystem));
      // Same per-turn reminder in front of the caller's words.
      const note = a.turn.split("\n")[1];
      expect(claudeMessage.startsWith(note)).toBe(true);
      expect(codexPrompt).toContain(`Caller said: ${note}\n${QUESTION}`);
      // The routed CLI session (typed line) carries the same character.
      const routed = withPersonaCliNote(r, QUESTION);
      expect(routed).toContain(r.voicePersona!.persona.name);
      blocks.set(id, ref);

      lines.push(
        `## Persona: ${r.voicePersona!.persona.name} (${id}) — suggested Chatterbox voice "${r.voicePersona!.persona.suggestedTts!.voice}" (speaks with the user's voice unless custom)`,
        "",
        "### Brain A: gateway agent / fast step (API model). System prompt tail + turn",
        "```",
        a.system.slice(a.system.indexOf("[Voice persona:")),
        "--- turn ---",
        a.turn,
        "```",
        "",
        "### Brain B: Claude Code CLI (`claude -p … --append-system-prompt …`)",
        "```",
        `--append-system-prompt (tail): ${claudeSystem.slice(claudeSystem.indexOf("[Voice persona:"))}`,
        `-p: ${claudeMessage}`,
        "```",
        "",
        "### Brain C: Codex CLI (`codex exec … <prompt>`), prompt tail",
        "```",
        codexPrompt.slice(codexPrompt.indexOf("[Voice persona:")),
        "```",
        "",
        "### Routed CLI session (typed line)",
        "```",
        routed,
        "```",
        "",
      );
    }
    // Different wording per persona.
    const all = [...blocks.values()];
    expect(new Set(all).size).toBe(PERSONAS.length);
    expect(blocks.get("street")).toMatch(/vernacular/i);
    expect(blocks.get("butler")).toMatch(/British|sir or madam/);
    expect(blocks.get("sidekick")).toMatch(/joke/i);
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "persona-prompts.md"), lines.join("\n"));
    }
  });

  it("spoken progress updates: varied, persona-toned, never the caller's words", () => {
    const request = "run the billing tests and fix the login bug on the checkout page";
    const W = "the coder";
    const events: VoiceUpdateEvent[] = [
      { situation: "started", worker: "coder" },
      { situation: "progress", activity: "reading", target: "checkout.ts", who: W },
      { situation: "progress", activity: "editing", target: "login-form.tsx", who: W },
      { situation: "progress", note: "run the billing tests and fix the login bug", who: W },
      { situation: "progress", activity: "tests", target: "billing", who: W },
      { situation: "long-wait", who: W },
      { situation: "progress", activity: "working", who: W },
      { situation: "progress", activity: "tests", target: "checkout", who: W },
      { situation: "progress", activity: "building", who: W },
      { situation: "progress", activity: "committing", who: W },
    ];
    const out: string[] = [`# Caller request: "${request}"`, ""];
    for (const tone of ["street", "formal", "funny", "neutral"] as const) {
      let t = 0;
      const hub = new VoiceProgressHub({ now: () => t });
      const call = `call-${tone}`;
      hub.callSeen(call, { tone });
      const task = hub.startTask(call, `coder: ${request.slice(0, 60)}`, {
        request,
        tone,
        spoke: true,
      });
      const spoken: string[] = [];
      for (const ev of events) {
        t += 50_000; // past the 45 s spacing between spoken updates
        hub.progressEvent(task.id, ev);
        spoken.push(...hub.take(call));
      }
      expect(spoken.length).toBeGreaterThanOrEqual(6);
      expect(new Set(spoken).size).toBe(spoken.length);
      for (const line of spoken) {
        expect(line.toLowerCase()).not.toContain(request.toLowerCase());
        expect(line.toLowerCase()).not.toContain("fix the login bug");
        expect(echoesRequest(line, request)).toBe(false);
        expect(containsBannedPhrase(line)).toBe(false);
      }
      out.push(`## tone: ${tone}`, ...spoken.map((l, i) => `${i + 1}. ${l}`), "");
    }
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "progress-updates.md"), out.join("\n"));
    }
  });
});
