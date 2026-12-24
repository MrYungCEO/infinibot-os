import type { AssistantMessage } from "@mariozechner/pi-ai";
import { beforeEach, describe, expect, it } from "vitest";

import { createFakeDesktopAdapter } from "../../desktop/control/test-helpers.js";
import { DEFAULT_DESKTOP_VOICE_SETTINGS } from "../../desktop/screen-map.js";
import { clearLastWindowsForTests } from "../../desktop/voice-desktop/execute.js";
import { runLeanDesktopDelegate } from "./voice-desktop-delegate.js";
import {
  clearDesktopFastCachesForTests,
  DESKTOP_STEPS_TOOL,
  insetIntoScreen,
  NOT_SIMPLE_TOOL,
  runVoiceDesktopFastPath,
  setComplexDesktopHandler,
  stepsFromBrain,
} from "./voice-desktop-fastpath.js";
import { runFastVoiceTurn, type FastModelHandle, type FastTurnDeps } from "./voice-fast-turn.js";
import type { VoiceLlmTurnRequest } from "./voice-llm-turn.js";
import { clearVoiceRoutesForTests } from "./voice-route.js";

beforeEach(() => {
  clearLastWindowsForTests();
  clearDesktopFastCachesForTests();
  clearVoiceRoutesForTests();
  setComplexDesktopHandler(null);
});

const settings = () => DEFAULT_DESKTOP_VOICE_SETTINGS;

describe("runVoiceDesktopFastPath", () => {
  it("does a simple command with no model call", async () => {
    const a = createFakeDesktopAdapter({ windows: [], launchApp: "google-chrome" });
    let brainCalls = 0;
    const published: unknown[] = [];
    let gated = 0;
    const out = await runVoiceDesktopFastPath(
      { text: "Open Google Calendar in Chrome.", sessionKey: "s1" },
      {
        adapter: async () => a,
        settings,
        brain: async () => {
          brainCalls++;
          return null;
        },
        publish: (ev) => published.push(ev),
        gate: async () => {
          gated++;
        },
      },
    );
    expect(out).toMatchObject({ kind: "spoken", status: "done", via: "parser" });
    expect(brainCalls).toBe(0);
    expect(gated).toBe(1);
    expect(published).toHaveLength(2);
  });

  it("ignores ordinary speech (null → the normal voice turn)", async () => {
    const a = createFakeDesktopAdapter();
    for (const text of ["how's it going", "close the deal with Acme", "what's on my calendar"]) {
      expect(
        await runVoiceDesktopFastPath(
          { text, sessionKey: "s" },
          { adapter: async () => a, settings },
        ),
      ).toBeNull();
    }
    expect(a.calls).toEqual([]);
  });

  it("uses the brain's tiny schema when the parser can't split it", async () => {
    const a = createFakeDesktopAdapter({
      windows: [
        { id: "0x1", app: "google-chrome", title: "Gmail", monitorId: "HDMI-A-5", focused: true },
      ],
    });
    let seenTools: string[] = [];
    const out = await runVoiceDesktopFastPath(
      { text: "can chrome move over onto the asus", sessionKey: "s" },
      {
        adapter: async () => a,
        settings,
        brain: async (ctx) => {
          seenTools = (ctx.tools ?? []).map((t) => t.name);
          expect(ctx.systemPrompt).toContain("Screen 2 = ASUS VG289 (DP-3)");
          return {
            tool: DESKTOP_STEPS_TOOL,
            args: { steps: [{ action: "move", target: "chrome", screen: "asus" }] },
          };
        },
      },
    );
    expect(seenTools).toEqual([DESKTOP_STEPS_TOOL, NOT_SIMPLE_TOOL]);
    expect(out).toMatchObject({ kind: "spoken", via: "brain", say: "Moved Gmail to Screen 2." });
  });

  it("routes in-app work to the operator hook, else the lean delegate", async () => {
    const a = createFakeDesktopAdapter();
    const deps = { adapter: async () => a, settings };
    expect(
      await runVoiceDesktopFastPath(
        { text: "click the sign in button in chrome", sessionKey: "s" },
        deps,
      ),
    ).toMatchObject({
      kind: "delegate",
      profile: "desktop-windows",
    });
    const taken: string[] = [];
    setComplexDesktopHandler((p) => {
      taken.push(p.text);
      return true;
    });
    expect(
      await runVoiceDesktopFastPath(
        { text: "click the sign in button in chrome", sessionKey: "s" },
        deps,
      ),
    ).toMatchObject({
      kind: "delegate",
      profile: "desktop-operator",
    });
    expect(taken).toHaveLength(1);
  });

  it("can be switched off", async () => {
    const a = createFakeDesktopAdapter();
    expect(
      await runVoiceDesktopFastPath(
        { text: "maximize it", sessionKey: "s" },
        {
          adapter: async () => a,
          settings: () => ({ ...DEFAULT_DESKTOP_VOICE_SETTINGS, fastPath: false }),
        },
      ),
    ).toBeNull();
  });

  it("validates brain steps", () => {
    expect(stepsFromBrain({ steps: [{ action: "explode" }] })).toBeNull();
    expect(stepsFromBrain({ steps: [{ action: "move", target: "it" }] })).toBeNull();
    expect(stepsFromBrain({ steps: [{ action: "maximize", target: "that" }] })).toEqual([
      { action: "maximize", target: { kind: "it" } },
    ]);
  });
});

// ── inside the real voice turn ────────────────────────────────────────────────

const handle = {
  ref: "fake/basalt",
  model: { id: "basalt", provider: "fake", api: "openai-completions" },
  apiKey: "k",
} as unknown as FastModelHandle;

const ownerReq = (message: string, spoken: string[]): VoiceLlmTurnRequest => ({
  agentId: "infinibot-manager",
  backend: "gateway",
  mode: "auto",
  message,
  callKey: "local-call-1",
  provider: "local",
  callerIsOwner: true,
  onDelta: (t) => spoken.push(t),
});

function turnDeps(
  a: ReturnType<typeof createFakeDesktopAdapter>,
  delegations: unknown[] = [],
): FastTurnDeps {
  return {
    resolveModel: async () => handle,
    persona: () => "",
    tools: async () => [],
    stream: async function* () {
      throw new Error("the fast model must not be called for a desktop command");
    },
    delegate: async (p) => {
      delegations.push(p);
      return { taskId: "vt1", sessionKey: "x", done: Promise.resolve() } as never;
    },
    chatSessionKey: async () => undefined,
    desktop: { adapter: async () => a, settings, publish: () => {} },
  };
}

describe("runFastVoiceTurn desktop step", () => {
  it("speaks the confirmation from the fast path — no model, no agent, no delegation", async () => {
    const a = createFakeDesktopAdapter({ windows: [], launchApp: "google-chrome" });
    const spoken: string[] = [];
    const delegations: unknown[] = [];
    const deps = turnDeps(a, delegations);
    const r1 = await runFastVoiceTurn(ownerReq("open google calendar in chrome", spoken), deps);
    expect(r1.timings).toMatchObject({
      path: "fast",
      model: "desktop",
      toolCalls: ["desktop_voice"],
    });
    expect(r1.timings?.routeReason).toBe("desktop fast path (parser): launch");
    expect(r1.text).toMatch(/^Opened Google Calendar in Chrome/);
    const r2 = await runFastVoiceTurn(ownerReq("move it to screen 2", []), deps);
    expect(r2.text).toBe("Moved Google Calendar to Screen 2.");
    expect(delegations).toEqual([]);
  });

  it("a guest never drives the desktop", async () => {
    const a = createFakeDesktopAdapter({ windows: [] });
    const deps = {
      ...turnDeps(a),
      gateway: {
        runAgent: async () => ({ payloads: [{ text: "ok" }] }),
        onAgentEvent: () => () => {},
      } as never,
      stream: async function* () {
        yield { type: "text" as const, delta: "Hey there, nice to hear from you today." };
      },
    };
    await runFastVoiceTurn({ ...ownerReq("open chrome", []), callerIsOwner: false }, deps);
    expect(a.calls).toEqual([]);
  });

  it("complex desktop work delegates with the lean profile (not a full agent run)", async () => {
    const a = createFakeDesktopAdapter({ windows: [] });
    const delegations: Array<{ profile?: string; leanModel?: unknown; task: string }> = [];
    const r = await runFastVoiceTurn(
      ownerReq("put gmail and the calendar side by side on the big lg monitor", []),
      turnDeps(a, delegations as unknown[]),
    );
    expect(r.timings?.path).toBe("fast+delegate");
    expect(delegations).toHaveLength(1);
    expect(delegations[0]).toMatchObject({ profile: "desktop-windows" });
    expect(typeof delegations[0].leanModel).toBe("function");
  });
});

describe("lean desktop-windows delegate", () => {
  it("acts with two tools, trusts success, ends with one sentence", async () => {
    const a = createFakeDesktopAdapter({
      windows: [
        {
          id: "0x1",
          app: "google-chrome",
          title: "Inbox - Gmail",
          monitorId: "HDMI-A-5",
          focused: true,
        },
        { id: "0x2", app: "google-chrome", title: "Google Calendar - Week", monitorId: "DP-3" },
      ],
    });
    const prompts: string[] = [];
    let round = 0;
    const msg = (content: AssistantMessage["content"]): AssistantMessage =>
      ({
        role: "assistant",
        content,
        stopReason: "toolUse",
        timestamp: Date.now(),
      }) as AssistantMessage;
    const r = await runLeanDesktopDelegate(
      { task: "put gmail and the calendar side by side on the big LG", sessionKey: "s" },
      {
        adapter: async () => a,
        settings,
        model: async () => ({ ...handle }),
        publish: () => {},
        complete: async (_m, ctx) => {
          prompts.push(ctx.systemPrompt ?? "");
          round++;
          if (round === 1)
            return msg([
              {
                type: "toolCall",
                id: "c1",
                name: DESKTOP_STEPS_TOOL,
                arguments: {
                  steps: [
                    { action: "move", target: "gmail", screen: "big lg", half: "left-half" },
                    { action: "move", target: "calendar", screen: "big lg", half: "right-half" },
                  ],
                },
              },
            ]);
          return msg([{ type: "text", text: "Gmail and Calendar are side by side on Screen 3." }]);
        },
      },
    );
    expect(r.payloads[0].text).toBe("Gmail and Calendar are side by side on Screen 3.");
    expect(r.meta).toMatchObject({ rounds: 2, tools: [DESKTOP_STEPS_TOOL] });
    expect(r.meta.setupMs).toBeLessThan(3000);
    expect(prompts[0].length).toBeLessThan(1500);
    expect(prompts[0]).toContain("do not check it again");
    expect(a.calls.map((c) => c.args)).toEqual([
      ["0x1", "DP-4", "left-half"],
      ["0x2", "DP-4", "right-half"],
    ]);
  });
});

describe("orb ring target", () => {
  it("keeps the ring of a maximized window inside its screen", () => {
    const screen = { x: 1920, y: 0, width: 1920, height: 1080 };
    expect(insetIntoScreen({ ...screen }, screen, 12)).toEqual({
      x: 1932,
      y: 12,
      width: 1896,
      height: 1056,
    });
    // a window well inside the screen is untouched
    const inner = { x: 2100, y: 200, width: 800, height: 600 };
    expect(insetIntoScreen(inner, screen, 12)).toEqual(inner);
  });
});
