/**
 * `commands.list` — read-only list of the chat slash commands this gateway
 * understands, for the composer command menu (ui/src/ui/command-modal). The
 * source of truth is the auto-reply command registry (+ the project/session
 * text commands handled in commands-projects.ts), so the UI never hardcodes
 * a list that drifts from what actually runs.
 */
import { listChatCommandsForConfig } from "../../auto-reply/commands-registry.js";
import { PROJECT_TEXT_COMMANDS } from "../../auto-reply/reply/commands-projects.js";
import { loadConfig } from "../../config/config.js";
import type { GatewayRequestHandlers } from "./types.js";

export interface ListedCommand {
  name: string;
  description: string;
  category: string;
  acceptsArgs: boolean;
  aliases: string[];
}

export function listComposerCommands(cfg = loadConfig()): ListedCommand[] {
  const out: ListedCommand[] = [];
  const seen = new Set<string>();
  for (const c of listChatCommandsForConfig(cfg)) {
    // Text surfaces only: native-only (channel dock) commands can't be typed.
    if (c.scope === "native") continue;
    const name = (c.textAliases[0] ?? `/${c.key}`).trim();
    if (!name.startsWith("/") || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      description: c.description,
      category: c.category ?? "other",
      acceptsArgs: Boolean(c.acceptsArgs || c.args?.length),
      aliases: c.textAliases.slice(1),
    });
  }
  for (const c of PROJECT_TEXT_COMMANDS) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    out.push({
      name: c.name,
      description: c.description,
      category: "project",
      acceptsArgs: Boolean(c.acceptsArgs),
      aliases: [],
    });
  }
  return out;
}

export const commandsHandlers: GatewayRequestHandlers = {
  "commands.list": ({ respond }) => {
    try {
      respond(true, { commands: listComposerCommands() });
    } catch (err) {
      respond(false, undefined, {
        code: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
};
