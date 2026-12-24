import type { Command } from "commander";
import { runMcpServer } from "../mcp/server.js";
import { installStdioLifeline } from "../mcp/stdio-lifeline.js";
import { defaultRuntime } from "../runtime.js";

export function registerMcpCli(program: Command) {
  program
    .command("mcp")
    .description("Run the InfiniBot MCP server")
    .option("--url <url>", "Gateway WebSocket URL")
    .option("--token <token>", "Gateway token")
    .option("--http-port <port>", "HTTP port for MCP bridge", (val) => parseInt(val, 10))
    .option("--verbose, -v", "Verbose logging", false)
    .action(async (opts) => {
      try {
        const handle = await runMcpServer({
          gatewayUrl: opts.url,
          gatewayToken: opts.token,
          httpPort: opts.httpPort,
          verbose: opts.verbose,
        });
        // stdio mode only: exit once the MCP client is gone so the
        // gateway socket doesn't keep an orphan alive. Never for the
        // HTTP bridge (it has no stdio client).
        if (!opts.httpPort) installStdioLifeline({ stop: () => handle.stop() });
      } catch (err) {
        defaultRuntime.error(String(err));
        defaultRuntime.exit(1);
      }
    });
}
