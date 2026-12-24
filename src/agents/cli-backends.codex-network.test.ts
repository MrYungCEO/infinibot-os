import { describe, expect, it } from "vitest";

import { CODEX_CHAT_PERMISSION_ARGS, resolveCliBackendConfig } from "./cli-backends.js";

// Regression: `--sandbox read-only` removed network from every command the
// Codex chat brain ran (EAI_AGAIN on InfiniBot Cloud tenants). Chat turns keep a
// read-only filesystem but get network through a Codex permission profile.
describe("codex-cli chat backend sandbox", () => {
  const codex = resolveCliBackendConfig("codex-cli")!.config;

  it("no longer passes the network-less read-only sandbox", () => {
    for (const argv of [codex.args ?? [], codex.resumeArgs ?? []]) {
      expect(argv).not.toContain("--sandbox");
      expect(argv.join(" ")).not.toContain('sandbox_mode="read-only"');
      // Codex refuses sandbox_mode together with default_permissions.
      expect(argv.join(" ")).not.toMatch(/sandbox_mode/);
    }
  });

  it("runs new and resumed turns under the read-only + network profile", () => {
    for (const argv of [codex.args ?? [], codex.resumeArgs ?? []]) {
      const joined = argv.join(" ");
      expect(joined).toContain('default_permissions="infinibot-chat"');
      expect(joined).toContain('permissions.infinibot-chat.filesystem={":root"="read"}');
      expect(joined).toContain("permissions.infinibot-chat.network.enabled=true");
    }
    expect(CODEX_CHAT_PERMISSION_ARGS.filter((a) => a === "-c")).toHaveLength(3);
  });

  it("keeps the thread id placeholder last on resume", () => {
    expect(codex.resumeArgs?.at(-1)).toBe("{sessionId}");
    expect(codex.args?.slice(0, 2)).toEqual(["exec", "--json"]);
  });

  it("never grants write access or bypasses the sandbox for chat", () => {
    const joined = [...(codex.args ?? []), ...(codex.resumeArgs ?? [])].join(" ");
    expect(joined).not.toMatch(/="write"|workspace-write|danger-full-access|dangerously-bypass/);
  });
});
