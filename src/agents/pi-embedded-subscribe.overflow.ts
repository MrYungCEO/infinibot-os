import { isContextOverflow, type AssistantMessage } from "@mariozechner/pi-ai";

import {
  isCompactionFailureError,
  isContextOverflowError,
} from "./pi-embedded-helpers/error-classify.js";

/**
 * True when an assistant message is a context-overflow error that a
 * compact-and-retry can recover from: pi's own overflow check (which drives
 * its auto-compaction retry) or ours (which drives the runner's retry,
 * including Ollama's "no user query found" disguise). A compaction failure is
 * terminal and does not count.
 */
export function isRetryableOverflowAssistant(message: AssistantMessage | undefined): boolean {
  if (!message || message.stopReason !== "error") return false;
  const text = message.errorMessage ?? "";
  if (!text.trim()) return false;
  if (isCompactionFailureError(text)) return false;
  return isContextOverflowError(text) || isContextOverflow(message, 0);
}
