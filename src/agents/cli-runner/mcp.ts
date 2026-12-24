/**
 * InfiniBot tools for CLI model providers.
 *
 * A chat routed through a subscription CLI (claude-cli, codex-cli, …) keeps
 * InfiniBot's tools — memory, kanban, notes, workflows, message, … — by
 * handing the CLI the same `infinibot` MCP server claude_coder spawns use
 * (mcp/claude-code-register.ts buildInfinibotEntry). Tool calls go back
 * through the gateway, so its tool policy and approvals still apply, and are
 * attributed to the chat's own session key.
 *
 * Each CLI takes MCP config differently:
 *   claude    --mcp-config <file> --strict-mcp-config --allowedTools mcp__infinibot
 *   codex     -c mcp_servers.infinibot.* overrides (TOML values), tools pre-approved
 *   gemini    GEMINI_CLI_SYSTEM_SETTINGS_PATH → settings file with mcpServers
 *   opencode  OPENCODE_CONFIG_CONTENT → inline config with mcp.infinibot
 *   grok      GROK_HOME → per-run home: links to the user's ~/.grok (auth,
 *             sessions, plugins…) + a copied config.toml with
 *             [mcp_servers.infinibot] added; MCP tools pre-approved with
 *             --allow MCPTool. The user's own ~/.grok is never written
 *             (Grok Build reads MCP servers only from config.toml). Claude /
 *             Cursor MCP imports are off for the turn (like claude's
 *             --strict-mcp-config), so only InfiniBot's server is approved.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { InfinibotConfig } from "../../config/config.js";
import type { CliStreamDialect } from "../../config/types.js";
import { resolveGatewayPort } from "../../config/paths.js";
import { INFINIBOT_MCP_ENTRY_KEY, buildInfinibotEntry } from "../../mcp/claude-code-register.js";
import { resolveSelfGatewayCredentials } from "../../mcp/self-gateway-auth.js";

export type CliMcpInjection = {
  /** Args inserted before the session placeholder / prompt. */
  args: string[];
  env: Record<string, string>;
  cleanup: () => Promise<void>;
};

type StdioEntry = { command: string; args: string[]; env: Record<string, string> };

/**
 * Per-call MCP timeout handed to every CLI: covers the longest blocking
 * interactive InfiniBot tool — request_approval / wait_approval (≤600 s) and
 * ask_user / request_secret / wait_user_input (≤300 s), plus the adapter's
 * 30 s slack (mcp/infinibot-adapter.ts toolCallTimeoutMs) — so an approval
 * card or chat-modal question reaches the person and the answer flows back
 * into the same CLI turn.
 */
export const USER_INPUT_TOOL_TIMEOUT_SEC = 660;

/** Longer than our own supervisor ever takes to answer (bridge-supervisor.ts initFallbackMs). */
export const CLAUDE_MCP_STARTUP_WAIT_MS = 4_000;

/** Which streaming dialects get InfiniBot tools. */
export function cliSupportsMcpTools(dialect: CliStreamDialect | undefined): boolean {
  return (
    dialect === "claude-stream-json" ||
    dialect === "codex-jsonl" ||
    dialect === "gemini-stream-json" ||
    dialect === "opencode-json" ||
    dialect === "grok-streaming-json"
  );
}

/** Drop any `[mcp_servers.<name>]` table (and its sub-tables) from a TOML document. Pure. */
export function stripTomlMcpServer(doc: string, name: string): string {
  const out: string[] = [];
  let skipping = false;
  const own = new RegExp(
    `^\\s*\\[\\s*mcp_servers\\.(?:"${name}"|${name})(?:\\.[^\\]]+)?\\s*\\]\\s*$`,
  );
  for (const line of doc.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) skipping = own.test(line);
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

/** Grok Build `[mcp_servers.<name>]` table for the InfiniBot stdio entry. Pure. */
export function grokMcpTable(name: string, entry: StdioEntry): string {
  const env = Object.entries(entry.env)
    .map(([k, v]) => `${JSON.stringify(k)} = ${JSON.stringify(v)}`)
    .join(", ");
  return [
    `[mcp_servers.${name}]`,
    `command = ${JSON.stringify(entry.command)}`,
    `args = [${entry.args.map((a) => JSON.stringify(a)).join(", ")}]`,
    ...(env ? [`env = { ${env} }`] : []),
    // Grok's 60 s default would cut off ask_user / request_secret / approvals.
    `tool_timeout_sec = ${USER_INPUT_TOOL_TIMEOUT_SEC}`,
  ].join("\n");
}

/**
 * Per-run GROK_HOME: every entry of the user's real grok home is linked in
 * (auth, sessions — so --resume still works —, plugins, logs), except
 * config.toml, which is a private copy with the InfiniBot server added.
 */
async function prepareGrokHome(name: string, entry: StdioEntry, userHome: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "infinibot-grok-home-"));
  let names: string[] = [];
  try {
    names = await fs.readdir(userHome);
  } catch {
    names = [];
  }
  for (const n of names) {
    if (n === "config.toml") continue;
    await fs.symlink(path.join(userHome, n), path.join(dir, n)).catch(() => {});
  }
  const base = await fs.readFile(path.join(userHome, "config.toml"), "utf8").catch(() => "");
  const doc = `${stripTomlMcpServer(base, name).trimEnd()}\n\n${grokMcpTable(name, entry)}\n`;
  await fs.writeFile(path.join(dir, "config.toml"), doc.trimStart(), { mode: 0o600 });
  // A token refresh / re-login during the turn may rewrite auth.json by
  // atomic rename, which replaces the link with a real file in the per-run
  // home. Copy such files back (atomically, 0600) before removing the dir,
  // or the rotated refresh token is lost and grok asks to log in again.
  const persistBack = new Set([...names, "auth.json"]);
  persistBack.delete("config.toml");
  // rm never follows the links, so the user's real files are untouched.
  const cleanup = async () => {
    for (const n of persistBack) {
      const st = await fs.lstat(path.join(dir, n)).catch(() => null);
      if (!st?.isFile()) continue;
      const dest = path.join(userHome, n);
      const tmp = `${dest}.infinibot-${process.pid}-${Date.now()}`;
      try {
        await fs.mkdir(userHome, { recursive: true, mode: 0o700 });
        await fs.copyFile(path.join(dir, n), tmp);
        await fs.chmod(tmp, 0o600);
        await fs.rename(tmp, dest);
      } catch {
        await fs.rm(tmp, { force: true }).catch(() => {});
      }
    }
    await fs.rm(dir, { recursive: true, force: true });
  };
  return { dir, cleanup };
}

export function buildInfinibotStdioEntry(
  cfg: InfinibotConfig | undefined,
  sessionKey: string | undefined,
): StdioEntry {
  // Config first, then the env token the gateway itself accepts (a Cloud
  // member Machine has only the env one).
  const { token, password } = resolveSelfGatewayCredentials(cfg);
  const entry = buildInfinibotEntry({
    gatewayUrl: `ws://127.0.0.1:${resolveGatewayPort(cfg)}`,
    gatewayToken: token,
    gatewayPassword: password,
    defaultSessionKey: sessionKey,
  }) as { command: string; args: string[]; env: Record<string, string> };
  return { command: entry.command, args: entry.args, env: entry.env };
}

/** TOML basic string. */
function toml(value: string): string {
  return JSON.stringify(value);
}

export async function prepareCliMcp(params: {
  dialect: CliStreamDialect;
  cfg: InfinibotConfig | undefined;
  sessionKey: string | undefined;
  /** claude only: extra tool names pre-approved next to mcp__infinibot (read-only built-ins). */
  extraAllowedTools?: string[];
  /** The MCP entry to hand over (default: this install's, for `sessionKey`). */
  entry?: StdioEntry;
  /**
   * claude / gemini: write the config file here and keep it, instead of a temp
   * dir removed after the turn. For entries that carry no credential.
   */
  configDir?: string;
  /** claude: use only InfiniBot's MCP server, pre-approved (default). False = add it to the user's own. */
  strict?: boolean;
  /** Test seam: the user's grok home (default $GROK_HOME or ~/.grok). */
  grokHome?: string;
}): Promise<CliMcpInjection | null> {
  if (!cliSupportsMcpTools(params.dialect)) return null;
  const entry = params.entry ?? buildInfinibotStdioEntry(params.cfg, params.sessionKey);
  const name = INFINIBOT_MCP_ENTRY_KEY;

  if (params.dialect === "grok-streaming-json") {
    const userHome = params.grokHome ?? process.env.GROK_HOME ?? path.join(os.homedir(), ".grok");
    const { dir, cleanup } = await prepareGrokHome(name, entry, userHome);
    return {
      // Headless `grok -p` has nobody to approve an MCP call: without this every
      // InfiniBot tool call came back "User cancelled the execution" and the
      // turn ended (stop_reason cancelled), so the chat brain could only list
      // files. Server-scoped rules (`MCPTool(infinibot__*)`, or a [permission]
      // config rule) don't match Grok Build 1.0.70's first, unqualified
      // use_tool attempt, which then cancels the whole turn, so approve MCP
      // tools as a class. The Claude / Cursor MCP imports are off for the turn
      // (like claude's --strict-mcp-config), so that is InfiniBot's server
      // plus only what the user put in ~/.grok themselves.
      args: ["--allow", "MCPTool"],
      env: { GROK_HOME: dir, GROK_CLAUDE_MCPS_ENABLED: "false", GROK_CURSOR_MCPS_ENABLED: "false" },
      cleanup,
    };
  }

  if (params.dialect === "codex-jsonl") {
    const envToml = `{${Object.entries(entry.env)
      .map(([k, v]) => `${k}=${toml(v)}`)
      .join(",")}}`;
    return {
      args: [
        "-c",
        `mcp_servers.${name}.command=${toml(entry.command)}`,
        "-c",
        `mcp_servers.${name}.args=[${entry.args.map(toml).join(",")}]`,
        "-c",
        `mcp_servers.${name}.env=${envToml}`,
        "-c",
        `mcp_servers.${name}.enabled=true`,
        // `codex exec` runs with approval policy "never", which otherwise
        // fails every MCP call ("requires approval"). The gateway still
        // applies its own tool policy and approvals to each call.
        "-c",
        `mcp_servers.${name}.default_tools_approval_mode="approve"`,
        // ask_user / request_secret block while the person answers the chat
        // modal (≤300 s); codex's 60 s default would cut them off.
        "-c",
        `mcp_servers.${name}.tool_timeout_sec=${USER_INPUT_TOOL_TIMEOUT_SEC}`,
      ],
      env: {},
      cleanup: async () => {},
    };
  }

  if (params.dialect === "opencode-json") {
    return {
      args: [],
      env: {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          mcp: {
            [name]: {
              type: "local",
              command: [entry.command, ...entry.args],
              environment: entry.env,
              enabled: true,
            },
          },
        }),
      },
      cleanup: async () => {},
    };
  }

  // Claude + Gemini read a JSON file. It holds the gateway credential, so it
  // lives in a private temp dir and is removed after the turn.
  const { configDir } = params;
  if (configDir) await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  const dir = configDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), "infinibot-cli-mcp-")));
  const file = path.join(
    dir,
    params.dialect === "gemini-stream-json" ? "settings.json" : "mcp.json",
  );
  const cleanup = async () => {
    if (!configDir) await fs.rm(dir, { recursive: true, force: true });
  };
  if (params.dialect === "gemini-stream-json") {
    await fs.writeFile(
      file,
      JSON.stringify({
        mcpServers: {
          [name]: { ...entry, trust: true, timeout: USER_INPUT_TOOL_TIMEOUT_SEC * 1000 },
        },
      }),
      { mode: 0o600 },
    );
    return { args: [], env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: file }, cleanup };
  }
  await fs.writeFile(
    file,
    JSON.stringify({ mcpServers: { [name]: { type: "stdio", ...entry } } }),
    { mode: 0o600 },
  );
  return {
    args: [
      "--mcp-config",
      file,
      ...(params.strict === false
        ? []
        : [
            "--strict-mcp-config",
            "--allowedTools",
            `mcp__${name}`,
            ...(params.extraAllowedTools ?? []),
          ]),
    ],
    // Claude Code's per-call MCP timeout (ms); an operator's own value wins.
    env: {
      ...(process.env.MCP_TOOL_TIMEOUT
        ? {}
        : { MCP_TOOL_TIMEOUT: String(USER_INPUT_TOOL_TIMEOUT_SEC * 1000) }),
      // With --mcp-config, `claude -p` holds the first reply until EVERY server
      // is up or has failed: one broken server of the user's own cost 30 s per
      // message. After this long it starts anyway; late servers still join.
      ...(params.strict === false && !process.env.CLAUDE_CODE_MCP_STARTUP_WAIT_MS
        ? { CLAUDE_CODE_MCP_STARTUP_WAIT_MS: String(CLAUDE_MCP_STARTUP_WAIT_MS) }
        : {}),
    },
    cleanup,
  };
}
