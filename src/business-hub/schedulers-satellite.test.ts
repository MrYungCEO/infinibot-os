import { describe, expect, it } from "vitest";
import { businessHubSchedulersEnabled } from "./plugin-runtime.js";

describe("business hub schedulers on federation satellites", () => {
  it("run on the master, not on a satellite holding a replica (no double sends)", () => {
    expect(businessHubSchedulersEnabled({}, "master")).toBe(true);
    expect(businessHubSchedulersEnabled({}, undefined)).toBe(true);
    expect(businessHubSchedulersEnabled({}, "satellite")).toBe(false);
  });
  it("env overrides both ways", () => {
    expect(
      businessHubSchedulersEnabled({ INFINIBOT_BUSINESS_HUB_SCHEDULERS: "1" }, "satellite"),
    ).toBe(true);
    expect(businessHubSchedulersEnabled({ INFINIBOT_BUSINESS_HUB_SCHEDULERS: "0" }, "master")).toBe(
      false,
    );
  });
});
