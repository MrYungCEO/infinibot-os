#!/usr/bin/env node
/**
 * Run the i18n DOM tests (ui/src/ui/i18n/*.browser.test.ts) in a real headless
 * Chrome: bundle with esbuild (vitest → shim), load in puppeteer, print results.
 * Exit 1 on any failure. The browser is closed in finally (and killed if needed).
 */
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const files = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(path.join(repo, "ui/src/ui/i18n")).filter((f) => f.endsWith(".browser.test.ts")).map((f) => path.join(repo, "ui/src/ui/i18n", f));
const entry = path.join(repo, "scripts/i18n/.dom-tests-entry.mjs");
fs.writeFileSync(entry, files.map((f) => `import ${JSON.stringify(path.resolve(f))};`).join("\n") + `\nimport { __run } from "vitest";\nwindow.__results = __run();\n`);
const out = await build({ entryPoints: [entry], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { vitest: path.join(here, "browser-test-shim.mjs") }, define: { "import.meta.env.BASE_URL": '"/"' }, logLevel: "error" });
fs.unlinkSync(entry);
const js = out.outputFiles[0].text;
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/opt/google/chrome/chrome", headless: true, args: ["--no-sandbox", "--disable-gpu", "--lang=en-US"] });
let failed = 0;
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error("pageerror:", e.message));
  await page.setContent("<!doctype html><html><head></head><body></body></html>");
  await page.addScriptTag({ content: js });
  const results = await page.evaluate(() => window.__results);
  for (const r of results) {
    console.log(`${r.ok ? "✓" : "✗"} ${r.suite} › ${r.name}${r.ok ? ` (${r.ms} ms)` : `\n    ${r.error}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed} passed, ${failed} failed (${results.length} tests, ${files.length} files)`);
} finally {
  await browser.close().catch(() => {});
  try { browser.process()?.kill("SIGKILL"); } catch {}
}
process.exit(failed ? 1 : 0);
