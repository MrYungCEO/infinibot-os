/**
 * Cloud setup › AI brain: the CLI brains next to the hosted model grid.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  CLOUD_CLI_ORDER,
  CLOUD_CLI_RECIPES,
  OPENCODE_OLLAMA_MODEL,
  cloudCliConnected,
  cloudCliState,
  renderCloudCliBrains,
  resetCloudCli,
} from "./saas-onboarding-cli";

/** Flatten a Lit TemplateResult tree into its static text + string values. */
function text(v: unknown): string {
  if (v == null || typeof v === "boolean") return "";
  if (Array.isArray(v)) return v.map(text).join("");
  if (typeof v === "object" && v && "strings" in v && "values" in v) {
    const t = v as { strings: readonly string[]; values: unknown[] };
    return t.strings.map((s, i) => s + (i < t.values.length ? text(t.values[i]) : "")).join("");
  }
  return typeof v === "object" ? "" : String(v);
}

const BACKENDS = CLOUD_CLI_ORDER.map((id) => ({
  id,
  label: { "claude-cli": "Claude Code", "codex-cli": "Codex CLI", "gemini-cli": "Gemini CLI", "opencode-cli": "OpenCode", "grok-cli": "Grok Build" }[id],
  installed: false,
  auth: "signed-out",
  ready: false,
  account: "x",
  signInLabel: "Sign in",
}));

function fakeClient(status: unknown | Error) {
  return {
    request: async (method: string) => {
      if (method !== "cliRouting.status") throw new Error(`unexpected ${method}`);
      if (status instanceof Error) throw status;
      return status;
    },
  } as never;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => resetCloudCli());

describe("cloud CLI brains: credentials", () => {
  it("offers exactly Claude Code, Codex, Gemini, OpenCode and Grok, in that order", () => {
    expect([...CLOUD_CLI_ORDER]).toEqual(["claude-cli", "codex-cli", "gemini-cli", "opencode-cli", "grok-cli"]);
    for (const id of CLOUD_CLI_ORDER) expect(CLOUD_CLI_RECIPES[id]).toBeTruthy();
  });

  it("maps each pasted credential to the env var its CLI reads, and rejects the wrong kind", () => {
    const r = CLOUD_CLI_RECIPES;
    expect(r["claude-cli"]!.envVar("sk-ant-oat01-abc")).toBe("CLAUDE_CODE_OAUTH_TOKEN");
    expect(r["claude-cli"]!.envVar("sk-ant-api03-abc")).toBeNull(); // an API key is not the subscription token
    expect(r["codex-cli"]!.kind).toBe("device");
    expect(r["codex-cli"]!.envVar("sk-proj-abc")).toBe("CODEX_API_KEY");
    expect(r["gemini-cli"]!.envVar("AIzaSyabc")).toBe("GEMINI_API_KEY");
    expect(r["gemini-cli"]!.envVar("sk-abc")).toBeNull();
    expect(r["grok-cli"]!.envVar("xai-abc")).toBe("XAI_API_KEY");
    expect(r["opencode-cli"]!.envVar("sk-or-v1-abc")).toBe("OPENROUTER_API_KEY");
    expect(r["opencode-cli"]!.envVar("sk-ant-api03-abc")).toBe("ANTHROPIC_API_KEY");
    expect(r["opencode-cli"]!.envVar("sk-proj-abc")).toBe("OPENAI_API_KEY");
    expect(r["opencode-cli"]!.envVar(`${"a1".repeat(16)}.Tok3n_value-x`)).toBe("OLLAMA_API_KEY");
    expect(r["opencode-cli"]!.model?.("OLLAMA_API_KEY")).toBe(OPENCODE_OLLAMA_MODEL);
    expect(r["opencode-cli"]!.model?.("OPENROUTER_API_KEY")).toBeUndefined();
    expect(r["opencode-cli"]!.envVar("not-a-key")).toBeNull();
  });

  it("never calls Gemini (or anything) free", () => {
    for (const id of CLOUD_CLI_ORDER) {
      const r = CLOUD_CLI_RECIPES[id]!;
      expect(`${r.needs} ${text(r.how)}`).not.toMatch(/\bfree\b/i);
    }
    expect(CLOUD_CLI_RECIPES["gemini-cli"]!.needs).toMatch(/billed by Google/);
  });
});

describe("cloud CLI brains: key-less sign-in first (owner bug 2026-11-07)", () => {
  it("Grok, Codex, Claude and Gemini sign in with the provider; a key is only the alternative", () => {
    for (const id of ["grok-cli", "codex-cli", "claude-cli", "gemini-cli"]) {
      const r = CLOUD_CLI_RECIPES[id]!;
      expect(r.kind, id).toBe("device");
      expect(r.altLabel, id).toMatch(/instead$/);
    }
    // OpenCode only runs on a provider key.
    expect(CLOUD_CLI_RECIPES["opencode-cli"]!.kind).toBe("secret");
  });
});

describe("cloud CLI brains: where they can run", () => {
  it("tenant Machine: all five tiles, labels from the gateway", async () => {
    const update = () => undefined;
    const client = fakeClient({ available: true, where: "tenant-machine", enabled: false, active: null, backends: BACKENDS });
    cloudCliState(client, update);
    await flush();
    const out = text(renderCloudCliBrains({ client, serverless: false, requestUpdate: update }));
    for (const label of ["Claude Code", "Codex CLI", "Gemini CLI", "OpenCode", "Grok Build"]) expect(out).toContain(label);
    expect(out).toContain("Or use your AI subscription");
    expect(out).not.toContain("so-cli-locked");
    expect(cloudCliConnected()).toBe(false);
  });

  it("already routed through a CLI: counts as a connected brain", async () => {
    const client = fakeClient({ available: true, enabled: true, active: "claude-cli", backends: BACKENDS });
    cloudCliState(client, () => undefined);
    await flush();
    expect(cloudCliConnected()).toBe(true);
  });

  it("serverless plan: no dead buttons, says to connect your computer", () => {
    const client = fakeClient(new Error("unknown method: cliRouting.status"));
    const out = text(renderCloudCliBrains({ client, serverless: true, requestUpdate: () => undefined }));
    expect(out).toContain("Connect your computer to use your own Claude/Codex subscription");
    expect(out).toContain("hosted plan");
    expect(out).not.toContain("so-cli-claude-cli");
  });

  it("older tenant gateway (no cliRouting) or a shared gateway: the same plain copy", async () => {
    for (const status of [new Error("unknown method: cliRouting.status"), { available: false, backends: BACKENDS }]) {
      resetCloudCli();
      const client = fakeClient(status);
      cloudCliState(client, () => undefined);
      await flush();
      const out = text(renderCloudCliBrains({ client, serverless: false, requestUpdate: () => undefined }));
      expect(out).toContain("Connect your computer to use your own Claude/Codex subscription");
      expect(out).not.toContain("so-cli-claude-cli");
    }
  });
});

describe("cloud CLI brains: a first status read that fails (Machine still booting)", () => {
  it("keeps 'Checking' and retries instead of settling on 'getting an update'", async () => {
    let calls = 0;
    const client = {
      request: async (method: string) => {
        if (method !== "cliRouting.status") throw new Error(`unexpected ${method}`);
        calls += 1;
        if (calls === 1) throw new Error("gateway not connected");
        return { available: true, where: "tenant-machine", enabled: false, active: null, backends: BACKENDS };
      },
    } as never;
    cloudCliState(client, () => undefined);
    await flush();
    const during = text(renderCloudCliBrains({ client, serverless: false, requestUpdate: () => undefined, standalone: true }));
    expect(during).toContain("Checking your cloud machine");
    expect(during).not.toContain("so-cli-locked");
    await new Promise((r) => setTimeout(r, 1700));
    const after = text(renderCloudCliBrains({ client, serverless: false, requestUpdate: () => undefined, standalone: true }));
    expect(calls).toBeGreaterThanOrEqual(2);
    for (const label of ["Claude Code", "Codex CLI", "Gemini CLI", "OpenCode", "Grok Build"]) expect(after).toContain(label);
    expect(after).toContain("Your AI subscription");
  });
});
