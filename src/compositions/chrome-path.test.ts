import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findHeadlessChrome } from "./chrome-path.js";

const saved = process.env.PRODUCER_HEADLESS_SHELL_PATH;
afterEach(() => {
  if (saved === undefined) delete process.env.PRODUCER_HEADLESS_SHELL_PATH;
  else process.env.PRODUCER_HEADLESS_SHELL_PATH = saved;
});

function fakeBin(home: string, rel: string) {
  const p = join(home, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, "");
  return p;
}

describe("findHeadlessChrome", () => {
  it("falls back to the HyperFrames chrome-headless-shell when the puppeteer cache is gone", () => {
    delete process.env.PRODUCER_HEADLESS_SHELL_PATH;
    const home = mkdtempSync(join(tmpdir(), "chrome-path-"));
    const hf = fakeBin(
      home,
      ".cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.1/chrome-headless-shell-linux64/chrome-headless-shell",
    );
    expect(findHeadlessChrome(home)).toBe(hf);
  });
  it("prefers puppeteer's cache, then an explicit env path", () => {
    const home = mkdtempSync(join(tmpdir(), "chrome-path-"));
    delete process.env.PRODUCER_HEADLESS_SHELL_PATH;
    fakeBin(
      home,
      ".cache/hyperframes/chrome/chrome-headless-shell/linux-1/chrome-headless-shell-linux64/chrome-headless-shell",
    );
    const pp = fakeBin(home, ".cache/puppeteer/chrome/linux-148.0.7778.97/chrome-linux64/chrome");
    expect(findHeadlessChrome(home)).toBe(pp);
    const env = fakeBin(home, "custom/chrome");
    process.env.PRODUCER_HEADLESS_SHELL_PATH = env;
    expect(findHeadlessChrome(home)).toBe(env);
  });
  it("returns null when nothing is installed", () => {
    delete process.env.PRODUCER_HEADLESS_SHELL_PATH;
    expect(findHeadlessChrome(mkdtempSync(join(tmpdir(), "chrome-path-")))).toBeNull();
  });
});
