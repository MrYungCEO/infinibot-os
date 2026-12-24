#!/usr/bin/env node
/**
 * E2E: the "Translate" action on an English chat message, UI in <locale>.
 * Opens the session, clicks 🌐 Translate on the first assistant message,
 * waits for the translation, asserts it is not English and that the original
 * message text is unchanged. Screenshot → <out>/translate-action__<locale>.png
 *   node scripts/i18n/translate-action-e2e.mjs --gateway URL --password PW --session KEY [--locale es]
 */
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const gateway = arg("gateway"), password = arg("password"), session = arg("session"), locale = arg("locale", "es"), out = arg("out", "/tmp/i18n-1109/shots");
const rules = (await build({ stdin: { contents: `import * as R from "./text-rules.ts"; window.__ibRules = R;`, resolveDir: path.join(repo, "ui/src/ui/i18n"), loader: "ts" }, bundle: true, write: false, format: "iife", logLevel: "error" })).outputFiles[0].text;
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync("/tmp/i18n-1109/chrome-tr-");
const browser = await puppeteer.launch({ executablePath: "/opt/google/chrome/chrome", headless: true, userDataDir: profile, args: ["--no-sandbox", "--disable-gpu", "--lang=en-US"] });
let pass = false;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((s, r) => {
    localStorage.setItem("infinibot.control.settings.v1", JSON.stringify(s));
    localStorage.setItem("infinibot.uiMode.v1", "advanced");
    sessionStorage.setItem("infinibot.profiles.gatePassed", "1");
    localStorage.setItem("infinibot.profiles.gateEnabled.v1", "0");
    (0, eval)(r);
  }, { gatewayUrl: gateway.replace(/^http/, "ws"), password, theme: "dark", locale, localeChosen: true, sessionKey: session, lastActiveSessionKey: session }, rules);
  await page.goto(`${gateway}/webchat?session=${encodeURIComponent(session)}`, { waitUntil: "domcontentloaded" });
  const deep = `(sel) => { const walk = (root) => { const f = root.querySelector(sel); if (f) return f; for (const el of root.querySelectorAll("*")) if (el.shadowRoot) { const x = walk(el.shadowRoot); if (x) return x; } return null; }; return walk(document); }`;
  // Send an English message from the composer (the UI is in <locale>).
  let ta = null;
  for (let i = 0; i < 40 && !ta; i++) {
    await new Promise((r) => setTimeout(r, 500));
    ta = await page.evaluateHandle(`(${deep})('textarea')`).then((h) => (h.asElement() ? h : null));
  }
  if (!ta) throw new Error("no composer");
  await ta.click();
  await page.keyboard.type("Hi there! Could you remind me which meetings I have tomorrow and what I should prepare for them?");
  await page.keyboard.press("Enter");
  let btn = null;
  for (let i = 0; i < 40 && !btn; i++) {
    await new Promise((r) => setTimeout(r, 500));
    btn = await page.evaluateHandle(`(${deep})('[data-testid="message-translate"]')`).then((h) => (h.asElement() ? h : null));
  }
  if (!btn) throw new Error("no Translate button found");
  const original = await page.evaluate(`(() => { const el = (${deep})('.wc-bubble, .chat-bubble .chat-text'); return el ? el.textContent.trim() : ""; })()`);
  const label = await page.evaluate((b) => b.textContent.trim(), btn);
  await btn.click();
  let translated = "";
  for (let i = 0; i < 120 && !translated; i++) {
    await new Promise((r) => setTimeout(r, 500));
    translated = await page.evaluate(`(() => { const el = (${deep})('[data-testid="message-translation"]'); return el ? el.textContent.trim() : ""; })()`);
  }
  const originalAfter = await page.evaluate(`(() => { const el = (${deep})('.wc-bubble, .chat-bubble .chat-text'); return el ? el.textContent.trim() : ""; })()`);
  const englishAfter = await page.evaluate((t) => window.__ibRules.looksEnglish(t), translated);
  const englishBefore = await page.evaluate((t) => window.__ibRules.looksEnglish(t), original);
  await page.evaluate(`(() => { const el = (${deep})('[data-testid="message-translation"]'); el && el.scrollIntoView({ block: "center" }); })()`);
  await new Promise((r) => setTimeout(r, 400));
  const shot = path.join(out, `translate-action__${locale}.png`);
  await page.screenshot({ path: shot });
  pass = Boolean(translated) && englishBefore && !englishAfter && original === originalAfter;
  console.log(JSON.stringify({ pass, locale, buttonLabel: label, original: original.slice(0, 160), translated: translated.slice(0, 200), originalUnchanged: original === originalAfter, englishBefore, englishAfter, shot }, null, 1));
} finally {
  await browser.close().catch(() => {});
  try { browser.process()?.kill("SIGKILL"); } catch {}
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(pass ? 0 : 1);
