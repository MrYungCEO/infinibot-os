/**
 * Stdio entry of the InfiniBot MCP server — what every CLI's MCP config runs:
 *   node dist/cli/mcp-stdio.js
 *
 * This is only the supervisor (mcp/bridge-supervisor.ts): it keeps the CLI's
 * pipe open for as long as the CLI lives and runs the actual bridge
 * (mcp-bridge.ts) as a child it can restart. It must stay free of any import
 * beyond Node built-ins, so a broken or half-finished build can't kill it.
 */
import { fileURLToPath } from "node:url";

import { runBridgeSupervisor } from "../mcp/bridge-supervisor.js";

runBridgeSupervisor({
  defaultBridgeEntry: fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "./mcp-bridge.ts" : "./mcp-bridge.js",
      import.meta.url,
    ),
  ),
});
