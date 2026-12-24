import { describe, expect, it } from "vitest";

import { diagnoseRoadblock } from "./roadblocks.js";

describe("diagnoseRoadblock", () => {
  it.each([
    ["No API key found for provider anthropic", "missing-key"],
    ["401 Unauthorized: invalid_api_key", "invalid-key"],
    ["OAuth error: redirect_uri_mismatch", "oauth-error"],
    ["TradeLocker login failed: invalid credentials", "broker-login"],
    ["403 Forbidden — gated:orders not granted", "permission"],
    ["This feature requires a Pro plan — upgrade", "plan-gate"],
    ["plugin is disabled", "plugin-disabled"],
    ["connect ECONNREFUSED 127.0.0.1:3011", "network"],
    ["429 Too Many Requests", "rate-limit"],
    ["No InfiniBot window is open for this user", "element-missing"],
  ])("%s → %s", (error, code) => {
    expect(diagnoseRoadblock({ error }).code).toBe(code);
  });

  it("offers the named provider's secure key form for a missing key", () => {
    const d = diagnoseRoadblock({ error: "No API key found for provider anthropic" });
    expect(d.actions[0]).toMatchObject({
      kind: "request_secret",
      provider: "anthropic",
      tool: { name: "request_secret" },
    });
    expect(d.actions.some((a) => a.kind === "retry")).toBe(true);
  });

  it("plan gates open plans; plugin off offers the On/off switch", () => {
    expect(diagnoseRoadblock({ error: "upgrade required" }).actions[0]?.kind).toBe("open_plans");
    const off = diagnoseRoadblock({
      code: "plugin-disabled",
      guide: { pluginId: "flypic", title: "FlyPic" },
    });
    expect(off.actions[0]).toMatchObject({ kind: "enable_plugin", target: "plugin:flypic/enable" });
  });

  it("unknown errors still give a next step", () => {
    const d = diagnoseRoadblock({ error: "zzz" });
    expect(d.code).toBe("unknown");
    expect(d.actions[0]?.kind).toBe("retry");
  });
});
