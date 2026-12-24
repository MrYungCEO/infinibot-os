/**
 * Channel replies resolve pending `ask_user` questions.
 *
 * On Telegram / Discord / WhatsApp / … there is no modal: `ask_user` records a
 * pending question for the session and the agent asks it in its reply. The
 * user's next inbound message on that session is the answer — this resolves
 * the request (a number or a label picks the option) so the record, the UI
 * and any `wait_user_input` see it, and tags the message for the agent.
 *
 * Secrets are NEVER resolved here: `request_secret` only sends a link to the
 * control-UI modal, and a secret record is never answered from channel text.
 */

import { answerUserInputRequest, listUserInputRequests, type UserInputRecord } from "./registry.js";

function isUiChannel(channel: string | null | undefined): boolean {
  const c = (channel ?? "").trim().toLowerCase();
  return !c || c === "webchat" || c === "internal";
}

export type ChannelAnswerResult = { id: string; answer: string | string[] } | null;

/** Newest pending channel question for this session, if any. Pure over the registry. */
export function pendingChannelQuestion(sessionKey: string): UserInputRecord | null {
  const mine = listUserInputRequests({ status: "pending", sessionKey }).filter(
    (r) => r.kind === "question" && !isUiChannel(r.requester.channel),
  );
  return mine.length ? mine[mine.length - 1]! : null;
}

/**
 * Try to answer the session's pending channel question with `text`. Returns
 * the resolved id + normalised answer, or null (no question, empty text, or
 * text that doesn't fit — then the message just goes to the agent as usual).
 */
export function resolveChannelAnswer(params: {
  sessionKey: string | null | undefined;
  channel: string | null | undefined;
  text: string | null | undefined;
}): ChannelAnswerResult {
  const sessionKey = params.sessionKey?.trim();
  const text = params.text?.trim();
  if (!sessionKey || !text || isUiChannel(params.channel)) return null;
  // Slash commands are never answers.
  if (text.startsWith("/")) return null;
  const rec = pendingChannelQuestion(sessionKey);
  if (!rec) return null;
  const res = answerUserInputRequest(rec.id, text, "chat");
  if (!res.ok) return null;
  return { id: rec.id, answer: res.record.result?.answer ?? text };
}

/** The tag appended to the agent-facing body so the agent knows what matched. */
export function channelAnswerTag(r: NonNullable<ChannelAnswerResult>): string {
  const a = Array.isArray(r.answer) ? r.answer.join(", ") : r.answer;
  return `[ask_user ${r.id} answered: ${a}]`;
}
