import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { cliSupportsMcpTools, prepareCliMcp, stripTomlMcpServer } from "./mcp.js";

const entry = {
  command: "node",
  args: ["mcp.js", "--x"],
  env: { INFINIBOT_GATEWAY_URL: "ws://127.0.0.1:1" },
};

describe("Grok Build gets the InfiniBot MCP server per run (GROK_HOME)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
  });

  it("links the user's grok home, adds [mcp_servers.infinibot] to a private config copy, never writes the original", async () => {
    const user = await fs.mkdtemp(path.join(os.tmpdir(), "grok-user-"));
    dirs.push(user);
    const original =
      '[model]\nname = "grok-build"\n\n[mcp_servers.infinibot]\ncommand = "old"\n\n[mcp_servers.other]\ncommand = "keep"\n';
    await fs.writeFile(path.join(user, "config.toml"), original);
    await fs.writeFile(path.join(user, "auth.json"), "{}");
    await fs.mkdir(path.join(user, "sessions"));

    expect(cliSupportsMcpTools("grok-streaming-json")).toBe(true);
    const inj = (await prepareCliMcp({
      dialect: "grok-streaming-json",
      cfg: undefined,
      sessionKey: "s",
      entry,
      grokHome: user,
    }))!;
    const home = inj.env.GROK_HOME!;
    expect(home).toBeTruthy();
    expect(home).not.toBe(user);
    // Headless grok has nobody to approve MCP calls: they must be pre-approved,
    // or every InfiniBot call is "User cancelled" and the turn ends.
    expect(inj.args).toEqual(["--allow", "MCPTool"]);
    // Only InfiniBot's server: Claude / Cursor MCP imports are off for the turn.
    expect(inj.env.GROK_CLAUDE_MCPS_ENABLED).toBe("false");
    expect(inj.env.GROK_CURSOR_MCPS_ENABLED).toBe("false");

    const cfg = await fs.readFile(path.join(home, "config.toml"), "utf8");
    expect(cfg).toContain('[model]\nname = "grok-build"');
    expect(cfg).toContain('[mcp_servers.other]\ncommand = "keep"');
    expect(cfg).toContain('[mcp_servers.infinibot]\ncommand = "node"\nargs = ["mcp.js", "--x"]');
    expect(cfg).not.toContain('command = "old"');
    // ask_user / request_secret / approvals outlast grok's 60 s default.
    expect(cfg.slice(cfg.indexOf("[mcp_servers.infinibot]"))).toContain("tool_timeout_sec = 660");
    expect((await fs.lstat(path.join(home, "auth.json"))).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(path.join(home, "sessions"))).isSymbolicLink()).toBe(true);

    await inj.cleanup();
    await expect(fs.stat(home)).rejects.toThrow();
    // The user's real home is untouched (links removed, targets kept).
    expect(await fs.readFile(path.join(user, "config.toml"), "utf8")).toBe(original);
    expect((await fs.stat(path.join(user, "sessions"))).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(user, "auth.json"), "utf8")).toBe("{}");
  });

  it("keeps a token grok refreshed by atomic rename (link replaced by a file) — no re-login", async () => {
    const user = await fs.mkdtemp(path.join(os.tmpdir(), "grok-user-"));
    dirs.push(user);
    await fs.writeFile(path.join(user, "auth.json"), '{"t":"old"}');
    await fs.writeFile(path.join(user, "config.toml"), "");
    const inj = (await prepareCliMcp({
      dialect: "grok-streaming-json",
      cfg: undefined,
      sessionKey: "s",
      entry,
      grokHome: user,
    }))!;
    const home = inj.env.GROK_HOME!;
    const tmp = path.join(home, "auth.json.tmp");
    await fs.writeFile(tmp, '{"t":"new"}');
    await fs.rename(tmp, path.join(home, "auth.json"));
    await inj.cleanup();
    expect(await fs.readFile(path.join(user, "auth.json"), "utf8")).toBe('{"t":"new"}');
    expect((await fs.stat(path.join(user, "auth.json"))).mode & 0o777).toBe(0o600);
    // config.toml (the private copy with the InfiniBot server) is never copied back.
    expect(await fs.readFile(path.join(user, "config.toml"), "utf8")).toBe("");
  });

  it("keeps a first login done during the turn (user had no auth.json)", async () => {
    const user = await fs.mkdtemp(path.join(os.tmpdir(), "grok-user-"));
    dirs.push(user);
    const inj = (await prepareCliMcp({
      dialect: "grok-streaming-json",
      cfg: undefined,
      sessionKey: "s",
      entry,
      grokHome: user,
    }))!;
    await fs.writeFile(path.join(inj.env.GROK_HOME!, "auth.json"), '{"t":"first"}');
    await inj.cleanup();
    expect(await fs.readFile(path.join(user, "auth.json"), "utf8")).toBe('{"t":"first"}');
  });

  it("works when the user has no grok home yet", async () => {
    const missing = path.join(os.tmpdir(), `grok-none-${Date.now()}`);
    const inj = (await prepareCliMcp({
      dialect: "grok-streaming-json",
      cfg: undefined,
      sessionKey: "s",
      entry,
      grokHome: missing,
    }))!;
    expect(await fs.readFile(path.join(inj.env.GROK_HOME!, "config.toml"), "utf8")).toMatch(
      /^\[mcp_servers\.infinibot\]/,
    );
    await inj.cleanup();
  });

  it("stripTomlMcpServer drops only that server's tables", () => {
    const doc =
      '[a]\nx = 1\n[mcp_servers."infinibot"]\ncommand = "o"\n[mcp_servers.infinibot.env]\nK = "v"\n[b]\ny = 2';
    expect(stripTomlMcpServer(doc, "infinibot")).toBe("[a]\nx = 1\n[b]\ny = 2");
  });
});
