import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { collapseRepeats, formatGuardLog, guardTranscript } from "./transcript-guard.js";

const cr = (s: string) => {
  const b = Buffer.from(s, "utf8");
  return b.length / Math.max(1, deflateSync(b).length);
};

describe("guardTranscript — loops", () => {
  it("collapses the owner's 45× loop, cut off mid-word, to one sentence", () => {
    const unit = "It's a little bit more stylish than usual.";
    const raw = `${Array(45).fill(unit).join(" ")} It's a little bi`;
    const r = guardTranscript(raw, { compressionRatio: cr });
    expect(r.text).toBe(unit);
    expect(r.triggered).toBe(true);
    expect(r.stats.loops[0]).toMatchObject({ words: 8, repeats: 45 });
    expect(r.stats.compressionIn).toBeGreaterThan(2.4);
    expect(formatGuardLog("test", r)).toContain("loops=");
  });

  it("keeps the text before and after a loop", () => {
    const raw =
      "Open the launch PDF. Make it gold. Make it gold. Make it gold. Make it gold. Then send it.";
    expect(guardTranscript(raw).text).toBe("Open the launch PDF. Make it gold. Then send it.");
  });

  it("collapses a two-sentence cycle to one cycle, not two", () => {
    const raw = Array(6).fill("I see. That makes sense.").join(" ");
    expect(guardTranscript(raw).text).toBe("I see. That makes sense.");
  });

  it("collapses a whole long sentence said twice back-to-back", () => {
    const s = "Okay so for the launch PDF I want the cover to feel premium, black and gold.";
    expect(guardTranscript(`${s} ${s}`).text).toBe(s);
  });

  it("collapses a 3-copy medium phrase but treats case and punctuation as the same words", () => {
    expect(
      guardTranscript("Hello there friend. hello there friend, Hello there friend!").text,
    ).toBe("Hello there friend.");
  });
});

describe("guardTranscript — legit repetition is kept", () => {
  const keep = [
    "No no no, not the old one, the new one.",
    "No, no, no, not that.",
    "Very very very good.",
    "The first item, the second item, and the third item should each get an icon.",
    "Buy, buy, buy!",
    "Knock knock. Who's there?",
    "Go to www.example.com",
    "I want to subscribe",
    "Thank you.",
    "Call 1000000000 now",
    "One, two, three, four, five, six.",
    "I said yes. Yes. I mean it.",
  ];
  for (const t of keep) {
    it(`keeps: ${t}`, () => {
      const r = guardTranscript(t, { compressionRatio: cr });
      expect(r.text).toBe(t);
      expect(r.triggered).toBe(false);
    });
  }
});

describe("guardTranscript — hallucinations", () => {
  it("drops 'Thank you for watching!' tacked onto real speech", () => {
    const r = guardTranscript("It's a little bit more stylish than usual. Thank you for watching!");
    expect(r.text).toBe("It's a little bit more stylish than usual.");
    expect(r.stats.droppedHallucinations[0]).toMatch(/thank you for watching/i);
  });

  it("drops caption credits", () => {
    expect(guardTranscript("Subtitles by the Amara.org community").text).toBe("");
    expect(guardTranscript("Hey. Transcription by CastingWords").text).toBe("Hey.");
  });

  it("drops glyph loops from silence", () => {
    const r = guardTranscript("ლლლლლლლლლლლლლლლლლლლლლლლლლლ�ლლლლლლლლ�");
    expect(r.text).toBe("");
    expect(r.triggered).toBe(true);
  });

  it("drops sound tags", () => {
    expect(
      guardTranscript(" It's a little bit more stylish than usual. (clippers buzzing) [ Silence ]")
        .text,
    ).toBe("It's a little bit more stylish than usual.");
    expect(guardTranscript("[BLANK_AUDIO]").text).toBe("");
    expect(guardTranscript("♪ ♪").text).toBe("");
  });

  it("drops weak one-liners only on silent audio", () => {
    expect(guardTranscript("Thank you.", { nearSilent: true }).text).toBe("");
    expect(guardTranscript("you", { nearSilent: true }).text).toBe("");
    expect(guardTranscript("Thank you.", { nearSilent: false }).text).toBe("Thank you.");
    expect(guardTranscript("Thank you for the update.", { nearSilent: true }).text).toBe(
      "Thank you for the update.",
    );
  });
});

describe("collapseRepeats", () => {
  it("is a no-op on plain text", () => {
    const t = "Open the dashboard and show me today's numbers.";
    expect(collapseRepeats(t)).toEqual({ text: t, loops: [] });
  });
  it("aggressive mode collapses 2 copies of a short phrase", () => {
    expect(collapseRepeats("make it gold make it gold", true).text).toBe("make it gold");
    expect(collapseRepeats("make it gold make it gold").text).toBe("make it gold make it gold");
  });
});
