import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { collectStaticSources } from "../../scripts/ui-targets/gen-ui-targets.js";
import {
  handleGuideAction,
  resetUiGuideStateForTests,
  type GuideDeps,
} from "../gateway/ui-guide.js";
import { toolCallTimeoutMs } from "../mcp/infinibot-adapter.js";
import { REQUIRED_SUBAGENT_TOOL_ALLOW } from "../agents/pi-tools.policy.js";
import { TOOL_GROUPS } from "../agents/tool-policy.js";
import {
  resetUiTargetRegistryForTests,
  setUiTargetSourcesProvider,
} from "../ui-targets/registry.js";
import { GUIDE_TOOLS } from "../verification/tool-names.js";
import { buildGuideCatalog, type GuideCatalog } from "./catalog.js";
import { GuideEngine } from "./engine.js";
import { staticCatalogInput } from "./sources.js";
import { GUIDE_TOOL_NAMES, createGuideTools } from "./tools.js";
import type { GuideStepView } from "./types.js";

let catalog: GuideCatalog;

beforeEach(async () => {
  catalog ??= buildGuideCatalog(await staticCatalogInput());
}, 60_000);

function tools(pushes: Array<GuideStepView | null> = []) {
  const engine = new GuideEngine({
    catalog: async () => catalog,
    state: async () => null,
    push: async (_s, v) => {
      pushes.push(v);
      return { ok: true };
    },
  });
  const list = createGuideTools({
    agentSessionKey: "agent:main:mcp:claude",
    agentName: "Claude",
    deps: {
      engine: () => engine,
      catalog: async () => catalog,
      searchTargets: async (q) =>
        q.includes("api key") ? [{ id: "page:apikeys", title: "API keys", route: "/apikeys" }] : [],
      knowledge: (q) =>
        q.includes("api key")
          ? [
              {
                id: "page:apikeys",
                title: "API keys",
                breadcrumb: ["Home", "API keys"],
                route: "/apikeys",
                targets: ["page:apikeys", "control:apikeys/add"],
                summary: "Keys.",
              },
            ]
          : [],
    },
  });
  const by = Object.fromEntries(list.map((t) => [t.name, t]));
  const call = async (name: string, args: Record<string, unknown>) =>
    ((await by[name]!.execute("t", args as never)) as { details: Record<string, any> }).details;
  return { list, call, engine, pushes };
}

describe("guide tools", () => {
  it("are the documented tools, in every allow list and the ui group", () => {
    const { list } = tools();
    expect(list.map((t) => t.name)).toEqual([...GUIDE_TOOL_NAMES]);
    // The shared allow-list group also carries the AI-first registry reads (ui_navigate, ...).
    expect([...GUIDE_TOOLS].slice(0, GUIDE_TOOL_NAMES.length)).toEqual([...GUIDE_TOOL_NAMES]);
    for (const n of GUIDE_TOOL_NAMES) {
      expect(REQUIRED_SUBAGENT_TOOL_ALLOW).toContain(n);
      expect(TOOL_GROUPS["group:ui"]).toContain(n);
    }
  });

  it("guide_list filters by words and plugin", async () => {
    const { call } = tools();
    const r = await call("guide_list", { query: "connect stripe to business hub" });
    expect(r.guides[0].id).toBe("business-agency-connections");
    const p = await call("guide_list", { plugin: "business-agency" });
    expect(p.guides.map((g: { id: string }) => g.id)).toContain("business-agency-connections");
    expect(p.guides.every((g: { kind: string }) => g.kind === "setup")).toBe(true);
  });

  it("guide_start → guide_status → guide_advance roadblock → retry, all through the tools", async () => {
    const { call, pushes } = tools();
    const s = await call("guide_start", { feature: "add an API key" });
    expect(s.session.guideId).toBe("ai-brain");
    expect(s.current.target).toBe("page:apikeys");
    expect(pushes[0]?.guideTitle).toContain("AI brain");
    const st = await call("guide_status", {});
    expect(st.session.step).toBe(1);
    const n = await call("guide_advance", { action: "next" });
    expect(n.session.step).toBe(2);
    const rb = await call("guide_advance", {
      action: "roadblock",
      error: "No API key found for provider anthropic",
    });
    expect(rb.roadblock.code).toBe("missing-key");
    expect(
      rb.roadblock.actions.some(
        (a: { tool?: { name: string } }) => a.tool?.name === "request_secret",
      ),
    ).toBe(true);
    expect(pushes.at(-1)?.roadblock?.code).toBe("missing-key");
    const rt = await call("guide_advance", { action: "retry" });
    expect(rt.session.status).toBe("running");
    const bad = await call("guide_advance", { action: "jump" });
    expect(bad.ok).toBe(false);
  });

  it("ui_locate returns the place, target ids and the guide", async () => {
    const { call } = tools();
    const r = await call("ui_locate", { question: "where do I add an api key" });
    expect(r.place.breadcrumb).toBe("Home › API keys");
    expect(r.highlight.args.target).toBe("page:apikeys");
    expect(r.startGuide.args.guideId).toBe("ai-brain");
  });

  it("MCP: guide_status gets a timeout that outlasts its wait", () => {
    expect(toolCallTimeoutMs("guide_status", { wait: 120 })).toBe(150_000);
    expect(toolCallTimeoutMs("guide_status", { wait: 9999 })).toBe(330_000);
  });
});

describe("ui_control session_step / session_clear", () => {
  beforeEach(() => {
    resetUiGuideStateForTests();
    const src = collectStaticSources();
    setUiTargetSourcesProvider(async () => ({
      ...src,
      cloud: false,
      plugins: src.plugins.map((p) => ({ ...p, enabled: true, status: "loaded" })),
    }));
  });
  afterEach(() => resetUiTargetRegistryForTests());

  function deps(reply: (action: string) => { ok: boolean; error?: string }) {
    const sent: Array<{ action: string; args: Record<string, unknown>; connId: string }> = [];
    const d: GuideDeps = {
      uiClients: () => [{ connId: "c1" }, { connId: "c2" }],
      resolveCodename: () => undefined,
      codenameOf: () => undefined,
      dispatch: async (_view, action, args, connId) => {
        sent.push({ action, args, connId });
        return { ...reply(action), payload: {} };
      },
    };
    return { d, sent };
  }

  const view = {
    sessionId: "g1",
    guideId: "ai-brain",
    guideTitle: "AI brain",
    index: 1,
    total: 6,
    stepId: "add",
    title: "Add a key",
    text: "Click + Add Key.",
    target: "control:apikeys/add",
    check: { kind: "click" },
  };

  it("resolves the step's target into a plan and sends session-step with the view", async () => {
    const { d, sent } = deps(() => ({ ok: true }));
    const r = await handleGuideAction({ action: "session_step", args: { view }, connId: "c2" }, d);
    expect(r.ok).toBe(true);
    expect(sent[0]).toMatchObject({ action: "session-step", connId: "c2" });
    expect((sent[0]!.args.plan as { targetId: string }).targetId).toBe("control:apikeys/add");
    expect(r.connIds).toEqual(["c2"]);
  });

  it("a stale connId falls back to the active tab; an old bundle gets a plain highlight", async () => {
    const { d, sent } = deps((a) =>
      a === "session-step" ? { ok: false, error: "unknown action: session-step" } : { ok: true },
    );
    const r = await handleGuideAction(
      { action: "session_step", args: { view }, connId: "gone" },
      d,
    );
    expect(r.fallback).toBe(true);
    expect(sent.map((s) => s.action)).toEqual(["session-step", "highlight"]);
    expect(String(sent[1]!.args.text)).toContain("Step 2/6");
    expect(sent[1]!.args.durationMs).toBe(0);
  });

  it("session_clear clears (falls back to clear on old bundles)", async () => {
    const { d, sent } = deps((a) =>
      a === "session-clear" ? { ok: false, error: "unknown action: session-clear" } : { ok: true },
    );
    await handleGuideAction({ action: "session_clear", args: { sessionId: "g1" } }, d);
    expect(sent.map((s) => s.action)).toEqual(["session-clear", "clear"]);
  });
});
