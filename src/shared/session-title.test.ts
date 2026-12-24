import { describe, expect, it } from "vitest";

import { displayCliTitle } from "./cli-session-title.js";
import {
  cleanTitleSource,
  groupChatTitle,
  heuristicTitle,
  isRawIdTitle,
  memberNamesTitle,
  normalizeModelTitle,
} from "./session-title.js";

describe("heuristicTitle", () => {
  it.each([
    [
      "Summarize what's on my plate today across tasks, projects and inbox.",
      "Summarize what's on my plate today",
    ],
    ["Hey, can you please fix the flaky login test in auth?", "Fix the flaky login test in"],
    [
      "Which agents are running right now and what are they working on?\n[message_id: 0028e356-54e0-41ec-a649-c91d59c9c241]",
      "Which agents are running right now",
    ],
    [
      "[Wed 2026-11-04 10:31 GMT+7] deploy the landing page to netlify",
      "Deploy the landing page to netlify",
    ],
    ["I want you to research the best open TTS models", "Research the best open TTS models"],
    ["hi", "Hi"],
    ["Release check: reply with exactly the word PONG.", "Release check: reply with exactly the"],
    [
      "Look at https://github.com/foo/bar/pull/12 and review it",
      "Look at github.com and review it",
    ],
  ])("%s → %s", (input, expected) => {
    const t = heuristicTitle(input);
    expect(t.split(" ").length).toBeLessThanOrEqual(6);
    // "…the" / "…in" endings are trimmed, so compare without them.
    expect(t).toBe(expected.replace(/\s(?:the|in)$/, ""));
  });

  it("is empty for messages with nothing to title", () => {
    expect(heuristicTitle("")).toBe("");
    expect(heuristicTitle("```\nconst a = 1\n```")).toBe("");
    expect(heuristicTitle("[message_id: 0028e356-54e0-41ec-a649-c91d59c9c241]")).toBe("");
    expect(heuristicTitle(null)).toBe("");
  });

  it("caps the length", () => {
    const t = heuristicTitle(
      "Supercalifragilisticexpialidocious antidisestablishmentarianism pneumonoultramicroscopic",
    );
    expect(t.length).toBeLessThanOrEqual(48);
  });
});

describe("cleanTitleSource", () => {
  it("drops OCR context, html tags, markdown and ids", () => {
    expect(
      cleanTitleSource(
        '**Fix** the <b>bug</b> <attachment_context source="local-ocr">secret</attachment_context> 0028e356-54e0-41ec-a649-c91d59c9c241',
      ),
    ).toBe("Fix the bug");
  });
});

describe("normalizeModelTitle", () => {
  it("strips quotes, prefixes and trailing punctuation", () => {
    expect(normalizeModelTitle('Title: "Fix login bug."')).toBe("Fix login bug");
    expect(normalizeModelTitle("**Plan the Q4 launch**\nextra")).toBe("Plan the Q4 launch");
    expect(normalizeModelTitle("one two three four five six seven eight")).toBe(
      "One two three four five six",
    );
  });
  it("rejects ids and empty replies", () => {
    expect(normalizeModelTitle("abcd1234")).toBe("");
    expect(normalizeModelTitle("  ")).toBe("");
  });
});

describe("isRawIdTitle", () => {
  it.each([
    "abcd1234 (2024-03-15)",
    "abcd1234",
    "0028e356-54e0-41ec-a649-c91d59c9c241",
    "2026-11-04 10:31",
    "agent:main:webchat-x1y2",
    "",
  ])("%s is an id/date", (t) => expect(isRawIdTitle(t)).toBe(true));
  it.each(["Fix login bug", "Deploy 2026 landing", "Q4 plan"])("%s is a title", (t) =>
    expect(isRawIdTitle(t)).toBe(false),
  );
});

describe("group chat titles", () => {
  it("joins member names and appends the topic", () => {
    expect(memberNamesTitle(["Claude Code", "Codex"])).toBe("Claude Code + Codex");
    expect(memberNamesTitle(["A", "B", "C", "D", "E"])).toBe("A + B + 3 more");
    expect(groupChatTitle(["Claude Code", "Codex"], "Fix login bug")).toBe(
      "Claude Code + Codex · Fix login bug",
    );
    expect(groupChatTitle([], "")).toBe("Group chat");
  });
});

describe("displayCliTitle", () => {
  const base = { backend: "claude-code", id: "3f1c9a2e-0000-4000-8000-000000000000" };
  it("keeps a real CLI title", () => {
    expect(
      displayCliTitle({
        ...base,
        title: "Refactor auth middleware",
        firstPrompt: "please refactor the auth middleware so it uses jose",
      }),
    ).toBe("Refactor auth middleware");
  });
  it("summarises a title that is just the first prompt", () => {
    const p =
      "please refactor the auth middleware so it uses jose instead of jsonwebtoken and add tests";
    expect(displayCliTitle({ ...base, title: p.slice(0, 120), firstPrompt: p })).toBe(
      "Refactor the auth middleware so it",
    );
  });
  it("never shows the id", () => {
    expect(displayCliTitle({ ...base, title: "3f1c9a2e" })).toBe("Untitled session");
    expect(displayCliTitle({ ...base, title: "3f1c9a2e", lastPrompt: "run the migrations" })).toBe(
      "Run the migrations",
    );
  });
  it("a rename wins", () => {
    expect(displayCliTitle({ ...base, title: "x" }, "My session")).toBe("My session");
  });
});

describe("isRawIdTitle: session keys", () => {
  it.each(["webchat:g-agent-main-webchat:abc123…", "telegram:12345", "discord:chan:42"])(
    "%s is a key",
    (t) => expect(isRawIdTitle(t)).toBe(true),
  );
  it("keeps titles with a colon and words", () => {
    expect(isRawIdTitle("Release check: reply with exactly")).toBe(false);
    expect(isRawIdTitle("Q4: pricing")).toBe(false);
  });
});

describe("KinglyVault AI Chat envelope in titles", () => {
  it("titles come from what the member typed, with or without newlines", () => {
    const flat =
      "[KinglyVault context] Page open in KinglyVault: / Title: Courses & Tools — Kingly Vault Section: Home [Message] KV parity check (panel): reply with one short sentence.";
    const nl = "[KinglyVault context]\nCourse: Trading 101\n\n[Message]\nWhat is lesson 3 about?";
    expect(cleanTitleSource(flat)).toBe("KV parity check (panel): reply with one short sentence.");
    expect(heuristicTitle(flat)).not.toContain("KinglyVault context");
    expect(cleanTitleSource(nl)).toBe("What is lesson 3 about?");
  });
});
