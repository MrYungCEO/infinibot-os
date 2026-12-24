import { describe, expect, it } from "vitest";

import { SessionAutoTitler, type StoredTitle } from "./session-autotitle.js";

const NOW = 1_800_000_000_000;

function make(model: ((p: string) => Promise<string>) | null) {
  const stored: StoredTitle[] = [];
  const prompts: string[] = [];
  const titler = new SessionAutoTitler({
    resolveModel: async () => (model ? async (p: string) => (prompts.push(p), model(p)) : null),
    persist: async (titles) => void stored.push(...titles),
    now: () => NOW,
  });
  return { titler, stored, prompts };
}

const long = "Can you look into why the nightly backup job keeps failing on the NAS";

describe("SessionAutoTitler", () => {
  it("fresh user chats get a fast-model title", async () => {
    const { titler, stored, prompts } = make(async () => 'Title: "Debug nightly NAS backup."');
    titler.schedule({
      key: "agent:main:webchat-1",
      sessionId: "s1",
      updatedAt: NOW - 60_000,
      firstUserMessage: long,
      heuristic: "Look into why the nightly",
    });
    await titler.idle();
    expect(prompts).toHaveLength(1);
    expect(stored).toEqual([
      { key: "agent:main:webchat-1", sessionId: "s1", title: "Debug nightly NAS backup" },
    ]);
  });

  it("old sessions are backfilled with the heuristic (no model call)", async () => {
    const { titler, stored, prompts } = make(async () => "Should not be used");
    titler.schedule({
      key: "agent:main:webchat-2",
      sessionId: "s2",
      updatedAt: NOW - 30 * 86_400_000,
      firstUserMessage: long,
      heuristic: "Look into why the nightly",
    });
    await titler.idle();
    expect(prompts).toHaveLength(0);
    expect(stored[0].title).toBe("Look into why the nightly");
  });

  it("falls back to the heuristic when the model fails or is unavailable", async () => {
    const failing = make(async () => {
      throw new Error("429");
    });
    failing.titler.schedule({
      key: "agent:main:webchat-3",
      sessionId: "s3",
      updatedAt: NOW,
      firstUserMessage: long,
      heuristic: "Heuristic title",
    });
    await failing.titler.idle();
    expect(failing.stored[0].title).toBe("Heuristic title");

    const none = make(null);
    none.titler.schedule({
      key: "agent:main:webchat-4",
      sessionId: "s4",
      updatedAt: NOW,
      firstUserMessage: long,
      heuristic: "Heuristic title",
    });
    await none.titler.idle();
    expect(none.stored[0].title).toBe("Heuristic title");
  });

  it("skips background sessions and short messages for the model, dedupes, and batches writes", async () => {
    const { titler, stored, prompts } = make(async () => "Model title here");
    titler.schedule({
      key: "agent:main:subagent:abc",
      sessionId: "a",
      updatedAt: NOW,
      firstUserMessage: long,
      heuristic: "H1",
    });
    titler.schedule({
      key: "agent:main:webchat-5",
      sessionId: "b",
      updatedAt: NOW,
      firstUserMessage: "PONG",
      heuristic: "PONG",
    });
    titler.schedule({
      key: "agent:main:webchat-5",
      sessionId: "b",
      updatedAt: NOW,
      firstUserMessage: "PONG",
      heuristic: "PONG",
    });
    await titler.idle();
    expect(prompts).toHaveLength(0);
    expect(stored.map((s) => s.title)).toEqual(["H1", "PONG"]);
  });

  it("sends the model the cleaned message and never stores an envelope as the title", async () => {
    const { titler, stored, prompts } = make(async (p) => p.split(" ").slice(0, 4).join(" "));
    titler.schedule({
      key: "agent:main:webchat-env",
      sessionId: "env",
      updatedAt: NOW,
      firstUserMessage: "[Tue 2026-11-03 09:12 GMT+7] summarize what's on my plate today please",
      heuristic: "Summarize what's on my plate",
    });
    await titler.idle();
    expect(prompts[0]).toBe("summarize what's on my plate today please");
    expect(stored[0].title).toBe("Summarize what's");
  });

  it("rate-limits model calls", async () => {
    const { titler, prompts, stored } = make(async () => "Model title here");
    for (let i = 0; i < 10; i++) {
      titler.schedule({
        key: `agent:main:webchat-r${i}`,
        sessionId: `r${i}`,
        updatedAt: NOW,
        firstUserMessage: long,
        heuristic: `H${i}`,
      });
    }
    await titler.idle();
    expect(prompts.length).toBe(6);
    expect(stored).toHaveLength(10);
  });
});
