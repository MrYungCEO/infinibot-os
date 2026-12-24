import { describe, expect, it } from "vitest";
import { agentAllowedMcps, collectAvailableMcpNames, withAgentMcps } from "./agent-mcp-names";

describe("collectAvailableMcpNames", () => {
  it("includes servers added on the MCP page (mcp.internal.list)", async () => {
    const names = await collectAvailableMcpNames(async (method) => {
      if (method === "mcp.internal.list") return { servers: [{ name: "github" }, { name: "supabase" }] };
      if (method === "federation.resources.mcp") return { servers: [] };
      throw new Error(`unexpected ${method}`);
    });
    expect(names).toEqual(["github", "supabase"]);
  });

  it("merges both sources, de-duplicates and keeps pinned names", async () => {
    const names = await collectAvailableMcpNames(
      async (method) =>
        method === "mcp.internal.list"
          ? { servers: [{ name: "github" }] }
          : { servers: [{ name: "github" }, { id: "playwright" }] },
      ["canva", "github"],
    );
    expect(names).toEqual(["canva", "github", "playwright"]);
  });

  it("still answers when one RPC is missing on an older gateway", async () => {
    const names = await collectAvailableMcpNames(async (method) => {
      if (method === "mcp.internal.list") throw new Error("unknown method");
      return { servers: [{ name: "notion" }] };
    });
    expect(names).toEqual(["notion"]);
  });
});

describe("agent MCP allow-list shape", () => {
  it("reads enabledMCPs, legacy mcp.allow and a bare mcp array", () => {
    expect(agentAllowedMcps({ enabledMCPs: ["a", ""] })).toEqual(["a"]);
    expect(agentAllowedMcps({ mcp: { allow: ["b"] } })).toEqual(["b"]);
    expect(agentAllowedMcps({ mcp: ["c"] })).toEqual(["c"]);
    expect(agentAllowedMcps({})).toEqual([]);
  });

  it("writes enabledMCPs (the schema field) and drops the invalid mcp key", () => {
    const next = withAgentMcps({ id: "cmo", mcp: { allow: ["x"] } }, ["canva", "notes"]);
    expect(next).toEqual({ id: "cmo", enabledMCPs: ["canva", "notes"] });
  });

  it("an empty selection removes the allow-list (every server allowed)", () => {
    expect(withAgentMcps({ id: "cmo", enabledMCPs: ["canva"] }, [])).toEqual({ id: "cmo" });
  });
});
