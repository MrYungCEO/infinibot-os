import { describe, expect, it } from "vitest";
import { listGatewayMethods } from "./server-methods-list.js";
import { coreGatewayHandlers } from "./server-methods.js";

// The UI only calls a method its client.supports() sees in the hello's method list.
// account.plan.status was handled but not advertised, so the Plugins card read "Free"
// for Pro members (P0 2026-12-13).
describe("plan + backup RPCs are advertised to the UI", () => {
  const advertised = new Set(listGatewayMethods());
  for (const m of [
    "account.entitlements",
    "account.plan.status",
    "account.plan.refresh",
    "plugins.account.status",
    "plugins.entitlements.status",
    "backup.update.list",
    "backup.update.create",
    "backup.update.restore",
  ]) {
    it(`${m} is advertised and handled`, () => {
      expect(advertised.has(m)).toBe(true);
      expect(typeof (coreGatewayHandlers as Record<string, unknown>)[m]).toBe("function");
    });
  }
});
