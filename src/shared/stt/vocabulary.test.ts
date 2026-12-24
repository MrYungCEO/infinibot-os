import { describe, expect, it } from "vitest";
import { guardTranscript } from "./transcript-guard.js";
import {
  correctVocabulary,
  DEFAULT_STT_VOCABULARY,
  isPromptEcho,
  sttVocabularyPrompt,
} from "./vocabulary.js";

describe("sttVocabularyPrompt", () => {
  it("lists every built-in term once, as one sentence", () => {
    const p = sttVocabularyPrompt();
    for (const t of DEFAULT_STT_VOCABULARY) expect(p).toContain(t);
    expect(p.endsWith(".")).toBe(true);
    expect(p.length).toBeLessThan(600);
  });

  it("adds extra terms, dedupes case-insensitively and strips commas/newlines", () => {
    const p = sttVocabularyPrompt(["infinibot", "Ankhu, Labs", "Ankhu\nLabs", " "]);
    expect(p.match(/infinibot/gi)?.length).toBe(1);
    expect(p).toContain("Ankhu Labs");
    expect(p.match(/Ankhu Labs/g)?.length).toBe(1);
  });

  it("stays under the prompt budget with a huge extra list", () => {
    const extra = Array.from({ length: 200 }, (_, i) => `Term number ${i}`);
    expect(sttVocabularyPrompt(extra).length).toBeLessThanOrEqual(600);
  });
});

describe("correctVocabulary", () => {
  const cases: Array<[string, string]> = [
    ["Open King Leave Wall and check sales", "Open KinglyVault and check sales"],
    ["log into kingly vault", "log into KinglyVault"],
    ["the Kingley Volt dashboard", "the KinglyVault dashboard"],
    ["King Lee vault courses", "KinglyVault courses"],
    ["Keely Intelligent Systems portfolio", "Kingly Intelligence Systems portfolio"],
    ["tell Infinity Box to do it", "tell InfiniBot to do it"],
    ["the infinity bot gateway", "the InfiniBot gateway"],
    ["Infini Bot", "InfiniBot"],
    ["open the AWS map", "open the mesh map"],
    ["show me the mash map", "show me the mesh map"],
    ["the WAP is broken", "the web app is broken"],
    ["fix the robo voice persona", "fix the Robovoice persona"],
    ["Fly Pick renders", "FlyPic renders"],
    ["send it to Many Chat", "send it to ManyChat"],
    ["buy it on Name Cheap", "buy it on Namecheap"],
    ["check infinity trade", "check Infinitrade"],
    ["vector games signals", "Vector Games signals"],
  ];
  it.each(cases)("%s → %s", (input, expected) => {
    const r = correctVocabulary(input);
    expect(r.text).toBe(expected);
    expect(r.fixes.length).toBeGreaterThan(0);
  });

  it("never touches ordinary speech", () => {
    const plain = [
      "The clerk will resend the email to the pro agency.",
      "Infinity is a big number and the box is red.",
      "My king left the wall standing.",
      "A robot voice sounds flat.",
      "I need to fly and pick up the kids.",
      "There are many chats open.",
      "An infinite but bounded loop.",
      "Amazon AWS is down and the map app is fine.",
      "Wapping is a place in London.",
    ];
    for (const t of plain) expect(correctVocabulary(t)).toEqual({ text: t, fixes: [] });
  });

  it("leaves already-correct names alone and reports no fixes", () => {
    const t = "InfiniBot, KinglyVault, FlyPic, Whop and the mesh map in the web app.";
    expect(correctVocabulary(t)).toEqual({ text: t, fixes: [] });
  });
});

describe("isPromptEcho", () => {
  it("flags the vocabulary read back", () => {
    expect(isPromptEcho(sttVocabularyPrompt())).toBe(true);
    expect(isPromptEcho("InfiniBot, KinglyVault, Robovoice, FlyPic, Whop.")).toBe(true);
  });
  it("keeps real sentences that mention a few names", () => {
    expect(isPromptEcho("Open KinglyVault and check the spring sale page.")).toBe(false);
    expect(
      isPromptEcho(
        "Tell InfiniBot to push the FlyPic and Robovoice fixes to the gateway today please.",
      ),
    ).toBe(false);
    expect(isPromptEcho("")).toBe(false);
  });
});

describe("guardTranscript + vocabulary", () => {
  it("rewrites mishearings and reports it as triggered", () => {
    const r = guardTranscript("Open King Leave Wall in the WAP.");
    expect(r.text).toBe("Open KinglyVault in the web app.");
    expect(r.triggered).toBe(true);
    expect(r.stats.vocabularyFixes).toEqual(["King Leave Wall→KinglyVault", "WAP→web app"]);
  });
  it("drops a prompt echo (Whisper reading the prompt on silence)", () => {
    const r = guardTranscript(
      "InfiniBot, KinglyVault, Kingly Intelligence Systems, Robovoice, FlyPic.",
    );
    expect(r.text).toBe("");
    expect(r.triggered).toBe(true);
  });
  it("can be turned off", () => {
    expect(guardTranscript("open the AWS map", { noVocabularyFixes: true }).text).toBe(
      "open the AWS map",
    );
  });
  it("still collapses loops before fixing names", () => {
    const loop = Array.from({ length: 6 }, () => "Open King Leave Wall now.").join(" ");
    expect(guardTranscript(loop).text).toBe("Open KinglyVault now.");
  });
});
