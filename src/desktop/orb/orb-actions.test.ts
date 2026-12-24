import { describe, expect, it, vi } from "vitest";
import { emitAgentEvent } from "../../infra/agent-events.js";
import {
  asRect,
  describeOrbAction,
  orbActionFromAgentEvent,
  plainToolName,
  resultTarget,
  shellActMessage,
  startOrbActionFeed,
  ORB_ACTION_EVENT,
} from "./orb-actions.js";

describe("plainToolName", () => {
  it("strips MCP and infinibot_ prefixes", () => {
    expect(plainToolName("mcp__infinibot__desktop_screen")).toBe("desktop_screen");
    expect(plainToolName("infinibot_desktop_ui")).toBe("desktop_ui");
    expect(plainToolName("hyprland_input")).toBe("hyprland_input");
  });
});

describe("asRect", () => {
  it("reads x/y/width/height and left/top/right/bottom", () => {
    expect(asRect({ x: 1, y: 2, width: 3, height: 4 })).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
    expect(asRect({ left: 10, top: 20, right: 110, bottom: 70 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
  });
  it("rejects empty or partial rects", () => {
    expect(asRect({ x: 1, y: 2, width: 0, height: 4 })).toBeNull();
    expect(asRect({ x: 1 })).toBeNull();
    expect(asRect(null)).toBeNull();
  });
});

describe("describeOrbAction", () => {
  it("click_at → point box around the click", () => {
    const a = describeOrbAction("hyprland_input", { action: "click_at", x: 500, y: 300 });
    expect(a.label).toBe("Clicking on screen…");
    expect(a.point).toBe(true);
    expect(a.target).toEqual({ x: 472, y: 272, width: 56, height: 56 });
  });
  it("launching Chrome reads in plain words", () => {
    expect(describeOrbAction("hyprland_launch", { app: "google-chrome" }).label).toBe(
      "Opening Chrome…",
    );
    expect(
      describeOrbAction("mcp__infinibot__desktop_app", { action: "open", app: "firefox" }).label,
    ).toBe("Opening Firefox…");
  });
  it("highlight geometry is the target", () => {
    const a = describeOrbAction("hyprland_highlight", {
      target: { kind: "rect", geometry: { x: 10, y: 20, width: 300, height: 80 } },
      style: { label: "Save button" },
    });
    expect(a.label).toBe("Pointing at Save button…");
    expect(a.target).toEqual({ x: 10, y: 20, width: 300, height: 80 });
  });
  it("desktop_ui invoke names the element", () => {
    expect(
      describeOrbAction("desktop_ui", { action: "invoke", name: "Save", alias: "notepad" }).label,
    ).toBe('Clicking "Save" in Notepad…');
  });
  it("browser open shows the host", () => {
    expect(
      describeOrbAction("browser", { action: "open", targetUrl: "https://www.example.com/a" })
        .label,
    ).toBe("Opening example.com/a…");
  });
  it("unknown tools are humanized", () => {
    expect(describeOrbAction("kanban", { action: "list" }).label).toBe("Kanban…");
  });
});

describe("resultTarget", () => {
  it("desktop_screen highlight result → screen rect + hold", () => {
    const r = resultTarget("desktop_screen", {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: true,
            screen: { x: 100, y: 200, width: 50, height: 40 },
            clearsInSeconds: 8,
          }),
        },
      ],
    });
    expect(r).toEqual({ target: { x: 100, y: 200, width: 50, height: 40 }, holdMs: 8000 });
  });
  it("details.element.bounds", () => {
    expect(
      resultTarget("desktop_ui", {
        details: { element: { bounds: { x: 1, y: 2, width: 30, height: 40 } } },
      })?.target,
    ).toEqual({ x: 1, y: 2, width: 30, height: 40 });
  });
  it("non-screen tools never produce a target", () => {
    expect(
      resultTarget("web_search", { details: { screen: { x: 1, y: 2, width: 3, height: 4 } } }),
    ).toBeNull();
  });
});

describe("orbActionFromAgentEvent", () => {
  it("start carries label + target + agent id", () => {
    const ev = orbActionFromAgentEvent({
      runId: "r1",
      stream: "tool",
      ts: 5,
      sessionKey: "agent:main:voice",
      data: {
        phase: "start",
        name: "hyprland_input",
        toolCallId: "t1",
        args: { action: "click_at", x: 100, y: 100 },
      },
    });
    expect(ev).toMatchObject({
      phase: "start",
      toolCallId: "t1",
      agentId: "main",
      tool: "hyprland_input",
      label: "Clicking on screen…",
      point: true,
    });
  });
  it("result → end (errors carry no target)", () => {
    const ev = orbActionFromAgentEvent({
      runId: "r1",
      stream: "tool",
      ts: 6,
      data: {
        phase: "result",
        name: "desktop_screen",
        toolCallId: "t1",
        isError: true,
        result: { details: { screen: { x: 1, y: 1, width: 5, height: 5 } } },
      },
    });
    expect(ev).toMatchObject({ phase: "end", isError: true });
    expect(ev?.target).toBeUndefined();
  });
  it("ignores non-tool streams and update phases", () => {
    expect(
      orbActionFromAgentEvent({ runId: "r", stream: "assistant", ts: 1, data: { text: "x" } }),
    ).toBeNull();
    expect(
      orbActionFromAgentEvent({
        runId: "r",
        stream: "tool",
        ts: 1,
        data: { phase: "update", name: "x" },
      }),
    ).toBeNull();
  });
});

describe("startOrbActionFeed", () => {
  it("broadcasts tool events only while enabled", () => {
    const broadcast = vi.fn();
    let on = false;
    const stop = startOrbActionFeed(
      broadcast,
      () => on,
      () => {},
    );
    emitAgentEvent({
      runId: "feed-1",
      stream: "tool",
      data: { phase: "start", name: "web_search", toolCallId: "a", args: { query: "hi" } },
    });
    expect(broadcast).not.toHaveBeenCalled();
    on = true;
    emitAgentEvent({
      runId: "feed-1",
      stream: "tool",
      data: { phase: "start", name: "web_search", toolCallId: "b", args: { query: "hi" } },
    });
    expect(broadcast).toHaveBeenCalledWith(
      ORB_ACTION_EVENT,
      expect.objectContaining({ label: 'Searching "hi"…', toolCallId: "b" }),
      { dropIfSlow: true },
    );
    stop();
    emitAgentEvent({
      runId: "feed-1",
      stream: "tool",
      data: { phase: "start", name: "web_search", toolCallId: "c", args: {} },
    });
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe("shellActMessage (layer-shell orb relay)", () => {
  const base = { runId: "r", tool: "hyprland_input", label: "Clicking…", ts: 1 };
  const T = { x: 100, y: 200, width: 56, height: 56 };
  it("relays screen starts and their ends; skips label-only actions", () => {
    const docked = new Set<string>();
    expect(shellActMessage({ ...base, phase: "start", toolCallId: "n" }, docked)).toBeNull();
    expect(shellActMessage({ ...base, phase: "end", toolCallId: "n" }, docked)).toBeNull();
    expect(
      shellActMessage({ ...base, phase: "start", toolCallId: "a", target: T, point: true }, docked),
    ).toEqual({
      phase: "start",
      id: "a",
      label: "Clicking…",
      target: T,
      point: true,
    });
    expect(shellActMessage({ ...base, phase: "end", toolCallId: "a" }, docked)).toEqual({
      phase: "end",
      id: "a",
      label: "Clicking…",
    });
    expect(docked.size).toBe(0);
  });
  it("relays an end that carries a hold ring", () => {
    const m = shellActMessage(
      { ...base, phase: "end", toolCallId: "h", target: T, holdMs: 4000 },
      new Set(),
    );
    expect(m).toMatchObject({ phase: "end", id: "h", target: T, holdMs: 4000 });
  });
  it("the feed hands screen actions to the shell relay", () => {
    const relay = vi.fn();
    const stop = startOrbActionFeed(vi.fn(), () => true, relay);
    emitAgentEvent({
      runId: "feed-2",
      stream: "tool",
      data: { phase: "start", name: "web_search", toolCallId: "w", args: { query: "hi" } },
    });
    expect(relay).not.toHaveBeenCalled();
    stop();
  });
});
