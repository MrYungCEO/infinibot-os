import { describe, expect, it } from "vitest";

import {
  classifyBrainError,
  formatWait,
  normalizeBrainBackend,
  parseRetryAfterSec,
} from "./brain-errors.js";

describe("classifyBrainError", () => {
  const cases: Array<[string, string, string?]> = [
    [
      "Claude Code failed: API Error: 400 tools.67.custom.input_schema: input_schema does not support oneOf, allOf, or anyOf at the top level",
      "tool_schema",
      "claude-code",
    ],
    [
      'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-3-opus-20240229"}}',
      "model_unavailable",
    ],
    [
      "There's an issue with the selected model (claude-opus-9). It may not exist or you may not have access to it.",
      "model_unavailable",
    ],
    [
      "The model `gpt-5.6-sol` does not exist or you do not have access to it.",
      "model_unavailable",
    ],
    [
      "Codex failed: model gpt-4o is not supported when using Codex with a ChatGPT account.",
      "model_unavailable",
      "codex",
    ],
    ["error: unknown option '--include-partial-messages'", "cli_outdated"],
    [
      "Your CLI version is no longer supported. Please update to the latest version.",
      "cli_outdated",
    ],
    [
      "Claude Code isn't signed in. Sign in from Setup › Coders, or run `claude login`",
      "signed_out",
    ],
    ["OAuth token has expired. Please obtain a new token", "signed_out"],
    ["Invalid API key · Please run /login", "bad_key"],
    ["Your credit balance is too low to access the Anthropic API.", "billing"],
    ["Claude AI usage limit reached|1794200000", "quota"],
    ["429 Too Many Requests: rate limit, try again in 45 minutes", "quota"],
    [
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      "outage",
    ],
    ["fetch failed: getaddrinfo ENOTFOUND api.anthropic.com", "network"],
    ["No API key found for provider openai", "no_brain"],
    ["something odd", "unknown"],
  ];
  it.each(cases)("%s → %s", (raw, kind, backend) => {
    const info = classifyBrainError(raw);
    expect(info.kind).toBe(kind);
    expect(info.raw).toBe(raw);
    expect(info.actions.length).toBeGreaterThan(0);
    if (backend) expect(info.backend).toBe(backend);
  });

  it("names the model and provider for the inline picker", () => {
    const info = classifyBrainError("There's an issue with the selected model (claude-opus-9).", {
      backend: "claude",
    });
    expect(info.model).toBe("claude-opus-9");
    expect(info.backend).toBe("claude-code");
    expect(info.provider).toBe("anthropic");
    expect(info.actions[0]).toBe("pick_model");
  });

  it("returns the wait for quota errors", () => {
    const info = classifyBrainError("rate limit reached, try again in 2 hours", {
      backend: "codex",
    });
    expect(info.retryAfterSec).toBe(7200);
    expect(info.message).toContain("about 2 hours");
    expect(info.provider).toBe("openai");
  });

  it("helpers", () => {
    expect(normalizeBrainBackend("Claude Code")).toBe("claude-code");
    expect(normalizeBrainBackend("grok-build")).toBe("grok");
    expect(parseRetryAfterSec("retry after 30s")).toBe(30);
    expect(formatWait(45 * 60)).toBe("45 min");
  });
});
