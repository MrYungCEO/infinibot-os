/**
 * Chrome resolution for the HyperFrames producer + thumbnails.
 *
 * The producer looks for puppeteer's pinned Chrome under ~/.cache/puppeteer.
 * When that cache is cleaned away (disk cleanups do this), every render fails
 * at the end with "Could not find Chrome (ver. …)". HyperFrames' CLI keeps its
 * own chrome-headless-shell under ~/.cache/hyperframes/chrome; fall back to it
 * by setting PRODUCER_HEADLESS_SHELL_PATH, which the producer honours.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

function newestShell(root: string, sub: string): string | null {
  try {
    const versions = readdirSync(root).sort().reverse();
    for (const v of versions) {
      const bin = join(root, v, sub);
      if (existsSync(bin)) return bin;
    }
  } catch {
    /* missing dir */
  }
  return null;
}

export function findHeadlessChrome(home = process.env.HOME ?? ""): string | null {
  const env = process.env.PRODUCER_HEADLESS_SHELL_PATH;
  if (env && existsSync(env)) return env;
  return (
    newestShell(
      join(home, ".cache/puppeteer/chrome-headless-shell"),
      "chrome-headless-shell-linux64/chrome-headless-shell",
    ) ??
    newestShell(join(home, ".cache/puppeteer/chrome"), "chrome-linux64/chrome") ??
    newestShell(
      join(home, ".cache/hyperframes/chrome/chrome-headless-shell"),
      "chrome-headless-shell-linux64/chrome-headless-shell",
    )
  );
}

/** Make sure the producer can find a Chrome; returns the path used (or null). */
export function ensureProducerChrome(): string | null {
  const bin = findHeadlessChrome();
  if (bin && !process.env.PRODUCER_HEADLESS_SHELL_PATH)
    process.env.PRODUCER_HEADLESS_SHELL_PATH = bin;
  return bin;
}
