/**
 * Session panel ledger — chat cards produced by tools that a CLI brain
 * (Claude Code / Grok / Codex …) called over the InfiniBot MCP server.
 *
 * Native turns keep tool results in the transcript, so `chat.history` already
 * carries their `chatPanel` refs. CLI turns persist only the reply text (the
 * CLI keeps its own session), so a plugin card (content-studio.research,
 * flypic.generation, …) vanished after the turn. `agent.tools.invoke`
 * (source "mcp") records the ref here, and `chat.history` returns the
 * session's refs as a separate `panels` field (never mixed into `messages`, so
 * history indexes and the model context are untouched); chat surfaces merge
 * them by timestamp (mergeHistoryPanels in src/shared/chat-panels).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import type { ChatPanelRef } from "../shared/chat-panels/panel-ref.js";

export type LedgerPanel = { ts: number; tool: string; ref: ChatPanelRef };

const MAX_LINES = 200;

function ledgerFile(sessionKey: string, stateDir = resolveStateDir()): string {
  const h = crypto.createHash("sha256").update(sessionKey).digest("hex").slice(0, 24);
  return path.join(stateDir, "chat-panels", "sessions", `${h}.jsonl`);
}

export function recordSessionPanel(
  sessionKey: string,
  entry: LedgerPanel,
  stateDir?: string,
): void {
  if (!sessionKey) return;
  const file = ledgerFile(sessionKey, stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ ...entry, sessionKey })}\n`);
  // Keep the ledger bounded (rewrite only when it has grown well past the cap).
  try {
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (lines.length > MAX_LINES * 1.5)
      fs.writeFileSync(file, `${lines.slice(-MAX_LINES).join("\n")}\n`);
  } catch {
    /* best effort */
  }
}

export function listSessionPanels(
  sessionKey: string,
  opts: { sinceTs?: number; limit?: number; stateDir?: string } = {},
): LedgerPanel[] {
  if (!sessionKey) return [];
  let raw = "";
  try {
    raw = fs.readFileSync(ledgerFile(sessionKey, opts.stateDir), "utf8");
  } catch {
    return [];
  }
  const out: LedgerPanel[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as LedgerPanel & { sessionKey?: string };
      if (e.sessionKey !== sessionKey || typeof e.ts !== "number" || !e.ref || e.ref.v !== 1)
        continue;
      if (opts.sinceTs !== undefined && e.ts < opts.sinceTs) continue;
      out.push({ ts: e.ts, tool: e.tool, ref: e.ref });
    } catch {
      /* skip torn line */
    }
  }
  return out.slice(-(opts.limit ?? 50));
}
