import { describe, expect, it } from "vitest";

import { defaultSettings } from "../src/defaults.js";
import type { StatusResponse } from "../src/contract.js";
import { checkCounts, compact, featureStage, groupChecks, modeLabel, parseIdList, parseList, parseStep, slaLabel, sparkPoints, stepStates, weightTotal, withStep } from "./logic.js";

const status = (patch: Partial<StatusResponse["connection"]> = {}) =>
  ({ mode: "setup", paused: false, connection: { tokenConfigured: false, ...patch } }) as unknown as StatusResponse;

describe("community wizard logic", () => {
  it("parses and writes ?step= (8 steps)", () => {
    expect(parseStep("?step=4")).toBe(4);
    expect(parseStep("?step=8")).toBe(8);
    expect(parseStep("?step=9")).toBeNull();
    expect(parseStep("?step=x")).toBeNull();
    expect(parseStep("")).toBeNull();
    expect(withStep("http://h/community?a=1", 3)).toBe("/community?a=1&step=3");
    expect(withStep("http://h/community?step=3", null)).toBe("/community");
  });

  it("marks steps done from saved settings", () => {
    const s = defaultSettings();
    expect(stepStates(s, status(), 1)).toEqual(["current", ...Array(7).fill("todo")]);
    const features = { ...s.features!, greeting: { on: true, live: true, test: null } };
    const s2 = { ...s, guildId: "1", setupStep: 7, mode: "shadow" as const, features };
    const st = stepStates(s2, status({ tokenConfigured: true }), 7);
    expect(st.slice(0, 6)).toEqual(["done", "done", "done", "done", "done", "done"]);
    expect(st[6]).toBe("current");
    expect(st[7]).toBe("done");
  });

  it("feature stages, status label and checklist grouping", () => {
    const f = defaultSettings().features!;
    expect(featureStage(f.greeting)).toBe("test");
    expect(featureStage(f.campaigns)).toBe("off");
    expect(featureStage({ on: true, live: true, test: null })).toBe("live");
    expect(modeLabel({ mode: "shadow", paused: false, features: f }).label).toBe("Test mode");
    expect(modeLabel({ mode: "shadow", paused: false, features: { ...f, greeting: { on: true, live: true, test: null } } }).label).toBe("1 of 3 live");
    expect(modeLabel({ mode: "setup", paused: false, features: f }).label).toBe("Setting up");
    const items = [
      { group: "roles" as const, id: "r", label: "R", state: "ok" as const, detail: "" },
      { group: "bot" as const, id: "a", label: "A", state: "ok" as const, detail: "" },
      { group: "bot" as const, id: "b", label: "B", state: "fail" as const, detail: "" },
    ];
    expect(groupChecks(items).map((g) => [g.group, g.items.map((i) => i.id)])).toEqual([["bot", ["b", "a"]], ["roles", ["r"]]]);
    expect(checkCounts(items)).toEqual({ ok: 2, warn: 0, fail: 1 });
  });

  it("formats weights, SLA, mode, numbers and lists", () => {
    expect(weightTotal(defaultSettings().questions)).toBe(100);
    expect(slaLabel(null).text).toBe("—");
    expect(slaLabel(1_000 + 4 * 60_000 + 12_000, 1_000)).toEqual({ text: "04:12", late: false });
    expect(slaLabel(1_000, 1_000 + 3 * 60_000)).toEqual({ text: "late 3m", late: true });
    expect(modeLabel({ mode: "live", paused: true }).tone).toBe("paused");
    expect(modeLabel({ mode: "shadow", paused: false }).label).toBe("Shadow");
    expect(modeLabel({ mode: "shadow", paused: false, liveModules: ["greeting"] }).label).toBe("Shadow · Welcome greeting live");
    expect(modeLabel({ mode: "shadow", paused: true, liveModules: ["greeting"] }).label).toBe("Paused");
    expect(compact(15204)).toBe("15.2k");
    expect(compact(null)).toBe("—");
    expect(parseList("a, b\nb\n\n c")).toEqual(["a", "b", "c"]);
    expect(sparkPoints([0, 5, 10], 100, 10)).toBe("0.0,10.0 50.0,5.0 100.0,0.0");
  });
});

describe("1:1 guide panel logic", () => {
  it("parseIdList keeps Discord ids only, de-duplicated", () => {
    expect(parseIdList("123456, 123456 abc 9\n7890123")).toEqual(["123456", "7890123"]);
    expect(parseIdList("")).toEqual([]);
  });

  it("the mode pill shows the guide module when it is live in Shadow", () => {
    expect(modeLabel({ mode: "shadow", paused: false, liveModules: ["guide"] }).label).toBe("Shadow · 1:1 guide threads live");
  });

  it("guide defaults are OFF in fresh settings", () => {
    expect(defaultSettings().guide?.mode).toBe("off");
  });
});
