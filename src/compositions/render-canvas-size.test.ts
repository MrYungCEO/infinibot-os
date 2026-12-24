import { describe, expect, it } from "vitest";
import { stampCanvasSize } from "./render.js";

describe("stampCanvasSize", () => {
  it("adds data-width/height to the composition root (producer defaults to 1080x1920 otherwise)", () => {
    const html = `<!doctype html><html lang="en" data-composition-id="c1" data-composition-duration="3"><head></head><body><div data-composition-id="inner"></div></body></html>`;
    const out = stampCanvasSize(html, 1280, 720);
    expect(out).toContain(
      `<html lang="en" data-composition-id="c1" data-composition-duration="3" data-width="1280" data-height="720">`,
    );
    expect(out).toContain(`<div data-composition-id="inner"></div>`);
  });
  it("replaces existing sizes instead of duplicating them", () => {
    const out = stampCanvasSize(
      `<div data-composition-id="x" data-width="1080" data-height="1920">`,
      1920,
      1080,
    );
    expect(out).toBe(`<div data-composition-id="x" data-width="1920" data-height="1080">`);
  });
});
