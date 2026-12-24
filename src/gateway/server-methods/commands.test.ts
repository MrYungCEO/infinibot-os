import { describe, expect, it } from "vitest";
import { coreGatewayHandlers } from "../server-methods.js";
import { listGatewayMethods } from "../server-methods-list.js";
import { commandsHandlers, listComposerCommands } from "./commands.js";

describe("commands.list", () => {
  it("lists registry commands + project text commands, slash-prefixed and unique", () => {
    const cmds = listComposerCommands({} as never);
    const names = cmds.map((c) => c.name);
    expect(names).toContain("/new");
    expect(names).toContain("/model");
    expect(names).toContain("/project list");
    expect(names.every((n) => n.startsWith("/"))).toBe(true);
    expect(new Set(names).size).toBe(names.length);
    // config/debug/bash are opt-in in config → hidden by default
    expect(names).not.toContain("/bash");
  });

  it("responds with { commands } and is registered + advertised", async () => {
    let payload: unknown;
    await commandsHandlers["commands.list"]({
      params: {},
      respond: (ok: boolean, p?: unknown) => {
        expect(ok).toBe(true);
        payload = p;
      },
    } as never);
    expect(Array.isArray((payload as { commands: unknown[] }).commands)).toBe(true);
    expect(coreGatewayHandlers["commands.list"]).toBeTypeOf("function");
    expect(listGatewayMethods()).toContain("commands.list");
  });
});
