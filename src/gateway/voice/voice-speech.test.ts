import { describe, expect, it } from "vitest";

import { SpeechShaper, cleanInline, splitSentences } from "./voice-speech.js";

function shaper(maxChars?: number) {
  const out: string[] = [];
  const s = new SpeechShaper({ emit: (t) => out.push(t), maxChars });
  return { s, out, text: () => out.join("") };
}

describe("SpeechShaper", () => {
  it("streams the first message at word boundaries without cutting words", () => {
    const { s, out, text } = shaper();
    s.push("Hello the");
    expect(text()).toBe("Hello ");
    s.push("re, how are you?");
    s.end();
    expect(text()).toBe("Hello there, how are you?");
    expect(out.length).toBeGreaterThan(1);
  });

  it("speaks a final payload that repeats the streamed text only once", () => {
    const { s, text } = shaper();
    s.push("All three agents are running. I will tell you when they finish.");
    s.boundary();
    s.push("All three agents are running. I will tell you when they finish.");
    s.end();
    expect(text()).toBe("All three agents are running. I will tell you when they finish.");
  });

  it("joins separate assistant messages with a space and keeps order", () => {
    const { s, text } = shaper();
    s.push("Checking your tasks.");
    s.boundary();
    s.push("You have two open tasks.");
    s.end();
    expect(text()).toBe("Checking your tasks. You have two open tasks.");
  });

  it("drops the agent echoing the acknowledgement", () => {
    const { s, text } = shaper();
    s.say("Sure, pulling that up.");
    s.push("Sure, pulling that up. Your inbox has four new emails.");
    s.end();
    expect(text()).toBe("Sure, pulling that up. Your inbox has four new emails.");
  });

  it("never reads markdown, links, code fences or tool JSON aloud", () => {
    const { s, text } = shaper();
    s.push("## Status\n- **Build** is green\n- See [the run](https://x.y/z)\n");
    s.push('{"tool_call": {"name": "kanban", "args": {}}}\n');
    s.push("```js\nconsole.log(1)\n```\nAll good 🎉");
    s.end();
    const t = text();
    expect(t).not.toMatch(/[#*`{}[\]]|https?:|console|tool_call|🎉/);
    expect(t).toContain("Build is green");
    expect(t).toContain("See the run");
    expect(t).toContain("All good");
  });

  it("holds a payload line until it is complete, then drops it", () => {
    const { s, text } = shaper();
    s.push('{"name": "web_se');
    expect(text()).toBe("");
    s.push('arch"}\nFound it.');
    s.end();
    expect(text()).toBe("Found it.");
  });

  it("cuts a long reply at a sentence end and says the rest is in the chat", () => {
    const { s, text } = shaper(60);
    const long = Array.from({ length: 12 }, (_, i) => `Item number ${i} is done.`).join(" ");
    s.push(long);
    s.end();
    const t = text();
    expect(t.length).toBeLessThan(long.length);
    expect(t).toMatch(/done\. The full details are in the chat\.$/);
    expect(s.fullText.length).toBeGreaterThanOrEqual(long.length - 1);
    expect(s.wasTruncated).toBe(true);
  });

  it("speaks a long multi-paragraph reply in full by default (no mid-paragraph stop)", () => {
    const { s, text } = shaper();
    const paragraphs = [
      "Here is where the launch stands right now. The landing page is live and the checkout works end to end. Stripe is taking payments in test mode and the webhook marks the order as paid.",
      "The second piece is the onboarding. New users get the welcome email within a minute, the setup wizard walks them through connecting their first channel, and the dashboard fills in as soon as data arrives.",
      "Last, the open items. The pricing page still shows the old annual price, two blog posts need their images, and the mobile menu overlaps the logo on small phones. I can fix those next if you want.",
    ];
    const reply = paragraphs.join("\n\n");
    expect(reply.length).toBeGreaterThan(520);
    // Streamed the way the model sends it: small deltas that split words.
    for (let i = 0; i < reply.length; i += 7) s.push(reply.slice(i, i + 7));
    s.end();
    const spoken = text().replace(/\s+/g, " ").trim();
    expect(s.wasTruncated).toBe(false);
    expect(spoken).not.toContain("The full details are in the chat");
    // Every sentence, in order, nothing dropped.
    expect(spoken).toBe(paragraphs.join(" "));
  });

  it("never drops the tail of a sentence across stream pauses", () => {
    const { s, out, text } = shaper();
    s.push("The deploy finished and the build is gre");
    const beforePause = text();
    expect(beforePause).toBe("The deploy finished and the build is ");
    s.push(
      "en, but the tests on the mobile app are still running and should be done in about five minutes.",
    );
    s.end();
    expect(text()).toBe(
      "The deploy finished and the build is green, but the tests on the mobile app are still running and should be done in about five minutes.",
    );
    // No emitted piece ends inside a word.
    for (const piece of out.slice(0, -1)) expect(piece).toMatch(/\s$/);
  });

  it("with an explicit cap, always says the rest is in the chat (never a silent drop)", () => {
    const { s, text } = shaper(40);
    s.push("The first sentence is long enough to pass the cap. Short tail.");
    s.end();
    expect(s.wasTruncated).toBe(true);
    expect(text()).toBe(
      "The first sentence is long enough to pass the cap. The full details are in the chat.",
    );
  });

  it("reports pending output so an ack is not spoken over a reply in progress", () => {
    const { s } = shaper();
    expect(s.hasOutput()).toBe(false);
    s.push("Wor");
    expect(s.hasOutput()).toBe(true);
  });
});

describe("helpers", () => {
  it("cleanInline removes emphasis and replaces urls", () => {
    expect(cleanInline("**bold** and `code` at https://a.b/c")).toBe("bold and code at the link");
  });
  it("splitSentences keeps terminators", () => {
    expect(splitSentences("One. Two? Three")).toEqual(["One.", "Two?", "Three"]);
  });
});
