import { describe, expect, it, vi } from "vitest";
import { agentPrompt, answerFromHelp, doItForMe, jetSessionKey, needsLiveState, resolvePlan, speakable, toolPayload } from "./jet-brain";

// Trimmed real infinibot_help payload ("how do I add an API key").
const help = {
  ok: true,
  expert: {
    chunks: [
      {
        id: "flow:add-api-key",
        text: "Chat and agents need at least one model provider: an API key (OpenAI, Anthropic, …), a local model (Ollama) or a signed-in Claude/Codex CLI. Keys are stored per provider and tested on save. Where: Settings › Keys & Usage (/apikeys). Steps: 1. Open …",
        nav: ["flow:add-api-key", "check:core.models", "page:apikeys"],
      },
    ],
  },
  place: { id: "flow:add-api-key", title: "Add a model provider / API key", breadcrumb: "Settings › Keys & Usage", route: "/apikeys" },
  steps: ["Open Settings › Keys & Usage (API keys tab).", "Click Add credential, pick the provider, paste the key, Save credential.", "Use Test to check it."],
  navigate: { call: { action: "navigate", args: { target: "page:apikeys" } }, highlight: { action: "highlight", args: { target: "page:apikeys" } } },
  guide: { id: "ai-brain", title: "Connect an AI brain (API key + model)" },
};

describe("answerFromHelp", () => {
  const a = answerFromHelp(help);
  it("leads with the expert chunk, without the Where/Steps tail", () => {
    expect(a.text.startsWith("Chat and agents need at least one model provider")).toBe(true);
    expect(a.text).not.toContain("Where:");
    expect(a.breadcrumb).toBe("Settings › Keys & Usage");
    expect(a.weak).toBe(false);
  });
  it("turns steps into fly steps: first = exact registry place, rest = looked up by words", () => {
    expect(a.steps).toHaveLength(3);
    expect(a.steps[0]).toMatchObject({ title: "Step 1 of 3", target: "id:page:apikeys" });
    expect(a.steps[1].target).toMatch(/^q:Click Add credential/);
  });
  it("surfaces the matching gateway guide", () => {
    expect(a).toMatchObject({ guideId: "ai-brain", placeTarget: "page:apikeys" });
  });
  it("diagnosis (live state) is said first", () => {
    const b = answerFromHelp({ ...help, diagnosis: ["Telegram is not connected yet."] });
    expect(b.text.startsWith("Telegram is not connected yet.")).toBe(true);
  });
  it("empty result is weak (→ ask the agent)", () => {
    expect(answerFromHelp({ ok: true, expert: { chunks: [] } }).weak).toBe(true);
    expect(answerFromHelp({ ok: false, error: "nope" })).toMatchObject({ weak: true, text: "nope" });
  });
});

describe("helpers", () => {
  it("speakable strips markdown and trims at a sentence", () => {
    expect(speakable("**Bold** and `code` [link](http://x). Where: A › B")).toBe("Bold and code link.");
    const long = "One sentence here. ".repeat(40);
    expect(speakable(long, 100).length).toBeLessThanOrEqual(100);
    expect(speakable(long, 100).endsWith(".")).toBe(true);
  });
  it("toolPayload unwraps details or JSON text", () => {
    expect(toolPayload({ result: { details: { a: 1 } } })).toEqual({ a: 1 });
    expect(toolPayload({ content: [{ type: "text", text: '{"b":2}' }] })).toEqual({ b: 2 });
  });
  it("jet session + agent prompt", () => {
    expect(jetSessionKey(null)).toBe("agent:main:jet");
    expect(jetSessionKey("infini")).toBe("agent:infini:jet");
    const p = agentPrompt("where are my agents?", { route: "/chat", title: "Chat" });
    expect(p).toContain("infinibot_help");
    expect(p).toContain("User: where are my agents?");
  });
});

describe("resolvePlan", () => {
  it("sel: builds a plan from Learn selectors + route without a round trip", async () => {
    const request = vi.fn();
    const plan = await resolvePlan(request as never, "sel:#a||.b", "/apikeys");
    expect(plan).toMatchObject({ selectors: ["#a", ".b"], route: "/apikeys", kind: "page" });
    expect(await resolvePlan(request as never, "sel:#a")).toMatchObject({ kind: "control" });
    expect(request).not.toHaveBeenCalled();
  });
  it("id: uses ui.targets.get; q: only accepts confident hits", async () => {
    const plan = { targetId: "page:apikeys", title: "API keys", kind: "page", reveal: [], selectors: ["x"] };
    const request = vi.fn(async (m: string) => (m === "ui.targets.get" ? { plan } : { best: { confidence: 0.3, plan } }));
    expect(await resolvePlan(request as never, "id:page:apikeys")).toEqual(plan);
    expect(await resolvePlan(request as never, "q:something vague")).toBeNull();
  });
  it("route only → page plan; nothing → null; errors → null", async () => {
    expect(await resolvePlan(vi.fn() as never, null, "/learn")).toMatchObject({ route: "/learn", selectors: [] });
    expect(await resolvePlan(vi.fn() as never, null)).toBeNull();
    expect(await resolvePlan(vi.fn(async () => { throw new Error("x"); }) as never, "id:x")).toBeNull();
  });
});

describe("doItForMe (ui_find + ui_do, approvals respected)", () => {
  const wrap = (o: unknown) => ({ result: { details: o } });
  it("runs a confident parameter-free action through ui_do", async () => {
    const calls: unknown[] = [];
    const request = vi.fn(async (_m: string, p: { tool: string }) => {
      calls.push(p);
      return p.tool === "ui_find" ? wrap({ actions: [{ id: "theme.set", confidence: 0.9, params: "mode:dark|light" }] }) : wrap({ ok: true, summary: "Theme changed." });
    });
    expect(await doItForMe(request as never, "switch to dark theme")).toEqual({ status: "done", summary: "Theme changed." });
    expect((calls[1] as { tool: string; args: { action: string } }).args.action).toBe("theme.set");
  });
  it("reports approval_required instead of bypassing it", async () => {
    const request = vi.fn(async (_m: string, p: { tool: string }) =>
      p.tool === "ui_find" ? wrap({ actions: [{ id: "plugins.enable", confidence: 0.8 }] }) : wrap({ status: "approval_required", approvalId: "ap1", tellUser: "Approve it in Approvals." }),
    );
    expect(await doItForMe(request as never, "enable solatrix")).toEqual({ status: "approval", summary: "Approve it in Approvals.", approvalId: "ap1" });
  });
  it("low confidence or required params → null (hand to the agent)", async () => {
    const low = vi.fn(async () => wrap({ actions: [{ id: "x", confidence: 0.2 }] }));
    expect(await doItForMe(low as never, "?")).toBeNull();
    const needs = vi.fn(async () => wrap({ actions: [{ id: "x", confidence: 0.9, params: "provider*:string, label:string" }] }));
    expect(await doItForMe(needs as never, "add key")).toBeNull();
  });
});

describe("needsLiveState", () => {
  it("only setup/diagnostic questions pay for the live-state read", () => {
    expect(needsLiveState("why isn't Telegram replying?")).toBe(true);
    expect(needsLiveState("is my gmail connected")).toBe(true);
    expect(needsLiveState("how do I add an API key")).toBe(false);
    expect(needsLiveState("where are the agents")).toBe(false);
  });
});
