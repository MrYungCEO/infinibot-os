/**
 * Last line of defence before an error reaches a chat client: provider
 * payloads (JSON blobs, "429 …" lines) become beginner-friendly text. The raw
 * error is logged here and never sent.
 */

import {
  friendlyErrorLine,
  humanizeProviderError,
  looksLikeRawProviderError,
} from "../agents/provider-error-messages.js";
import {
  isCompactionFailureError,
  isContextOverflowError,
} from "../agents/pi-embedded-helpers/error-classify.js";
import { createSubsystemLogger } from "../logging/subsystem.js";

const log = createSubsystemLogger("gateway/chat-errors");

export type ChatErrorDetail = { errorCode?: string; errorHint?: string };

/** Humanize a chat `state:"error"` message unless it's already user-facing. */
export function humanizeChatError(
  errorMessage: string | undefined,
  detail?: ChatErrorDetail,
): { errorMessage?: string; errorHint?: string } {
  if (!errorMessage || detail?.errorHint || !looksLikeRawProviderError(errorMessage)) {
    return { errorMessage, errorHint: detail?.errorHint };
  }
  log.warn(`provider error surfaced to chat: ${errorMessage.slice(0, 2000)}`);
  const h = humanizeProviderError(errorMessage);
  return { errorMessage: h.message, errorHint: h.resolution };
}

/**
 * chat.history: assistant turns that died on a provider error carry the raw
 * payload in `errorMessage`. Replace it with the friendly line (flagged
 * `errorFriendly` so the UI doesn't re-process it).
 */
export function humanizeHistoryErrors(messages: unknown[]): unknown[] {
  let changed = false;
  const out = messages.map((m) => {
    if (!m || typeof m !== "object") return m;
    const rec = m as Record<string, unknown>;
    if (rec.role !== "assistant" || typeof rec.errorMessage !== "string" || rec.errorFriendly) {
      return m;
    }
    const raw = rec.errorMessage.trim();
    if (!raw) return m;
    changed = true;
    return {
      ...rec,
      errorMessage: friendlyErrorLine(raw, {
        provider: typeof rec.provider === "string" ? rec.provider : undefined,
        model: typeof rec.model === "string" ? rec.model : undefined,
      }),
      errorFriendly: true,
    };
  });
  return changed ? out : messages;
}

function isOverflowErrorTurn(rec: Record<string, unknown>): boolean {
  if (rec.role !== "assistant" || rec.stopReason !== "error") return false;
  const raw = typeof rec.errorMessage === "string" ? rec.errorMessage : "";
  if (!raw.trim() || isCompactionFailureError(raw)) return false;
  // Raw provider text, plus the friendly line provider-error-messages writes.
  return (
    isContextOverflowError(raw) || /conversation is too long|too long for this model/i.test(raw)
  );
}

function hasAssistantContent(rec: Record<string, unknown>): boolean {
  if (rec.role !== "assistant" || rec.stopReason === "error") return false;
  const content = rec.content;
  if (typeof content === "string") return content.trim().length > 0;
  return Array.isArray(content) && content.length > 0;
}

function userText(rec: Record<string, unknown>): string {
  const content = rec.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => {
      const part = p as { type?: unknown; text?: unknown } | null;
      return part && part.type === "text" && typeof part.text === "string" ? part.text : "";
    })
    .join("\n")
    .trim();
}

/**
 * chat.history: drop context-overflow error turns that a compact-and-retry
 * already answered. The failed attempt stays in the transcript, so without
 * this the chat shows "This conversation is too long…" right above the real
 * reply. Two retry shapes:
 *   - pi's own retry continues the turn: user → error → reply.
 *   - the runner's retry re-sends the prompt: user → error → user (same
 *     text) → reply; the first user copy is dropped with the error.
 * An overflow error nothing answered (the retry failed too) stays.
 * Run it after any byte cap: pagination cursors count the stored messages.
 */
export function dropSupersededOverflowErrors(messages: unknown[]): unknown[] {
  const drop = new Set<number>();
  let answeredLater = false;
  // Walking backward: the answered user turn just passed, and an unanswered
  // overflow error before it that may be the first try of the same prompt.
  let nextUser: { text: string; answered: boolean } | null = null;
  let retryCandidate: number | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || typeof m !== "object") continue;
    const rec = m as Record<string, unknown>;
    if (rec.role === "user") {
      const text = userText(rec);
      if (retryCandidate !== null && nextUser?.answered && text && text === nextUser.text) {
        drop.add(retryCandidate);
        drop.add(i);
      }
      retryCandidate = null;
      nextUser = { text, answered: answeredLater };
      answeredLater = false;
      continue;
    }
    if (isOverflowErrorTurn(rec)) {
      if (answeredLater) drop.add(i);
      else retryCandidate = i;
      continue;
    }
    if (hasAssistantContent(rec)) {
      answeredLater = true;
      retryCandidate = null;
    }
  }
  return drop.size ? messages.filter((_, i) => !drop.has(i)) : messages;
}
