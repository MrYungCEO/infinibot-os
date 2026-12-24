/**
 * chat.history message helpers shared by the Chat page (views/webchat.ts) and
 * the other surfaces that draw its turns (chat/chat-thread.ts — the project /
 * workspace agent chat). Moved verbatim out of views/webchat.ts.
 */
import { extractText } from "./message-extract";

export function contentArray(msg: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(msg.content) ? (msg.content as Record<string, unknown>[]) : [];
}

export function toolResultText(msg: Record<string, unknown>): string {
  const t = extractText(msg);
  if (t) return t;
  const parts = contentArray(msg)
    .map((c) => (typeof c.text === "string" ? c.text : null))
    .filter(Boolean);
  return parts.join("\n");
}

export function isToolCallItem(item: Record<string, unknown>): boolean {
  const kind = String(item.type ?? "").toLowerCase();
  return ["toolcall", "tool_call", "tooluse", "tool_use"].includes(kind);
}

export function isToolResultMsg(m: Record<string, unknown>): boolean {
  const role = String(m.role ?? "").toLowerCase();
  if (role === "toolresult" || role === "tool_result" || role === "tool") return true;
  return typeof m.toolCallId === "string" && role !== "assistant" && role !== "user";
}

export function formatArgs(args: unknown): string {
  if (args == null) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}
