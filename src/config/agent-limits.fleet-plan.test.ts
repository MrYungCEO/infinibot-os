import { describe, expect, it } from "vitest";
import { resolveAgentMaxConcurrent, resolveSubagentMaxConcurrent } from "./agent-limits.js";

// The config every Cloud Machine writes on first boot (applyAgentDefaults).
const written = { agents: { defaults: { maxConcurrent: 4, subagents: { maxConcurrent: 8 } } } };

describe("Cloud plan parallel agents (FLEET_TENANT_PLAN floor)", () => {
  it("Agency (fleet tier scale) runs 24 in parallel even with the first-boot 4/8 config", () => {
    const env = { FLEET_TENANT_PLAN: "scale" };
    expect(resolveAgentMaxConcurrent(written, env)).toBe(24);
    expect(resolveSubagentMaxConcurrent(written, env)).toBe(24);
  });
  it("Pro gets 8, Cloud keeps 4 main / 8 sub", () => {
    expect(resolveAgentMaxConcurrent(written, { FLEET_TENANT_PLAN: "pro" })).toBe(8);
    expect(resolveAgentMaxConcurrent(written, { FLEET_TENANT_PLAN: "starter" })).toBe(4);
    expect(resolveSubagentMaxConcurrent(written, { FLEET_TENANT_PLAN: "starter" })).toBe(8);
  });
  it("a member's higher setting is kept; FLEET_PARALLEL_AGENTS overrides the table", () => {
    const big = { agents: { defaults: { maxConcurrent: 40 } } };
    expect(resolveAgentMaxConcurrent(big, { FLEET_TENANT_PLAN: "scale" })).toBe(40);
    expect(
      resolveAgentMaxConcurrent(written, {
        FLEET_TENANT_PLAN: "scale",
        FLEET_PARALLEL_AGENTS: "30",
      }),
    ).toBe(30);
  });
  it("self-hosted (no fleet env) is unchanged", () => {
    expect(resolveAgentMaxConcurrent(written, {})).toBe(4);
    expect(resolveSubagentMaxConcurrent(undefined, {})).toBe(8);
  });
});
