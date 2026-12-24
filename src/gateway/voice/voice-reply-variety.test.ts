import { afterEach, describe, expect, it } from "vitest";

import { clearAcksForTests, pickAck } from "./voice-ack.js";
import { fastVoiceSystemPrompt } from "./voice-fast-turn.js";
import { voiceTurnNote, voiceTurnSystemPrompt } from "./voice-llm-turn.js";
import { personaFromPreset } from "./persona/persona-presets.js";
import { renderVoicePersonaBlock } from "./persona/persona-resolve.js";
import type { ResolvedVoicePersona } from "./persona/persona-types.js";
import { VOICE_PERSONA_PRESETS } from "./persona/persona-presets.js";
import {
  clearVoiceRepliesForTests,
  createOpenerGuard,
  recordVoiceReply,
  replyOpener,
  statusExamplesFor,
  trimRepeatedOpener,
  VARIETY_RULE,
  varietyTurnNote,
} from "./voice-reply-variety.js";
import { isComposed, VoiceUpdateComposer } from "./voice-update-composer.js";

const resolved = (id: string): ResolvedVoicePersona => ({
  agentId: "main",
  persona: personaFromPreset(id),
  source: "config",
  rewrite: "filter",
  inChat: false,
});

afterEach(() => {
  clearVoiceRepliesForTests();
  clearAcksForTests();
});

describe("voice reply variety", () => {
  it("every voice prompt carries the no-repeat rule (with and without a persona)", () => {
    for (const voicePersona of [null, resolved("street")]) {
      expect(
        voiceTurnSystemPrompt({ callerIsOwner: true, provider: "local", voicePersona }),
      ).toContain(VARIETY_RULE);
      expect(
        fastVoiceSystemPrompt({ callerIsOwner: true, agentId: "main", voicePersona }, ""),
      ).toContain(VARIETY_RULE);
    }
    expect(VARIETY_RULE).toMatch(/never open two replies in a row with the same word/);
    expect(VARIETY_RULE).toMatch(/Done, I started/);
  });

  it("each persona's block has its own short-reply examples, distinct between personas", () => {
    const seen = new Set<string>();
    for (const p of VOICE_PERSONA_PRESETS) {
      const block = renderVoicePersonaBlock(resolved(p.id));
      expect(block).toContain("Short replies and status lines in this voice");
      expect(block).toContain("Your personality shows in EVERY reply");
      const ex = statusExamplesFor(p.tone);
      expect(ex.length).toBeGreaterThanOrEqual(3);
      // the example shapes differ from each other (no shared opener)
      expect(new Set(ex.map(replyOpener)).size).toBe(ex.length);
      seen.add(ex.join("|"));
    }
    // street, formal, hype, dry, warm, calm, funny, exec: all different
    expect(seen.size).toBeGreaterThanOrEqual(8);
  });

  it("the turn note names the openers the caller just heard", () => {
    recordVoiceReply("k", "Done, I started a coder on the login bug.");
    recordVoiceReply("k", "Done, I started the research run.");
    const note = varietyTurnNote("k");
    expect(note).toContain('"done i started"');
    expect(note).toMatch(/Open this one differently/);
    const req = { callerIsOwner: true, voicePersona: resolved("butler"), varietyNote: note };
    // system prompt only: never in the message the chat transcript stores
    expect(voiceTurnNote(req)).not.toContain(note);
    expect(voiceTurnSystemPrompt({ ...req, provider: "local" })).toContain(note);
    expect(varietyTurnNote("empty")).toBe("");
    // the provider's history counts too
    expect(
      varietyTurnNote("other", [
        { role: "user", content: "start a coder" },
        { role: "assistant", content: "Okay so the coder is going." },
      ]),
    ).toContain('"okay so the"');
  });

  it("trims a filler opener that repeats the previous reply's", () => {
    const prev = "Done, I started a coder on the login bug.";
    expect(trimRepeatedOpener("Done, I started the research run.", prev)).toBe(
      "I started the research run.",
    );
    // different opener: unchanged
    expect(trimRepeatedOpener("Okay, the build passed.", prev)).toBe("Okay, the build passed.");
    // no previous / no filler / nothing after it: unchanged
    expect(trimRepeatedOpener("Done, x", undefined)).toBe("Done, x");
    expect(trimRepeatedOpener("The build passed.", prev)).toBe("The build passed.");
    expect(trimRepeatedOpener("Done.", "Done.")).toBe("Done.");
  });

  it("the streaming guard trims before TTS hears it, and passes the rest through", () => {
    let out = "";
    const g = createOpenerGuard("Done, I started X.", (t) => (out += t));
    for (const t of ["Do", "ne, ", "I st", "arted ", "the build", ", tests next."]) g.push(t);
    g.flush();
    expect(out).toBe("I started the build, tests next.");
    let out2 = "";
    const g2 = createOpenerGuard(undefined, (t) => (out2 += t));
    g2.push("Done, ");
    g2.push("all good.");
    g2.flush();
    expect(out2).toBe("Done, all good.");
  });

  it("acknowledgements follow the persona and never repeat the last opener", () => {
    const street = [1, 2, 3].map(() => pickAck("c1", "delegate", undefined, "street"));
    expect(street.every((a) => /bet|say less|on it/i.test(a))).toBe(true);
    expect(new Set(street).size).toBe(3);
    // the model's own ack with the same opener as the last one is replaced
    pickAck("c3", "delegate", "Done, I started a coder on it.");
    const second = pickAck("c3", "delegate", "Done, I started the research.", "formal");
    expect(second.toLowerCase().startsWith("done")).toBe(false);
  });

  it("progress 'started' updates sound like the persona and never repeat a template", () => {
    let t = 0;
    const c = new VoiceUpdateComposer({ now: () => t });
    const persona = { tone: "street" as const };
    const lines = [0, 1, 2].map((i) => {
      t += 60_000;
      const r = c.compose({ situation: "started", worker: "coder" }, { persona, stream: `s${i}` });
      return isComposed(r) ? r.text : "";
    });
    expect(lines.every(Boolean)).toBe(true);
    expect(new Set(lines).size).toBe(3);
  });
});
