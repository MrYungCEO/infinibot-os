import { describe, expect, it } from "vitest";

import { resolveCliBackendConfig } from "../cli-backends.js";
import {
  CLAUDE_READONLY_TOOLS,
  GROK_READONLY_TOOLS,
  cliToolsPrompt,
  readonlyAllowedTools,
  withReadonlyBuiltinTools,
} from "./tool-tier.js";

describe("chat CLI read-only built-in tools", () => {
  it('swaps claude\'s `--tools ""` for the read-only set on new + resume argv', () => {
    const base = resolveCliBackendConfig("claude-cli")!;
    const next = withReadonlyBuiltinTools(base.id, base.config, { customArgs: false });
    for (const args of [next.args!, next.resumeArgs!]) {
      expect(args[args.indexOf("--tools") + 1]).toBe(CLAUDE_READONLY_TOOLS.join(","));
      expect(args).not.toContain("--dangerously-skip-permissions");
    }
    // The base config object is not mutated.
    expect(base.config.args![base.config.args!.indexOf("--tools") + 1]).toBe("");
  });

  it("never grants write/shell tools", () => {
    expect(CLAUDE_READONLY_TOOLS).not.toContain("Bash");
    expect(CLAUDE_READONLY_TOOLS).not.toContain("Edit");
    expect(CLAUDE_READONLY_TOOLS).not.toContain("Write");
    for (const t of ["run_terminal_command", "search_replace", "write", "spawn_subagent"]) {
      expect(GROK_READONLY_TOOLS).not.toContain(t);
    }
  });

  it("gives grok-cli a read-only --tools allowlist that still reaches MCP (search_tool + use_tool)", () => {
    const base = resolveCliBackendConfig("grok-cli")!;
    const next = withReadonlyBuiltinTools(base.id, base.config, { customArgs: false });
    for (const args of [next.args!, next.resumeArgs!]) {
      const list = args[args.indexOf("--tools") + 1].split(",");
      expect(list).toEqual(GROK_READONLY_TOOLS);
      expect(list).toContain("search_tool");
      expect(list).toContain("use_tool");
      // Grok's own image tools, pre-approved (headless grok cancels unapproved ones)
      expect(list).toEqual(expect.arrayContaining(["image_gen", "image_edit"]));
      expect(args.slice(args.indexOf("--allow"), args.indexOf("--allow") + 2)).toEqual([
        "--allow",
        "*",
      ]);
      for (const t of ["run_terminal_cmd", "search_replace", "write_file", "edit_file"])
        expect(list).not.toContain(t);
    }
    expect(base.config.args).not.toContain("--tools");
    expect(withReadonlyBuiltinTools(base.id, base.config, { customArgs: true })).toBe(base.config);
  });

  it("tells grok its InfiniBot tools are infinibot__* behind search_tool and to retry while connecting", () => {
    const p = cliToolsPrompt({
      label: "Grok Build",
      toolsOn: true,
      readonlyBuiltins: true,
      deferredMcp: true,
    });
    expect(p).toMatch(/infinibot__memory_search/);
    expect(p).toMatch(/search_tool again/);
    expect(
      cliToolsPrompt({ label: "Claude Code", toolsOn: true, readonlyBuiltins: true }),
    ).not.toMatch(/infinibot__/);
  });

  it("keeps an operator's custom args and other CLIs untouched", () => {
    const claude = resolveCliBackendConfig("claude-cli")!;
    expect(withReadonlyBuiltinTools(claude.id, claude.config, { customArgs: true })).toBe(
      claude.config,
    );
    const codex = resolveCliBackendConfig("codex-cli")!;
    expect(withReadonlyBuiltinTools(codex.id, codex.config, { customArgs: false })).toBe(
      codex.config,
    );
    expect(readonlyAllowedTools("codex-cli", false)).toEqual([]);
    expect(readonlyAllowedTools("claude-cli", true)).toEqual([]);
  });

  it("tells the model what it actually has (no more 'You have no other tools')", () => {
    const on = cliToolsPrompt({
      label: "Claude Code",
      toolsOn: true,
      readonlyBuiltins: true,
      cwd: "/repo",
    });
    expect(on).not.toMatch(/no other tools/i);
    expect(on).toMatch(/read-only built-in tools/);
    expect(on).toMatch(/\/repo/);
    expect(cliToolsPrompt({ label: "X", toolsOn: false, readonlyBuiltins: false })).toMatch(
      /Tools are disabled/,
    );
  });
});
