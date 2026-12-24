import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import {
  buildLocalToolView,
  LOCAL_CORE_TOOLS,
  localBootstrapMaxChars,
  MORE_TOOLS_NAME,
  oneLine,
  wrapStreamFnVisibleTools,
} from "./local-brain.js";
import type { AnyAgentTool } from "./pi-tools.types.js";

function tool(name: string, description = `${name} does things. More detail here.`): AnyAgentTool {
  return {
    name,
    label: name,
    description,
    parameters: Type.Object({ q: Type.String(), n: Type.Optional(Type.Number()) }),
    execute: async (_id, params) => ({
      content: [{ type: "text", text: `${name}:${JSON.stringify(params)}` }],
      details: undefined,
    }),
  };
}

const all = [
  tool("read"),
  tool("exec"),
  tool("kanban"),
  tool("vault"),
  tool("droid_swarm"),
  tool("ui_control"),
];

describe("local brain tool view", () => {
  it("sends core schemas + more_tools; keeps every tool registered", () => {
    const v = buildLocalToolView(all);
    expect(v.visible.map((t) => t.name)).toEqual(["read", "exec", "kanban", MORE_TOOLS_NAME]);
    expect(v.registered.map((t) => t.name)).toEqual([...all.map((t) => t.name), MORE_TOOLS_NAME]);
    expect(v.deferred).toEqual(["vault", "droid_swarm", "ui_control"]);
    const more = v.visible.at(-1)!;
    expect(more.description).toContain("- vault: vault does things.");
    expect(more.description).not.toContain("More detail here");
  });

  it("more_tools returns the schema, then runs with validation", async () => {
    const more = buildLocalToolView(all).visible.at(-1)!;
    const schema = await more.execute("c1", { name: "vault" });
    const text = (schema.content[0] as { text: string }).text;
    expect(JSON.parse(text).parameters.required).toEqual(["q"]);
    const ran = await more.execute("c2", { name: "vault", args: { q: "hi", n: "3" } });
    expect((ran.content[0] as { text: string }).text).toBe('vault:{"q":"hi","n":3}');
    const bad = await more.execute("c3", { name: "vault", args: {} });
    expect((bad.content[0] as { text: string }).text).toMatch(/q/);
    const missing = await more.execute("c4", { name: "vaul" });
    expect((missing.content[0] as { text: string }).text).toContain("Did you mean: vault");
  });

  it("no deferred tools → unchanged, no more_tools", () => {
    const core = [tool("read"), tool("exec")];
    expect(buildLocalToolView(core).visible).toBe(core);
  });

  it("the stream sees only visible tool schemas", async () => {
    let seen: string[] = [];
    const inner = ((_m: unknown, ctx: { tools?: Array<{ name: string }> }) => {
      seen = (ctx.tools ?? []).map((t) => t.name);
      return {} as never;
    }) as never;
    const v = buildLocalToolView(all);
    const wrapped = wrapStreamFnVisibleTools(inner, new Set(v.visible.map((t) => t.name)));
    await wrapped(
      {} as never,
      { systemPrompt: "", messages: [], tools: v.registered } as never,
      {},
    );
    expect(seen).toEqual(["read", "exec", "kanban", MORE_TOOLS_NAME]);
  });

  it("core set covers the chat basics", () => {
    for (const n of [
      "read",
      "exec",
      "web_search",
      "memory_search",
      "message",
      "sessions_list",
      "claude_coder",
    ]) {
      expect(LOCAL_CORE_TOOLS.has(n)).toBe(true);
    }
  });

  it("bootstrap cap scales with the window", () => {
    expect(localBootstrapMaxChars(49_152)).toBe(6_000);
    expect(localBootstrapMaxChars(65_536)).toBe(6_000);
    expect(localBootstrapMaxChars(131_072)).toBe(10_000);
    expect(localBootstrapMaxChars(262_144)).toBeUndefined();
  });

  it("oneLine keeps the first sentence, capped", () => {
    expect(oneLine("Do a. Then b.")).toBe("Do a.");
    expect(oneLine(`${"w".repeat(200)}`, 20)).toHaveLength(20);
  });
});
