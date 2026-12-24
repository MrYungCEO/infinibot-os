/**
 * Core chat channel ids in display order.
 *
 * A leaf module on purpose (no imports): logging/subsystem.ts reads this list
 * while modules are still loading. When it lived in registry.ts, the chain
 * registry → plugins/runtime → media-generation → gpu-broker →
 * logging/subsystem → registry was a cycle, and any process that entered it
 * through registry.ts first (the stdio MCP bridge did) died on start with
 * "Cannot access 'CHAT_CHANNEL_ORDER' before initialization".
 */
export const CHAT_CHANNEL_ORDER = [
  "telegram",
  "whatsapp",
  "discord",
  "googlechat",
  "slack",
  "signal",
  "imessage",
] as const;
