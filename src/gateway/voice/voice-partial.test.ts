import { describe, expect, it } from "vitest";

import {
  PartialStabilizer,
  isWordPrefix,
  sameUtterance,
  utteranceWords,
  wordCount,
} from "./voice-partial.js";

describe("partial transcript stabilizer (LocalAgreement-2)", () => {
  it("only words two hypotheses agree on become stable; the newest word stays tentative", () => {
    const s = new PartialStabilizer();
    const a = s.push("Can you");
    expect(a.stable).toBe("");
    expect(a.unstable).toBe("Can you");
    const b = s.push("Can you check the");
    // "Can you" agreed by both; "check the" is new.
    expect(b.stable).toBe("Can you");
    expect(b.unstable).toBe("check the");
    expect(b.grew).toBe(true);
    const c = s.push("Can you check the kanban");
    expect(c.stable).toBe("Can you check the");
    expect(c.unstable).toBe("kanban");
    expect(c.corrected).toBe(false);
    expect(c.seq).toBe(3);
  });

  it("a word cut by the end of the audio never becomes stable from one hypothesis", () => {
    const s = new PartialStabilizer();
    s.push("open the kan");
    const u = s.push("open the kanban");
    expect(u.stable).toBe("open the");
    expect(u.unstable).toBe("kanban");
  });

  it("punctuation and case differences between passes are not disagreements", () => {
    const s = new PartialStabilizer();
    s.push("hey, open my board");
    const u = s.push("Hey open my board please");
    expect(u.stable).toBe("Hey open my board");
  });

  it("a later hypothesis that contradicts stable words is a CORRECTION and shrinks the stable prefix", () => {
    const s = new PartialStabilizer();
    s.push("send the report to mark");
    s.push("send the report to mark today");
    expect(s.stable).toBe("send the report to mark");
    const c = s.push("send the report to Mike today");
    expect(c.corrected).toBe(true);
    expect(c.stable).toBe("send the report to");
    expect(c.unstable).toBe("Mike today");
  });

  it("reset() starts a new utterance", () => {
    const s = new PartialStabilizer();
    s.push("one two three");
    s.push("one two three four");
    s.reset();
    expect(s.stable).toBe("");
    expect(s.push("five").seq).toBe(1);
  });
});

describe("word-level comparisons", () => {
  it("isWordPrefix ignores case, punctuation and fillers", () => {
    expect(isWordPrefix("Can you check", "um, can you check the board?")).toBe(true);
    expect(isWordPrefix("", "anything")).toBe(true);
    expect(isWordPrefix("check the kanban", "check the calendar")).toBe(false);
    expect(isWordPrefix("check the board now", "check the board")).toBe(false);
  });

  it("sameUtterance compares content words only", () => {
    expect(sameUtterance("Open the board.", "open the board")).toBe(true);
    expect(sameUtterance("uh open the board", "Open the board!")).toBe(true);
    expect(sameUtterance("open the board", "open the boards")).toBe(false);
  });

  it("utteranceWords drops punctuation-only tokens; wordCount skips fillers", () => {
    expect(utteranceWords("well — hello , there")).toEqual(["well", "hello", "there"]);
    expect(wordCount("um so uh yes")).toBe(2);
  });
});
