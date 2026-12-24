import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAskUserTool } from "../agents/tools/user-input-tools.js";
import {
  channelAnswerTag,
  pendingChannelQuestion,
  resolveChannelAnswer,
} from "./channel-answer.js";
import {
  _resetUserInputRegistry,
  createUserInputRequest,
  getUserInputRequest,
} from "./registry.js";

const SK = "agent:main:telegram:dm:42";

beforeEach(() => _resetUserInputRegistry({ persist: false }));
afterEach(() => _resetUserInputRegistry({ persist: false }));

async function askOnTelegram(args: Record<string, unknown>) {
  const tool = createAskUserTool({ agentSessionKey: SK, agentChannel: "telegram" });
  const out = await tool.execute("t1", args as never);
  return JSON.parse((out as { content: Array<{ text: string }> }).content[0]!.text) as Record<
    string,
    unknown
  >;
}

describe("channel replies resolve ask_user", () => {
  it("ask_user on Telegram records a pending question and the numbered reply answers it", async () => {
    const res = await askOnTelegram({
      question: "Which account?",
      type: "single",
      options: [
        { value: "biz", label: "Business" },
        { value: "me", label: "Personal" },
      ],
    });
    expect(res.status).toBe("ask_in_chat");
    expect(res.options).toBe("1. Business\n2. Personal");
    const id = res.requestId as string;
    expect(pendingChannelQuestion(SK)?.id).toBe(id);

    const hit = resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "2" });
    expect(hit).toEqual({ id, answer: "me" });
    expect(channelAnswerTag(hit!)).toBe(`[ask_user ${id} answered: me]`);
    const rec = getUserInputRequest(id)!;
    expect(rec.status).toBe("answered");
    expect(rec.resolvedVia).toBe("chat");
    // Already answered: the next message is just a message.
    expect(resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "1" })).toBeNull();
  });

  it("a reply that doesn't fit leaves the question pending and the message untouched", async () => {
    const res = await askOnTelegram({ question: "Proceed?", type: "confirm" });
    expect(
      resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "what do you mean" }),
    ).toBeNull();
    expect(getUserInputRequest(res.requestId as string)!.status).toBe("pending");
    expect(resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "yes" })?.answer).toBe(
      "yes",
    );
  });

  it("ignores UI channels, other sessions, slash commands and secret requests", () => {
    createUserInputRequest({
      kind: "secret",
      title: "Key",
      prompt: "need key",
      secret: { target: "provider", provider: "openai" } as never,
      requester: { sessionKey: SK, agentId: "main", label: null, channel: "telegram" },
    });
    expect(
      resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "sk-live-123" }),
    ).toBeNull();
    createUserInputRequest({
      kind: "question",
      title: "Q",
      prompt: "Q",
      question: { type: "text" },
      requester: { sessionKey: SK, agentId: "main", label: null, channel: "telegram" },
    });
    expect(resolveChannelAnswer({ sessionKey: SK, channel: "webchat", text: "hi" })).toBeNull();
    expect(
      resolveChannelAnswer({
        sessionKey: "agent:main:telegram:dm:7",
        channel: "telegram",
        text: "hi",
      }),
    ).toBeNull();
    expect(
      resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "/status" }),
    ).toBeNull();
    expect(
      resolveChannelAnswer({ sessionKey: SK, channel: "telegram", text: "hello there" })?.answer,
    ).toBe("hello there");
  });
});
