import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";

import { toolCallTimeoutMs } from "../../mcp/infinibot-adapter.js";
import { USER_INPUT_TOOL_TIMEOUT_SEC, prepareCliMcp } from "./mcp.js";

const entry = { command: "node", args: ["mcp.js"], env: { A: "1" } };

describe("CLI MCP timeouts cover blocking ask_user / request_secret", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it("outlasts the adapter's longest interactive wait (approvals: 600 s + 30 s)", () => {
    const approvalMs = toolCallTimeoutMs("wait_approval", { waitSec: 10_000 })!;
    const askMs = toolCallTimeoutMs("ask_user", { waitSec: 10_000 })!;
    expect(USER_INPUT_TOOL_TIMEOUT_SEC * 1000).toBeGreaterThan(approvalMs);
    expect(USER_INPUT_TOOL_TIMEOUT_SEC * 1000).toBeGreaterThan(askMs);
  });

  it("codex gets tool_timeout_sec (its 60 s default would cut the modal off)", async () => {
    const inj = (await prepareCliMcp({
      dialect: "codex-jsonl",
      cfg: undefined,
      sessionKey: "s",
      entry,
    }))!;
    expect(inj.args).toContain(
      `mcp_servers.infinibot.tool_timeout_sec=${USER_INPUT_TOOL_TIMEOUT_SEC}`,
    );
  });

  it("claude gets MCP_TOOL_TIMEOUT and pre-approves extra read-only tools", async () => {
    const prev = process.env.MCP_TOOL_TIMEOUT;
    delete process.env.MCP_TOOL_TIMEOUT;
    try {
      const inj = (await prepareCliMcp({
        dialect: "claude-stream-json",
        cfg: undefined,
        sessionKey: "s",
        entry,
        extraAllowedTools: ["Read"],
      }))!;
      cleanups.push(inj.cleanup);
      expect(inj.env.MCP_TOOL_TIMEOUT).toBe(String(USER_INPUT_TOOL_TIMEOUT_SEC * 1000));
      const i = inj.args.indexOf("--allowedTools");
      expect(inj.args.slice(i + 1)).toEqual(["mcp__infinibot", "Read"]);
    } finally {
      if (prev !== undefined) process.env.MCP_TOOL_TIMEOUT = prev;
    }
  });

  it("gemini's settings carry a per-server timeout", async () => {
    const inj = (await prepareCliMcp({
      dialect: "gemini-stream-json",
      cfg: undefined,
      sessionKey: "s",
      entry,
    }))!;
    cleanups.push(inj.cleanup);
    const settings = JSON.parse(
      await fs.readFile(inj.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, "utf8"),
    );
    expect(settings.mcpServers.infinibot.timeout).toBe(USER_INPUT_TOOL_TIMEOUT_SEC * 1000);
  });
});
