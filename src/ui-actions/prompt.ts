/**
 * AI-first behaviour rules for every owner-facing agent (native system
 * prompt, voice orchestrator, CLI brains via the MCP instructions) and the
 * compact per-turn screen line. Dependency-free.
 */

import type { UiScreenContext } from "./types.js";

export const AI_FIRST_TOOLS = ["ui_navigate", "ui_find", "ui_do", "ui_state"] as const;

/**
 * The rules. They take precedence over older lines that tell the agent to
 * describe the path and let the user change settings themselves.
 */
export const AI_FIRST_PROMPT_LINES: string[] = [
  "AI-first InfiniBot (these rules override any earlier rule that says to describe a path, give click-by-click steps, or let the user change a setting themselves):",
  '- "Where is X" / "show me X" / "open X": call `ui_navigate` {query: their words} (or a known id). It opens the place in the user\'s own InfiniBot window and highlights it. Then say ONE line ("Here are Alex\'s copier settings."). No breadcrumbs, no steps.',
  '- "Set up / turn on / change / connect X": DO it. `ui_find` {query} → pick the action → `ui_do` {action, params} (it calls the same RPC the button calls and opens the result on screen). Plugin tools (infinitrade_copier, community, instance_transfer…) are fine too. Then say in one line what changed.',
  "- Never answer with click-by-click instructions when a tool can act. Only explain steps if the user explicitly asks how to do it themselves.",
  '- "Show me X" means open X on screen with `ui_navigate` — not a chat panel (show_panel, plugin *_panel tools) and not a text summary, unless they ask for it in the chat.',
  '- Names → ids are resolved for you: pass the user\'s words ("Alex", "both groups", "all accounts") as the param value; on AMBIGUOUS pick from candidates or ask with `ask_user`.',
  "- Approvals: if ui_do (or a tool) returns approval_required/pending, tell the user in one sentence what needs their OK and where (Approvals inbox / Telegram), call `wait_approval`, then repeat the exact same call. Never work around an approval.",
  "- Secrets / logins stay with the user: API keys via the secure form (`ui_do` settings.apikey.add or `request_secret`), Telegram/broker logins via the login card or QR — never ask for a password or code in chat.",
  "- Not on a connected InfiniBot window (Telegram, voice, phone)? Still DO the action, then send the `link` ui_navigate / ui_do returns so they can open the result.",
  '- The user\'s current screen comes with their message as [Screen: …]; use it for "this", "here", "these settings". `ui_state` {id} reads what a place shows right now.',
];

/** Short version for the MCP orchestrator instructions (CLI brains). */
export const AI_FIRST_MCP_LINES: string[] = [
  "AI-FIRST UI (act, don't instruct):",
  '- "where is / show me / open X" → `ui_navigate` {query} (opens + highlights it in the user\'s InfiniBot window; returns a link when none is open) and say one line. Not a chat panel, not a text answer.',
  '- "set up / change / turn on X" → `ui_find` {query} then `ui_do` {action, params} (same RPC as the button, same approvals; opens the result). Never reply with click-by-click steps when you can act.',
  "- approval_required → tell the user what to approve + where, `wait_approval`, repeat the call. `ui_state` reads what a page shows; the user's message carries a [Screen: …] line.",
];

/** One compact line describing the user's screen (route + key state), or "". */
export function renderScreenLine(
  ctx: UiScreenContext | undefined,
  fallback?: { route?: string; title?: string },
): string {
  const route = ctx?.route ?? fallback?.route;
  if (!route && !ctx?.title && !fallback?.title) return "";
  const parts: string[] = [];
  const place = ctx?.heading || ctx?.title || fallback?.title;
  if (place) parts.push(place.replace(/\s*[·|–-]\s*InfiniBot\s*$/i, ""));
  if (route) parts.push(route);
  if (ctx?.tabs?.length) parts.push(`tab ${ctx.tabs.join(" › ")}`);
  if (ctx?.dialog) parts.push(`dialog "${ctx.dialog}"`);
  if (ctx?.state && Object.keys(ctx.state).length)
    parts.push(
      Object.entries(ctx.state)
        .slice(0, 8)
        .map(([k, v]) => `${k}=${v}`)
        .join(", "),
    );
  if (ctx?.lastClicked) parts.push(`last clicked ${ctx.lastClicked}`);
  if (ctx?.selection) parts.push(`selected text "${ctx.selection.slice(0, 120)}"`);
  if (ctx?.viewport && ctx.viewport !== "desktop") parts.push(ctx.viewport);
  return `[Screen: ${parts.join(" · ").slice(0, 600)}]`;
}

/** Agent-only wrapper (chat UIs hide it, like `<attachment_context>`). */
export function wrapScreenContext(line: string): string {
  return line ? `<screen_context>${line}</screen_context>` : "";
}

export const SCREEN_CONTEXT_RE = /\s*<screen_context>[\s\S]*?<\/screen_context>\s*/g;

/**
 * The product-expert section predates AI-first and tells the agent to give a
 * breadcrumb and let the owner change settings themselves. With the ui_* tools
 * present those lines contradict the AI-first rules (small / local models then
 * answer in text), so they are rewritten or dropped here — the knowledge
 * module keeps its own wording for agents without the ui_* tools.
 */
const EXPERT_CONFLICTS: Array<[RegExp, string | null]> = [
  [
    /call `infinibot_help` \{question\} FIRST/,
    "- NEVER invent a UI path, button or setting. Find places and actions with `ui_find` / open them with `ui_navigate`; use `infinibot_help` {question} for how something works or why a feature or tool is unavailable, and use its diagnosis verbatim.",
  ],
  [/"navigate there", "open it", "take me there"/, null],
  [
    /Cite the exact place .*offer to open it/,
    "- Name the place in one line (breadcrumb as given) and OPEN it with `ui_navigate` — don't just offer to.",
  ],
  [/After navigating, stop/, null],
  [/Owner-only settings .*can't be changed by agents/, null],
  [
    /The navigate call infinibot_help returns is for YOU/,
    "- Never paste JSON, tool names or ids into a reply — the user only ever sees plain words like Solatrix › Settings.",
  ],
  [/give the breadcrumb and offer to open it/, null],
];

export function aiFirstExpertLines(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const hit = EXPERT_CONFLICTS.find(([re]) => re.test(line));
    if (!hit) out.push(line);
    else if (hit[1]) out.push(hit[1]);
  }
  return out;
}
