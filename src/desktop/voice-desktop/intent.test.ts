import { describe, expect, it } from "vitest";

import { classifyDesktopUtterance, parseDesktopCommand, type DesktopStep } from "./intent.js";

const one = (t: string): DesktopStep | null => {
  const p = parseDesktopCommand(t);
  return p && p.steps.length === 1 ? p.steps[0] : null;
};

describe("voice desktop intent parser", () => {
  it("parses the four benchmark commands", () => {
    expect(one("Open Google Calendar in Chrome.")).toEqual({
      action: "launch",
      app: "google calendar",
      browser: "chrome",
    });
    expect(one("move it to screen 2")).toEqual({
      action: "move",
      target: { kind: "it" },
      screen: "screen 2",
    });
    expect(one("Maximize.")).toEqual({ action: "maximize", target: { kind: "it" } });
    expect(one("close it")).toEqual({ action: "close", target: { kind: "it" } });
  });

  it("strips politeness and wake words", () => {
    expect(one("Hey Infini, can you please open Chrome on screen three for me?")).toEqual({
      action: "launch",
      app: "chrome",
      screen: "screen three",
    });
    expect(one("could you maximize that window")).toEqual({
      action: "maximize",
      target: { kind: "it" },
    });
  });

  it("launch with browser and screen in either order", () => {
    expect(one("open gmail on the asus in firefox")).toMatchObject({
      app: "gmail",
      browser: "firefox",
      screen: "asus",
    });
    expect(one("open gmail in firefox on screen 2")).toMatchObject({
      app: "gmail",
      browser: "firefox",
      screen: "screen 2",
    });
    expect(one("launch youtube.com")).toMatchObject({ action: "launch", app: "youtube.com" });
  });

  it("moves: screens, neighbours, halves", () => {
    expect(one("put chrome on the second monitor")).toEqual({
      action: "move",
      target: { kind: "named", phrase: "chrome" },
      screen: "second monitor",
    });
    expect(one("move it to the left")).toEqual({
      action: "move",
      target: { kind: "it" },
      direction: "left",
    });
    expect(one("send that over to the right")).toEqual({
      action: "move",
      target: { kind: "it" },
      direction: "right",
    });
    expect(one("move it to the right half")).toEqual({
      action: "move",
      target: { kind: "it" },
      half: "right-half",
    });
    expect(one("snap the terminal left")).toEqual({
      action: "move",
      target: { kind: "named", phrase: "terminal" },
      half: "left-half",
    });
    expect(one("move it to main screen")).toMatchObject({ screen: "main screen" });
  });

  it("focus / state / highlight", () => {
    expect(one("switch to slack")).toEqual({
      action: "focus",
      target: { kind: "named", phrase: "slack" },
    });
    expect(one("pull up spotify")).toEqual({
      action: "focus",
      target: { kind: "named", phrase: "spotify" },
      orLaunch: true,
      app: "spotify",
    });
    expect(one("make it full screen")).toEqual({ action: "fullscreen", target: { kind: "it" } });
    expect(one("minimize the calendar")).toEqual({
      action: "minimize",
      target: { kind: "named", phrase: "calendar" },
    });
    expect(one("highlight the chrome window")).toEqual({
      action: "highlight",
      target: { kind: "named", phrase: "chrome" },
    });
    expect(one("maximize it on screen 4")).toEqual({
      action: "maximize",
      target: { kind: "it" },
      screen: "screen 4",
    });
  });

  it("splits up to three simple steps", () => {
    const p = parseDesktopCommand(
      "open google calendar in chrome, move it to screen 2 and maximize it",
    );
    expect(p?.steps.map((s) => s.action)).toEqual(["launch", "move", "maximize"]);
    expect(parseDesktopCommand("open chrome and then close it")?.steps).toHaveLength(2);
    expect(parseDesktopCommand("open a, open b, open c, open d")).toBeNull();
  });

  it("never claims ordinary speech", () => {
    for (const t of [
      "how are you doing today",
      "what's on my calendar tomorrow",
      "tell me about the move to Austin",
      "check my email",
      "open the kanban and add a task to call mom",
      "show me my tasks",
    ])
      expect(classifyDesktopUtterance(t), t).not.toBe("simple");
    expect(classifyDesktopUtterance("what's the weather")).toBe("none");
  });

  it("classifies for routing", () => {
    expect(classifyDesktopUtterance("move it to screen 2")).toBe("simple");
    expect(classifyDesktopUtterance("click the sign in button in chrome")).toBe("complex-desktop");
    expect(classifyDesktopUtterance("search youtube for lofi in the browser")).toBe(
      "complex-desktop",
    );
    expect(classifyDesktopUtterance("arrange all my windows nicely across the screens")).toBe(
      "window-multi",
    );
  });
});
