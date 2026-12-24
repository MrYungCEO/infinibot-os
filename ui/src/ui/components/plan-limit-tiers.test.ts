import { describe, expect, it } from "vitest";
import { PLAN_LIMITS, PLAN_ORDER } from "../../../../src/agents/plan-limits.js";
import { PLAN_LIMIT_TIERS } from "./plan-limit-tiers.js";

describe("plan-limit modal tiers", () => {
  it("caps come from PLAN_LIMITS (agents, coders, builds)", () => {
    for (const id of PLAN_ORDER) {
      const t = PLAN_LIMIT_TIERS[id];
      expect([t.agents, t.coders, t.builds]).toEqual([PLAN_LIMITS[id].agents, PLAN_LIMITS[id].coders, PLAN_LIMITS[id].builds]);
    }
  });

  it("does not sell hosted voice, which isn't live yet", () => {
    for (const t of Object.values(PLAN_LIMIT_TIERS)) {
      expect(t.extra).not.toMatch(/voice/i);
    }
  });

  it("browser session counts come from PLAN_LIMITS", () => {
    expect(PLAN_LIMIT_TIERS.business.extra).toContain(`${PLAN_LIMITS.business.browsers} browser sessions`);
    expect(PLAN_LIMIT_TIERS.scale.extra).toContain(`${PLAN_LIMITS.scale.browsers} browser sessions`);
  });
});
