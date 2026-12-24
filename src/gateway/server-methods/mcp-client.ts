/**
 * Gateway handlers for MCP client operations
 *
 * Allows agents to:
 * - List available MCP servers and their tools
 * - Invoke MCP tools
 * - Check MCP client status
 */

import { toProviderSafeInputSchema } from "../../agents/schema/anthropic-tool-schema.js";
import { getMCPClientManager, getMCPToolsForAgent, isSelfMcpServer } from "../../mcp/client.js";
import { listFederationMCPs, invokeMCP } from "../../federation/mcp-proxy.js";
import { runToolCallOnce } from "../tool-call-replay.js";
import type { GatewayRequestHandlers } from "./types.js";

export const mcpClientHandlers: GatewayRequestHandlers = {
  /**
   * List all available MCP servers (local and federated)
   */
  "mcp.servers.list": async ({ params, respond }) => {
    try {
      const nodeId = params.nodeId as string | undefined;
      const result = await listFederationMCPs(nodeId);
      respond(true, { servers: result.servers });
    } catch (e) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(e) });
    }
  },

  /**
   * Get all tools from all running MCP clients (for agent prompt injection)
   */
  "mcp.tools.list": async ({ respond }) => {
    try {
      // InfiniBot's own server is never an external MCP (it would re-export
      // the gateway's tools recursively as infinibot_infinibot_…).
      const allTools = getMCPToolsForAgent().filter(({ mcp }) => !isSelfMcpServer(mcp, undefined));
      respond(true, {
        tools: allTools.map(({ mcp, tool }) => ({
          mcp,
          name: tool.name,
          description: tool.description,
          inputSchema: toProviderSafeInputSchema(tool.inputSchema).schema,
        })),
      });
    } catch (e) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(e) });
    }
  },

  /**
   * Invoke an MCP tool
   */
  "mcp.tools.invoke": async ({ params, respond }) => {
    try {
      const mcp = params.mcp as string;
      const tool = params.tool as string;
      const args = (params.args as Record<string, unknown>) || {};
      const nodeId = params.nodeId as string | undefined;

      if (!mcp || !tool) {
        respond(false, undefined, {
          code: "INVALID_PARAMS",
          message: "Missing required parameters: mcp, tool",
        });
        return;
      }

      const result = await invokeMCP(mcp, tool, args, nodeId);
      respond(true, result);
    } catch (e) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(e) });
    }
  },

  /**
   * Get status of all MCP client instances
   */
  "mcp.clients.status": async ({ respond }) => {
    try {
      const manager = getMCPClientManager();
      const instances = manager.getStatus();

      respond(true, {
        instances: instances.map((inst) => ({
          name: inst.name,
          status: inst.status,
          tools: inst.tools.map((t) => t.name),
          toolCount: inst.tools.length,
          startedAt: inst.startedAt,
          error: inst.error,
          lastCallAt: inst.lastCallAt,
          lastCallOk: inst.lastCallOk,
        })),
        total: instances.length,
        running: instances.filter((i) => i.status === "running").length,
      });
    } catch (e) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(e) });
    }
  },

  /**
   * Hot (re)start / stop ONE external stdio MCP server from the MCP config
   * files without a gateway restart (connectors call this after they write
   * or remove an mcp-servers.json entry). {name}
   */
  "mcp.clients.restart": async ({ params, respond }) => {
    const name = typeof params.name === "string" ? params.name.trim() : "";
    if (!name) {
      respond(false, undefined, {
        code: "INVALID_PARAMS",
        message: "Missing required parameter: name",
      });
      return;
    }
    try {
      const inst = await getMCPClientManager().restartConfigured(name);
      respond(true, {
        name,
        configured: Boolean(inst),
        status: inst?.status ?? "stopped",
        toolCount: inst?.tools.length ?? 0,
        tools: inst?.tools.map((t) => t.name) ?? [],
      });
    } catch (e) {
      respond(false, undefined, {
        code: "INTERNAL_ERROR",
        message: String(e instanceof Error ? e.message : e),
      });
    }
  },
  "mcp.clients.start": async (opts) => {
    // start == restart for one server: stop whatever runs, start the configured entry.
    await mcpClientHandlers["mcp.clients.restart"]!(opts);
  },
  "mcp.clients.stop": async ({ params, respond }) => {
    const name = typeof params.name === "string" ? params.name.trim() : "";
    if (!name) {
      respond(false, undefined, {
        code: "INVALID_PARAMS",
        message: "Missing required parameter: name",
      });
      return;
    }
    try {
      await getMCPClientManager().stop(name);
      respond(true, { name, status: "stopped" });
    } catch (e) {
      respond(false, undefined, {
        code: "INTERNAL_ERROR",
        message: String(e instanceof Error ? e.message : e),
      });
    }
  },

  /**
   * Get tools from a specific MCP
   */
  "mcp.tools.get": async ({ params, respond }) => {
    try {
      const mcp = params.mcp as string;
      if (!mcp) {
        respond(false, undefined, {
          code: "INVALID_PARAMS",
          message: "Missing required parameter: mcp",
        });
        return;
      }

      const manager = getMCPClientManager();
      const tools = manager.getTools(mcp);

      respond(true, {
        mcp,
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    } catch (e) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(e) });
    }
  },
};

// A call the MCP bridge re-sends after a dropped connection must not run twice.
mcpClientHandlers["mcp.tools.invoke"] = runToolCallOnce(
  "mcp.tools.invoke",
  mcpClientHandlers["mcp.tools.invoke"]!,
);
