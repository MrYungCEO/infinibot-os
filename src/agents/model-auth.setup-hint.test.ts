import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveApiKeyForProvider } from "./model-auth.js";

// A missing key must tell the member (or the connected agent relaying the
// error) where to set it, and keep the stable prefix other code matches on.
describe("resolveApiKeyForProvider: missing key points at Setup › AI brain", () => {
  let dir: string;
  const saved: Record<string, string | undefined> = {};
  const keys = ["INFINIBOT_STATE_DIR", "INFINIBOT_AGENT_DIR", "PI_CODING_AGENT_DIR"];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-keyhint-"));
    for (const k of keys) saved[k] = process.env[k];
    process.env.INFINIBOT_STATE_DIR = dir;
    process.env.INFINIBOT_AGENT_DIR = path.join(dir, "agents", "main", "agent");
    process.env.PI_CODING_AGENT_DIR = process.env.INFINIBOT_AGENT_DIR;
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("throws the stable prefix plus the setup location", async () => {
    const agentDir = path.join(dir, "agents", "helper", "agent");
    await expect(
      resolveApiKeyForProvider({ provider: "zz-test-provider", cfg: {}, agentDir }),
    ).rejects.toThrow(
      /^No API key found for provider "zz-test-provider"\. Add it in Setup › AI brain \(\/setup\?step=model\)/,
    );
  });

  it("finds a key saved on the main agent from a sub-agent's dir", async () => {
    const mainDir = process.env.INFINIBOT_AGENT_DIR!;
    fs.mkdirSync(mainDir, { recursive: true });
    fs.writeFileSync(
      path.join(mainDir, "auth-profiles.json"),
      JSON.stringify({
        version: 1,
        profiles: {
          "zz-test-provider:default": {
            type: "api_key",
            provider: "zz-test-provider",
            key: "sk-main",
          },
        },
      }),
    );
    const agentDir = path.join(dir, "agents", "helper", "agent");
    const got = await resolveApiKeyForProvider({
      provider: "zz-test-provider",
      // A stale pinned profile must not hide the saved key either.
      cfg: { auth: { order: { "zz-test-provider": ["zz-test-provider:old"] } } },
      agentDir,
    });
    expect(got.apiKey).toBe("sk-main");
    expect(got.profileId).toBe("zz-test-provider:default");
  });
});
