/**
 * Every tool InfiniBot's MCP server exports must be accepted by Anthropic's
 * Messages API, because Claude Code forwards MCP schemas verbatim. A single
 * bad tool fails the WHOLE request ("API Error: 400 tools.67.custom.
 * input_schema: input_schema does not support oneOf, allOf, or anyOf at the
 * top level"), so this iterates the full exported list.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Type } from "@sinclair/typebox";
import Ajv from "ajv";
import { afterEach, describe, expect, it } from "vitest";

import { createInfiniBotTools } from "../agents/infinibot-tools.js";
import { providerSchemaProblems } from "../agents/schema/anthropic-tool-schema.js";
import {
  createInfinibotAdapter,
  dropSelfExternalTools,
  type GatewayCall,
  type InfinibotAdapterHandle,
} from "./infinibot-adapter.js";

const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as unknown;

/** The real agent registry (core tools), raw schemas as the gateway serializes them. */
function registryTools() {
  return createInfiniBotTools().map((t) => ({
    name: t.name,
    description: t.description ?? t.name,
    inputSchema: json(t.parameters),
  }));
}

// Known-bad shapes that have reached the export in the past.
const ROOT_UNION_TOOL = {
  name: "voice_call_legacy",
  description: "root Type.Union (extensions/voice-call before the fix)",
  inputSchema: json(
    Type.Union([
      Type.Object({ action: Type.Literal("initiate_call"), message: Type.String() }),
      Type.Object({ action: Type.Literal("end_call"), callId: Type.String() }),
    ]),
  ),
};

let handle: InfinibotAdapterHandle | null = null;
let client: Client | null = null;
afterEach(async () => {
  handle?.close();
  await client?.close();
  handle = null;
  client = null;
});

async function exportedTools(gateway: GatewayCall) {
  handle = await createInfinibotAdapter({
    callGateway: gateway,
    includeExternalMcpTools: true,
    staticTools: [
      {
        name: "report_checkpoint",
        description: "static",
        inputSchema: { type: "object", properties: { summary: { type: "string" } } },
        handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
      },
    ],
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(a);
  client = new Client({ name: "compat-test", version: "1" });
  await client.connect(b);
  return (await client.listTools()).tools;
}

describe("MCP export: Anthropic tool-schema compatibility", () => {
  it("every exported tool has a top-level object schema with no combinators", async () => {
    const agentTools = [...registryTools(), ROOT_UNION_TOOL];
    expect(agentTools.length).toBeGreaterThan(40);
    const gateway: GatewayCall = async (method) => {
      if (method === "agent.tools.list") return { tools: agentTools };
      if (method === "mcp.tools.list") {
        return {
          tools: [
            { mcp: "excalidraw", name: "draw", inputSchema: { type: "object", properties: {} } },
            // external servers can send anything
            { mcp: "canva", name: "union", inputSchema: { oneOf: [{ type: "object" }] } },
            {
              mcp: "canva",
              name: "untyped",
              inputSchema: { properties: { q: { type: "string" } } },
            },
          ],
        };
      }
      return {};
    };
    const tools = await exportedTools(gateway);
    const unique = new Set([...agentTools.map((t) => t.name), "report_checkpoint"]);
    expect(tools.length).toBe(unique.size + 3);

    const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: true });
    const failures: string[] = [];
    tools.forEach((t, i) => {
      const problems = providerSchemaProblems(t.inputSchema);
      if (problems.length) failures.push(`tools.${i} ${t.name}: ${problems.join("; ")}`);
      try {
        ajv.compile(t.inputSchema as object);
      } catch (err) {
        failures.push(`tools.${i} ${t.name}: invalid JSON Schema: ${String(err)}`);
      }
      // Claude Code names tools mcp__infinibot__<name>; Anthropic caps names at 64.
      if (`mcp__infinibot__${t.name}`.length > 64)
        failures.push(`tools.${i} ${t.name}: name too long`);
      if (!/^[a-zA-Z0-9_-]+$/.test(t.name)) failures.push(`tools.${i} ${t.name}: bad name`);
    });
    expect(failures).toEqual([]);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });

  it("does not re-export its own tools as infinibot_<tool> (recursive prefixes)", async () => {
    const gateway: GatewayCall = async (method) => {
      if (method === "agent.tools.list")
        return { tools: [{ name: "message" }, { name: "kanban" }] };
      if (method === "mcp.tools.list") {
        return {
          tools: [
            { mcp: "infinibot", name: "message" },
            { mcp: "infinibot", name: "infinibot_message" },
            { mcp: "infinibot", name: "infinibot_infinibot_kanban" },
            { mcp: "excalidraw", name: "draw" },
          ],
        };
      }
      return {};
    };
    const names = (await exportedTools(gateway)).map((t) => t.name).sort();
    expect(names).toEqual(["excalidraw_draw", "kanban", "message", "report_checkpoint"]);
    expect(names.some((n) => n.startsWith("infinibot_"))).toBe(false);
  });

  it("validates a flattened tool's args against the original union", async () => {
    const invoked: unknown[] = [];
    const gateway: GatewayCall = async (method, params) => {
      if (method === "agent.tools.list") return { tools: [ROOT_UNION_TOOL] };
      if (method === "agent.tools.invoke") {
        invoked.push(params);
        return { result: "ok" };
      }
      return { tools: [] };
    };
    await exportedTools(gateway);
    const bad = await client!.callTool({
      name: "voice_call_legacy",
      arguments: { action: "end_call" },
    });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toContain("callId is required");
    expect(invoked).toHaveLength(0);
    const good = await client!.callTool({
      name: "voice_call_legacy",
      arguments: { action: "end_call", callId: "c1" },
    });
    expect(good.isError).toBe(false);
    expect(invoked).toHaveLength(1);
  });

  it("dropSelfExternalTools keeps other servers", () => {
    expect(
      dropSelfExternalTools([
        { mcp: "infinibot", tool: "x" },
        { mcp: "canva", tool: "infinibot_x" },
        { mcp: "canva", tool: "y" },
      ]),
    ).toEqual([{ mcp: "canva", tool: "y" }]);
  });
});
