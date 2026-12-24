/**
 * Agent route (CLI routing / onboarding brain) with a generated image: the
 * Grok brain's image_gen output becomes a `MEDIA:` line on the reply payload
 * and in the session transcript; the Codex brain gets the account-valid
 * model + image overrides. CLI process mocked (no billed call).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-cli-img-state-"));
process.env.INFINIBOT_STATE_DIR = stateDir;

import { runCliAgent } from "../cli-runner.js";

type Call = { argv: string[]; onLine: (l: string) => void };
type Script = { lines?: string[]; code?: number };
const calls: Call[] = [];
let scripts: Script[] = [];

vi.mock("../cli-runner/stream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-runner/stream.js")>();
  return {
    ...actual,
    runCliProcess: async (params: Call) => {
      calls.push(params);
      const script = scripts.shift() ?? {};
      for (const line of script.lines ?? []) params.onLine(line);
      return {
        code: script.code ?? 0,
        signal: null,
        stderr: "",
        stdoutTail: "",
        timedOut: false,
        aborted: false,
      };
    },
  };
});
vi.mock("../../process/exec.js", () => ({
  runCommandWithTimeout: vi.fn(),
  runExec: vi.fn(async () => ({ stdout: "", stderr: "" })),
}));
vi.mock("../cli-brains/codex-launch.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./codex-launch.js")>();
  return {
    ...actual,
    grokImageGuidance: (p: string) => (/logo/.test(p) ? "use your own image_gen" : null),
    planCodexTurn: () => ({
      model: "gpt-5.6-terra",
      modelNote:
        'Codex can\'t use "gpt-5.6-sol" on your ChatGPT Free plan, so this reply used GPT-5.6-Terra (gpt-5.6-terra) instead.',
      configArgs: [
        "-c",
        'developer_instructions="x"',
        "-c",
        'mcp_servers.infinibot.disabled_tools=["flypic_generate_image"]',
      ],
      image: { request: true, nativeAvailable: false },
      account: { authMode: "chatgpt", planType: "free" },
      models: [],
    }),
  };
});

const sessionFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ib-cli-img-")), "s.jsonl");
const cfg = { cliRouting: { tools: false } } as never;

describe("agent route: CLI brain images + models", () => {
  beforeEach(() => {
    calls.length = 0;
    scripts = [];
  });

  it("grok image_gen output → copied into media + MEDIA line in payload and transcript", async () => {
    const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "grok-sess-")), "1.jpg");
    fs.writeFileSync(src, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]));
    scripts.push({
      lines: [
        JSON.stringify({
          type: "tool_call",
          toolCallId: "c1",
          toolName: "image_gen",
          rawInput: {},
        }),
        JSON.stringify({
          type: "tool_call_update",
          toolCallId: "c1",
          status: "completed",
          rawOutput: { type: "ImageGen", path: src },
        }),
        JSON.stringify({ type: "text", data: "Here is your logo." }),
        JSON.stringify({ type: "end", sessionId: "g1" }),
      ],
    });
    const res = await runCliAgent({
      sessionId: "s1",
      sessionFile,
      workspaceDir: "/tmp",
      config: cfg,
      timeoutMs: 1000,
      provider: "grok-cli",
      model: "default",
      prompt: "make a gold infinity logo on black",
      runId: "r1",
    });
    const text = res.payloads?.[0]?.text ?? "";
    const m = /MEDIA: (\S+)/.exec(text);
    expect(text.startsWith("Here is your logo.")).toBe(true);
    expect(m?.[1]).toContain(path.join(stateDir, "media", "cli-images"));
    expect(fs.existsSync(m![1]!)).toBe(true);
    const transcript = fs.readFileSync(sessionFile, "utf-8");
    expect(transcript).toContain(`MEDIA: ${m![1]}`);
  });

  it("codex: account-valid model, overrides placed, plain model note on the reply", async () => {
    scripts.push({
      lines: [
        JSON.stringify({ type: "thread.started", thread_id: "t-none" }),
        JSON.stringify({
          type: "item.completed",
          item: { id: "a", type: "agent_message", text: "Sorry — no image tool on this plan." },
        }),
        JSON.stringify({ type: "turn.completed" }),
      ],
    });
    const res = await runCliAgent({
      sessionId: "s2",
      sessionFile,
      workspaceDir: "/tmp",
      config: cfg,
      timeoutMs: 1000,
      provider: "codex-cli",
      model: "gpt-5.6-sol",
      prompt: "make a gold infinity logo on black",
      runId: "r2",
    });
    const argv = calls[0]!.argv;
    expect(argv[argv.indexOf("--model") + 1]).toBe("gpt-5.6-terra");
    expect(argv).toContain('developer_instructions="x"');
    // tools off this turn → no injected infinibot server → its override is dropped
    expect(argv.join(" ")).not.toContain("mcp_servers.infinibot.disabled_tools");
    expect(res.payloads?.[0]?.text).toMatch(/^_Codex can't use "gpt-5\.6-sol"/);
    expect(res.meta.agentMeta?.model).toBe("gpt-5.6-terra");
  });
});
