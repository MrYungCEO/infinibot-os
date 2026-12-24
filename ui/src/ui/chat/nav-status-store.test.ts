import { beforeEach, describe, expect, it } from "vitest";

import { ingestAgentEvent, ingestChatEvent, resetLiveTurnsForTest } from "./live-turns";
import { attachNavClient, ingestNavEvent, navStatusFor, resetNavStatusForTest, setNavActiveSession, subscribeNavStatus } from "./nav-status-store";
import { navStatusCss } from "./nav-status-ui";

const A = "agent:main:webchat-aaa";
const B = "agent:cmo:webchat-bbb";
const G = "agent:main:groupchat-g1";

function feed(event: string, payload: unknown) {
  if (event === "chat") ingestChatEvent(payload);
  if (event === "agent") ingestAgentEvent(payload);
  ingestNavEvent(event, payload);
}
const delta = (sessionKey: string, runId: string, text: string) =>
  feed("chat", { sessionKey, runId, state: "delta", message: { role: "assistant", content: [{ type: "text", text }] } });
const final = (sessionKey: string, runId: string, extra: Record<string, unknown> = {}) =>
  feed("chat", { sessionKey, runId, state: "final", message: { role: "assistant", content: [{ type: "text", text: "done" }], ...extra } });
const tool = (sessionKey: string, runId: string, id: string, phase: "start" | "result", name = "exec") =>
  feed("agent", { sessionKey, runId, stream: "tool", data: { phase, toolCallId: id, name } });
const tick = () => new Promise((r) => setTimeout(r, 0));

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

describe("nav status store (built on live-turns)", () => {
  beforeEach(() => {
    mem.clear();
    resetLiveTurnsForTest();
    resetNavStatusForTest();
  });

  it("two background sessions: typing / working, then clear on finish", () => {
    delta(A, "r1", "Hello");
    tool(B, "r2", "t1", "start");
    tool(B, "r2", "t2", "start", "read");
    expect(navStatusFor(A)).toMatchObject({ kind: "typing", label: "typing…" });
    expect(navStatusFor(B)).toMatchObject({ kind: "working", label: "Running 2 tools…" });
    tool(B, "r2", "t1", "result");
    expect(navStatusFor(B).label).toBe("Running a tool…");
    final(A, "r1");
    feed("agent", { sessionKey: B, runId: "r2", stream: "lifecycle", data: { phase: "end" } });
    expect(navStatusFor(A).kind).toBe("idle");
    expect(navStatusFor(B).kind).toBe("idle");
    // Replies that landed while not on screen count as unread; opening clears them.
    expect(navStatusFor(A).unread).toBe(1);
    setNavActiveSession(A);
    expect(navStatusFor(A).unread).toBe(0);
  });

  it("typing again when the next assistant message streams after a tool (shorter text)", () => {
    delta(A, "r1", "Step 1 of 3: checking part one of the project");
    tool(A, "r1", "t1", "start");
    expect(navStatusFor(A).kind).toBe("working");
    tool(A, "r1", "t1", "result");
    delta(A, "r1", "Step 2");
    expect(navStatusFor(A)).toMatchObject({ kind: "typing", label: "typing…" });
  });

  it("the same final fed twice (app-gateway + webchat) counts once; the open chat never counts", () => {
    final(A, "r1");
    ingestNavEvent("chat", { sessionKey: A, runId: "r1", state: "final", message: { role: "assistant" } });
    expect(navStatusFor(A).unread).toBe(1);
    setNavActiveSession(B);
    final(B, "r9");
    expect(navStatusFor(B).unread).toBe(0);
  });

  it("waiting on you for a pending exec approval, until resolved", () => {
    ingestNavEvent("exec.approval.requested", { id: "ap1", request: { sessionKey: A, command: "rm" } });
    expect(navStatusFor(A)).toMatchObject({ kind: "waiting", label: "Waiting on you" });
    ingestNavEvent("exec.approval.resolved", { id: "ap1" });
    expect(navStatusFor(A).kind).toBe("idle");
  });

  it("an errored turn shows the red dot until the next turn starts or the chat is opened", () => {
    delta(A, "r1", "x");
    final(A, "r1", { errorMessage: "401 invalid key", stopReason: "error" });
    expect(navStatusFor(A).kind).toBe("error");
    delta(A, "r2", "retrying");
    expect(navStatusFor(A).kind).toBe("typing");
    feed("chat", { sessionKey: A, runId: "r2", state: "error" });
    expect(navStatusFor(A).kind).toBe("error");
    setNavActiveSession(A);
    expect(navStatusFor(A).kind).toBe("idle");
  });

  it("a provider failure (message-less final, error only in the transcript) is confirmed from history → red dot", async () => {
    const calls: unknown[] = [];
    attachNavClient({
      request: async <T,>(method: string, params?: unknown) => {
        calls.push({ method, params });
        return { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: [], stopReason: "error", errorMessage: "401 Incorrect API key" }] } as T;
      },
    });
    delta(A, "r1", "x");
    feed("chat", { sessionKey: A, runId: "r1", state: "final" });
    await tick();
    await tick();
    expect(calls).toEqual([{ method: "chat.history", params: { sessionKey: A, limit: 4 } }]);
    expect(navStatusFor(A).kind).toBe("error");
    // A normal silent final (no error in the tail) stays idle.
    attachNavClient({ request: async <T,>() => ({ messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }] }) as T });
    feed("chat", { sessionKey: B, runId: "r2", state: "final" });
    await tick();
    await tick();
    expect(navStatusFor(B).kind).toBe("idle");
  });

  it("group chat: shows WHICH members are active, from their gcmember sessions", () => {
    const names: Record<string, string> = { cmo: "CMO", ledger: "Ledger" };
    feed("groupchat", { type: "turn.start", groupKey: G, agentId: "cmo", memberKey: "agent:cmo:gcmember-g1", runId: "m1" });
    feed("groupchat", { type: "turn.start", groupKey: G, agentId: "ledger", memberKey: "agent:ledger:gcmember-g1", runId: "m2" });
    expect(navStatusFor(G, { nameOf: (id) => names[id] })).toMatchObject({ kind: "working", label: "CMO and Ledger are working…" });
    delta("agent:cmo:gcmember-g1", "m1", "On it");
    delta("agent:ledger:gcmember-g1", "m2", "Checking");
    const s = navStatusFor(G, { nameOf: (id) => names[id] });
    expect(s.label).toBe("CMO and Ledger are typing…");
    expect(s.members.map((m) => m.name)).toEqual(["CMO", "Ledger"]);
    feed("groupchat", { type: "turn.end", groupKey: G, agentId: "cmo", runId: "m1", ok: true });
    expect(navStatusFor(G, { nameOf: (id) => names[id] }).label).toBe("Ledger is typing…");
    feed("groupchat", { type: "round.end", groupKey: G });
    expect(navStatusFor(G).kind).toBe("idle");
    // Member sessions are never nav rows: their finals don't add unread.
    final("agent:cmo:gcmember-g1", "m3");
    expect(navStatusFor("agent:cmo:gcmember-g1").unread).toBe(0);
  });

  it("notifies subscribers (coalesced) and survives a reload via the persisted unread", async () => {
    let n = 0;
    const off = subscribeNavStatus(() => n++);
    delta(A, "r1", "a");
    delta(A, "r1", "ab");
    await tick();
    expect(n).toBe(1);
    off();
    final(A, "r1");
    expect(JSON.parse(localStorage.getItem("infinibot.chatNav.unread") ?? "{}")[A]).toBe(1);
  });

  it("reduced motion turns every nav animation off", () => {
    const text = navStatusCss.cssText;
    const rm = text.slice(text.indexOf("prefers-reduced-motion"));
    for (const cls of [".nsa-ring", ".nsa-bubble i", ".nsa-wait::after", ".nsi-ring", ".nsi-wait::after"]) {
      expect(rm).toContain(cls);
    }
    expect(rm).toMatch(/animation:\s*none/);
    // GPU-friendly: keyframes only animate transform / opacity.
    const frames = text.match(/@keyframes[^{]+\{([\s\S]*?\}\s*)\}/g) ?? [];
    expect(frames.length).toBeGreaterThanOrEqual(3);
    for (const f of frames) expect(f.replace(/@keyframes\s+\S+/, "")).not.toMatch(/(width|height|top|left|margin|box-shadow|background)\s*:/);
  });
});
