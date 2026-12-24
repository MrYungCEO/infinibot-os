#!/usr/bin/env node
/**
 * E2E: language switching.
 *  1. Browser language ja-JP, setting "auto" (fresh profile) → the UI is Japanese.
 *  2. Pick "es" in the topbar select → the UI turns Spanish without a reload
 *     (same document: a window marker survives) — time to the first label change.
 *  3. Reload → still Spanish (persisted), select shows "es".
 *  4. Pick "auto" → back to Japanese (browser language).
 *  5. Pick "ar" → <html dir="rtl">.
 * Screenshots in <out>. Exit 1 on any failed step.
 *   node scripts/i18n/locale-switch-e2e.mjs --gateway URL --password PW [--out dir]
 */
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const gateway = arg("gateway"), password = arg("password"), out = arg("out", "/tmp/i18n-1109/shots");
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync("/tmp/i18n-1109/chrome-switch-");
const browser = await puppeteer.launch({ executablePath: "/opt/google/chrome/chrome", headless: true, userDataDir: profile, args: ["--no-sandbox", "--disable-gpu", "--lang=ja-JP", "--accept-lang=ja-JP,ja"] });
const steps = [];
const step = (name, ok, detail) => { steps.push({ name, ok, ...detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`); };
const DEEP = `(sel) => { const walk = (root) => { const f = root.querySelector(sel); if (f) return f; for (const el of root.querySelectorAll("*")) if (el.shadowRoot) { const x = walk(el.shadowRoot); if (x) return x; } return null; }; return walk(document); }`;
const navText = `(() => { const out = []; const walk = (root) => { for (const el of root.querySelectorAll("a,button,span")) { const t = (el.textContent || "").trim(); if (t && t.length < 30 && el.children.length === 0 && el.getClientRects().length) out.push(t); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return out.slice(0, 400); })()`;
const hasAny = (texts, words) => words.some((w) => texts.includes(w));
try {
  const page = await browser.newPage();
  await page.setExtraHTTPHeaders({ "Accept-Language": "ja-JP,ja;q=0.9" });
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, "languages", { get: () => ["ja-JP", "ja"] }));
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((s) => {
    if (!localStorage.getItem("infinibot.control.settings.v1")) localStorage.setItem("infinibot.control.settings.v1", JSON.stringify(s));
    localStorage.setItem("infinibot.uiMode.v1", "advanced");
    sessionStorage.setItem("infinibot.profiles.gatePassed", "1");
    localStorage.setItem("infinibot.profiles.gateEnabled.v1", "0");
  }, { gatewayUrl: gateway.replace(/^http/, "ws"), password, theme: "dark" });
  await page.goto(`${gateway}/agents`, { waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 6000));
  let lang = await page.evaluate(() => document.documentElement.lang);
  let texts = await page.evaluate(navText);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("infinibot.control.settings.v1") || "{}").locale);
  step("auto follows browser language (ja-JP)", lang === "ja" && hasAny(texts, ["エージェント", "設定"]) && (stored === "auto" || stored == null), { lang, stored, sample: texts.filter((t) => /[ぁ-んァ-ン一-龯]/.test(t)).slice(0, 5) });
  await page.screenshot({ path: path.join(out, "switch-1-auto-ja.png") });

  // 2. switch to es via the topbar select, measure, and prove no reload
  await page.evaluate(() => { window.__noReloadMarker = 42; });
  const sel = await page.evaluateHandle(`(${DEEP})('select.lang-select__control')`);
  const t0 = Date.now();
  await page.evaluate((s) => { s.value = "es"; s.dispatchEvent(new Event("change", { bubbles: true })); }, sel);
  let switchedMs = -1;
  for (let i = 0; i < 100; i++) {
    texts = await page.evaluate(navText);
    if (hasAny(texts, ["Agentes", "Ajustes"])) { switchedMs = Date.now() - t0; break; }
    await new Promise((r) => setTimeout(r, 50));
  }
  const marker = await page.evaluate(() => window.__noReloadMarker);
  lang = await page.evaluate(() => document.documentElement.lang);
  step("switch to Spanish is instant, no reload", switchedMs >= 0 && switchedMs < 2000 && marker === 42 && lang === "es", { switchedMs, sameDocument: marker === 42, lang });
  await page.screenshot({ path: path.join(out, "switch-2-es.png") });

  // 3. reload → persisted
  await page.reload({ waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 6000));
  lang = await page.evaluate(() => document.documentElement.lang);
  texts = await page.evaluate(navText);
  const selValue = await page.evaluate(`(${DEEP})('select.lang-select__control')?.value`);
  step("Spanish persists after reload", lang === "es" && hasAny(texts, ["Agentes", "Ajustes"]) && selValue === "es", { lang, selValue });

  // 4. back to auto → ja
  const sel2 = await page.evaluateHandle(`(${DEEP})('select.lang-select__control')`);
  await page.evaluate((s) => { s.value = "auto"; s.dispatchEvent(new Event("change", { bubbles: true })); }, sel2);
  await new Promise((r) => setTimeout(r, 1500));
  lang = await page.evaluate(() => document.documentElement.lang);
  texts = await page.evaluate(navText);
  step("Auto goes back to the browser language", lang === "ja" && hasAny(texts, ["エージェント", "設定"]), { lang });

  // 5. Arabic → RTL
  await page.evaluate((s) => { s.value = "ar"; s.dispatchEvent(new Event("change", { bubbles: true })); }, sel2);
  await new Promise((r) => setTimeout(r, 1500));
  const dir = await page.evaluate(() => document.documentElement.dir);
  lang = await page.evaluate(() => document.documentElement.lang);
  step("Arabic switches the document to RTL", dir === "rtl" && lang === "ar", { dir, lang });
  await page.screenshot({ path: path.join(out, "switch-5-ar-rtl.png") });
  // leave the shared side gateway in Spanish
  await page.evaluate((s) => { s.value = "es"; s.dispatchEvent(new Event("change", { bubbles: true })); }, sel2);
  await new Promise((r) => setTimeout(r, 800));
} finally {
  await browser.close().catch(() => {});
  try { browser.process()?.kill("SIGKILL"); } catch {}
  fs.rmSync(profile, { recursive: true, force: true });
}
fs.writeFileSync(path.join(out, "locale-switch.json"), JSON.stringify(steps, null, 1));
process.exit(steps.every((s) => s.ok) ? 0 : 1);
