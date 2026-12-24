import { describe, expect, it } from "vitest";
import { SpeechShaper } from "./voice-speech.js";
import {
  containsBannedPhrase,
  FILLER_LEAD,
  filterSpokenSentence,
  VoiceUpdateComposer,
} from "./voice-update-composer.js";

/** The exact lines the owner kept hearing on calls (2026-11-28). */
const OWNER_HEARD = [
  "Alright, this one needs a bit longer.",
  "Quick update on this.",
  "Sorry, this is going to take a little longer, I'll get back to you.",
  "This one needs a bit longer, so I'll keep working on it and tell you when it's done.",
  "Hang tight, still working on it.",
  "One moment.",
  "Give me a moment.",
];

function shape(deltas: string[], composer = new VoiceUpdateComposer()) {
  const out: string[] = [];
  const s = new SpeechShaper({
    emit: (t) => out.push(t),
    filter: (x) => filterSpokenSentence(x, composer),
    holdLead: FILLER_LEAD,
  });
  for (const d of deltas) s.push(d);
  s.end();
  return { out, spoken: out.join("").trim() };
}

describe("brain post-filter (filterSpokenSentence)", () => {
  it("drops every owner-reported hold line", () => {
    for (const line of OWNER_HEARD) expect(filterSpokenSentence(line)).toBe("");
  });

  it("keeps the concrete part of a sentence and cuts the filler clause", () => {
    expect(filterSpokenSentence("Quick update: the tests passed in auth.test.ts.")).toBe(
      "The tests passed in auth.test.ts.",
    );
    const kept = filterSpokenSentence("Sorry, the build failed on step three.");
    expect(kept).toBe("The build failed on step three.");
    expect(containsBannedPhrase(kept)).toBe(false);
  });

  it("leaves normal answers untouched", () => {
    for (const line of [
      "It's 31 degrees in Bangkok right now.",
      "Your board has four open cards.",
      "Okay.",
      "Done.",
    ])
      expect(filterSpokenSentence(line, new VoiceUpdateComposer())).toBe(line);
  });

  it("drops a status line the call already heard (exact or near copy), keeps fresh ones", () => {
    const c = new VoiceUpdateComposer();
    expect(filterSpokenSentence("The coder is still running the auth tests.", c)).not.toBe("");
    expect(filterSpokenSentence("The coder is still running the auth tests.", c)).toBe("");
    expect(filterSpokenSentence("Coder still running those auth tests now.", c)).toBe("");
    expect(filterSpokenSentence("Twelve of fourteen tests passed in billing.ts.", c)).not.toBe("");
  });
});

describe("SpeechShaper with the brain filter", () => {
  it("never speaks a reply that is only a hold line", () => {
    for (const line of OWNER_HEARD) {
      const words = line.split(/(?<= )/);
      expect(shape(words).spoken).toBe("");
    }
  });

  it("speaks the real result after a filler opener", () => {
    const { spoken } = shape([
      "Alright, this one ",
      "needs a bit longer. ",
      "The deploy log shows ",
      "two failed health checks on port 18789.",
    ]);
    expect(spoken).toBe("The deploy log shows two failed health checks on port 18789.");
  });

  it("streams a normal first sentence word by word (no added first-audio latency)", () => {
    const out: string[] = [];
    const s = new SpeechShaper({
      emit: (t) => out.push(t),
      filter: (x) => filterSpokenSentence(x),
      holdLead: FILLER_LEAD,
    });
    // Four words in: the opening is decided and released before the sentence ends.
    s.push("Your board has four ");
    expect(out.join("")).toBe("Your board has four ");
    s.push("open cards ");
    expect(out.join("")).toContain("open");
    s.push("today. Hang tight, still working on it.");
    s.end();
    expect(out.join("").trim()).toBe("Your board has four open cards today.");
  });

  it("filters later sentences and later messages", () => {
    const out: string[] = [];
    const s = new SpeechShaper({
      emit: (t) => out.push(t),
      filter: (x) => filterSpokenSentence(x),
      holdLead: FILLER_LEAD,
    });
    s.push("Opening the deploy log now.");
    s.boundary();
    s.push("Quick update on this. The log has three errors in the gateway file.");
    s.end();
    expect(out.join("").trim()).toBe(
      "Opening the deploy log now. The log has three errors in the gateway file.",
    );
  });

  it("composed lines said by the voice layer skip the filter", () => {
    const c = new VoiceUpdateComposer();
    const out: string[] = [];
    const s = new SpeechShaper({
      emit: (t) => out.push(t),
      filter: (x) => filterSpokenSentence(x, c),
      holdLead: FILLER_LEAD,
    });
    c.noteSpoken("Reading the voice turn file, two minutes in.");
    s.push("Checking.");
    s.say("Reading the voice turn file, two minutes in.");
    s.end();
    expect(out.join("")).toContain("Reading the voice turn file, two minutes in.");
  });

  it("without a filter the shaper is unchanged", () => {
    const out: string[] = [];
    const s = new SpeechShaper({ emit: (t) => out.push(t) });
    s.push("Quick update on this.");
    s.end();
    expect(out.join("").trim()).toBe("Quick update on this.");
  });
});

describe("composer memory limits", () => {
  it("remembers 20 updates and rejects >=50% token overlap", () => {
    const c = new VoiceUpdateComposer();
    for (let i = 0; i < 20; i++) c.noteSpoken(`Line ${i} about file${i}.ts and step ${i}.`);
    expect(c.recent()).toHaveLength(20);
    expect(c.recent()[0]).toContain("Line 0");
    const near = new VoiceUpdateComposer();
    near.noteSpoken("Running the auth tests in gateway.ts");
    expect(near.alreadyHeard("Running auth tests in gateway.ts right now", true)).toBe(true);
  });
});
