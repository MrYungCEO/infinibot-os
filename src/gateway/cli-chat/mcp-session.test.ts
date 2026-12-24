import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/config.js", () => ({
  loadConfig: () => ({ gateway: { port: 19555, auth: { mode: "password", password: "s3cret" } } }),
}));

import { isCliThreadRunning } from "./active-threads.js";
import {
  chatMcpDir,
  ensureDurableSupervisor,
  prepareChatMcp,
  readChatMcpStatus,
  writeChatMcpSession,
} from "./mcp-session.js";
import { buildCliChatLaunch } from "./runner.js";

const KEY = "agent:main:webchat-a";
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-mcp-sess-"));
  vi.stubEnv("INFINIBOT_STATE_DIR", dir);
  vi.stubEnv("INFINIBOT_GATEWAY_PORT", "19555");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});
const bridge = () => JSON.parse(fs.readFileSync(path.join(chatMcpDir(KEY), "bridge.json"), "utf8"));
const setStatus = (s: object) =>
  fs.writeFileSync(
    path.join(chatMcpDir(KEY), "status.json"),
    JSON.stringify({ supervisorPid: process.pid, updatedAt: Date.now(), tools: 80, ...s }),
  );

describe("per-thread MCP session", () => {
  it("keeps the credential in an owner-only file, out of every command line", async () => {
    for (const backend of ["claude-code", "codex", "opencode", "gemini", "grok"] as const) {
      const mcp = (await prepareChatMcp(KEY, backend))!;
      expect(JSON.stringify([mcp.args, mcp.env])).not.toContain("s3cret");
      expect(
        buildCliChatLaunch({ backend, prompt: "hi", mcpArgs: mcp.args }).args.slice(
          0,
          mcp.args.length,
        ),
      ).toEqual(mcp.args);
      await mcp.cleanup();
    }
    expect(bridge().env).toMatchObject({
      MOLTBOT_GATEWAY_PASSWORD: "s3cret",
      MOLTBOT_GATEWAY_URL: "ws://127.0.0.1:19555",
      MOLTBOT_DEFAULT_SESSION_KEY: KEY,
      INFINIBOT_STATE_DIR: dir,
    });
    expect(fs.statSync(path.join(chatMcpDir(KEY), "bridge.json")).mode & 0o777).toBe(0o600);
  });

  it("Claude's config outlives the turn and adds to the user's own servers", async () => {
    const mcp = (await prepareChatMcp(KEY, "claude-code"))!;
    const file = mcp.args[mcp.args.indexOf("--mcp-config") + 1]!;
    expect(mcp.env.CLAUDE_CODE_MCP_STARTUP_WAIT_MS).toBe("4000");
    expect(isCliThreadRunning(KEY)).toBe(true);
    await mcp.cleanup();
    expect(isCliThreadRunning(KEY)).toBe(false);
    expect(fs.existsSync(file)).toBe(true);
    expect(mcp.args).not.toContain("--strict-mcp-config");
  });

  it("only a reset changes the nonce", () => {
    writeChatMcpSession(KEY);
    expect(bridge().resetNonce).toBeUndefined();
    writeChatMcpSession(KEY, { reset: true });
    const nonce = bridge().resetNonce;
    expect(nonce).toBeTruthy();
    writeChatMcpSession(KEY);
    expect(bridge().resetNonce).toBe(nonce);
  });

  it("copies the supervisor and survives dist disappearing", () => {
    const dist = path.join(dir, "dist");
    for (const f of ["mcp/bridge-supervisor.js", "mcp/stdio-lifeline.js", "cli/mcp-stdio.js"]) {
      fs.mkdirSync(path.dirname(path.join(dist, f)), { recursive: true });
      fs.writeFileSync(path.join(dist, f), "export {};");
    }
    const entry = path.join(dist, "cli/mcp-stdio.js");
    const copy = ensureDurableSupervisor(entry);
    expect(copy).toBe(path.join(dir, "cli-mcp/runtime/cli/mcp-stdio.js"));
    fs.rmSync(dist, { recursive: true });
    expect(ensureDurableSupervisor(entry)).toBe(copy);
    fs.rmSync(path.join(dir, "cli-mcp"), { recursive: true });
    expect(ensureDurableSupervisor(entry)).toBe(entry);
  });

  it("maps health to one state and a plain sentence", async () => {
    expect(readChatMcpStatus(KEY, false).state).toBe("unknown");
    await prepareChatMcp(KEY, "codex");
    expect(readChatMcpStatus(KEY, true).state).toBe("reconnecting");
    expect(readChatMcpStatus(KEY, true, Date.now() + 60_000).state).toBe("down");
    setStatus({ state: "connected" });
    expect(readChatMcpStatus(KEY, true)).toMatchObject({
      state: "connected",
      live: true,
      tools: 80,
    });
    expect(readChatMcpStatus(KEY, false)).toMatchObject({ state: "connected", live: false });
    setStatus({ state: "reconnecting", lastError: "gateway connection closed (1012)" });
    expect(readChatMcpStatus(KEY, true).state).toBe("reconnecting");
    expect(readChatMcpStatus(KEY, false)).toMatchObject({ state: "down" });
    expect(readChatMcpStatus(KEY, false).detail).toContain("1012");
  });
});
