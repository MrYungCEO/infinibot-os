import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readToolCache,
  resolveToolCacheDir,
  safeGatewayUrl,
  toolCachePath,
  toolCacheScope,
  toolListSignature,
  writeToolCache,
} from "./tool-cache.js";

const URL_A = "ws://127.0.0.1:18789";
const agentTools = [
  { name: "memory_search", description: "Search memory", inputSchema: { type: "object" } },
  { name: "kanban", description: "Board" },
];
const externalTools = [{ mcp: "excalidraw", tool: "create_batch", description: "Draw" }];

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-tool-cache-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("tool cache", () => {
  it("round-trips agent + external tool metadata with an atomic 0600 write", () => {
    expect(
      writeToolCache(URL_A, "agent:main:mcp-host-1-abc", { agentTools, externalTools }, { dir }),
    ).toBe(true);
    const file = toolCachePath(URL_A, "agent:main:mcp-host-1-abc", dir);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    // no tmp leftovers
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    const got = readToolCache(URL_A, "agent:main:mcp-host-1-abc", { dir });
    expect(got?.agentTools.map((t) => t.name)).toEqual(["memory_search", "kanban"]);
    expect(got?.externalTools).toEqual(externalTools);
  });

  it("is shared by every MCP process of the same agent, separate per agent / sub-agent / gateway", () => {
    writeToolCache(URL_A, "agent:main:mcp-host-1-abc", { agentTools, externalTools }, { dir });
    // another process of the same agent: hit
    expect(readToolCache(URL_A, "agent:main:mcp-host-2-def", { dir })).not.toBeNull();
    // different agent, sub-agent, gateway: miss
    expect(readToolCache(URL_A, "agent:coder:mcp-host-2-def", { dir })).toBeNull();
    expect(readToolCache(URL_A, "agent:main:subagent:1234", { dir })).toBeNull();
    expect(readToolCache("ws://127.0.0.1:19999", "agent:main:mcp-host-2", { dir })).toBeNull();
    expect(toolCacheScope("agent:main:subagent:uuid")).toBe("agent:main:subagent");
    expect(toolCacheScope("agent:main:telegram:group:42")).toBe("agent:main:telegram:group:42");
  });

  it("invalidates on version change, expiry, corruption and empty lists", () => {
    const key = "agent:main:mcp-x";
    expect(writeToolCache(URL_A, key, { agentTools: [], externalTools }, { dir })).toBe(false);
    writeToolCache(URL_A, key, { agentTools, externalTools }, { dir });
    const file = toolCachePath(URL_A, key, dir);
    expect(readToolCache(URL_A, key, { dir, maxAgeMs: -1 })).toBeNull();
    const entry = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...entry, version: 999 }));
    expect(readToolCache(URL_A, key, { dir })).toBeNull();
    fs.writeFileSync(file, "{not json");
    expect(readToolCache(URL_A, key, { dir })).toBeNull();
  });

  it("never stores credentials: URL userinfo/query stripped, secret-valued keys dropped", () => {
    const url = "ws://user:hunter2@127.0.0.1:18789/?token=sekret";
    writeToolCache(
      url,
      "agent:main:mcp-x",
      {
        agentTools: [
          {
            name: "t",
            inputSchema: {
              type: "object",
              token: "leaked-token",
              properties: { token: { type: "string" } },
            },
          },
        ],
        externalTools: [],
      },
      { dir },
    );
    const raw = fs.readFileSync(toolCachePath(url, "agent:main:mcp-x", dir), "utf8");
    expect(raw).not.toContain("hunter2");
    expect(raw).not.toContain("sekret");
    expect(raw).not.toContain("leaked-token");
    // schema property named "token" (an input description) is kept
    expect(JSON.parse(raw).agentTools[0].inputSchema.properties.token).toEqual({ type: "string" });
    expect(safeGatewayUrl(url)).toBe("ws://127.0.0.1:18789/");
  });

  it("resolves under INFINIBOT_STATE_DIR", () => {
    expect(resolveToolCacheDir({ INFINIBOT_STATE_DIR: dir } as NodeJS.ProcessEnv)).toBe(
      path.join(dir, "cache", "mcp-tools"),
    );
  });

  it("signature changes only when the list does", () => {
    const a = toolListSignature(agentTools, externalTools);
    expect(toolListSignature([...agentTools], [...externalTools])).toBe(a);
    expect(toolListSignature(agentTools.slice(1), externalTools)).not.toBe(a);
  });
});
