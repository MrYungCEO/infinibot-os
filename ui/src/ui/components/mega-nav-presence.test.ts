import { afterEach, describe, expect, it, vi } from "vitest";
import { MEGA_NAV_PRESENCE_EVENT, megaNavHostsLaunchers, setMegaNavVisible } from "./mega-nav-presence";

describe("mega-nav presence (floating Hand/Holo launchers hide only while a trigger is visible)", () => {
  const a = {};
  const b = {};
  afterEach(() => {
    setMegaNavVisible(a, false);
    setMegaNavVisible(b, false);
    vi.unstubAllGlobals();
  });

  it("no visible trigger → launchers stay", () => {
    expect(megaNavHostsLaunchers()).toBe(false);
  });

  it("any visible trigger hosts the launchers; all hidden → they come back", () => {
    const events: boolean[] = [];
    vi.stubGlobal("window", {
      dispatchEvent: (e: { type: string; detail: { visible: boolean } }) => {
        if (e.type === MEGA_NAV_PRESENCE_EVENT) events.push(e.detail.visible);
        return true;
      },
    });
    vi.stubGlobal(
      "CustomEvent",
      class {
        constructor(
          public type: string,
          init: { detail: unknown },
        ) {
          (this as unknown as { detail: unknown }).detail = init.detail;
        }
      },
    );
    setMegaNavVisible(a, true); // desktop topbar
    setMegaNavVisible(b, true); // phone header
    expect(megaNavHostsLaunchers()).toBe(true);
    setMegaNavVisible(a, false);
    expect(megaNavHostsLaunchers()).toBe(true);
    setMegaNavVisible(b, false);
    expect(megaNavHostsLaunchers()).toBe(false);
    // One event per flip, not per instance.
    expect(events).toEqual([true, false]);
  });
});
