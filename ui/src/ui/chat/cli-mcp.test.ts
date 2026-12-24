import { describe, expect, it } from "vitest";
import { parseRouteCommand } from "./chat-route";
import { cliMcpToast, parseCliMcp } from "./cli-mcp";

describe("cli mcp", () => {
  it("/mcp commands", () => {
    expect(parseRouteCommand("/mcp reset")).toEqual({ kind: "mcp", action: "reset" });
    expect(parseRouteCommand(" /MCP ")).toEqual({ kind: "mcp", action: "reset" });
    expect(parseRouteCommand("/mcp status")).toEqual({ kind: "mcp", action: "status" });
    expect(parseRouteCommand("/mcp add foo")).toBeNull();
    expect(parseRouteCommand("what is /mcp reset")).toBeNull();
  });
  it("parses status and drops junk", () => {
    expect(parseCliMcp({})).toBeNull();
    expect(parseCliMcp({ mcp: { state: "weird" } })).toBeNull();
    const s = parseCliMcp({ mcp: { state: "connected", tools: 87, detail: "x" } })!;
    expect(s).toMatchObject({ state: "connected", tools: 87, live: false });
    expect(cliMcpToast(s, "reset")).toBe("Reconnected: 87 InfiniBot tools ready in this chat");
    expect(cliMcpToast({ ...s, state: "down", detail: "why" }, "reset")).toBe("why");
  });
});
