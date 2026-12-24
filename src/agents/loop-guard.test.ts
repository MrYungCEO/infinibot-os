import { describe, expect, it } from "vitest";
import fixture from "./loop-guard.replay.fixture.json";
import {
  LoopGuard,
  hashToolCall,
  isEmptyResult,
  resolveLoopGuardConfig,
  wrapStreamFnLoopGuard,
  type LoopGuardEvent,
} from "./loop-guard.js";

const cfg = (over = {}) => ({ ...resolveLoopGuardConfig(undefined, true), ...over });
const ok = (t: string) => ({ content: [{ type: "text", text: t }] });
const text = (r: { content?: Array<{ text?: string }> }) =>
  (r.content ?? []).map((c) => c.text ?? "").join("\n");

async function call(g: LoopGuard, name: string, args: unknown, out = "some result") {
  let executed = false;
  const r = await g.handle(name, args, async () => {
    executed = true;
    return ok(out);
  });
  return { r, executed };
}

describe("loop guard", () => {
  it("normalizes args when hashing", () => {
    expect(hashToolCall("exec", { a: " x  y ", b: 1 })).toBe(
      hashToolCall("exec", { b: 1, a: "x y" }),
    );
  });

  it("serves the 2nd exact repeat from cache with a note", async () => {
    const g = new LoopGuard(cfg());
    expect((await call(g, "exec", { c: "ls" })).executed).toBe(true);
    expect((await call(g, "exec", { c: "ls" })).executed).toBe(true);
    const third = await call(g, "exec", { c: "ls" });
    expect(third.executed).toBe(false);
    expect(text(third.r)).toContain("You already ran this; result unchanged.");
    expect(text(third.r)).toContain("some result");
  });

  it("detects a period-5 cycle, steers, then disables tools", async () => {
    const events: LoopGuardEvent[] = [];
    const g = new LoopGuard(cfg(), (e) => events.push(e));
    const seq = ["a", "b", "c", "d", "e"];
    let n = 0;
    const outs: string[] = [];
    for (let rep = 0; rep < 3; rep++)
      for (const s of seq) {
        if (g.toolsDisabled()) break;
        n++;
        outs.push(text((await call(g, "exec", { c: s })).r));
      }
    expect(events.map((e) => e.kind).filter((k) => k !== "exact-repeat")).toEqual([
      "cycle",
      "force-final",
    ]);
    expect(events[0].period).toBe(5);
    expect(n).toBeLessThanOrEqual(12);
    expect(outs[9]).toContain("repeating the same 5 tool call");
    expect(outs[9]).toContain("Answer the user now");
    expect(g.toolsDisabled()).toBe(true);
    expect(g.forcedReason).toBe("cycle");
  });

  it("enforces the hard cap", async () => {
    const g = new LoopGuard(cfg({ maxToolCalls: 5 }));
    for (let i = 0; i < 6; i++) await call(g, "exec", { c: `cmd-${i}` });
    expect(g.toolsDisabled()).toBe(true);
    expect(g.forcedReason).toBe("hard-cap");
  });

  it("stops after consecutive empty results", async () => {
    const g = new LoopGuard(cfg({ maxEmptyResults: 4 }));
    for (let i = 0; i < 4; i++) await call(g, "exec", { c: `g-${i}` }, "");
    expect(g.forcedReason).toBe("empty-results");
    expect(isEmptyResult(ok("(no output)"))).toBe(true);
    expect(isEmptyResult(ok("hello"))).toBe(false);
  });

  it("does not gate polling tools", async () => {
    const g = new LoopGuard(cfg());
    for (let i = 0; i < 6; i++)
      expect((await call(g, "process", { a: "poll" })).executed).toBe(true);
    expect(g.toolsDisabled()).toBe(false);
  });

  it("strips tools from the model request once forced final", async () => {
    const g = new LoopGuard(cfg({ maxToolCalls: 1 }));
    const seen: unknown[] = [];
    const wrapped = wrapStreamFnLoopGuard((_m: unknown, ctx: any) => seen.push(ctx.tools), g);
    wrapped({}, { tools: [{ name: "exec" }], messages: [] });
    await call(g, "exec", { c: "1" });
    await call(g, "exec", { c: "2" });
    wrapped({}, { tools: [{ name: "exec" }], messages: [] });
    expect(seen[0]).toEqual([{ name: "exec" }]);
    expect(seen[1]).toEqual([]);
  });

  it("replay of a runaway session stops by <=12 calls with tools disabled", async () => {
    const events: LoopGuardEvent[] = [];
    const g = new LoopGuard(cfg(), (e) => events.push(e));
    const seen: unknown[] = [];
    const wrapped = wrapStreamFnLoopGuard((_m: unknown, ctx: any) => seen.push(ctx.tools), g);
    // A model cycles the same 5 exec greps.
    const execs = (fixture as Array<{ name: string; arguments: unknown }>).filter(
      (c) => c.name === "exec",
    );
    const cyc = execs.slice(0, 5);
    expect(new Set(cyc.map((c) => hashToolCall(c.name, c.arguments))).size).toBe(5);
    let executed = 0;
    for (let i = 0; i < 60 && !g.toolsDisabled(); i++) {
      const c = cyc[i % 5];
      await g.handle(c.name, c.arguments, async () => (executed++, ok("match line")));
    }
    expect(g.callCount).toBeLessThanOrEqual(12);
    expect(g.toolsDisabled()).toBe(true);
    wrapped({}, { tools: [{ name: "exec" }], messages: [] });
    expect(seen.at(-1)).toEqual([]);
    expect(events.some((e) => e.kind === "force-final")).toBe(true);
    // also the whole sequence is stopped well before 290 calls
    const g2 = new LoopGuard(cfg());
    let n = 0;
    for (const c of fixture as Array<{ name: string; arguments: unknown }>) {
      if (g2.toolsDisabled()) break;
      n++;
      await g2.handle(c.name, c.arguments, async () => ok("x"));
    }
    expect(g2.toolsDisabled()).toBe(true);
    expect(n).toBeLessThanOrEqual(40);
  });
});
