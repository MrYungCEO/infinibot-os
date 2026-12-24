import { describe, expect, it } from "vitest";

import { groupByPluginKind, pluginKindFor } from "./nav-plugin-groups";

describe("Plugins sub-categories (derived from plugin metadata)", () => {
  it.each([
    [{ id: "infinitrade", name: "Infinitrade", description: "Trading desk for TradeLocker and MetaTrader 5 accounts" }, "trading"],
    [{ id: "solatrix", name: "Solatrix", description: "Solana wallets and copy trading" }, "trading"],
    [{ id: "omniclinic", name: "OmniClinic", description: "Medical research databases for your clinic" }, "health"],
    [{ id: "business-agency", name: "Business & Agency", description: "CRM, clients, pipeline" }, "business"],
    [{ id: "flypic", name: "FlyPic", description: "Generate images and video" }, "content"],
    [{ id: "solidcraft", name: "SolidCraft", description: "Parametric 3D CAD over MCP" }, "other"],
  ] as const)("%o → %s", (meta, kind) => {
    expect(pluginKindFor(meta)).toBe(kind);
  });

  it("groups in fixed order and drops empty kinds", () => {
    const g = groupByPluginKind(["a", "b", "c"], (x) => (x === "a" ? "other" : "trading"));
    expect(g.map((k) => [k.label, k.items])).toEqual([
      ["Trading", ["b", "c"]],
      ["Other", ["a"]],
    ]);
  });
});
