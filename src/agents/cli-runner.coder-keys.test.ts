/**
 * A routed chat turn runs the CLI with the credential the member gave THIS
 * workspace (cloud setup / Setup › Coders), never an inherited gateway key.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const seen: NodeJS.ProcessEnv[] = [];

vi.mock("./cli-runner/stream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli-runner/stream.js")>();
  return {
    ...actual,
    runCliProcess: async (params: { env: NodeJS.ProcessEnv; onLine: (l: string) => void }) => {
      seen.push(params.env);
      params.onLine(
        JSON.stringify({ type: "result", subtype: "success", result: "Ready", session_id: "s" }),
      );
      return { code: 0, signal: null, stderr: "", stdoutTail: "", timedOut: false, aborted: false };
    },
  };
});
vi.mock("../process/exec.js", () => ({
  runCommandWithTimeout: vi.fn(async () => ({
    stdout: "",
    stderr: "",
    code: 0,
    signal: null,
    killed: false,
  })),
  runExec: vi.fn(async () => ({ stdout: "", stderr: "" })),
}));
const keyEnv = vi.fn((_id: string): Record<string, string> => ({}));
vi.mock("./coder-install/keys.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./coder-install/keys.js")>()),
  coderKeyEnv: (id: string) => keyEnv(id),
}));

import { runCliAgent } from "./cli-runner.js";

const SESSION = join(mkdtempSync(join(tmpdir(), "ib-cli-keys-")), "session.jsonl");

async function turn(provider: string) {
  await runCliAgent({
    sessionId: "s1",
    sessionFile: SESSION,
    workspaceDir: tmpdir(),
    prompt: "hi",
    provider,
    timeoutMs: 1_000,
    runId: "r1",
  });
  return seen.at(-1)!;
}

afterEach(() => {
  seen.length = 0;
  keyEnv.mockReset();
  keyEnv.mockImplementation(() => ({}));
  vi.unstubAllEnvs();
});

describe("runCliAgent: the workspace's own CLI credentials", () => {
  it("claude-cli gets the stored setup-token; an inherited API key is still dropped", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-api-operator");
    keyEnv.mockImplementation(
      (id): Record<string, string> =>
        id === "claude-code" ? { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-member" } : {},
    );
    const env = await turn("claude-cli");
    expect(keyEnv).toHaveBeenCalledWith("claude-code");
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-ant-oat01-member");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("gemini-cli: the member's stored key wins over a cleared inherited one", async () => {
    vi.stubEnv("GEMINI_API_KEY", "AIza-operator");
    keyEnv.mockImplementation(
      (id): Record<string, string> => (id === "gemini" ? { GEMINI_API_KEY: "AIza-member" } : {}),
    );
    expect((await turn("gemini-cli")).GEMINI_API_KEY).toBe("AIza-member");
  });

  it("nothing stored: inherited provider keys stay cleared (subscription sign-in only)", async () => {
    vi.stubEnv("GEMINI_API_KEY", "AIza-operator");
    expect((await turn("gemini-cli")).GEMINI_API_KEY).toBeUndefined();
  });
});
