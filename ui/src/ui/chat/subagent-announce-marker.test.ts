import { describe, expect, it } from "vitest";

import { isSubagentAnnounceMessage, parseSubagentAnnounces } from "./subagent-announce-marker";
import { CompletionQueue, COMPLETION_QUEUE_KEY, COMPLETION_QUEUE_MAX_AGE_MS, noteChatMessageForQueue } from "./completion-queue";

// Same shape the gateway builds (src/agents/subagent-announce-marker.ts).
const marker = (p: Record<string, unknown>) =>
  `<!--infinibot:subagent-announce ${JSON.stringify({ v: 1, ...p }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e")}-->`;

const NOW = 1_800_000_000_000;
const announceText = (p: Record<string, unknown>) =>
  [
    marker(p),
    'A background task "Fix chat" just completed successfully.',
    "Runtime: 4m 2s.",
    "",
    "Findings:",
    "Shipped the composer fix. sessionKey agent:main:subagent:abc transcript /home/x/.infinibot/t.jsonl",
    "",
    "Stats: runtime 4m • tokens 12k",
    "",
    "Summarize this naturally for the user. Keep it brief (1-2 sentences).",
    "You can respond with NO_REPLY if no announcement is needed.",
  ].join("\n");

const userMsg = (text: string, timestamp = NOW) => ({ role: "user", content: [{ type: "text", text }], timestamp });

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("hidden subagent announce", () => {
  const payload = { runId: "run-1", title: "Fix chat", status: "verified", findings: "Shipped the composer fix.", runtime: "4m 2s", endedAt: NOW };

  it("recognises the announce user turn by its marker (content array or string)", () => {
    expect(isSubagentAnnounceMessage(userMsg(announceText(payload)))).toBe(true);
    expect(isSubagentAnnounceMessage({ role: "user", content: announceText(payload) })).toBe(true);
  });

  it("leaves ordinary messages — even ones quoting the prose — alone", () => {
    expect(isSubagentAnnounceMessage(userMsg('A background task "x" just completed. Summarize this naturally'))).toBe(false);
    expect(isSubagentAnnounceMessage({ role: "assistant", content: announceText(payload) })).toBe(false);
    expect(isSubagentAnnounceMessage(null)).toBe(false);
  });

  it("parses the compact payload only (no session keys, paths, tokens or instructions)", () => {
    const [p] = parseSubagentAnnounces(userMsg(announceText(payload)));
    expect(p).toEqual({ runId: "run-1", title: "Fix chat", status: "verified", findings: "Shipped the composer fix.", runtime: "4m 2s", endedAt: NOW });
    expect(JSON.stringify(p)).not.toMatch(/sessionKey|agent:main|jsonl|tokens|Summarize|NO_REPLY/);
  });

  it("parses every announce of a queued-collect turn", () => {
    const text = `[Queued announce messages while agent was busy]\n---\nQueued #1\n${announceText({ ...payload, runId: "a" })}\n---\nQueued #2\n${announceText({ ...payload, runId: "b", status: "timed out" })}`;
    const msg = userMsg(text);
    expect(isSubagentAnnounceMessage(msg)).toBe(true);
    expect(parseSubagentAnnounces(msg).map((p) => [p.runId, p.status])).toEqual([
      ["a", "verified"],
      ["b", "timed out"],
    ]);
  });

  it("a malformed marker is still hidden but queues nothing", () => {
    const msg = userMsg("<!--infinibot:subagent-announce {not json}-->\nA background task …");
    expect(isSubagentAnnounceMessage(msg)).toBe(true);
    expect(parseSubagentAnnounces(msg)).toEqual([]);
  });
});

describe("completion queue", () => {
  const p = (runId: string, endedAt: number, status = "verified") => ({ runId, title: `Run ${runId}`, status: status as "verified", endedAt });

  it("queues newest first, keeps items until dismissed, persists across reload", () => {
    const st = memStorage();
    const q = new CompletionQueue(st);
    expect(q.add(p("a", NOW - 2000), { now: NOW })).toBe(true);
    expect(q.add(p("b", NOW - 1000), { now: NOW })).toBe(true);
    expect(q.list().map((i) => i.runId)).toEqual(["b", "a"]);
    expect(q.unreadCount).toBe(2);
    q.markRead("run:b");
    expect(q.unreadCount).toBe(1);
    expect(q.list()).toHaveLength(2); // reading does not discard
    const reloaded = new CompletionQueue(st);
    expect(reloaded.list().map((i) => [i.runId, i.read])).toEqual([
      ["b", true],
      ["a", false],
    ]);
    expect(st.m.has(COMPLETION_QUEUE_KEY)).toBe(true);
  });

  it("never re-queues a run after dismissal (history reload), and skips stale ones", () => {
    const st = memStorage();
    const q = new CompletionQueue(st);
    q.add(p("a", NOW), { now: NOW });
    q.dismiss("run:a");
    expect(q.list()).toHaveLength(0);
    expect(new CompletionQueue(st).add(p("a", NOW), { now: NOW })).toBe(false);
    expect(q.add(p("old", NOW - COMPLETION_QUEUE_MAX_AGE_MS - 1), { now: NOW })).toBe(false);
  });

  it("feeding a rendered history message queues one item per run, once", () => {
    const q = new CompletionQueue(memStorage());
    const msg = userMsg(announceText({ runId: "x", title: "T", status: "failed", endedAt: Date.now() }));
    noteChatMessageForQueue(msg, parseSubagentAnnounces, q);
    noteChatMessageForQueue(msg, parseSubagentAnnounces, q);
    expect(q.list().map((i) => [i.runId, i.status])).toEqual([["x", "failed"]]);
  });
});
