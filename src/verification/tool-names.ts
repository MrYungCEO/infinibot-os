/**
 * Tools every agent gets for verified completion (no heavy imports here —
 * policy + roster modules read this list).
 */
export const VERIFIED_COMPLETION_TOOLS = [
  "subagents_wait",
  "subagents_events",
  "visual_verify",
] as const;

/**
 * Operator-approval tools (request_approval / wait_approval) — every agent may
 * ask for the operator's OK before risky actions, so they're unioned into
 * allow lists the same way as the verified-completion tools.
 */
/**
 * Agent → user input tools (ask_user / request_secret / wait_user_input,
 * src/agents/tools/user-input-tools.ts). Every agent may ask the person for a
 * choice or a missing key, so they ride along with the approval tools.
 */
export const USER_INPUT_TOOLS = ["ask_user", "request_secret", "wait_user_input"] as const;

/**
 * Schedules in chat (src/agents/tools/schedule-chat-tools.ts): every agent may
 * show a schedule card or propose a schedule for the person to confirm.
 */
export const SCHEDULE_CHAT_TOOLS = [
  "schedule_show",
  "schedule_propose",
  "wait_schedule_proposal",
] as const;

/**
 * Setup offers in chat (src/agents/tools/setup-offer-tools.ts): every agent —
 * any brain — may suggest and offer a connection / plugin / skill / browser /
 * sign-in card for the person to complete with one click.
 */
export const SETUP_OFFER_TOOLS = [
  "suggest_setup",
  "offer_setup",
  "browser_connect",
  "wait_setup_offer",
] as const;

export const APPROVAL_TOOLS = [
  "request_approval",
  "wait_approval",
  ...USER_INPUT_TOOLS,
  ...SCHEDULE_CHAT_TOOLS,
  ...SETUP_OFFER_TOOLS,
] as const;

/**
 * Guided walkthroughs (src/guides/tools.ts): every agent can walk the user
 * through a setup visibly in their own UI, so these ride along with the
 * approval tools in every allow list (read-only + UI-only; no secrets).
 */
export const GUIDE_TOOLS = [
  "guide_list",
  "guide_start",
  "guide_advance",
  "guide_status",
  "ui_locate",
  // AI-first registry reads (src/ui-actions): open / find / read a place.
  "ui_navigate",
  "ui_find",
  "ui_state",
] as const;

/**
 * AI-first action runner: same RPC / tool the UI button uses, same approval
 * gates. Granted with group:ui and the owner profile; seeded into agents that
 * already control the UI (ui_control), not into read-only allowlists.
 */
export const UI_ACTION_TOOLS = ["ui_do"] as const;

/**
 * In-flight messaging for coder sub-agents: the orchestrator's
 * `subagent_message` and the child's `subagent_inbox`. Seeded into every
 * allow-listed agent (like VERIFIED_COMPLETION_TOOLS) and always allowed for
 * sub-agent sessions, so a coder child can always drain its operator inbox.
 */
export const INFLIGHT_MESSAGING_TOOLS = ["subagent_message", "subagent_inbox"] as const;

/**
 * Local auto-OCR context (`file_context`: search uploaded files by content,
 * read their extracted text, ask the local vision model about an image).
 * Read-only and lane-bound, so every allow-listed agent gets it.
 */
export const FILE_CONTEXT_TOOLS = ["file_context", "video_analysis"] as const;
