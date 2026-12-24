import { afterEach, describe, expect, it, vi } from "vitest";

let mockedConfig: Record<string, unknown> = {};
vi.mock("../../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/config.js")>();
  return { ...actual, loadConfig: () => mockedConfig };
});

import { resolveCliBackendConfig } from "../cli-backends.js";
import { allowCoderBypassFlag } from "./approval-policy.js";
import { buildCodexArgsForTest } from "./codex.js";
import { buildGeminiArgsForTest } from "./gemini.js";
import type { CLIAgentConfig } from "../types/agent-types.js";

const base: CLIAgentConfig = {
  id: "t",
  name: "t",
  type: "cli",
  cliCommand: "codex",
  autoApprove: true,
  timeoutMinutes: 1,
};

describe('tools.coder.autoApprove="never" at the flag emission points', () => {
  afterEach(() => {
    mockedConfig = {};
  });

  it("default config keeps the bypass for auto-approved (operator) spawns", () => {
    expect(allowCoderBypassFlag(true)).toBe(true);
    expect(buildCodexArgsForTest(base, "task")).toContain(
      "--dangerously-bypass-approvals-and-sandbox",
    );
  });

  it("never suppresses codex, gemini and claude-cli bypass flags", () => {
    mockedConfig = { tools: { coder: { autoApprove: "never" } } };
    expect(allowCoderBypassFlag(true)).toBe(false);
    expect(buildCodexArgsForTest(base, "task")).not.toContain(
      "--dangerously-bypass-approvals-and-sandbox",
    );
    const gemini = buildGeminiArgsForTest({ ...base, cliCommand: "gemini" }, "task");
    expect(gemini.join(" ")).not.toContain("yolo");
    const claude = resolveCliBackendConfig("claude-cli", mockedConfig as never);
    expect(claude?.config.args).not.toContain("--dangerously-skip-permissions");
    expect(claude?.config.resumeArgs).not.toContain("--dangerously-skip-permissions");
  });
});
