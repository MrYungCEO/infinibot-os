/**
 * Pure state for <chat-call-blob>: should THIS chat show the live-call blob,
 * and which VoiceBlob state does one frame of room levels map to.
 */

import { isSecureSessionKey } from "../secure-mode/session-key";
import { chatCallButtonState, type CallBinding } from "../views/voice-robovoice/call-target.js";
import type { BlobDrive } from "../views/voice-robovoice/live-state.js";

/** Lane energy (0..1) under this counts as silence. */
export const CHAT_BLOB_SILENCE = 0.08;

/** Show the blob only for a live call bound to this chat (never in a secure session). */
export function chatBlobVisible(sessionKey: string, call: CallBinding | null): boolean {
  if (!sessionKey || isSecureSessionKey(sessionKey)) return false;
  return chatCallButtonState(sessionKey, call) === "this-call";
}

/**
 * idle — no call; listening — the user's lane dominates; speaking — the
 * agent's lane dominates; processing — the call is up but both are silent.
 */
export function chatBlobPhase(inCall: boolean, d: Pick<BlobDrive, "user" | "agent">): "idle" | "listening" | "speaking" | "processing" {
  if (!inCall) return "idle";
  const user = d.user ?? 0;
  const agent = d.agent ?? 0;
  if (Math.max(user, agent) < CHAT_BLOB_SILENCE) return "processing";
  return agent >= user ? "speaking" : "listening";
}
