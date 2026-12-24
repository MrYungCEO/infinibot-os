import { describe, expect, it, vi } from "vitest";

// Servers added on the MCP page live in config `mcpServers`; the per-agent
// MCP allow-list reads federation.resources.mcp, which must include them.
vi.mock("../../federation/hub.js", async (orig) => ({
  ...((await orig()) as object),
  getFederationHub: () => null,
}));
vi.mock("../../mcp/local-discovery.js", () => ({
  discoverLocalMCPServers: () => [
    {
      id: "claude:playwright",
      name: "playwright",
      status: "configured",
      source: "claude",
      config: { command: "npx", args: ["@playwright/mcp"] },
    },
  ],
}));
vi.mock("../../config/io.js", async (orig) => ({
  ...((await orig()) as object),
  loadConfig: () => ({
    federation: { nodeName: "test-node" },
    mcpServers: {
      github: { command: "npx", args: ["gh-mcp"], description: "GitHub" },
      playwright: { command: "npx", args: ["dup"] },
      notion: { url: "https://mcp.notion.com", type: "http", enabled: false },
    },
  }),
}));

import { federationHandlers } from "./federation.js";
import type { GatewayRequestHandlerOptions } from "./types.js";

describe("federation.resources.mcp", () => {
  it("lists config mcpServers next to discovered ones, without duplicates", async () => {
    const respond = vi.fn();
    await federationHandlers["federation.resources.mcp"]!({
      params: {},
      respond,
    } as unknown as GatewayRequestHandlerOptions);
    const [ok, body] = respond.mock.calls[0]!;
    expect(ok).toBe(true);
    const servers = (body as { servers: Array<{ name: string; source?: string; status: string }> })
      .servers;
    expect(servers.map((s) => s.name).sort()).toEqual(["github", "notion", "playwright"]);
    expect(servers.find((s) => s.name === "playwright")?.source).toBe("claude");
    expect(servers.find((s) => s.name === "github")?.source).toBe("infinibot-config");
    expect(servers.find((s) => s.name === "notion")?.status).toBe("disabled");
  });
});
