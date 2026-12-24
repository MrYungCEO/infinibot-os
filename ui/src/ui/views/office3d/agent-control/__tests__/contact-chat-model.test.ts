import { describe, expect, it } from "vitest";
import { HistoryCache, IDLE_STREAM, applyChatEvent, pendingResolved } from "../contact-chat-model";

const KEY = "agent:cdo:contact";
const text = (m: unknown) => (m as { text?: string })?.text ?? "";

describe("office contact chat — live events", () => {
  it("ignores other sessions", () => {
    const r = applyChatEvent(IDLE_STREAM, { sessionKey: "agent:main:main", state: "delta", message: { text: "x" } }, KEY, text);
    expect(r).toEqual({ next: IDLE_STREAM, reload: false });
  });
  it("streams deltas and never rewinds on an out-of-order shorter delta", () => {
    let s = applyChatEvent(IDLE_STREAM, { sessionKey: KEY, state: "delta", message: { text: "Hello wor" } }, KEY, text).next;
    expect(s).toEqual({ stream: "Hello wor", busy: true, error: null });
    s = applyChatEvent(s, { sessionKey: KEY, state: "delta", message: { text: "Hello" } }, KEY, text).next;
    expect(s.stream).toBe("Hello wor");
    s = applyChatEvent(s, { sessionKey: KEY, state: "delta", message: { text: "Hello world" } }, KEY, text).next;
    expect(s.stream).toBe("Hello world");
  });
  it("final / aborted clear the stream and reload history", () => {
    const busy = { stream: "partial", busy: true, error: null };
    expect(applyChatEvent(busy, { sessionKey: KEY, state: "final" }, KEY, text)).toEqual({ next: IDLE_STREAM, reload: true });
    expect(applyChatEvent(busy, { sessionKey: KEY, state: "aborted" }, KEY, text)).toEqual({ next: IDLE_STREAM, reload: true });
  });
  it("error surfaces inline and reloads", () => {
    const r = applyChatEvent(IDLE_STREAM, { sessionKey: KEY, state: "error", errorMessage: "rate limited" }, KEY, text);
    expect(r.next.error).toBe("rate limited");
    expect(r.reload).toBe(true);
  });
  it("a turn from another surface (voice note, sidebar) on the same session reloads history", () => {
    const r = applyChatEvent(IDLE_STREAM, { sessionKey: KEY, state: "started" }, KEY, text);
    expect(r.reload).toBe(true);
    expect(r.next.busy).toBe(true);
  });
});

describe("office contact chat — history", () => {
  it("drops the optimistic message once history has it", () => {
    expect(pendingResolved("hi there", [{ role: "user", text: "hi there" }], text)).toBe(true);
    expect(pendingResolved("hi there", [{ role: "assistant", text: "hi there" }], text)).toBe(false);
    expect(pendingResolved(null, [], text)).toBe(true);
  });
  it("caches per agent and evicts the oldest", () => {
    const c = new HistoryCache<number>(2);
    c.set("a", [1]);
    c.set("b", [2]);
    c.set("c", [3]);
    expect(c.get("a")).toBeUndefined();
    expect(c.get("c")).toEqual([3]);
  });
});
