import { describe, expect, it, vi } from "vitest";

import { buildStaticCoverage, lintManifests } from "../../scripts/ui-targets/ai-first-coverage.js";
import { CORE_ACTIONS } from "./core.js";
import { parsePluginUiContribution } from "./manifest.js";
import { fillTemplate, matchEntities, nestPath, validateParams, entityRows } from "./params.js";
import { renderScreenLine, wrapScreenContext } from "./prompt.js";
import { buildUiActions, searchUiActions } from "./registry.js";
import { runUiAction, type RunDeps } from "./run.js";
import type { UiActionSpec } from "./types.js";

const base = {
  pluginId: "demo",
  rpc: [
    { method: "demo.settings.set", scope: "write" },
    { method: "demo.status", scope: "read" },
  ],
  tools: ["demo_tool"],
  pages: [{ route: "/demo" }],
};

describe("contributes.ui lint", () => {
  it("accepts a well-formed block", () => {
    const r = parsePluginUiContribution(
      {
        targets: [
          { id: "plugin:demo/tab/x", title: "Demo › X", route: "/demo?tab={tab}", params: ["tab"] },
        ],
        actions: [{ id: "demo.set", title: "Set", rpc: "demo.settings.set", risk: "confirm" }],
      },
      base,
    );
    expect(typeof r).not.toBe("string");
    if (typeof r === "string") return;
    expect(r.actions[0]).toMatchObject({
      id: "demo.set",
      scope: "write",
      pluginId: "demo",
      risk: "confirm",
    });
    expect(r.targets[0]).toMatchObject({ pluginId: "demo", source: "plugin-manifest" });
  });
  it.each([
    [
      { actions: [{ id: "other.set", title: "x", rpc: "demo.settings.set" }] },
      /must start with "demo\."/,
    ],
    [
      { actions: [{ id: "demo.set", title: "x", rpc: "demo.nope" }] },
      /not declared in contributes.rpc/,
    ],
    [
      { actions: [{ id: "demo.set", title: "x", tool: "nope_tool" }] },
      /not declared in contributes.tools/,
    ],
    [{ actions: [{ id: "demo.set", title: "x" }] }, /exactly one of rpc \/ tool/],
    [
      { actions: [{ id: "demo.set", title: "x", rpc: "demo.settings.set", read: true }] },
      /read:true but/,
    ],
    [
      { targets: [{ id: "plugin:demo/a", title: "A", route: "/elsewhere" }] },
      /not one of the plugin's pages/,
    ],
    [{ targets: [{ id: "plugin:demo/a", title: "A", route: "/demo?x={x}" }] }, /placeholder \{x\}/],
    [{ targets: [{ id: "plugin:other/a", title: "A" }] }, /must start with "plugin:demo\/"/],
  ])("rejects %j", (ui, err) => {
    const r = parsePluginUiContribution(ui, base);
    expect(typeof r).toBe("string");
    expect(r as string).toMatch(err);
  });
  it("every first-party manifest passes", () => {
    expect(lintManifests().errors).toEqual([]);
  });
});

describe("params", () => {
  const rows = entityRows(
    {
      sources: [
        { id: "s1", name: "Gold VIP", account: { label: "Alex" } },
        { id: "s2", name: "Forex Group", account: { label: "Main" } },
      ],
    },
    { list: "sources", label: ["name", "account.label"] },
  );
  it("resolves names, 'both', and lists", () => {
    expect(matchEntities("Alex", rows)).toMatchObject({ ok: true, ids: ["s1"] });
    expect(matchEntities("both groups", rows)).toMatchObject({ ok: true, ids: ["s1", "s2"] });
    expect(matchEntities("gold vip and forex group", rows)).toMatchObject({
      ok: true,
      ids: ["s1", "s2"],
    });
    expect(matchEntities("nobody", rows).ok).toBe(false);
  });
  it("fills route templates and drops empty query params", () => {
    expect(fillTemplate("/agents?edit={id}&section={section}", { id: "co der" }, "route")).toBe(
      "/agents?edit=co+der",
    );
  });
  it("coerces booleans and checks enums", () => {
    const v = validateParams(
      {
        type: "object",
        properties: { on: { type: "boolean" }, theme: { type: "string", enum: ["dark", "light"] } },
        required: ["on"],
      },
      { on: "yes", theme: "DARK" },
    );
    expect(v).toEqual({ params: { on: true, theme: "dark" }, errors: [] });
    expect(
      validateParams(
        { type: "object", properties: { on: { type: "boolean" } }, required: ["on"] },
        {},
      ).errors,
    ).toEqual(['missing "on"']);
  });
  it("nests dotted paths", () => {
    expect(nestPath("management.breakevenAfterTp", 1)).toEqual({
      management: { breakevenAfterTp: 1 },
    });
  });
});

function deps(over: Partial<RunDeps> = {}): RunDeps & { calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = [];
  return {
    calls,
    callRpc: async (m, p) => {
      calls.push([m, p]);
      if (m === "demo.sources")
        return {
          sources: [
            { id: "a", name: "Alpha" },
            { id: "b", name: "Beta" },
          ],
        };
      return { ok: true };
    },
    callTool: (n, a) => {
      calls.push([`tool:${n}`, a]);
      return Promise.resolve({ content: [{ type: "text", text: JSON.stringify({ ok: true }) }] });
    },
    dispatchUi: async () => ({ ok: true }),
    gate: () => null,
    show: async (t) => ({ opened: true, target: t }),
    broadcast: vi.fn(),
    shared: false,
    ...over,
  };
}

const SETTING: UiActionSpec = {
  id: "demo.setting",
  title: "Change a setting",
  tool: "demo_tool",
  fixed: { action: "settings_set", scope: "source" },
  map: { source: "sourceId" },
  pathValueInto: "patch",
  params: {
    type: "object",
    properties: { source: { type: "string" }, path: { type: "string" }, value: { any: true } },
    required: ["source", "path", "value"],
  },
  entities: { source: { rpc: "demo.sources", list: "sources" } },
  fanOut: "source",
  target: "plugin:demo/source?source={source}",
  risk: "safe",
};

describe("runUiAction", () => {
  it("fans out over 'both', builds the nested patch, syncs and shows the result", async () => {
    const d = deps();
    const r = await runUiAction(SETTING, { source: "both", path: "skipPastTp1", value: true }, d);
    expect(r.ok).toBe(true);
    expect(r.runs).toBe(2);
    const toolCalls = d.calls.filter(([m]) => m === "tool:demo_tool").map(([, a]) => a);
    expect(toolCalls).toEqual([
      { action: "settings_set", scope: "source", sourceId: "a", patch: { skipPastTp1: true } },
      { action: "settings_set", scope: "source", sourceId: "b", patch: { skipPastTp1: true } },
    ]);
    expect(d.broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: "demo.setting", target: "plugin:demo/source?source=a" }),
    );
    expect(r.shown).toMatchObject({ opened: true });
  });
  it("holds risky actions for the owner's approval and never calls the backing", async () => {
    const d = deps({
      gate: () => ({ status: "approval_required", approvalId: "ap1", tellUser: "ok?" }),
    });
    const r = await runUiAction(
      { id: "demo.danger", title: "Delete it", rpc: "demo.settings.set", risk: "approval" },
      {},
      d,
    );
    expect(r).toMatchObject({ ok: false, status: "approval_required", approvalId: "ap1" });
    expect(d.calls.find(([m]) => m === "demo.settings.set")).toBeUndefined();
  });
  it("refuses owner-only actions in shared rooms", async () => {
    const r = await runUiAction(
      { id: "demo.x", title: "X", rpc: "demo.settings.set", ownerOnly: true },
      {},
      deps({ shared: true }),
    );
    expect(r).toMatchObject({ ok: false, code: "OWNER_ONLY" });
  });
  it("returns candidates when a name is ambiguous", async () => {
    const r = await runUiAction(SETTING, { source: "Gamma", path: "x", value: 1 }, deps());
    expect(r).toMatchObject({ ok: false, code: "AMBIGUOUS" });
  });
  it("dry-run records the call without running it", async () => {
    const d = deps({ dryRun: true });
    const r = await runUiAction(SETTING, { source: "Alpha", path: "a.b", value: 2 }, d);
    expect(r).toMatchObject({ ok: true, dryRun: true });
    expect(d.calls.find(([m]) => m === "tool:demo_tool")).toBeUndefined();
  });
  it("passes the copier's own pending-change approval through", async () => {
    const d = deps({
      callTool: () =>
        Promise.resolve({
          details: { ok: true, change: { id: "c1", status: "pending" }, tellUser: "waiting" },
        }),
    });
    const r = await runUiAction(
      SETTING,
      { source: "Alpha", path: "sizing.riskPercent", value: 5 },
      d,
    );
    expect(r).toMatchObject({ ok: false, status: "approval_required" });
  });
});

describe("registry + coverage", () => {
  it("core action ids are unique and dotted", () => {
    const ids = CORE_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][\w-]*(\.[\w-]+)+$/);
  });
  it("finds actions from natural language", () => {
    const actions = buildUiActions([]);
    expect(searchUiActions(actions, "turn on dark mode")[0]?.action.id).toBe("settings.theme");
    expect(searchUiActions(actions, "connect discord")[0]?.action.id).toBe("channels.connect");
    expect(searchUiActions(actions, "move my infinibot to another pc")[0]?.action.id).toBe(
      "transfer.move",
    );
  });
});

describe("screen line", () => {
  it("renders compactly and wraps for the agent only", () => {
    const line = renderScreenLine({
      route: "/infinitrade/copier",
      heading: "Signal Copier",
      tabs: ["Strategy"],
      state: { route: "Alex" },
      dialog: "Source settings",
    });
    expect(line).toBe(
      '[Screen: Signal Copier · /infinitrade/copier · tab Strategy · dialog "Source settings" · route=Alex]',
    );
    expect(wrapScreenContext(line)).toMatch(/^<screen_context>\[Screen:/);
  });
});

describe("expert lines under AI-first", () => {
  it("drops the 'let them change it themselves' rules", async () => {
    const { aiFirstExpertLines } = await import("./prompt.js");
    const out = aiFirstExpertLines([
      "Rules:",
      "- NEVER invent a UI path, button or setting. For any question … call `infinibot_help` {question} FIRST and use its breadcrumb and diagnosis verbatim.",
      "- After navigating, stop: do not scroll …",
      "- Owner-only settings (plugin agent access, permissions, API keys, enabling plugins) can't be changed by agents: offer to OPEN the page.",
      "- keep me",
    ]);
    expect(out.join("\n")).not.toMatch(/After navigating, stop|can't be changed by agents|FIRST/);
    expect(out).toContain("- keep me");
    expect(out.some((l) => l.includes("ui_navigate"))).toBe(true);
  });
});

describe("manifest actions keep every backing field", () => {
  it("pathValueInto survives parsing and builds the nested patch", async () => {
    const r = parsePluginUiContribution(
      {
        actions: [
          {
            id: "demo.setting",
            title: "Set",
            tool: "demo_tool",
            fixed: { action: "settings_set" },
            map: { source: "sourceId" },
            pathValueInto: "patch",
          },
        ],
      },
      base,
    );
    if (typeof r === "string") throw new Error(r);
    expect(r.actions[0]!.pathValueInto).toBe("patch");
    const d = deps();
    await runUiAction(r.actions[0]!, { source: "s1", path: "maxOpenTrades", value: 2 }, d);
    expect(d.calls.find(([m]) => m === "tool:demo_tool")?.[1]).toEqual({
      action: "settings_set",
      sourceId: "s1",
      patch: { maxOpenTrades: 2 },
    });
  });
  it("an empty diff is not success", async () => {
    const d = deps({
      callTool: () =>
        Promise.resolve({ details: { ok: true, status: "applied", change: { diff: [] } } }),
    });
    const r = await runUiAction({ id: "demo.s", title: "S", tool: "demo_tool" }, {}, d);
    expect(r).toMatchObject({ ok: false, code: "NO_CHANGE" });
  });
});
