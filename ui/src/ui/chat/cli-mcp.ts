/**
 * Health of a CLI chat's InfiniBot tools (the gateway's chat.cli.mcpStatus /
 * chat.cli.mcpReset), shared by the composer's dot, its panel and `/mcp`.
 */

export type CliMcpStatus = {
  state: "connected" | "reconnecting" | "down" | "unknown";
  tools: number | null;
  detail: string;
  live: boolean;
  checkedAt: number | null;
  resetAt: number | null;
};

const STATES = ["connected", "reconnecting", "down", "unknown"] as const;

export const CLI_MCP_LABEL: Record<CliMcpStatus["state"], string> = {
  connected: "Connected",
  reconnecting: "Reconnecting",
  down: "Not working",
  unknown: "Not checked yet",
};

/** How often to look: a running turn can lose and regain its tools any moment. */
export const CLI_MCP_POLL_RUNNING_MS = 4_000;
export const CLI_MCP_POLL_IDLE_MS = 30_000;

export function parseCliMcp(raw: unknown): CliMcpStatus | null {
  const m = (raw as { mcp?: unknown } | null | undefined)?.mcp as Partial<CliMcpStatus> | undefined;
  if (!m || !STATES.includes(m.state as CliMcpStatus["state"])) return null;
  return {
    state: m.state as CliMcpStatus["state"],
    tools: typeof m.tools === "number" ? m.tools : null,
    detail: typeof m.detail === "string" ? m.detail : "",
    live: m.live === true,
    checkedAt: typeof m.checkedAt === "number" ? m.checkedAt : null,
    resetAt: typeof m.resetAt === "number" ? m.resetAt : null,
  };
}

/** The toast after a reset or a status check. */
export function cliMcpToast(s: CliMcpStatus, action: "reset" | "status"): string {
  const n = s.tools ? `${s.tools} InfiniBot tools` : "InfiniBot tools";
  if (s.state === "connected")
    return action === "reset" ? `Reconnected: ${n} ready in this chat` : `${n} connected`;
  return s.detail || `InfiniBot tools: ${CLI_MCP_LABEL[s.state].toLowerCase()}`;
}
