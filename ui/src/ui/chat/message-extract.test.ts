import { describe, expect, it } from "vitest";

import {
  extractText,
  extractTextCached,
  extractThinking,
  extractThinkingCached,
  stripKinglyVaultContext,
} from "./message-extract";
import { cleanUserText } from "./chat-sessions";

describe("extractTextCached", () => {
  it("matches extractText output", () => {
    const message = {
      role: "assistant",
      content: [{ type: "text", text: "Hello there" }],
    };
    expect(extractTextCached(message)).toBe(extractText(message));
  });

  it("returns consistent output for repeated calls", () => {
    const message = {
      role: "user",
      content: "plain text",
    };
    expect(extractTextCached(message)).toBe("plain text");
    expect(extractTextCached(message)).toBe("plain text");
  });

  it("falls back to assistant errorMessage when content is empty", () => {
    const message = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "429 Provider returned error",
    };

    expect(extractTextCached(message)).toBe(
      "⚠️ Rate limit reached. Wait a minute and try again, switch to another model, or check your AI provider plan.",
    );
  });
});

describe("extractThinkingCached", () => {
  it("matches extractThinking output", () => {
    const message = {
      role: "assistant",
      content: [{ type: "thinking", thinking: "Plan A" }],
    };
    expect(extractThinkingCached(message)).toBe(extractThinking(message));
  });

  it("returns consistent output for repeated calls", () => {
    const message = {
      role: "assistant",
      content: [{ type: "thinking", thinking: "Plan A" }],
    };
    expect(extractThinkingCached(message)).toBe("Plan A");
    expect(extractThinkingCached(message)).toBe("Plan A");
  });
});

describe("attachment OCR context", () => {
  it("is hidden from user bubbles", async () => {
    const { extractText } = await import("./message-extract");
    const text = extractText({
      role: "user",
      content: 'Who is the owner?\n\n<attachment_context source="local-ocr">\n[Attachment 1: a.png]\nsecret OCR\n</attachment_context>',
    });
    expect(text).toBe("Who is the owner?");
  });
});

describe("KinglyVault AI Chat envelope", () => {
  const sent = "[KinglyVault context]\nCourse: Trading 101\nLesson 3\n\n[Message]\nWhat is lesson 3 about?";
  it("keeps the user row and shows only what the member typed", () => {
    expect(extractText({ role: "user", content: sent })).toBe("What is lesson 3 about?");
    expect(extractText({ role: "user", content: [{ type: "text", text: sent }] })).toBe("What is lesson 3 about?");
  });
  it("leaves other text and assistant replies alone", () => {
    expect(stripKinglyVaultContext("[KinglyVault context] no message marker")).toBe("[KinglyVault context] no message marker");
    expect(extractText({ role: "assistant", content: sent })).toContain("[KinglyVault context]");
    expect(extractText({ role: "user", content: "plain" })).toBe("plain");
  });
  it("handles a stored envelope whose newlines were collapsed to spaces", () => {
    const flat = "[KinglyVault context] Page open in KinglyVault: / Title: Courses & Tools — Kingly Vault Section: Home [Message] KV parity check (panel): reply with one short sentence.";
    expect(extractText({ role: "user", content: [{ type: "text", text: flat }] })).toBe("KV parity check (panel): reply with one short sentence.");
  });
  it("session titles drop the envelope too", () => {
    expect(cleanUserText(sent.replace(/\s+/g, " "))).toBe("What is lesson 3 about?");
  });
});
