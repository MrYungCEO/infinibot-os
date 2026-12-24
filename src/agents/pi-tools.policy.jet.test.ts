import { describe, expect, it } from "vitest";
import type { InfinibotConfig } from "../config/config.js";
import { isJetSessionKey, resolveEffectiveToolPolicy } from "./pi-tools.policy.js";

const cfg = {
  agents: {
    list: [
      { id: "coder", tools: { profile: "coding", alsoAllow: ["notes"], deny: ["canvas"] } },
      { id: "qa", tools: { allow: ["notes", "ui_do"] } },
    ],
  },
} as unknown as InfinibotConfig;

describe("Jet's own thread can build lesson results (content_pages)", () => {
  it("recognises agent:<id>:jet only", () => {
    expect(isJetSessionKey("agent:coder:jet")).toBe(true);
    expect(isJetSessionKey("agent:main:jet")).toBe(true);
    expect(isJetSessionKey("agent:coder:main")).toBe(false);
    expect(isJetSessionKey("agent:coder:jet-extra")).toBe(false);
    expect(isJetSessionKey(undefined)).toBe(false);
  });
  it("a profile-based agent gets content_pages in its Jet thread, not in other threads", () => {
    const jet = resolveEffectiveToolPolicy({ config: cfg, sessionKey: "agent:coder:jet" });
    const other = resolveEffectiveToolPolicy({ config: cfg, sessionKey: "agent:coder:webchat-1" });
    expect(jet.profileAlsoAllow).toContain("content_pages");
    expect(other.profileAlsoAllow ?? []).not.toContain("content_pages");
  });
  it("an allowlisted agent gets it added to its allowlist in the Jet thread only", () => {
    const jet = resolveEffectiveToolPolicy({ config: cfg, sessionKey: "agent:qa:jet" });
    const other = resolveEffectiveToolPolicy({ config: cfg, sessionKey: "agent:qa:webchat-2" });
    const allow = (p: typeof jet) => p.agentPolicy?.allow ?? [];
    expect(allow(jet)).toContain("content_pages");
    expect(allow(other)).not.toContain("content_pages");
  });
});
