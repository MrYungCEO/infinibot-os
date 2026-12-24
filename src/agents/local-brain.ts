import type { StreamFn } from "@mariozechner/pi-agent-core";
import type { Context } from "@mariozechner/pi-ai";
import { validateToolArguments } from "@mariozechner/pi-ai";
import { Type } from "@sinclair/typebox";
import type { AnyAgentTool } from "./pi-tools.types.js";

/**
 * Slim prompt for local brains (Ollama / vLLM on this machine).
 *
 * The cloud prompt sends every tool schema (130+ tools, ~107k chars) and up to
 * 20k chars per bootstrap file. On a 64k local window that left no room for
 * the conversation, and the first message of a new chat could be refused.
 *
 * Local brains instead see:
 * - the core tools with full schemas;
 * - one `more_tools` tool listing every other tool by name and one line. It
 *   returns a tool's parameters on request (or runs it). Every tool stays
 *   registered, so after looking one up the model calls it directly, with
 *   the usual validation, approvals and UI cards;
 * - bootstrap files (MEMORY.md, TOOLS.md, ...) capped by window size. The
 *   cap marker tells the model to `read` the file for the full content.
 *
 * Cloud models are not touched. Set INFINIBOT_LOCAL_FULL_PROMPT=1 to send the
 * full prompt to local brains as well.
 */

export const MORE_TOOLS_NAME = "more_tools";

/** Full schemas for local brains: what a chat turn needs most often. */
export const LOCAL_CORE_TOOLS: ReadonlySet<string> = new Set([
  // files + shell
  "read",
  "write",
  "edit",
  "apply_patch",
  "exec",
  "process",
  // knowledge
  "web_search",
  "web_fetch",
  "memory_search",
  "memory_get",
  "notes",
  // agents + sessions
  "sessions_list",
  "sessions_send",
  "sessions_spawn",
  "local_delegate",
  "session_status",
  "subagents_list",
  "agents_list",
  "claude_coder",
  // talking to the owner
  "message",
  "show_panel",
  "ask_user",
  "request_secret",
  "infinibot_help",
  "infinibot_state",
  // AI-first UI: open / find / change / read any place (compact schemas)
  "ui_navigate",
  "ui_find",
  "ui_do",
  "ui_state",
  // Workspace agent: see + drive the live preview (only exist in workspace sessions)
  "preview_reload",
  "preview_navigate",
  "preview_highlight",
  "preview_click",
  "preview_type",
  "preview_scroll",
  "preview_screenshot",
  "preview_console",
  "preview_dom",
  // work tracking
  "kanban",
  "scheduled_task",
]);

export function localFullPromptForced(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes)$/i.test(env.INFINIBOT_LOCAL_FULL_PROMPT ?? "");
}

/** Per-file bootstrap cap for a local window; undefined = no extra cap. */
export function localBootstrapMaxChars(contextWindow: number | undefined): number | undefined {
  if (!contextWindow || contextWindow <= 0) return 6_000;
  if (contextWindow <= 65_536) return 6_000;
  if (contextWindow <= 131_072) return 10_000;
  return undefined;
}

/** First sentence of a description, at most `max` chars. */
export function oneLine(description: string | undefined, max = 90): string {
  const flat = (description ?? "").replace(/\s+/g, " ").trim();
  const sentence = flat.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

function textResult(text: string, details?: unknown) {
  return { content: [{ type: "text" as const, text }], details };
}

function createMoreToolsTool(deferred: AnyAgentTool[]): AnyAgentTool {
  const byName = new Map(deferred.map((t) => [t.name, t]));
  const list = deferred.map((t) => `- ${t.name}: ${oneLine(t.description)}`).join("\n");
  return {
    name: MORE_TOOLS_NAME,
    label: "More tools",
    description: [
      "Look up or run one of InfiniBot's extra tools (not listed above, to keep this local model's context small).",
      'Call {"name":"<tool>"} to get its parameters, then call that tool directly by name.',
      'Or run it in one step: {"name":"<tool>","args":{...}}.',
      "Extra tools:",
      list,
    ].join("\n"),
    parameters: Type.Object({
      name: Type.String({ description: "Tool name from the list." }),
      args: Type.Optional(
        Type.Record(Type.String(), Type.Unknown(), {
          description: "Arguments. Omit to get the tool's parameters first.",
        }),
      ),
    }),
    execute: async (toolCallId, params, signal, onUpdate) => {
      const p = (params ?? {}) as { name?: unknown; args?: unknown };
      const name = typeof p.name === "string" ? p.name.trim() : "";
      const tool = byName.get(name);
      if (!tool) {
        const close = deferred
          .map((t) => t.name)
          .filter((n) => name && (n.includes(name) || name.includes(n)))
          .slice(0, 8);
        return textResult(
          `No extra tool named "${name}".${close.length ? ` Did you mean: ${close.join(", ")}?` : ""} Pick a name from the more_tools list.`,
        );
      }
      if (p.args === undefined || p.args === null) {
        return textResult(
          JSON.stringify(
            {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
              next: `Call ${tool.name} directly with these parameters.`,
            },
            null,
            1,
          ),
        );
      }
      let args: unknown;
      try {
        args = validateToolArguments(tool, {
          type: "toolCall",
          id: toolCallId,
          name: tool.name,
          arguments: p.args as Record<string, unknown>,
        });
      } catch (err) {
        return textResult(
          `${err instanceof Error ? err.message : String(err)}\nParameters: ${JSON.stringify(tool.parameters)}`,
        );
      }
      return tool.execute(toolCallId, args, signal, onUpdate);
    },
  };
}

export type LocalToolView = {
  /** Registered with the agent: every tool + more_tools. */
  registered: AnyAgentTool[];
  /** Sent to the model (and listed in the system prompt). */
  visible: AnyAgentTool[];
  deferred: string[];
};

export function buildLocalToolView(tools: AnyAgentTool[]): LocalToolView {
  const visible: AnyAgentTool[] = [];
  const deferred: AnyAgentTool[] = [];
  for (const t of tools) (LOCAL_CORE_TOOLS.has(t.name) ? visible : deferred).push(t);
  if (deferred.length === 0) return { registered: tools, visible: tools, deferred: [] };
  const more = createMoreToolsTool(deferred);
  return {
    registered: [...tools, more],
    visible: [...visible, more],
    deferred: deferred.map((t) => t.name),
  };
}

/** Send only the visible tool schemas; the agent still runs any registered tool. */
export function wrapStreamFnVisibleTools(streamFn: StreamFn, visible: Set<string>): StreamFn {
  return (model, context, options) => {
    const ctx = context as Context;
    const tools = ctx.tools?.filter((t) => visible.has(t.name));
    return streamFn(model, { ...ctx, ...(tools ? { tools } : {}) } as typeof context, options);
  };
}
