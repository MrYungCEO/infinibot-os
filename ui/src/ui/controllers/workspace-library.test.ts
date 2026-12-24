import { describe, expect, it } from "vitest";

import { dominantColours, jobText, libraryImage, licenceTone, pageLabel, selectedItemId, selectionLabel, surprisePreset } from "./workspace-library.js";

const sel = (selector: string, tag = "section", text = "") => ({ selector, tag, text, html: "" });

describe("workspace library helpers", () => {
  it("maps library files to gateway addresses only", () => {
    expect(libraryImage("/v1/previews/packs/paper.png")).toBe("/api/workspace/library/preview/packs/paper.png");
    expect(libraryImage("generated/gen-1.webp")).toBe("/api/workspace/library/generated/gen-1.webp");
    expect(libraryImage("http://127.0.0.1:18811/x.png")).toBeNull();
  });
  it("knows when an added section was clicked", () => {
    expect(selectedItemId(sel('[data-ib-item="hero-1"]'))).toBe("hero-1");
    expect(selectedItemId(sel("#menu"))).toBeNull();
    expect(selectionLabel(sel("#menu", "section", "Our  menu"))).toBe("Section: Our menu");
  });
  it("surprises within the role and style, never twice in a row", () => {
    const p = (id: string, role: string, style: string) => ({ id, name: id, roles: [role], intensity: "subtle", styles: [style], desc: "" });
    const list = [p("a", "card", "glass"), p("b", "card", "glass"), p("c", "button", "glass"), p("d", "card", "luxe")];
    for (let i = 0; i < 10; i++) expect(surprisePreset(list, "card", "glass", "a", () => i / 10)?.id).toBe("b");
    expect(surprisePreset([], "card", null, null)).toBeNull();
  });
  it("finds logo colours and ignores white and see-through pixels", () => {
    const px = [...Array(50).fill([255, 255, 255, 255]), ...Array(20).fill([181, 80, 45, 255]), ...Array(90).fill([0, 0, 255, 0]), ...Array(10).fill([20, 40, 120, 255])].flat();
    expect(dominantColours(px)).toEqual(["#b5502d", "#142878"]);
  });
  it("uses plain words", () => {
    expect(licenceTone({ licenseClass: "restricted" }).free).toBe(false);
    expect(pageLabel("/about.html")).toBe("about");
    expect(jobText({ id: "1", prompt: "", status: "queued", etaSec: 95, item: null, error: null })).toBe("Waiting for the graphics card, about 2 min");
  });
});
