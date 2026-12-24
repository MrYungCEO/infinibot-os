import { describe, expect, it } from "vitest";

import { ansiSpans } from "../lib/ansi-spans";
import { formatAgo, formatElapsed, formatModel, mergeOutput, sortSessions, type LiveSession } from "./live-sessions";
import { planTerminalSync } from "./terminals-live-sync";

const s = (id: string, over: Partial<LiveSession> = {}): LiveSession => ({ id, group: "terminal", label: id, state: "open", finished: false, live: true, source: "pane", ...over });

describe("live sessions", () => {
  it("merges output: changed items in place, new ones at the end, reset replaces", () => {
    const a = mergeOutput(undefined, { cursor: 5, reset: true, items: [{ n: 1, kind: "tool", status: "running" }] });
    const b = mergeOutput(a, { cursor: 7, items: [{ n: 1, kind: "tool", status: "done" }, { n: 2, kind: "message", text: "x" }] });
    expect(b.items.map((i) => [i.n, i.status])).toEqual([[1, "done"], [2, undefined]]);
    expect(mergeOutput(b, { cursor: 9, reset: true, items: [{ n: 1, kind: "note" }] }).items).toHaveLength(1);
    expect(mergeOutput(b, { cursor: 9, items: [{ n: 3, kind: "note" }] }, 2).items.map((i) => i.n)).toEqual([2, 3]);
  });

  it("puts runs that wait for the owner first and keeps the rest in start order", () => {
    const list = [s("c", { startedAt: 3, state: "working" }), s("a", { startedAt: 1, state: "working" }), s("b", { startedAt: 2, state: "waiting" })];
    expect(sortSessions(list).map((e) => e.id)).toEqual(["b", "a", "c"]);
  });

  it("finds terminals without a tile and tiles whose session is gone, never subagents", () => {
    const tiles = [
      { id: "term-1", status: "running" as const, nodeId: "local" },
      { id: "term-2", status: "running" as const },
      { id: "new", status: "idle" as const },
      { id: "far", status: "running" as const, nodeId: "laptop" },
    ];
    const live = [s("term:term_1"), s("term:outside"), s("spawn:run", { group: "subagent" })];
    expect(planTerminalSync(tiles, live, new Set(["term_1", "term_2", "far"]))).toEqual({ missing: ["outside"], ended: ["term-2"] });
  });

  it("formats times and models", () => {
    expect([formatElapsed(9000), formatElapsed(65_000), formatElapsed(3_720_000)]).toEqual(["9s", "1m 05s", "1h 02m"]);
    expect([formatAgo(1000), formatAgo(30_000), formatAgo(120_000)]).toEqual(["now", "30s ago", "2m ago"]);
    expect([formatModel("claude-opus-5-5"), formatModel("openai/gpt-5.6"), formatModel("claude-haiku-5-5-20261001")]).toEqual(["Opus 5.5", "gpt-5.6", "Haiku 5.5"]);
  });

  it("turns terminal colours into spans and drops other escapes", () => {
    expect(ansiSpans("\x1b[1;32mok\x1b[0m \x1b[?25hgo\x1b[38;5;196m!\x1b[39m")).toEqual([
      { text: "ok", bold: true, fg: "#4ade80" }, { text: " " }, { text: "go" }, { text: "!", fg: "rgb(255,0,0)" },
    ]);
  });
});
