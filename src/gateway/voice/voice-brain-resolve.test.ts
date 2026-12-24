import { describe, expect, it } from "vitest";

import { chatSelectionRef, describeVoiceBrain, pickVoiceBrain } from "./voice-brain-resolve.js";
import type { FastModelHandle } from "./voice-fast-turn.js";
import {
  runVoiceLlmTurn,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
} from "./voice-llm-turn.js";

const base = (over: Partial<VoiceLlmTurnRequest> = {}): VoiceLlmTurnRequest => ({
  agentId: "main",
  backend: "gateway",
  mode: "auto",
  message: "what's the status of the release",
  callKey: "local-abc",
  provider: "local",
  callerIsOwner: true,
  sessionKey: "agent:main:webchat:thread-7",
  onDelta: () => {},
  ...over,
});

/** The owner's config chain of 12-16: basalt primary, then the uncensored dealign build. */
const FALLBACK_CHAIN = [
  "basalt-qwen4/qwen4-35b-a3b-nvfp4",
  "llamacpp-qwen4-dealign/qwen4-35b-a3b-uncensored",
];

/**
 * A full-agent stand-in that models runWithModelFallback: a strict (pinned)
 * run gets its primary only; an unpinned run walks the configured chain and
 * the first model that "works" answers. Here the primary is down, so an
 * unpinned run lands on the dealign fallback — the reported bug.
 */
function agentWithFallback(down: Set<string>) {
  const served: string[] = [];
  const seen: Array<{ primaryModel?: string; strictModel?: boolean }> = [];
  const deps: GatewayTurnDeps = {
    onAgentEvent: () => () => {},
    runAgent: async (o) => {
      seen.push({ primaryModel: o.primaryModel, strictModel: o.strictModel });
      const chain = o.primaryModel
        ? o.strictModel
          ? [o.primaryModel]
          : [o.primaryModel, ...FALLBACK_CHAIN]
        : FALLBACK_CHAIN;
      const model = chain.find((m) => !down.has(m));
      if (!model)
        throw Object.assign(new Error(`${chain[0]} is unavailable`), { reason: "unavailable" });
      served.push(model);
      return { payloads: [{ text: `answered by ${model}` }] };
    },
  };
  return { deps, served, seen };
}

describe("voice brain precedence", () => {
  it("explicit request > Voice page > the chat's own pick > agent default", () => {
    const chat = { provider: "claude-cli", model: "sonnet" };
    expect(
      pickVoiceBrain({
        callerIsOwner: true,
        requestModel: "openai/gpt-5.5",
        voicePageModel: "grok-cli/default",
        chatSelection: chat,
      }),
    ).toEqual({ model: "openai/gpt-5.5", source: "explicit-request" });
    expect(
      pickVoiceBrain({
        callerIsOwner: true,
        voicePageModel: "grok-cli/default",
        chatSelection: chat,
      }),
    ).toEqual({ model: "grok-cli/default", source: "voice-page" });
    expect(
      pickVoiceBrain({
        callerIsOwner: true,
        chatSelection: chat,
        chatSessionKey: "agent:main:webchat:x",
      }),
    ).toEqual({
      model: "claude-cli/sonnet",
      source: "chat-selection",
      sessionKey: "agent:main:webchat:x",
    });
    expect(pickVoiceBrain({ callerIsOwner: true, chatSelection: null })).toEqual({
      source: "agent-default",
    });
  });

  it("guests never inherit the owner's picks", () => {
    expect(
      pickVoiceBrain({
        callerIsOwner: false,
        voicePageModel: "grok-cli/default",
        chatSelection: { provider: "claude-cli", model: "sonnet" },
      }),
    ).toEqual({ source: "agent-default" });
  });

  it("a stored selection without a provider uses the agent's provider; a provider-qualified one is kept", () => {
    expect(chatSelectionRef({ model: "gpt-5.5" }, "openai")).toBe("openai/gpt-5.5");
    expect(chatSelectionRef({ provider: "claude-cli", model: "claude-cli/opus" })).toBe(
      "claude-cli/opus",
    );
    expect(chatSelectionRef({ model: "  " }, "openai")).toBeUndefined();
  });

  it("the per-turn log line names the requested brain, why, and what served it", () => {
    expect(
      describeVoiceBrain({
        callKey: "c1",
        agentId: "main",
        sessionKey: "agent:main:webchat:x",
        pick: { model: "claude-cli/sonnet", source: "chat-selection" },
        served: "claude-cli/sonnet",
        path: "agent",
      }),
    ).toBe(
      "[voice] brain call=c1 agent=main session=agent:main:webchat:x requested=claude-cli/sonnet source=chat-selection pinned: no fallback served=claude-cli/sonnet path=agent",
    );
  });
});

describe("12-16: a chat set to Claude Code must not be answered by the uncensored fallback", () => {
  const down = new Set(["basalt-qwen4/qwen4-35b-a3b-nvfp4"]); // the primary is unavailable

  it("BEFORE (no chat pick read): the fallback chain answers with the dealign model", async () => {
    const a = agentWithFallback(down);
    await runVoiceLlmTurn(base({ mode: "agent" }), {
      voiceModel: null,
      cliRoute: null,
      chatBrain: null,
      persona: null,
      gateway: a.deps,
    });
    expect(a.served).toEqual(["llamacpp-qwen4-dealign/qwen4-35b-a3b-uncensored"]);
  });

  it("AFTER: the chat's explicit Claude Code pick answers, strictly — the fallback order is never consulted", async () => {
    const a = agentWithFallback(down);
    const asked: string[] = [];
    const r = await runVoiceLlmTurn(base(), {
      voiceModel: null,
      cliRoute: null,
      persona: null,
      chatBrain: (sessionKey) => {
        asked.push(sessionKey);
        return { selection: { provider: "claude-cli", model: "sonnet" } };
      },
      gateway: a.deps,
    });
    expect(asked).toEqual(["agent:main:webchat:thread-7"]); // the chat the call is bound to
    expect(a.seen[0]).toEqual({ primaryModel: "claude-cli/sonnet", strictModel: true });
    expect(a.served).toEqual(["claude-cli/sonnet"]);
    expect(r.timings?.model).toBe("claude-cli/sonnet");
  });

  it("an unbound call reads the pick of the agent's own chat (contact session)", async () => {
    const a = agentWithFallback(down);
    const asked: string[] = [];
    await runVoiceLlmTurn(base({ sessionKey: undefined }), {
      voiceModel: null,
      cliRoute: null,
      persona: null,
      chatBrain: (k) => (asked.push(k), { selection: { provider: "claude-cli", model: "sonnet" } }),
      gateway: a.deps,
    });
    expect(asked[0]).toMatch(/^agent:main:/);
    expect(a.served).toEqual(["claude-cli/sonnet"]);
  });

  it("a picked API model also runs the fast step on it (no default-model detour)", async () => {
    const asked: Array<string | undefined> = [];
    const handle = {
      ref: "openrouter/x-ai/grok-4",
      model: { id: "x-ai/grok-4", provider: "openrouter", api: "openai-completions" },
      apiKey: "k",
    } as unknown as FastModelHandle;
    const r = await runVoiceLlmTurn(base({ message: "hey, how is your day going?" }), {
      voiceModel: null,
      cliRoute: null,
      persona: null,
      routesToCli: false,
      chatBrain: () => ({ selection: { provider: "openrouter", model: "x-ai/grok-4" } }),
      fast: {
        resolveModel: async (req) => {
          asked.push(req.fastModel);
          return handle;
        },
        persona: () => "",
        tools: async () => [],
        stream: async function* () {
          yield { type: "text", delta: "Pretty good, thanks for asking. How about yours?" };
        },
      },
      gateway: agentWithFallback(down).deps,
    });
    expect(asked).toEqual(["openrouter/x-ai/grok-4"]);
    expect(r.timings?.path).toBe("fast");
  });

  it("the Voice page pick still wins over the chat's pick; guests keep the agent default", async () => {
    const a = agentWithFallback(new Set());
    await runVoiceLlmTurn(base({ mode: "agent" }), {
      voiceModel: "grok-cli/default",
      cliRoute: null,
      persona: null,
      routesToCli: true,
      chatBrain: () => ({ selection: { provider: "claude-cli", model: "sonnet" } }),
      gateway: a.deps,
    });
    expect(a.seen[0]).toEqual({ primaryModel: "grok-cli/default", strictModel: true });
    const g = agentWithFallback(new Set());
    await runVoiceLlmTurn(base({ callerIsOwner: false, mode: "agent" }), {
      voiceModel: null,
      cliRoute: null,
      persona: null,
      chatBrain: () => ({ selection: { provider: "claude-cli", model: "sonnet" } }),
      gateway: g.deps,
    });
    expect(g.seen[0]).toEqual({ primaryModel: undefined, strictModel: undefined });
  });
});
