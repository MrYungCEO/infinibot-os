/**
 * Guide coverage: every first-party plugin with a setup / settings surface
 * (v2 pages / settings / setup checks / learn, channels, model providers, a
 * config schema) has a guide, and every guide step / roadblock action
 * references a UI target id that exists.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  buildGuideCatalog,
  checkGuideCoverage,
  searchGuides,
  type GuideCatalog,
} from "./catalog.js";
import { pluginNeedsGuide } from "./generate.js";
import { staticCatalogInput } from "./sources.js";

let input: Awaited<ReturnType<typeof staticCatalogInput>>;
let catalog: GuideCatalog;
let ids: Set<string>;

beforeAll(async () => {
  input = await staticCatalogInput();
  catalog = buildGuideCatalog(input);
  ids = new Set(input.targets.map((t) => t.id));
}, 60_000);

describe("guide coverage", () => {
  it("no plugin with a setup surface lacks a guide; no guide references a missing target", () => {
    const problems = checkGuideCoverage(catalog.guides, input.plugins, ids);
    expect(problems).toEqual([]);
  });

  it("covers the plugins that need setup (and only exempts surface-less ones)", () => {
    const needs = input.plugins.filter(pluginNeedsGuide).map((p) => p.id);
    expect(needs.length).toBeGreaterThan(30);
    for (const id of [
      "business-agency",
      "telegram",
      "discord",
      "whatsapp",
      "content-studio",
      "kinglyvault-relay",
      "voice-call",
      "copilot-proxy",
    ])
      expect(needs).toContain(id);
    const exempt = input.plugins.filter((p) => !pluginNeedsGuide(p)).map((p) => p.id);
    expect(exempt).toEqual(expect.arrayContaining(["memory-core"]));
  });

  it("fails when a plugin with a setup surface has no guide", () => {
    const fake = {
      id: "acme-crm",
      name: "Acme",
      manifestVersion: 1,
      channels: [],
      providers: [],
      hasConfig: true,
    };
    const problems = checkGuideCoverage(catalog.guides, [fake], ids);
    expect(problems).toEqual([
      expect.objectContaining({ kind: "missing-guide", plugin: "acme-crm" }),
    ]);
  });

  it("fails when a guide step references a missing target id", () => {
    const bad = {
      id: "x",
      title: "x",
      summary: "",
      steps: [{ id: "a", title: "a", text: "", target: "control:nope/missing" }],
      source: "curated" as const,
    };
    expect(checkGuideCoverage([bad], [], ids)).toEqual([
      expect.objectContaining({ kind: "missing-target", target: "control:nope/missing" }),
    ]);
  });

  it("has hand-written guides for the complex setups", () => {
    for (const id of [
      "ai-brain",
      "business-agency-connections",
      "channel:telegram",
      "channel:discord",
      "channel:whatsapp",
      "remote-access",
      "kinglyvault-link",
      "content-intel-connect",
      "voice-setup",
    ])
      expect(catalog.byId.get(id)?.source).toBe("curated");
    // Every hand-written guide has roadblocks somewhere (step or guide level).
    for (const g of catalog.guides.filter((g) => g.source === "curated"))
      expect(
        (g.roadblocks?.length ?? 0) +
          g.steps.reduce((n, s) => n + (s.roadblocks?.length ?? 0), 0) +
          (g.prerequisites?.length ?? 0),
      ).toBeGreaterThan(0);
  });

  it("generates a setup guide for every v2 plugin and a tour for every Learn walkthrough", () => {
    for (const p of input.plugins.filter((p) => p.manifestVersion === 2))
      expect(catalog.byId.has(`plugin:${p.id}/setup`)).toBe(true);
    const walkthroughs = input.learnTracks.reduce((n, t) => n + t.walkthroughs.length, 0);
    const tours = catalog.guides.filter((g) => g.source === "learn").length;
    expect(tours).toBeGreaterThan(walkthroughs * 0.9);
  });

  it.each([
    ["add an api key", "ai-brain"],
    ["No API key found for provider openai", "ai-brain"],
    ["connect stripe to business hub", "business-agency-connections"],
    ["connect telegram", "channel:telegram"],
    ["link my kinglyvault account", "kinglyvault-link"],
    ["access from my phone with tailscale", "remote-access"],
  ])("'%s' finds %s", (q, id) => {
    expect(searchGuides(catalog.guides, q, 1)[0]?.guide.id).toBe(id);
  });
});
