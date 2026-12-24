import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { InfinibotState } from "../infinibot-knowledge/live-state.js";
import type { GuideCatalog } from "./catalog.js";
import { GuideEngine, evaluateProbe, type GuideEngineDeps } from "./engine.js";
import { enablePluginAction, secretAction } from "./roadblocks.js";
import type { GuideDef, GuideStepView } from "./types.js";

const GUIDE: GuideDef = {
  id: "copier",
  title: "Set up the copier",
  summary: "Connect broker, add source, test.",
  pluginId: "infinitrade",
  keywords: ["signal copier", "trade copier"],
  prerequisites: [
    {
      id: "on",
      title: "Infinitrade on",
      probe: { kind: "plugin-enabled", plugin: "infinitrade" },
      roadblock: {
        code: "plugin-disabled",
        title: "Infinitrade is off",
        fix: "Turn it on.",
        actions: [enablePluginAction("infinitrade", "Infinitrade")],
      },
    },
  ],
  steps: [
    {
      id: "broker",
      title: "Broker",
      target: "learn:infinitrade-connection",
      text: "Log in.",
      sensitive: true,
    },
    {
      id: "key",
      title: "Key",
      target: "control:apikeys/dialog/key",
      text: "Paste it.",
      check: { kind: "state", probe: { kind: "model-ready" } },
      roadblocks: [
        {
          code: "missing-key",
          title: "No key",
          fix: "Add one securely.",
          actions: [secretAction("openrouter")],
        },
      ],
    },
    {
      id: "add",
      title: "Add source",
      target: "control:infinitrade/copier/add-source",
      text: "Click it.",
      check: { kind: "click" },
    },
  ],
  source: "curated",
};

const OTHER: GuideDef = {
  id: "tg",
  title: "Connect Telegram",
  summary: "Bot token.",
  keywords: ["telegram"],
  steps: [{ id: "card", title: "Card", target: "control:channels/telegram", text: "Open it." }],
  source: "curated",
};

function state(over: Partial<InfinibotState> = {}): InfinibotState {
  return {
    at: 0,
    deployment: "local",
    plugins: [{ id: "infinitrade", name: "Infinitrade", enabled: true, status: "loaded" }],
    setup: [],
    models: { fallbacks: 0 },
    channels: { configured: [], telegram: { configured: false, ownerChat: false } },
    approvals: { telegram: { enabled: false } },
    voice: { configured: null },
    coders: null,
    solatrix: null,
    mainAgent: null,
    unavailable: {},
    ...over,
  };
}

function harness(
  opts: { st?: () => InfinibotState; store?: string; ns?: () => string | undefined } = {},
) {
  const pushes: Array<GuideStepView | null> = [];
  const secrets: string[] = [];
  let st = opts.st ?? (() => state());
  const catalog: GuideCatalog = {
    guides: [GUIDE, OTHER],
    byId: new Map([
      [GUIDE.id, GUIDE],
      [OTHER.id, OTHER],
    ]),
  };
  const deps: GuideEngineDeps = {
    catalog: async () => catalog,
    state: async () => st(),
    push: async (_s, v) => {
      pushes.push(v);
      return { ok: true, connId: "c1" };
    },
    requestSecret: async ({ action }) => {
      secrets.push(action.provider ?? action.secretName ?? "?");
      return { requestId: "ui_1" };
    },
    storePath: () => (opts.store ? join(opts.store, "guides", "sessions.json") : null),
    ns: opts.ns,
    pollMs: 10,
  };
  const engine = new GuideEngine(deps);
  return {
    engine,
    pushes,
    secrets,
    setState: (f: () => InfinibotState) => {
      st = f;
    },
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("GuideEngine", () => {
  it("starts by feature words and pushes step 1 with its callout", async () => {
    const h = harness();
    const r = (await h.engine.start({
      feature: "set up the signal copier",
      sessionKey: "agent:main:main",
      agentName: "Ash",
    })) as Record<string, any>;
    expect(r.ok).toBe(true);
    expect(r.session.guideId).toBe("copier");
    expect(r.session.step).toBe(1);
    expect(r.current.target).toBe("learn:infinitrade-connection");
    expect(r.current.sensitive).toBe(true);
    expect(r.say).toContain("Step 1 of 3");
    expect(r.next).toContain("guide_status");
    expect(h.pushes[0]?.stepId).toBe("broker");
    expect(h.pushes[0]?.total).toBe(3);
  });

  it("blocks on an unmet prerequisite with the fix + enable action, and retry clears it", async () => {
    const h = harness({
      st: () =>
        state({
          plugins: [{ id: "infinitrade", name: "Infinitrade", enabled: false, status: "disabled" }],
        }),
    });
    const r = (await h.engine.start({ guideId: "copier", sessionKey: "k" })) as Record<string, any>;
    expect(r.session.status).toBe("blocked");
    expect(r.roadblock.code).toBe("plugin-disabled");
    expect(r.roadblock.actions[0].kind).toBe("enable_plugin");
    expect(r.roadblock.actions[0].tool.args.target).toBe("plugin:infinitrade/enable");
    expect(h.pushes[0]?.roadblock?.title).toBe("Infinitrade is off");
    expect(r.next).toContain("roadblock.actions[0].tool");
    // Next doesn't move while still blocked.
    const n = (await h.engine.advance({ sessionKey: "k", action: "next" })) as Record<string, any>;
    expect(n.waiting).toBe(true);
    expect(n.session.step).toBe(1);
    h.setState(() => state());
    const rt = (await h.engine.advance({ sessionKey: "k", action: "retry" })) as Record<
      string,
      any
    >;
    expect(rt.session.status).toBe("running");
    expect(rt.roadblock).toBeUndefined();
  });

  it("a locked paid plugin blocks with the purchase fix (KinglyVault), not just the switch", async () => {
    const h = harness({
      st: () =>
        state({
          plugins: [
            {
              id: "infinitrade",
              name: "Infinitrade",
              enabled: false,
              status: "disabled",
              error:
                "Paid plugin ($49). Buy it on KinglyVault or restore a purchase to turn it on.",
            },
          ],
        }),
    });
    const r = (await h.engine.start({ guideId: "copier", sessionKey: "k" })) as Record<string, any>;
    expect(r.roadblock.code).toBe("plan-gate");
    expect(r.roadblock.fix).toContain("Paid plugin ($49)");
    expect(r.roadblock.actions[0]).toMatchObject({
      kind: "open_target",
      tool: { name: "guide_start", args: { guideId: "kinglyvault-link" } },
    });
    expect(r.roadblock.actions.some((a: { kind: string }) => a.kind === "enable_plugin")).toBe(
      true,
    );
  });

  it("gateway checks gate Next; force moves on; client complete advances", async () => {
    const h = harness({
      st: () =>
        state({
          setup: [
            { id: "models", title: "Model provider", state: "missing", reason: "No API key" },
          ],
        }),
    });
    await h.engine.start({ guideId: "copier", sessionKey: "k" });
    await h.engine.advance({ sessionKey: "k", action: "next" }); // manual step 1 → 2
    const w = (await h.engine.advance({ sessionKey: "k", action: "next" })) as Record<string, any>;
    expect(w.waiting).toBe(true);
    expect(w.check.ok).toBe(false);
    expect(w.check.detail).toBe("No API key");
    const f = (await h.engine.advance({ sessionKey: "k", action: "next", force: true })) as Record<
      string,
      any
    >;
    expect(f.session.step).toBe(3);
    // A stale completion (old index) is ignored; the right one finishes the guide.
    const stale = (await h.engine.advance({
      sessionKey: "k",
      action: "complete",
      by: "user",
      index: 0,
    })) as Record<string, any>;
    expect(stale.note).toContain("stale");
    const done = (await h.engine.advance({
      sessionKey: "k",
      action: "complete",
      by: "user",
      index: 2,
    })) as Record<string, any>;
    expect(done.finished).toBe(true);
    expect(done.session.status).toBe("done");
    expect(h.pushes.at(-1)).toBeNull();
    expect(done.session.completed).toEqual(["broker", "key", "add"]);
  });

  it("back / skip / goto / exit", async () => {
    const h = harness();
    await h.engine.start({ guideId: "copier", sessionKey: "k" });
    let r = (await h.engine.advance({ sessionKey: "k", action: "skip" })) as Record<string, any>;
    expect(r.session.step).toBe(2);
    expect(r.session.skipped).toEqual(["broker"]);
    r = await h.engine.advance({ sessionKey: "k", action: "back" });
    expect(r.session.step).toBe(1);
    r = await h.engine.advance({ sessionKey: "k", action: "goto", step: "add" });
    expect(r.session.step).toBe(3);
    r = await h.engine.advance({ sessionKey: "k", action: "exit", by: "user" });
    expect(r.session.status).toBe("exited");
    expect(r.session.lastUserEvent.event).toBe("exit");
    expect(h.pushes.at(-1)).toBeNull();
  });

  it("roadblock classifies the error, prefers the step's fix and runs request_secret", async () => {
    const h = harness();
    await h.engine.start({ guideId: "copier", sessionKey: "k", step: "key" });
    const r = (await h.engine.advance({
      sessionKey: "k",
      action: "roadblock",
      error: "No API key found for provider openrouter",
    })) as Record<string, any>;
    expect(r.session.status).toBe("blocked");
    expect(r.roadblock.code).toBe("missing-key");
    expect(r.roadblock.fix).toBe("Add one securely.");
    expect(r.roadblock.actions[0]).toMatchObject({
      kind: "request_secret",
      tool: { name: "request_secret", args: { provider: "openrouter" } },
    });
    expect(h.pushes.at(-1)?.roadblock?.code).toBe("missing-key");
    const a = (await h.engine.advance({
      sessionKey: "k",
      action: "action",
      actionId: "secret:openrouter",
      by: "user",
    })) as Record<string, any>;
    expect(h.secrets).toEqual(["openrouter"]);
    expect(a.secretRequest.requestId).toBe("ui_1");
  });

  it("guide_status wait long-polls and auto-advances when the gateway check passes", async () => {
    let ready = false;
    const h = harness({
      st: () =>
        state({
          setup: ready
            ? []
            : [{ id: "models", title: "Model", state: "missing", reason: "No key" }],
        }),
    });
    await h.engine.start({ guideId: "copier", sessionKey: "k", step: 2 });
    setTimeout(() => {
      ready = true;
    }, 30);
    const r = (await h.engine.status({ sessionKey: "k", waitSec: 2 })) as Record<string, any>;
    expect(r.changed).toBe(true);
    expect(r.session.step).toBe(3);
    expect(r.session.completed).toContain("key");
  });

  it("status wait returns when the user presses a button", async () => {
    const h = harness();
    const s = (await h.engine.start({ guideId: "copier", sessionKey: "k" })) as Record<string, any>;
    setTimeout(
      () => void h.engine.advance({ sessionId: s.session.id, action: "next", by: "user" }),
      20,
    );
    const t0 = Date.now();
    const r = (await h.engine.status({ sessionKey: "k", waitSec: 5 })) as Record<string, any>;
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r.session.step).toBe(2);
    expect(r.session.lastUserEvent.event).toBe("next");
  });

  it("persists sessions and resumes on the same step after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-guides-"));
    dirs.push(dir);
    const a = harness({ store: dir });
    const s = (await a.engine.start({ guideId: "copier", sessionKey: "k" })) as Record<string, any>;
    await a.engine.advance({ sessionKey: "k", action: "next" });
    const b = harness({ store: dir });
    const r = (await b.engine.reshow({ sessionId: s.session.id, connId: "c9" })) as Record<
      string,
      any
    >;
    expect(r.active).toBe(true);
    expect(r.session.step).toBe(2);
    expect(b.pushes[0]?.stepId).toBe("key");
  });

  it("a new guide replaces the agent's running one; sessions never cross tenants", async () => {
    let ns = "tenant-a";
    const h = harness({ ns: () => ns });
    const first = (await h.engine.start({ guideId: "copier", sessionKey: "k" })) as Record<
      string,
      any
    >;
    await h.engine.start({ guideId: "tg", sessionKey: "k" });
    expect(h.engine.find({ sessionId: first.session.id })?.status).toBe("exited");
    ns = "tenant-b";
    expect(h.engine.find({ sessionKey: "k", anyRunning: true })).toBeNull();
    const r = (await h.engine.status({ sessionKey: "k" })) as Record<string, any>;
    expect(r.code).toBe("NO_GUIDE");
  });

  it("ambiguous or unknown features return candidates instead of guessing", async () => {
    const h = harness();
    const r = (await h.engine.start({ feature: "quantum flux capacitor" })) as Record<string, any>;
    expect(r.ok).toBe(false);
    expect(r.error).toContain("No guide matches");
  });
});

describe("step UX", () => {
  it("a page step's own route check waits for Next; request_secret parks the callout", async () => {
    const { defaultCheck } = await import("./types.js");
    expect(
      defaultCheck({ target: "page:apikeys", check: { kind: "route", route: "/apikeys" } }),
    ).toEqual({ kind: "manual" });
    expect(
      defaultCheck({ target: "nav:sidebar/apikeys", check: { kind: "route", route: "/apikeys" } })
        .kind,
    ).toBe("route");
    const h = harness();
    await h.engine.start({ guideId: "copier", sessionKey: "k", step: "key" });
    await h.engine.advance({
      sessionKey: "k",
      action: "roadblock",
      error: "No API key found for provider anthropic",
    });
    const r = (await h.engine.advance({
      sessionKey: "k",
      action: "roadblock",
      error: "No API key found for provider anthropic",
    })) as Record<string, any>;
    expect(r.roadblock.actions[0]).toMatchObject({
      kind: "request_secret",
      id: "secret:anthropic",
    });
    await h.engine.advance({
      sessionKey: "k",
      action: "action",
      actionId: "secret:anthropic",
      by: "user",
    });
    expect(h.secrets).toEqual(["anthropic"]);
    expect(h.pushes.at(-1)?.parked).toBe("secret");
    await h.engine.advance({ sessionKey: "k", action: "retry", by: "system" });
    expect(h.pushes.at(-1)?.parked).toBeUndefined();
    expect(h.pushes.at(-1)?.roadblock).toBeUndefined();
  });
});

describe("evaluateProbe", () => {
  it("covers plugin, setup, channel, config and rpc probes", async () => {
    const st = state({
      channels: { configured: ["telegram"], telegram: { configured: true, ownerChat: true } },
    });
    expect(
      (await evaluateProbe({ kind: "plugin-enabled", plugin: "infinitrade" }, { state: st })).ok,
    ).toBe(true);
    expect(
      (await evaluateProbe({ kind: "plugin-enabled", plugin: "flypic" }, { state: st })).ok,
    ).toBe(false);
    expect(
      (await evaluateProbe({ kind: "channel-configured", channel: "telegram" }, { state: st })).ok,
    ).toBe(true);
    expect((await evaluateProbe({ kind: "setup-ready", check: "voice" }, { state: st })).ok).toBe(
      true,
    );
    expect((await evaluateProbe({ kind: "model-ready" }, { state: null })).ok).toBeNull();
    expect(
      (
        await evaluateProbe(
          { kind: "config", path: "gateway.port" },
          { state: st, config: () => ({ gateway: { port: 1 } }) },
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await evaluateProbe(
          { kind: "config", path: "channels.telegram.botToken" },
          { state: st, config: () => ({}) },
        )
      ).ok,
    ).toBeNull();
    const rpc = async () => ({ broker: { connected: true } });
    expect(
      (
        await evaluateProbe(
          { kind: "rpc", method: "x.status", path: "broker.connected" },
          { state: st, rpc },
        )
      ).ok,
    ).toBe(true);
  });
});
