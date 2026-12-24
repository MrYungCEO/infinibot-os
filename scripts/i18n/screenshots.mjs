#!/usr/bin/env node
/**
 * Screenshot matrix for the translation proof: es / ar (RTL) / ja at 1440 and
 * 390 on the key pages (control UI on a side gateway + the cloud marketing
 * site from a local build). Records <html lang/dir>, horizontal overflow and
 * the visible-English count per shot into <out>/shots.json.
 *
 *   node scripts/i18n/screenshots.mjs --gateway http://127.0.0.1:PORT --password PW \
 *        [--site /tmp/site-build] [--out dir] [--locales es,ar,ja]
 * The browser is always closed + SIGKILLed in finally.
 */
import { build } from "esbuild";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const gateway = arg("gateway", "");
const password = arg("password", "");
const siteDir = arg("site", "");
const out = arg("out", "/tmp/i18n-1109/shots");
const locales = arg("locales", "es,ar,ja").split(",");
const only = arg("only", "");
const VIEWPORTS = [{ name: "1440", width: 1440, height: 900 }, { name: "390", width: 390, height: 844, mobile: true }];
const PAGES = [
  { key: "simple-home", mode: "simple", path: "/" },
  { key: "onboarding", mode: "simple", path: "/webchat?onboarding=1" },
  { key: "chat", mode: "advanced", path: "/chat" },
  { key: "agents", mode: "advanced", path: "/agents" },
  { key: "agent-mesh", mode: "advanced", path: "/mesh" },
  { key: "files", mode: "advanced", path: "/files" },
  { key: "plugins", mode: "advanced", path: "/plugins" },
  { key: "settings", mode: "advanced", path: "/setup" },
  // The Expo app's web build (same chat UI as the phone app), phone width only.
  { key: "mobile-app-chat", mode: "", path: "/mobile-web/", phoneOnly: true },
];
const SITE_PAGES = [
  { key: "cloud-pricing", path: "/pricing/" },
  { key: "cloud-terms-legal", path: "/terms/" },
  { key: "cloud-home", path: "/" },
];

function serveDir(root) {
  const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2" };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const f = path.join(root, p);
    if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.setHeader("Content-Type", TYPES[path.extname(f)] ?? "application/octet-stream");
      fs.createReadStream(f).pipe(res);
    } else { res.statusCode = 404; res.end("nf"); }
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() })));
}

async function rules() {
  const o = await build({ stdin: { contents: `import * as R from "./text-rules.ts"; window.__ibRules = R;`, resolveDir: path.join(repo, "ui/src/ui/i18n"), loader: "ts" }, bundle: true, write: false, format: "iife", logLevel: "error" });
  return o.outputFiles[0].text;
}

function measure() {
  const R = window.__ibRules;
  let english = 0, total = 0;
  const samples = [];
  const walk = (root) => {
    const tw = document.createTreeWalker(root, 5);
    let n;
    while ((n = tw.nextNode())) {
      if (n.nodeType === 3) {
        const el = n.parentElement;
        if (!el || !el.getClientRects().length) continue;
        let skip = false;
        for (let cur = el; cur && !skip; cur = cur.parentElement ?? cur.parentNode?.host ?? null) {
          if (R.SKIP_TAGS.has(cur.tagName.toUpperCase())) skip = true;
          else { try { if (cur.matches(R.SKIP_SELECTOR)) skip = true; } catch {} }
        }
        if (skip) continue;
        const s = R.normalizeText(n.data);
        if (/\p{L}{2,}/u.test(s) && !/[A-Za-z]{2,}/.test(s) && !R.isNonLinguistic(s)) { total++; continue; }
        if (!R.isTranslatableText(s)) continue;
        total++;
        if (R.looksEnglish(s)) { english++; if (samples.length < 8) samples.push(s.slice(0, 60)); }
      } else if (n.shadowRoot) walk(n.shadowRoot);
    }
  };
  walk(document);
  return { lang: document.documentElement.lang, dir: document.documentElement.dir, overflowX: document.documentElement.scrollWidth - window.innerWidth, english, total, samples };
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const rulesJs = await rules();
  const site = siteDir ? await serveDir(path.resolve(siteDir)) : null;
  const profile = fs.mkdtempSync("/tmp/i18n-1109/chrome-shots-");
  const browser = await puppeteer.launch({ executablePath: "/opt/google/chrome/chrome", headless: true, userDataDir: profile, args: ["--no-sandbox", "--disable-gpu", "--lang=en-US", "--mute-audio", "--hide-scrollbars"] });
  const rows = [];
  try {
    const jobs = [];
    if (gateway) for (const p of PAGES) jobs.push({ ...p, base: gateway, app: true });
    if (site) for (const p of SITE_PAGES) jobs.push({ ...p, base: site.url, app: false });
    let lastMode = "";
    for (const job of jobs) {
      if (only && !only.split(",").includes(job.key)) continue;
      for (const locale of locales) {
        for (const vp of VIEWPORTS) {
          if (job.phoneOnly && !vp.mobile) continue;
          const page = await browser.newPage();
          try {
            await page.setViewport({ width: vp.width, height: vp.height, isMobile: !!vp.mobile, hasTouch: !!vp.mobile, deviceScaleFactor: 1 });
            if (vp.mobile) await page.setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1");
            await page.evaluateOnNewDocument((s, mode, r) => {
              try {
                const KEY = "infinibot.control.settings.v1";
                localStorage.setItem(KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(KEY) || "{}"), ...s }));
                if (mode) localStorage.setItem("infinibot.uiMode.v1", mode);
                sessionStorage.setItem("infinibot.profiles.gatePassed", "1");
                localStorage.setItem("infinibot.profiles.gateEnabled.v1", "0");
              } catch {}
              (0, eval)(r);
            }, job.app ? { gatewayUrl: job.base.replace(/^http/, "ws"), password, theme: "dark", locale, localeChosen: true, navCollapsed: vp.width < 800 } : { locale, localeChosen: true }, job.app ? job.mode : "", rulesJs);
            if (job.app && job.mode && job.mode !== lastMode) {
              await page.goto(`${job.base}/chat`, { waitUntil: "domcontentloaded" });
              await new Promise((r) => setTimeout(r, 2500));
              await page.evaluate(async (m) => { try { await window.__infinibotGatewayClient?.request("ui.mode.set", { mode: m }); } catch {} }, job.mode).catch(() => {});
              lastMode = job.mode;
            }
            await page.goto(`${job.base}${job.path}`, { waitUntil: "domcontentloaded", timeout: 45000 });
            await new Promise((r) => setTimeout(r, job.phoneOnly ? 9000 : job.app ? 5000 : 2500));
            const m = await page.evaluate(measure);
            const file = path.join(out, `${job.key}__${locale}__${vp.name}.png`);
            await page.screenshot({ path: file });
            rows.push({ page: job.key, locale, viewport: vp.name, file, ...m });
            console.log(`${job.key.padEnd(18)} ${locale} ${vp.name.padEnd(4)} lang=${m.lang} dir=${m.dir} overflowX=${m.overflowX} english=${m.english}/${m.total}${m.samples.length ? ` e.g. ${JSON.stringify(m.samples.slice(0, 3))}` : ""}`);
          } catch (e) {
            rows.push({ page: job.key, locale, viewport: vp.name, error: String(e.message || e) });
            console.log(`${job.key} ${locale} ${vp.name} ERROR ${e.message}`);
          } finally {
            await page.close().catch(() => {});
          }
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
    try { browser.process()?.kill("SIGKILL"); } catch {}
    site?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(out, "shots.json"), JSON.stringify(rows, null, 1));
  console.log(`${rows.filter((r) => !r.error).length} screenshots → ${out}`);
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
