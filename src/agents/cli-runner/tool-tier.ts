/**
 * Built-in tools for subscription CLI brains on chat turns (claude-cli, …).
 *
 * The same CLI on the /terminals page can read the repo, search and use the
 * web. Chat turns ran it with every built-in tool switched off (`--tools ""`)
 * and told the model "You have no other tools", so it answered from memory
 * instead of looking — visibly worse than the same model in a terminal.
 *
 * Chat turns now get the CLI's READ-ONLY built-ins (read, search, web),
 * pre-approved so a headless turn never stalls on a permission prompt.
 * Nothing here enables writes, shell commands or permission bypass: edits and
 * commands still go through InfiniBot's own tools (gateway policy + approvals)
 * or a coder spawn. Operators who set their own backend `args` keep them.
 */

import type { CliBackendConfig } from "../../config/types.js";
import { SETUP_ASSISTANT_SHORT } from "../../setup-offers/prompt.js";

/** Claude Code built-ins that never change files or run commands. */
export const CLAUDE_READONLY_TOOLS = ["Read", "Grep", "Glob", "WebSearch", "WebFetch"];

/**
 * Grok Build built-ins for chat turns (`--tools` allowlist): read-only file /
 * web tools plus search_tool + use_tool, the only way Grok reaches MCP tools.
 * Without the list Grok also had its shell / edit / write tools; headless
 * `grok -p` cancels those (nobody to approve) and a cancelled call ends the
 * whole turn with no answer. image_gen / image_edit are kept: without them
 * the Grok brain had no way to make the pictures its plan includes.
 */
export const GROK_READONLY_TOOLS = [
  "read_file",
  "list_dir",
  "grep",
  "web_search",
  "web_fetch",
  "search_tool",
  "use_tool",
  // Grok's own image tools (SuperGrok plan, no API key): they only write the
  // picture into Grok's session folder; InfiniBot attaches it to the reply.
  "image_gen",
  "image_edit",
];

function setToolsValue(args: string[] | undefined, value: string): string[] | undefined {
  if (!args) return args;
  const out = [...args];
  const i = out.indexOf("--tools");
  if (i >= 0 && i + 1 < out.length) out[i + 1] = value;
  return out;
}

/**
 * Headless `grok -p` has nobody to approve a tool that isn't read-only, so it
 * cancels it ("User cancelled the execution for tool `image_gen`") and ends
 * the turn. Grok 1.0.70's permission rules only name Bash / Read / Edit /
 * Write / Grep / Glob / MCPTool / WebFetch / WebSearch (no image rule), so the
 * built-ins are pre-approved with a bare `*` rule. Safe because `--tools`
 * above is the whole set Grok has this turn: read-only tools + its image
 * tools + the MCP bridge (shell / edit / write stay off).
 */
export const GROK_ALLOW_LISTED_TOOLS = ["--allow", "*"];

function withGrokTools(args: string[] | undefined): string[] | undefined {
  if (!args || args.includes("--tools")) return args;
  return [...args, "--tools", GROK_READONLY_TOOLS.join(","), ...GROK_ALLOW_LISTED_TOOLS];
}

/** Give a built-in claude-cli / grok-cli backend its read-only tools (no-op for others / custom args). */
export function withReadonlyBuiltinTools(
  id: string,
  config: CliBackendConfig,
  opts: { customArgs: boolean },
): CliBackendConfig {
  if (opts.customArgs) return config;
  if (id === "grok-cli") {
    return {
      ...config,
      args: withGrokTools(config.args),
      resumeArgs: withGrokTools(config.resumeArgs),
    };
  }
  if (id !== "claude-cli") return config;
  const value = CLAUDE_READONLY_TOOLS.join(",");
  return {
    ...config,
    args: setToolsValue(config.args, value),
    resumeArgs: setToolsValue(config.resumeArgs, value),
  };
}

/** `--allowedTools` entries that pre-approve the read-only built-ins. */
export function readonlyAllowedTools(id: string, customArgs: boolean): string[] {
  return !customArgs && id === "claude-cli" ? [...CLAUDE_READONLY_TOOLS] : [];
}

/** System-prompt line describing the tools the CLI really has this turn. */
export function cliToolsPrompt(params: {
  label: string;
  toolsOn: boolean;
  readonlyBuiltins: boolean;
  cwd?: string;
  /** Grok Build: MCP tools are deferred behind search_tool / use_tool. */
  deferredMcp?: boolean;
}): string {
  if (!params.toolsOn) return "Tools are disabled in this session. Do not call tools.";
  const parts = [
    `You are running inside InfiniBot through ${params.label}.`,
    `InfiniBot's tools (memory, kanban, notes, workflows, messaging, files, exec, …) are available as the "infinibot" MCP server; use them when the user asks for something they cover.`,
  ];
  if (params.readonlyBuiltins) {
    parts.push(
      `You also have ${params.label}'s read-only built-in tools (read files, search code, web search/fetch). Use them to check facts — read the actual file, look it up — instead of guessing.`,
    );
  }
  if (params.deferredMcp) {
    parts.push(
      `InfiniBot's tools are named infinibot__<tool> (e.g. infinibot__memory_search, infinibot__kanban, infinibot__ui_control): find them with search_tool and call them with use_tool using that full name.`,
      `The InfiniBot server can take several seconds to connect at the start of a turn. If search_tool doesn't list infinibot__ tools yet, or use_tool says the tool isn't found, call search_tool again; never tell the user InfiniBot is unavailable after one try.`,
      `To change files, run commands or save notes, use InfiniBot's tools; your own shell and edit tools are off in this chat.`,
    );
  }
  // Same setup-card guidance native agents get (offer_setup / browser_connect over MCP).
  parts.push(SETUP_ASSISTANT_SHORT);
  if (params.cwd) parts.push(`Working directory for this chat: ${params.cwd}.`);
  return parts.join(" ");
}
