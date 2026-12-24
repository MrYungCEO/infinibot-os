import type { InfinibotConfig } from "../config/config.js";
import { channelAnswerTag, resolveChannelAnswer } from "../user-input/channel-answer.js";
import { notifyEscalationReplyObservers } from "../workforce/escalation-inbound.js";
import type { FinalizedMsgContext, MsgContext } from "./templating.js";
import type { GetReplyOptions } from "./types.js";
import { finalizeInboundContext } from "./reply/inbound-context.js";
import type { DispatchFromConfigResult } from "./reply/dispatch-from-config.js";
import { dispatchReplyFromConfig } from "./reply/dispatch-from-config.js";
import {
  createReplyDispatcher,
  createReplyDispatcherWithTyping,
  type ReplyDispatcher,
  type ReplyDispatcherOptions,
  type ReplyDispatcherWithTypingOptions,
} from "./reply/reply-dispatcher.js";

export type DispatchInboundResult = DispatchFromConfigResult;

export async function dispatchInboundMessage(params: {
  ctx: MsgContext | FinalizedMsgContext;
  cfg: InfinibotConfig;
  dispatcher: ReplyDispatcher;
  replyOptions?: Omit<GetReplyOptions, "onToolResult" | "onBlockReply">;
  replyResolver?: typeof import("./reply.js").getReplyFromConfig;
}): Promise<DispatchInboundResult> {
  const finalized = finalizeInboundContext(params.ctx);
  // Escalation correlation. A no-op unless the gateway registered an observer,
  // fire-and-forget, and errors are swallowed inside — so this cannot change
  // what the agent does with the message or how fast it does it.
  notifyEscalationReplyObservers({
    channelId: String(finalized.OriginatingChannel ?? finalized.Provider ?? "") || null,
    target: finalized.From ?? null,
    from: finalized.From ?? null,
    text: finalized.BodyForCommands ?? finalized.RawBody ?? finalized.Body ?? "",
  });
  // A channel reply to a pending ask_user question resolves it (no modal on
  // Telegram/Discord/…). Never touches secret requests. Best-effort.
  try {
    const answered = resolveChannelAnswer({
      sessionKey: finalized.SessionKey ?? null,
      channel: String(finalized.OriginatingChannel ?? finalized.Provider ?? "") || null,
      text: finalized.BodyForCommands ?? finalized.RawBody ?? finalized.Body ?? "",
    });
    if (answered) {
      finalized.BodyForAgent = `${finalized.BodyForAgent ?? finalized.Body ?? ""}\n\n${channelAnswerTag(answered)}`;
    }
  } catch {
    /* the message still goes to the agent unchanged */
  }
  return await dispatchReplyFromConfig({
    ctx: finalized,
    cfg: params.cfg,
    dispatcher: params.dispatcher,
    replyOptions: params.replyOptions,
    replyResolver: params.replyResolver,
  });
}

export async function dispatchInboundMessageWithBufferedDispatcher(params: {
  ctx: MsgContext | FinalizedMsgContext;
  cfg: InfinibotConfig;
  dispatcherOptions: ReplyDispatcherWithTypingOptions;
  replyOptions?: Omit<GetReplyOptions, "onToolResult" | "onBlockReply">;
  replyResolver?: typeof import("./reply.js").getReplyFromConfig;
}): Promise<DispatchInboundResult> {
  const { dispatcher, replyOptions, markDispatchIdle } = createReplyDispatcherWithTyping(
    params.dispatcherOptions,
  );

  const result = await dispatchInboundMessage({
    ctx: params.ctx,
    cfg: params.cfg,
    dispatcher,
    replyResolver: params.replyResolver,
    replyOptions: {
      ...params.replyOptions,
      ...replyOptions,
    },
  });

  markDispatchIdle();
  return result;
}

export async function dispatchInboundMessageWithDispatcher(params: {
  ctx: MsgContext | FinalizedMsgContext;
  cfg: InfinibotConfig;
  dispatcherOptions: ReplyDispatcherOptions;
  replyOptions?: Omit<GetReplyOptions, "onToolResult" | "onBlockReply">;
  replyResolver?: typeof import("./reply.js").getReplyFromConfig;
}): Promise<DispatchInboundResult> {
  const dispatcher = createReplyDispatcher(params.dispatcherOptions);
  const result = await dispatchInboundMessage({
    ctx: params.ctx,
    cfg: params.cfg,
    dispatcher,
    replyResolver: params.replyResolver,
    replyOptions: params.replyOptions,
  });
  await dispatcher.waitForIdle();
  return result;
}
