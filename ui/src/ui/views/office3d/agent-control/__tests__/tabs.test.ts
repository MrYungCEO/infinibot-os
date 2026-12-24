import { describe, expect, it } from "vitest";
import { CONTROL_TABS, dockTabFor, isTypingEvent, normalizeTab, parseDeepLink, withDeepLink } from "../tabs";

describe("agent control tabs + deep link", () => {
  it("has the six tabs in order", () => {
    expect(CONTROL_TABS).toEqual(["chat", "call", "docs", "run", "control", "settings"]);
  });
  it("normalises aliases and falls back to chat", () => {
    expect(normalizeTab("run")).toBe("run");
    expect(normalizeTab("Activity")).toBe("run");
    expect(normalizeTab("logs")).toBe("run");
    expect(normalizeTab("CONTROL")).toBe("control");
    expect(normalizeTab("appearance")).toBe("settings");
    expect(normalizeTab("nope")).toBe("chat");
    expect(normalizeTab(undefined)).toBe("chat");
  });
  it("routes chat/call/docs to the embedded dock, the rest to modal panels", () => {
    expect(dockTabFor("chat")).toBe("chat");
    expect(dockTabFor("call")).toBe("call");
    expect(dockTabFor("docs")).toBe("docs");
    expect(dockTabFor("run")).toBeNull();
    expect(dockTabFor("control")).toBeNull();
    expect(dockTabFor("settings")).toBeNull();
  });
  it("parses /mesh?view=office&agent=<id>&tab=<tab>", () => {
    expect(parseDeepLink("?view=office&agent=main&tab=control")).toEqual({ agent: "main", tab: "control" });
    expect(parseDeepLink("?agent=main")).toEqual({ agent: "main", tab: "chat" });
    expect(parseDeepLink("?view=office&agent=agent%3Amain%3Asubagent%3Ax&tab=activity")).toEqual({ agent: "agent:main:subagent:x", tab: "run" });
    expect(parseDeepLink("?view=3d&agent=main")).toBeNull(); // the 3D world owns its own ?agent=
    expect(parseDeepLink("?view=office")).toBeNull();
  });
  it("writes and clears the deep link, keeping other params", () => {
    expect(withDeepLink("?foo=1", { agent: "main", tab: "call" })).toBe("?foo=1&view=office&agent=main&tab=call");
    expect(withDeepLink("?view=office&agent=main&tab=call", null)).toBe("?view=office");
    expect(parseDeepLink(withDeepLink("", { agent: "a b", tab: "docs" }))).toEqual({ agent: "a b", tab: "docs" });
  });
  it("detects typing targets through the composed path (shadow DOM)", () => {
    const el = (tagName: string, attrs: Record<string, string> = {}, editable = false) => ({ tagName, isContentEditable: editable, getAttribute: (k: string) => attrs[k] ?? null });
    expect(isTypingEvent({ composedPath: () => [el("TEXTAREA"), el("DIV")] as never })).toBe(true);
    expect(isTypingEvent({ composedPath: () => [el("DIV", {}, true)] as never })).toBe(true);
    expect(isTypingEvent({ composedPath: () => [el("DIV", { role: "textbox" })] as never })).toBe(true);
    expect(isTypingEvent({ composedPath: () => [el("BUTTON"), el("CANVAS"), {} as never] as never })).toBe(false);
  });
});
