import { describe, expect, it } from "vitest";
import { chunkAll, DEFAULT_CHUNKER, SpeechChunker } from "./speech-chunker.js";

/** Stream `text` word by word (what /api/voice/turn sends) and collect the pieces. */
function streamWords(text: string, c = new SpeechChunker()): string[] {
  const out: string[] = [];
  const words = text.split(/(?<= )/);
  for (const w of words) out.push(...c.push(w));
  out.push(...c.flush());
  return out;
}

describe("SpeechChunker", () => {
  it("never speaks word-sized fragments: a streamed reply becomes a few natural pieces", () => {
    const reply =
      "Sure, I can help with that. Your calendar is clear this afternoon, so I booked the dentist for three. I also sent the confirmation to your email.";
    const pieces = streamWords(reply);
    expect(pieces).toEqual([
      "Sure, I can help with that.",
      // second piece is mid-sized (synthesized while the short first one plays)
      "Your calendar is clear this afternoon,",
      "so I booked the dentist for three. I also sent the confirmation to your email.",
    ]);
    expect(pieces.join(" ")).toBe(reply);
  });

  it("the first piece is short (fast first audio): a long opening sentence is cut at a clause", () => {
    const pieces = streamWords(
      "Okay so the deployment finished about ten minutes ago, and every check passed on the first try without retries.",
    );
    expect(pieces[0]).toBe("Okay so the deployment finished about ten minutes ago,");
    expect(pieces[1]).toBe("and every check passed on the first try without retries.");
  });

  it("merges tiny sentences instead of synthesizing them alone", () => {
    expect(streamWords("Yes. Done. The file is saved in your notes folder now.")).toEqual([
      "Yes. Done.",
      "The file is saved in your notes folder now.",
    ]);
    // A 3-char opener waits for more (below firstHardMin).
    expect(streamWords("Ok. That works.")).toEqual(["Ok. That works."]);
  });

  it("does not split numbers or decimals", () => {
    const pieces = streamWords("The total is 3.14 times 1,000 dollars which is 3,140 dollars. That is all.");
    expect(pieces[0]).toBe("The total is 3.14 times 1,000 dollars which is 3,140 dollars.");
  });

  it("cuts a run-on at a word boundary under the max length", () => {
    const long = `${"word ".repeat(80).trim()}.`;
    const pieces = streamWords(long);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(220);
    expect(pieces.join(" ")).toBe(long);
  });

  it("flush releases a half sentence (the model went quiet before a tool call)", () => {
    const c = new SpeechChunker();
    expect(c.push("Let me check ")).toEqual([]);
    expect(c.push("your screen")).toEqual([]);
    expect(c.flush()).toEqual(["Let me check your screen"]);
    expect(c.count).toBe(1);
  });

  it("chunkAll treats a whole text's final sentence end as a boundary", () => {
    expect(chunkAll("The coder finished: tests pass.")).toEqual(["The coder finished: tests pass."]);
    expect(chunkAll("")).toEqual([]);
  });

  it("speaks a long multi-paragraph reply in full: sentence-sized pieces, in order, no word cut", () => {
    // The gateway no longer caps a call reply at ~520 chars (voice-speech.ts), so
    // long replies reach this chunker whole; every piece must stay far below
    // the /api/voice/tts 2000-char input limit.
    const paragraphs = Array.from(
      { length: 6 },
      (_, p) =>
        `Paragraph ${p + 1} starts here. The deploy for step ${p + 1} finished and the checks are green, so the next stage can begin right away. ` +
        `Nothing in this part was skipped, and the numbers line up with what we expected yesterday.`,
    );
    const reply = paragraphs.join(" ");
    expect(reply.length).toBeGreaterThan(1200);
    const pieces = streamWords(reply);
    expect(pieces.join(" ")).toBe(reply);
    for (const p of pieces) {
      expect(p.length).toBeLessThanOrEqual(DEFAULT_CHUNKER.max);
      // Every piece ends on a sentence or clause boundary, never inside a word.
      expect(p).toMatch(/[.!?,;:]$/);
    }
    // Word-by-word streaming never yields a piece that splits a word.
    const words = new Set(reply.split(/\s+/));
    for (const p of pieces) for (const w of p.split(/\s+/)) expect(words.has(w)).toBe(true);
  });
});
