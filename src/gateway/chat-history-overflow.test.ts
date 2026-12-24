import { describe, expect, it } from "vitest";

import { dropSupersededOverflowErrors, humanizeHistoryErrors } from "./chat-error-humanize.js";

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const answer = (text: string) => ({
  role: "assistant",
  stopReason: "stop",
  content: [{ type: "text", text }],
});
const overflow = (
  errorMessage = "400 prompt is too long: 61234 tokens > 49152 maximum context length",
) => ({
  role: "assistant",
  stopReason: "error",
  content: [],
  errorMessage,
  provider: "ollama",
  model: "huihui_ai/Qwen3.8-abliterated:latest",
});

describe("chat.history: superseded overflow errors", () => {
  it("drops an overflow error that pi's compact-and-retry answered", () => {
    const msgs = [
      user("hi"),
      answer("hello"),
      user("long question"),
      overflow(),
      answer("real answer"),
    ];
    expect(dropSupersededOverflowErrors(msgs)).toEqual([
      user("hi"),
      answer("hello"),
      user("long question"),
      answer("real answer"),
    ]);
  });

  it("drops the first copy of a prompt the runner re-sent after compacting", () => {
    const msgs = [
      user("q"),
      overflow(),
      { role: "compactionSummary", summary: "s" },
      user("q"),
      answer("a"),
    ];
    expect(dropSupersededOverflowErrors(msgs)).toEqual([
      { role: "compactionSummary", summary: "s" },
      user("q"),
      answer("a"),
    ]);
  });

  it("still drops it after the friendly rewrite (humanize runs first)", () => {
    const msgs = humanizeHistoryErrors([user("q"), overflow(), answer("a")]);
    expect(dropSupersededOverflowErrors(msgs)).toHaveLength(2);
  });

  it("keeps an overflow error nothing answered (the retry failed too)", () => {
    const msgs = [user("q"), overflow(), overflow()];
    expect(dropSupersededOverflowErrors(msgs)).toBe(msgs);
  });

  it("keeps non-overflow errors and errors answered only by a later, different prompt", () => {
    const authErr = { ...overflow("401 invalid api key") };
    const msgs = [
      user("q1"),
      authErr,
      answer("a"),
      user("q2"),
      overflow(),
      user("q3"),
      answer("b"),
    ];
    const out = dropSupersededOverflowErrors(msgs);
    expect(out).toBe(msgs);
  });
});
