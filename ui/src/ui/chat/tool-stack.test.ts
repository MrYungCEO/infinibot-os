import { describe, expect, it } from "vitest";

import { currentTools } from "./live-activity";
import type { LiveTurn } from "./live-turns";
import { stackBlocks, stackSummary, type StackTool } from "./tool-stack";

type B = { text: string } | { tools: StackTool[] };
const tool = (id: string, extra: Partial<StackTool> = {}): B => ({
  tools: [{ id, name: id, ...extra }],
});
const fold = (blocks: B[]) =>
  stackBlocks(blocks, (b) => ("tools" in b ? b.tools : null)).map((s) =>
    s.kind === "stack" ? s.tools.map((t) => t.id) : (s.block as { text: string }).text,
  );

describe("tool stack", () => {
  it("folds consecutive calls into one stack and starts a new one after text", () => {
    expect(
      fold([
        tool("a"),
        tool("b"),
        {
          tools: [
            { id: "c", name: "c" },
            { id: "d", name: "d" },
          ],
        },
        { text: "hi" },
        tool("e"),
      ]),
    ).toEqual([["a", "b", "c", "d"], "hi", ["e"]]);
  });

  it("keeps one id while the run grows, so an open stack stays open", () => {
    const id = (blocks: B[]) => stackBlocks(blocks, (b) => ("tools" in b ? b.tools : null))[0];
    expect(id([tool("a")])).toMatchObject({ id: "a" });
    expect(id([tool("a"), tool("b"), tool("c")])).toMatchObject({ id: "a" });
  });

  it("an emptied tool block neither draws a stack nor splits one", () => {
    expect(fold([tool("a"), { tools: [] }, tool("b")])).toEqual([["a", "b"]]);
    expect(fold([{ tools: [] }])).toEqual([]);
  });

  it("says how many, which one runs and for how long", () => {
    const tools = [
      { id: "a", name: "read", startedAt: 1000, endedAt: 2000 },
      { id: "b", name: "mcp__infinibot__exec", startedAt: 2000, pending: true },
    ];
    expect(stackSummary(tools, 8000)).toMatchObject({
      count: "2 tools",
      name: "exec",
      state: "running · 7s",
      running: true,
      label: "2 tools, running exec, running · 7s",
    });
    expect(stackSummary([tools[0]!])).toMatchObject({
      count: "1 tool",
      name: "read",
      state: "done · 1s",
    });
  });

  it("shows a failure on the line, also when later calls worked or still run", () => {
    expect(
      stackSummary([
        { id: "a", name: "exec", isError: true },
        { id: "b", name: "read" },
      ]),
    ).toMatchObject({ failed: 1, state: "1 failed" });
    expect(
      stackSummary([
        { id: "a", name: "exec", isError: true },
        { id: "b", name: "read", pending: true },
      ]).state,
    ).toBe("1 failed · running");
  });

  it("the live block takes over the saved tools of the reply once, with the live times", () => {
    const turn = {
      tools: [
        { toolCallId: "b", name: "exec", startedAt: 5, endedAt: 9 },
        { toolCallId: "c", name: "read", startedAt: 9 },
      ],
    } as LiveTurn;
    const saved = [
      { id: "a", name: "read", result: "x" },
      { id: "b", name: "exec" },
    ];
    expect(
      currentTools(turn, saved, new Set(["a", "b"])).map((t) => [
        t.toolCallId,
        t.startedAt,
        Boolean(t.endedAt),
      ]),
    ).toEqual([
      ["a", 0, true],
      ["b", 5, true],
      ["c", 9, false],
    ]);
    // Nothing handed over: a saved call is drawn by the thread, not twice.
    expect(currentTools(turn, [], new Set(["b"])).map((t) => t.toolCallId)).toEqual(["c"]);
  });
});
