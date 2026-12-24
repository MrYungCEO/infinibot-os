import { afterEach, describe, expect, it } from "vitest";
import "./infini-face";
import type { InfiniFace } from "./infini-face";

const mount = async (attrs: Record<string, string> = {}) => {
  const el = document.createElement("infini-face") as InfiniFace;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  await el.updateComplete;
  return el;
};

afterEach(() => document.body.replaceChildren());

describe("<infini-face>", () => {
  it("draws the mobile face: orb, visor, infinity eyes, pupils, mouth", async () => {
    const el = await mount({ size: "64", label: "Infini" });
    const r = el.shadowRoot!;
    expect(r.querySelector("#b")!.getAttribute("d")).toMatch(/^M[\d.]+ [\d.]+ C/);
    expect(r.querySelector("#e")!.getAttribute("d")).toMatch(/^M/);
    expect(r.querySelectorAll(".pl, .pr").length).toBe(2);
    expect(r.querySelector(".mouth")).not.toBeNull();
    expect(r.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("Infini");
    expect(el.getBoundingClientRect().width).toBe(64);
  });

  it("is decorative without a label", async () => {
    const el = await mount({ size: "24" });
    expect(el.shadowRoot!.querySelector(".stage")!.getAttribute("aria-hidden")).toBe("true");
    expect(el.hasAttribute("data-small")).toBe(true);
  });

  it("switches expression with state; unknown states fall back to idle", async () => {
    const el = await mount({ size: "40", state: "thinking" });
    expect(el.dataset.shown).toBe("thinking");
    el.state = "nonsense" as never;
    await el.updateComplete;
    expect(el.dataset.shown).toBe("idle");
    el.muted = true;
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".sealed")).not.toBeNull();
  });

  it("a live face speaks while a reply is read aloud", async () => {
    const live = await mount({ size: "40", live: "" });
    const other = await mount({ size: "40" });
    window.dispatchEvent(new CustomEvent("infinibot:tts-playback", { detail: { playing: true } }));
    await live.updateComplete;
    expect(live.dataset.shown).toBe("speaking");
    expect(other.dataset.shown).toBe("idle");
    window.dispatchEvent(new CustomEvent("infinibot:tts-playback", { detail: { playing: false } }));
    await live.updateComplete;
    expect(live.dataset.shown).toBe("idle");
  });

  it("hero sizes add the aura", async () => {
    const el = await mount({ size: "160" });
    expect(el.shadowRoot!.querySelector(".aura")).not.toBeNull();
    const small = await mount({ size: "32" });
    expect(small.shadowRoot!.querySelector(".aura")).toBeNull();
  });
});
