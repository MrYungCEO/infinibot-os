import { beforeEach, describe, expect, it } from "vitest";
import {
  brainFixFocus,
  brainSetupRoute,
  classifyBrainIssue,
  clearBrainFix,
  detectProvider,
  isBrainIssueCode,
  loadBrainFix,
  markBrainFixed,
  saveBrainFix,
} from "./brain-issue";

// node: a minimal localStorage + window
const mem = new Map<string, string>();
(globalThis as any).window ??= globalThis;
(globalThis as any).window.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

describe("brain error → card mapping", () => {
  const cases: Array<[string, { errorCode?: string; errorMessage?: string }, string, string | undefined, string | undefined]> = [
    // [name, error, kind, provider, inline fix]
    ["subscription signed out (code)", { errorCode: "subscription_signed_out", errorMessage: "Sign in to ChatGPT again" }, "signed_out", "openai", "sign_in"],
    ["subscription expired (text)", { errorMessage: "Your Grok session expired, please run grok login" }, "signed_out", "xai", "sign_in"],
    ["missing API key (code)", { errorCode: "no_credentials", errorMessage: 'No API key found for provider "anthropic"' }, "bad_key", "anthropic", undefined],
    ["bad key 401 (text)", { errorMessage: "401 Unauthorized: invalid x-api-key" }, "bad_key", "anthropic", undefined],
    ["403 forbidden (text)", { errorMessage: "OpenAI returned 403 Forbidden" }, "bad_key", "openai", undefined],
    ["rate limit (code)", { errorCode: "rate_limit", errorMessage: "Rate limited by openrouter" }, "quota", "openrouter", "retry"],
    ["quota 429 (text)", { errorMessage: "429 Too Many Requests" }, "quota", undefined, "retry"],
    ["subscription plan limit", { errorCode: "subscription_limit", errorMessage: "Usage limit reached, resets in 2 hours" }, "quota", undefined, "retry"],
    ["billing (code)", { errorCode: "billing", errorMessage: "Your credit balance is too low" }, "billing", undefined, undefined],
    ["billing insufficient_quota (text)", { errorMessage: "insufficient_quota: You exceeded your current quota (openai)" }, "billing", "openai", undefined],
    ["outage (code)", { errorCode: "provider_unavailable", errorMessage: "Anthropic is overloaded" }, "outage", "anthropic", "retry"],
    ["503 that the gateway coded rate_limit", { errorCode: "rate_limit", errorMessage: "503 The server is overloaded. Please try again later." }, "outage", undefined, "retry"],
    ["outage 503 (text)", { errorMessage: "503 Service Unavailable" }, "outage", undefined, "retry"],
    ["no brain configured (text)", { errorMessage: "No model configured — pick a brain in Setup" }, "no_brain", undefined, undefined],
    ["model not available (code)", { errorCode: "model_unavailable", errorMessage: "Model unavailable: openai/gpt-4.5" }, "model_unavailable", "openai", undefined],
    ["model not found (text)", { errorMessage: "model_not_found: gemini-1.0-pro" }, "model_unavailable", "google", undefined],
    ["subscription missing", { errorCode: "subscription_missing", errorMessage: "Codex isn't installed" }, "subscription", "openai", undefined],
  ];

  for (const [name, err, kind, provider, inline] of cases) {
    it(name, () => {
      const issue = classifyBrainIssue(err);
      expect(issue?.kind).toBe(kind);
      expect(issue?.provider).toBe(provider);
      expect(issue?.inline).toBe(inline);
      expect(issue?.title).toBeTruthy();
      expect(issue?.reason).toBeTruthy();
      expect(isBrainIssueCode(issue!.code) || issue!.code.startsWith("brain_")).toBe(true);
    });
  }

  it("not a brain issue → no card", () => {
    expect(classifyBrainIssue({ errorCode: "context_overflow", errorMessage: "Context too long" })).toBeNull();
    expect(classifyBrainIssue({ errorCode: "tool_unavailable", errorMessage: "Unknown tool foo" })).toBeNull();
    expect(classifyBrainIssue({ errorMessage: "The agent failed before replying." })).toBeNull();
  });

  it("falls back to the chat's model for the provider", () => {
    expect(classifyBrainIssue({ errorMessage: "429 Too Many Requests" }, { modelRef: "groq/llama-3" })?.provider).toBe("groq");
    expect(detectProvider("nothing here", "deepseek/deepseek-chat")).toBe("deepseek");
  });
});

describe("Fix in AI Brain setup → back to the same chat with the draft", () => {
  beforeEach(() => mem.clear());

  it("the setup route carries the provider and the issue", () => {
    const route = brainSetupRoute({ kind: "bad_key", provider: "anthropic" });
    const u = new URL(route, "http://x");
    expect(u.pathname).toBe("/setup");
    expect(u.searchParams.get("step")).toBe("model");
    expect(u.searchParams.get("provider")).toBe("anthropic");
    expect(u.searchParams.get("issue")).toBe("bad_key");
    // the setup page reads the focus from the URL (or the stash once ?step is dropped)
    expect(brainFixFocus(u.search)).toEqual({ provider: "anthropic", issue: "bad_key" });
  });

  it("stash keeps session, failed message and draft; survives until consumed; expires", () => {
    saveBrainFix({
      sessionKey: "agent:main:webchat-a",
      text: "summarise my inbox",
      draft: "and also…",
      kind: "signed_out",
      reason: "Your sign-in has expired",
      provider: "codex-cli",
      returnTo: "/webchat/agent%3Amain%3Awebchat-a",
    });
    expect(brainFixFocus("?step=model")).toEqual({ provider: "codex-cli", issue: "signed_out" });
    const fixed = markBrainFixed();
    expect(fixed?.fixedAt).toBeTypeOf("number");
    const back = loadBrainFix()!;
    expect(back.sessionKey).toBe("agent:main:webchat-a");
    expect(back.text).toBe("summarise my inbox");
    expect(back.draft).toBe("and also…");
    expect(back.returnTo).toBe("/webchat/agent%3Amain%3Awebchat-a");
    clearBrainFix();
    expect(loadBrainFix()).toBeNull();
    saveBrainFix({ ...back, at: Date.now() - 2 * 60 * 60_000 });
    expect(loadBrainFix()).toBeNull();
  });
});
