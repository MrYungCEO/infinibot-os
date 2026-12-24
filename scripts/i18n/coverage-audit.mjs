#!/usr/bin/env node
/**
 * Translation COVERAGE AUDIT — headless crawl of every control-UI route, in
 * Simple and Advanced mode, per locale, counting visible text still in English.
 *
 *   node scripts/i18n/coverage-audit.mjs --gateway http://127.0.0.1:19609 --password PW \
 *        --locales es,ar,ja --modes simple,advanced --label after [--dist <control-ui dir>] \
 *        [--routes /chat,/agents] [--out dir] [--viewport 1440x900] [--base /]
 *
 * --dist serves another build (e.g. the current live bundle = "before") on a
 * local port that tunnels /api + WebSocket to the gateway; without it the
 * gateway's own UI is crawled.
 *
 * Counting (same rules as ui/src/ui/i18n/text-rules.ts, bundled into the page):
 *   every visible text node (document + open shadow roots) and every visible
 *   input placeholder, minus code / terminals / inputs / user content / brand
 *   names / numbers / ids. A text is "English" when looksEnglish() says so
 *   (English-word detector); coverage = translated / (translated + english).
 * Writes <out>/<label>.json (+ harvested English strings for the catalog).
 * The browser is always closed (and SIGKILLed) in finally.
 */
import { build } from "esbuild";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
}
const gateway = arg("gateway", "http://127.0.0.1:18789");
const password = arg("password", process.env.GW_PASSWORD || "");
const locales = arg("locales", "es,ar,ja").split(",");
const modes = arg("modes", "simple,advanced").split(",");
const label = arg("label", "after");
const dist = arg("dist", "");
const outDir = arg("out", "/tmp/i18n-1109/audit");
const [vw, vh] = arg("viewport", "1440x900").split("x").map(Number);
const settleMs = Number(arg("settle", "2600"));
const legacySettings = process.argv.includes("--legacy-settings"); // old builds: locale only via settings
const spa = process.argv.includes("--spa"); // navigate in-app (pushState + popstate) after one load: no per-page reconnect

/** Every routed tab (navigation.ts TAB_PATHS), minus pure aliases. */
export function allRoutes() {
  const src = fs.readFileSync(path.join(repo, "ui/src/ui/navigation.ts"), "utf8");
  const block = src.slice(src.indexOf("export const TAB_PATHS"), src.indexOf("};", src.indexOf("export const TAB_PATHS")));
  const list = [...block.matchAll(/:\s*"(\/[^"]*)"/g)].map((m) => m[1]);
  const alias = new Set(["/webchat", "/mobilepage", "/emails", "/inbox"]);
  return [...new Set(list)].filter((r) => !alias.has(r));
}
export const DEFAULT_ROUTES = allRoutes();
const routes = (arg("routes", "") || DEFAULT_ROUTES.join(",")).split(",").filter(Boolean);

function startStatic(root, gatewayHttp) {
  const target = new URL(gatewayHttp);
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm" };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(u.pathname);
    const i = p.indexOf("/assets/");
    const rel = i >= 0 ? p.slice(i + 1) : p.slice(1);
    const file = path.join(root, rel);
    if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.setHeader("Content-Type", TYPES[path.extname(file)] ?? "application/octet-stream");
      fs.createReadStream(file).pipe(res);
      return;
    }
    const api = p.startsWith("/api/") || p.startsWith("/avatar") || (path.extname(p) !== "" && i < 0 && !p.startsWith("/i18n/"));
    if (!api) {
      res.setHeader("Content-Type", "text/html");
      fs.createReadStream(path.join(root, "index.html")).pipe(res);
      return;
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !["host", "origin", "referer", "cookie"].includes(k)) headers[k] = v;
    if (password) headers.authorization = `Bearer ${password}`;
    const up = http.request({ hostname: target.hostname, port: target.port, path: `${u.pathname}${u.search}`, method: req.method, headers: { ...headers, host: target.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.end());
    req.pipe(up);
  });
  const sockets = new Set();
  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(Number(target.port), target.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let k = 0; k < req.rawHeaders.length; k += 2) {
        const h = req.rawHeaders[k].toLowerCase();
        if (h === "host") lines.push(`Host: ${target.host}`);
        else if (h === "origin") lines.push(`Origin: ${target.origin}`);
        else if (h !== "cookie") lines.push(`${req.rawHeaders[k]}: ${req.rawHeaders[k + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    for (const s of [socket, upstream]) {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
      s.on("error", () => { socket.destroy(); upstream.destroy(); });
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => { for (const s of sockets) s.destroy(); server.close(); } })));
}

async function rulesBundle() {
  const out = await build({
    stdin: { contents: `import * as R from "./text-rules.ts"; window.__ibRules = R;`, resolveDir: path.join(repo, "ui/src/ui/i18n"), loader: "ts" },
    bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
  });
  return out.outputFiles[0].text;
}

/** Runs in the page: collect visible text, classify. */
function collectInPage() {
  const R = window.__ibRules;
  const out = { translated: 0, english: 0, englishSamples: [], englishAll: [], visible: [] };
  const seen = new Set();
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    try {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    } catch { /* old chrome */ }
    return true;
  };
  const skipped = (el) => {
    let cur = el;
    while (cur) {
      if (R.SKIP_TAGS.has(cur.tagName.toUpperCase())) return true;
      try { if (cur.matches(R.SKIP_SELECTOR)) return true; } catch {}
      cur = cur.parentElement ?? cur.parentNode?.host ?? null;
    }
    return false;
  };
  const SRC = window.__ibSource; // English source strings (extraction catalog + harvest)
  const SAME = window.__ibSame; // strings whose translation is identical (e.g. "Chat")
  const isEnglish = (s) => {
    if (SAME.has(s)) return false;
    if (SRC.has(s)) return true;
    const core = s.replace(/^[\s·•—–\-:|›»→✓×+*#…]+|[\s:.!?…,;·•—–\-→)]+$/gu, "");
    if (core !== s && SAME.has(core)) return false;
    if (core !== s && SRC.has(core)) return true;
    return R.looksEnglish(s);
  };
  const count = (text, el) => {
    const s = R.normalizeText(text);
    // Text already in a non-Latin script (Arabic, Japanese, …) is translated UI text.
    if (/\p{L}{2,}/u.test(s) && !/[A-Za-z]{2,}/.test(s) && !R.isNonLinguistic(s)) {
      const key = `${s}\u0000${el.tagName}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.translated++;
      }
      return;
    }
    if (!R.isTranslatableText(s)) return;
    const key = `${s}\u0000${el.tagName}`;
    if (seen.has(key)) return; // the same label repeated in a list counts once per page
    seen.add(key);
    out.visible.push(s);
    if (isEnglish(s)) {
      out.english++;
      out.englishAll.push(s);
      if (out.englishSamples.length < 25) out.englishSamples.push(s);
    } else out.translated++;
  };
  const walk = (root) => {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n = tw.nextNode();
    while (n) {
      if (n.nodeType === 3) {
        const el = n.parentElement ?? n.parentNode?.host;
        if (el && n.data.trim() && visible(el) && !skipped(el)) count(n.data, el);
      } else {
        const el = n;
        if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el.placeholder && visible(el) && !skipped(el.parentElement ?? el)) count(el.placeholder, el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
      n = tw.nextNode();
    }
  };
  walk(document);
  return out;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const rules = await rulesBundle();
  const srv = dist ? await startStatic(path.resolve(dist), gateway) : null;
  const base = srv ? srv.url : gateway;
  const profile = fs.mkdtempSync("/tmp/i18n-1109/chrome-audit-");
  const browser = await puppeteer.launch({ executablePath: "/opt/google/chrome/chrome", headless: true, userDataDir: profile, args: ["--no-sandbox", "--disable-gpu", "--lang=en-US", "--mute-audio", `--window-size=${vw},${vh}`] });
  const results = [];
  try {
    for (const mode of modes) {
      for (const locale of locales) {
        const page = await browser.newPage();
        await page.setViewport({ width: vw, height: vh });
        const settings = { gatewayUrl: base.replace(/^http/, "ws"), password, theme: "dark", locale, localeChosen: true, navCollapsed: vw < 800 };
        const srcList = JSON.parse(fs.readFileSync(path.join(repo, "ui/i18n/source-strings.json"), "utf8")).strings;
        let same = [];
        try {
          const cat = JSON.parse(fs.readFileSync(path.join(repo, `ui/public/i18n/${locale}.json`), "utf8")).entries;
          // identical translations ("Chat") and every translated value ("Canales") are not English
          same = [...new Set([...Object.keys(cat).filter((k) => cat[k] === k), ...Object.values(cat)])];
        } catch {}
        await page.evaluateOnNewDocument((src, sm) => {
          window.__ibSource = new Set(src);
          window.__ibSame = new Set(sm);
        }, srcList, same);
        await page.evaluateOnNewDocument((s, m, rulesJs) => {
          try {
            const KEY = "infinibot.control.settings.v1";
            const prev = JSON.parse(localStorage.getItem(KEY) || "{}");
            localStorage.setItem(KEY, JSON.stringify({ ...prev, ...s }));
            localStorage.setItem("infinibot.uiMode.v1", m);
            sessionStorage.setItem("infinibot.profiles.gatePassed", "1");
            localStorage.setItem("infinibot.profiles.gateEnabled.v1", "0");
          } catch {}
          // eslint-disable-next-line no-eval
          (0, eval)(rulesJs);
        }, settings, mode, rules);
        // set the side gateway's mode (server-side source of truth)
        await page.goto(`${base}/chat${legacySettings ? "" : `?lang=${locale}`}`, { waitUntil: "domcontentloaded", timeout: 45000 });
        await new Promise((r) => setTimeout(r, 4000));
        await page.evaluate(async (m) => {
          const c = window.__infinibotGatewayClient;
          try { await c?.request?.("ui.mode.set", { mode: m }); } catch {}
        }, mode).catch(() => {});
        for (const route of routes) {
          const t0 = Date.now();
          try {
            if (spa) {
              await page.evaluate((r) => {
                history.pushState({}, "", r);
                dispatchEvent(new PopStateEvent("popstate"));
              }, route);
            } else {
              await page.goto(`${base}${route}${legacySettings ? "" : `?lang=${locale}`}`, { waitUntil: "domcontentloaded", timeout: 45000 });
            }
            await new Promise((r) => setTimeout(r, settleMs));
            const r = await page.evaluate(collectInPage);
            const finalPath = await page.evaluate(() => location.pathname);
            const total = r.translated + r.english;
            const row = { label, mode, locale, route, finalPath, translated: r.translated, english: r.english, total, coverage: total ? +(100 * r.translated / total).toFixed(1) : 100, englishSamples: r.englishSamples, englishAll: r.englishAll, visible: r.visible, ms: Date.now() - t0 };
            results.push(row);
            console.log(`${label} ${mode.padEnd(8)} ${locale} ${route.padEnd(18)} ${String(row.coverage).padStart(5)}%  (${r.translated}/${total})${row.english ? `  e.g. ${r.englishSamples.slice(0, 3).map((s) => JSON.stringify(s.slice(0, 40))).join(", ")}` : ""}`);
          } catch (e) {
            results.push({ label, mode, locale, route, error: String(e.message || e) });
            console.log(`${label} ${mode} ${locale} ${route} ERROR ${e.message}`);
          }
        }
        await page.close();
      }
    }
  } finally {
    await browser.close().catch(() => {});
    try { browser.process()?.kill("SIGKILL"); } catch {}
    srv?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  const harvested = [...new Set(results.flatMap((r) => r.englishAll ?? []))].sort();
  fs.writeFileSync(path.join(outDir, `${label}.json`), JSON.stringify({ label, gateway: gateway.replace(/\/\/.*@/, "//"), dist: dist || "(gateway)", viewport: `${vw}x${vh}`, at: new Date().toISOString(), results: results.map(({ englishAll, visible, ...r }) => r) }, null, 1));
  fs.writeFileSync(path.join(outDir, `${label}-visible.json`), JSON.stringify([...new Set(results.flatMap((r) => r.visible ?? []))].sort(), null, 1));
  fs.writeFileSync(path.join(outDir, `${label}-english.json`), JSON.stringify(harvested, null, 1));
  const ok = results.filter((r) => !r.error);
  const min = Math.min(...ok.map((r) => r.coverage));
  const avg = ok.reduce((n, r) => n + r.coverage, 0) / Math.max(ok.length, 1);
  console.log(`\n${label}: ${ok.length} pages, average ${avg.toFixed(1)}%, minimum ${min}%, ${harvested.length} distinct English strings left`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
