#!/usr/bin/env node
/**
 * Layout overlap check — the top control bar, the toast stack and the
 * notifications panel must never cover the right-hand sidebar chat's header,
 * and none of them may sit under the bar (owner bug 2026-11-10).
 *
 * Loads the REAL built control UI (any dist dir) in headless Chrome, served
 * same-origin with /api + WebSocket tunnelled to a gateway, then for each
 * viewport × mode: opens the sidebar chat, raises a sticky toast, opens the
 * notifications panel and compares getBoundingClientRect() of every pair.
 *
 *   node ui/scripts/layout-overlap-check.mjs --dist dist/control-ui \
 *     --gateway http://127.0.0.1:18789 --out /tmp/overlap [--route /browser]
 *
 * Credentials come from INFINIBOT_GATEWAY_PASSWORD / _TOKEN or
 * ~/.infinibot/infinibot.json and are never printed. The UI mode is forced
 * per page by rewriting the ui.mode.get reply in the page; ui.mode.set is
 * dropped, so the owner's saved mode is never changed.
 * Exit code 0 = no overlaps, 1 = overlaps found, 2 = harness error.
 */
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]?.startsWith("--") ? "1" : all[i + 1] ?? "1"]);
    return acc;
  }, []),
);
const DIST = path.resolve(args.dist ?? "dist/control-ui");
const GATEWAY = new URL(args.gateway ?? "http://127.0.0.1:18789");
const OUT = path.resolve(args.out ?? path.join(os.tmpdir(), "ib-overlap"));
const ROUTE = args.route ?? "/browser";
const ONLY = args.only ? String(args.only).split(",") : null;
const LABEL = args.label ?? "run";
fs.mkdirSync(OUT, { recursive: true });

function readAuth() {
  if (process.env.INFINIBOT_GATEWAY_TOKEN) return { token: process.env.INFINIBOT_GATEWAY_TOKEN };
  if (process.env.INFINIBOT_GATEWAY_PASSWORD) return { password: process.env.INFINIBOT_GATEWAY_PASSWORD };
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".infinibot", "infinibot.json"), "utf8"));
    const a = cfg?.gateway?.auth ?? {};
    return { password: a.password, token: a.token };
  } catch {
    return {};
  }
}
const AUTH = readAuth();

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webp": "image/webp" };

function serve() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(u.pathname);
    const i = p.indexOf("/assets/");
    const rel = i >= 0 ? p.slice(i + 1) : p.slice(1);
    const file = path.join(DIST, rel);
    if (file.startsWith(DIST) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.setHeader("Content-Type", TYPES[path.extname(file)] ?? "application/octet-stream");
      fs.createReadStream(file).pipe(res);
      return;
    }
    const api = p.startsWith("/api/") || p.startsWith("/avatar") || (path.extname(p) !== "" && i < 0);
    if (!api) {
      res.setHeader("Content-Type", "text/html");
      fs.createReadStream(path.join(DIST, "index.html")).pipe(res);
      return;
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !["host", "origin", "referer", "cookie"].includes(k)) headers[k] = v;
    const secret = AUTH.token || AUTH.password;
    if (secret) headers.authorization = `Bearer ${secret}`;
    headers["x-infinibot-request"] = "1";
    const up = http.request({ hostname: GATEWAY.hostname, port: GATEWAY.port || 80, path: `${u.pathname}${u.search}`, method: req.method, headers: { ...headers, host: GATEWAY.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  const sockets = new Set();
  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(Number(GATEWAY.port || 80), GATEWAY.hostname, () => {
      const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
      const raw = req.rawHeaders;
      for (let k = 0; k < raw.length; k += 2) {
        const lk = raw[k].toLowerCase();
        if (lk === "host") lines.push(`Host: ${GATEWAY.host}`);
        else if (lk === "origin") lines.push(`Origin: http://${GATEWAY.host}`);
        else lines.push(`${raw[k]}: ${raw[k + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    for (const s of [socket, upstream]) { sockets.add(s); s.on("error", () => {}); s.on("close", () => sockets.delete(s)); }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, sockets, port: server.address().port })));
}

const SCENARIOS = [
  { name: "1440-simple", vp: { width: 1440, height: 900 }, mode: "simple" },
  { name: "1440-advanced", vp: { width: 1440, height: 900 }, mode: "advanced" },
  { name: "2048z07-simple", vp: { width: 2048, height: 1132 }, mode: "simple", zoom: 0.7 },
  { name: "2048z07-advanced", vp: { width: 2048, height: 1132 }, mode: "advanced", zoom: 0.7 },
  { name: "390-simple", vp: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, mode: "simple" },
  { name: "390-advanced", vp: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, mode: "advanced" },
].filter((s) => !ONLY || ONLY.includes(s.name));

/* Runs in the page: collect rects of every floating surface (viewport px). */
function measure() {
  const deep = (root, sel) => {
    const out = [];
    const walk = (r) => {
      for (const el of r.querySelectorAll(sel)) out.push(el);
      for (const el of r.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(root);
    return out;
  };
  const vis = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return { x: r.left, y: r.top, w: r.width, h: r.height, z: cs.zIndex };
  };
  const union = (rs) => {
    const v = rs.filter(Boolean);
    if (!v.length) return null;
    const x = Math.min(...v.map((r) => r.x)), y = Math.min(...v.map((r) => r.y));
    return { x, y, w: Math.max(...v.map((r) => r.x + r.w)) - x, h: Math.max(...v.map((r) => r.y + r.h)) - y };
  };
  const out = { vw: innerWidth, vh: innerHeight, zoom: getComputedStyle(document.body).zoom, rootAttrs: [...document.documentElement.attributes].map((a) => a.name).filter((n) => n.startsWith("data-")), docks: document.querySelectorAll("agent-chat-modal").length, items: {} };
  if (globalThis.__IB_OVERLAP_DEBUG) {
    const rs = getComputedStyle(document.documentElement);
    const np = document.querySelector(".np-panel");
    const bn = document.querySelector(".simple-mode-banner");
    out.debug = { headH: rs.getPropertyValue("--ib-chat-sheet-head-h"), topInset: rs.getPropertyValue("--ib-top-inset"), npTop: np && getComputedStyle(np).top, bnDisplay: bn && getComputedStyle(bn).display, htmlZoom: rs.zoom, mq: matchMedia("(max-width: 600px)").matches };
  }
  out.items.topbar = vis(document.querySelector("infinibot-app > .shell > .topbar"));
  const mnav = document.querySelector("ib-mobile-nav")?.shadowRoot;
  out.items.phoneTopBar = vis(mnav?.querySelector("header.top"));
  out.items.phoneTabs = vis(mnav?.querySelector("nav.tabs"));
  const dock = document.querySelector("agent-chat-modal:not([integrated])");
  const dr = dock?.shadowRoot;
  const head = dr?.querySelector(".dock .head") ?? dr?.querySelector(".head");
  if (head) {
    // Header + the control rows under it (session tabs, read-aloud/voice row).
    const rows = [vis(head)];
    let n = head.nextElementSibling;
    while (n && rows.length < 4) {
      const r = vis(n);
      if (r && r.h < 90) rows.push(r);
      else if (r) break;
      n = n.nextElementSibling;
    }
    out.items.dockChrome = union(rows);
  }
  out.items.dock = vis(dr?.querySelector(".dialog"));
  deep(document, ".gn-stack .gn-card").forEach((el, i) => (out.items[`toast${i}`] = vis(el)));
  const pt = document.querySelector("proactive-overlay-host")?.shadowRoot?.querySelector("proactive-toast")?.shadowRoot;
  pt?.querySelectorAll(".pt-toast").forEach((el, i) => (out.items[`fyi${i}`] = vis(el)));
  out.items.notifPanel = vis(document.querySelector(".np-panel"));
  out.items.backToChat = vis(document.querySelector("ib-simple-back-to-chat")?.shadowRoot?.querySelector(".back"));
  out.items.simpleBanner = vis(document.querySelector(".simple-mode-banner"));
  // Interactive controls of the page itself (buttons, fields, links, tabs):
  // a toast may sit over page content, never over something you can click.
  const main = document.querySelector("infinibot-app > .shell > main.content");
  if (main) {
    const ctl = "button, a[href], input, select, textarea, [role=button], [role=tab], [contenteditable=true]";
    // Hide the floating layers under test so elementFromPoint tells whether a
    // control is visible at all (e.g. not already under the sidebar-chat sheet).
    const floating = [...document.querySelectorAll(".gn-stack, proactive-overlay-host, .np-panel")];
    const prev = floating.map((el) => el.style.visibility);
    floating.forEach((el) => (el.style.visibility = "hidden"));
    let i = 0;
    try {
      for (const el of deep(main, ctl)) {
        if (el.closest?.(".simple-mode-banner")) continue;
        const r = vis(el);
        if (!r) continue;
        // A whole live-browser / canvas surface is page content, not chrome.
        if (r.w * r.h > innerWidth * innerHeight * 0.12) continue;
        if (r.x + r.w < 0 || r.y + r.h < 0 || r.x > innerWidth || r.y > innerHeight) continue;
        const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.x + r.w / 2)), Math.min(innerHeight - 1, Math.max(0, r.y + r.h / 2)));
        const root = top?.getRootNode?.();
        const inside = top && (el.contains(top) || top.contains(el) || main.contains(top) || (root instanceof ShadowRoot && main.contains(root.host)));
        if (!inside) continue; // already covered by the dock / a bar
        // Chrome only: controls in bars / headers / toolbars / tabs or pinned
        // (fixed / sticky / absolute) overlays. Ordinary scrolled content (a
        // kanban card's button, a list row) may sit under a transient toast.
        // World objects inside the mesh scene (agent cards, review chips) move
        // with the camera: they are content even though they are absolutely placed.
        if (el.closest?.(".rm-root, .bx-layer > .bx-tooltip")) continue;
        let chrome = false;
        for (let n = el; n && n !== main; ) {
          const cs = getComputedStyle(n);
          const cls = typeof n.className === "string" ? n.className : "";
          if (/^(fixed|sticky|absolute)$/.test(cs.position) && n !== el) chrome = true;
          if (/^(HEADER|NAV)$/.test(n.tagName) || /^(toolbar|tablist|menubar)$/.test(n.getAttribute?.("role") || "")) chrome = true;
          if (/(toolbar|header|subtab|topbar|tabs\b|filter|hud|zoom|controls|actions)/i.test(cls)) chrome = true;
          if (chrome) break;
          n = n.parentElement ?? (n.getRootNode?.() instanceof ShadowRoot ? n.getRootNode().host : null);
        }
        if (!chrome) continue;
        out.items[`pageCtl${i++}`] = { ...r, label: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40) };
      }
    } finally {
      floating.forEach((el, k) => (el.style.visibility = prev[k]));
    }
  }
  for (const k of Object.keys(out.items)) if (!out.items[k]) delete out.items[k];
  return out;
}

const RULES = [
  // [a, b] must not intersect. Prefix match: "toast" = every toast card.
  ["toast", "topbar"], ["toast", "phoneTopBar"], ["toast", "phoneTabs"], ["toast", "dockChrome"],
  ["toast", "notifPanel"], ["toast", "simpleBanner"], ["toast", "backToChat"],
  ["fyi", "topbar"], ["fyi", "dockChrome"], ["fyi", "notifPanel"], ["fyi", "toast"],
  ["notifPanel", "topbar"], ["notifPanel", "phoneTopBar"], ["notifPanel", "dockChrome"], ["notifPanel", "phoneTabs"],
  ["dockChrome", "topbar"], ["dockChrome", "phoneTopBar"], ["dockChrome", "backToChat"],
  ["backToChat", "topbar"], ["simpleBanner", "dock"],
  ["toast", "pageCtl"], ["fyi", "pageCtl"],
];
function overlaps(m) {
  const keys = Object.keys(m.items);
  const hit = [];
  const inter = (a, b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 1 && h > 1 ? { w: Math.round(w), h: Math.round(h) } : null;
  };
  for (const [pa, pb] of RULES) {
    for (const ka of keys.filter((k) => k === pa || (k.startsWith(pa) && /^\d+$/.test(k.slice(pa.length))))) {
      for (const kb of keys.filter((k) => k === pb || (k.startsWith(pb) && /^\d+$/.test(k.slice(pb.length))))) {
        if (ka === kb) continue;
        const i = inter(m.items[ka], m.items[kb]);
        if (i) hit.push(`${ka} × ${kb}${m.items[kb].label ? ` "${m.items[kb].label}"` : ""} (${i.w}×${i.h}px)`);
      }
    }
  }
  // Fully on screen.
  for (const k of keys.filter((k) => /^(toast|fyi)\d+$|^notifPanel$/.test(k))) {
    const r = m.items[k];
    if (r.x < -1 || r.y < -1 || r.x + r.w > m.vw + 1 || r.y + r.h > m.vh + 1) hit.push(`${k} off-screen`);
  }
  return hit;
}

async function main() {
  if (!fs.existsSync(path.join(DIST, "index.html"))) throw new Error(`no index.html in ${DIST}`);
  const { server, sockets, port } = await serve();
  const exe = ["/opt/google/chrome/chrome", "/usr/bin/google-chrome"].find((p) => fs.existsSync(p));
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: exe,
    userDataDir: path.join(os.tmpdir(), "ib-overlap-harness-profile"), // one device identity across runs
    // SwiftShader WebGL so the mesh / 3D pages render their real toolbars.
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const results = [];
  try {
    for (const sc of SCENARIOS) {
      const page = await browser.newPage();
      try {
        await page.setViewport(sc.vp);
        await page.evaluateOnNewDocument(
          (settings, mode) => {
            try {
              const KEY = "infinibot.control.settings.v1";
              const prev = JSON.parse(localStorage.getItem(KEY) || "{}");
              localStorage.setItem(KEY, JSON.stringify({ ...prev, ...settings }));
              localStorage.setItem("infinibot.uiMode.v1", mode);
              sessionStorage.setItem("infinibot.profiles.gatePassed", "1");
              localStorage.setItem("infinibot.profiles.gateEnabled.v1", "0");
            } catch {}
            // Force the UI mode for this page only: rewrite ui.mode.get, drop ui.mode.set.
            const NativeWS = window.WebSocket;
            const modeIds = new Set();
            window.WebSocket = class extends NativeWS {
              constructor(...a) {
                super(...a);
                const add = this.addEventListener.bind(this);
                this.addEventListener = (type, fn, opts) => {
                  if (type !== "message") return add(type, fn, opts);
                  return add(type, (ev) => {
                    try {
                      const f = JSON.parse(ev.data);
                      if (f?.type === "res" && modeIds.has(f.id)) {
                        modeIds.delete(f.id);
                        f.ok = true;
                        f.payload = { ...(f.payload || {}), mode };
                        return fn.call(this, new MessageEvent("message", { data: JSON.stringify(f) }));
                      }
                    } catch {}
                    return fn.call(this, ev);
                  }, opts);
                };
              }
              send(data) {
                try {
                  const f = JSON.parse(data);
                  if (f?.method === "ui.mode.get") modeIds.add(f.id);
                  if (f?.method === "ui.mode.set") return;
                } catch {}
                return super.send(data);
              }
              set onmessage(fn) { this.addEventListener("message", fn); }
            };
          },
          { gatewayUrl: `ws://127.0.0.1:${port}`, password: AUTH.password ?? "", token: AUTH.token ?? "", theme: "dark", navCollapsed: false },
          sc.mode,
        );
        if (process.env.IB_OVERLAP_DEBUG) await page.evaluateOnNewDocument(() => { globalThis.__IB_OVERLAP_DEBUG = 1; });
        await page.goto(`http://127.0.0.1:${port}${ROUTE}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.waitForFunction(() => document.querySelector("infinibot-app")?.connected === true, { timeout: 30_000 }).catch(() => {});
        await page.waitForFunction(
          (mode) => !!document.querySelector(mode === "simple" ? "infinibot-app > .shell.shell--simple" : "infinibot-app > .shell:not(.shell--simple)"),
          { timeout: 15_000 },
          sc.mode,
        ).catch(() => {});
        // Same rules as styles/viewport-scale.css (laptop band), applied at 2048.
        if (sc.zoom)
          await page.addStyleTag({
            content: `body{zoom:${sc.zoom}!important}infinibot-app{min-height:calc(100dvh / ${sc.zoom})!important}.shell,.shell--chat{height:calc(100dvh / ${sc.zoom})!important;min-height:calc(100dvh / ${sc.zoom})!important}`,
          });
        await new Promise((r) => setTimeout(r, 2500));
        // 1) one sticky toast, no dock  2) + sidebar chat open  3) + bell panel open.
        await page.evaluate(() => {
          const app = document.querySelector("infinibot-app");
          const n = { id: "overlap-check", type: "success", title: "Connected", message: "Gateway connection established", timestamp: Date.now(), duration: 0, dismissed: false, icon: "✓" };
          app.notifications = [...(app.notifications ?? []).filter((x) => x.id !== n.id), n];
          app.requestUpdate?.();
          // The stack holds the same state object: nudge it to re-read.
          document.querySelector("notification-stack")?.requestUpdate?.();
        });
        await new Promise((r) => setTimeout(r, 900));
        const noDock = await page.evaluate(measure);
        const shot0 = path.join(OUT, `${LABEL}-${sc.name}-toast.png`);
        await page.screenshot({ path: shot0 });
        await page.evaluate(() => window.agentChat?.open?.({}));
        await new Promise((r) => setTimeout(r, 1200));
        const toastOnly = await page.evaluate(measure);
        const shotA = path.join(OUT, `${LABEL}-${sc.name}-dock-toast.png`);
        await page.screenshot({ path: shotA });
        await page.evaluate(() => {
          const app = document.querySelector("infinibot-app");
          app.notificationHistoryOpen = true;
          app.requestUpdate?.();
          document.querySelector("notifications-panel")?.requestUpdate?.();
        });
        await new Promise((r) => setTimeout(r, 700));
        const withPanel = await page.evaluate(measure);
        const shotB = path.join(OUT, `${LABEL}-${sc.name}-dock-toast-panel.png`);
        await page.screenshot({ path: shotB });
        const issues = [
          ...overlaps(noDock).map((s) => `[toast] ${s}`),
          ...overlaps(toastOnly).map((s) => `[dock+toast] ${s}`),
          ...overlaps(withPanel).map((s) => `[+panel] ${s}`),
        ];
        const connected = await page.evaluate(() => document.querySelector("infinibot-app")?.connected === true);
        const slim = (m) => (process.env.IB_OVERLAP_DEBUG ? m : { ...m, items: Object.fromEntries(Object.entries(m.items).filter(([k]) => !k.startsWith("pageCtl"))) });
        results.push({ scenario: sc.name, route: ROUTE, connected, issues, shots: [shot0, shotA, shotB], rects: { noDock: slim(noDock), toastOnly: slim(toastOnly), withPanel: slim(withPanel) } });
        console.log(`${issues.length ? "FAIL" : "PASS"} ${sc.name}${connected ? "" : " (gateway not connected)"}${issues.length ? `\n   - ${issues.join("\n   - ")}` : ""}`);
      } finally {
        await page.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
    try { browser.process()?.kill("SIGKILL"); } catch {}
    for (const s of sockets) s.destroy();
    server.close();
  }
  fs.writeFileSync(path.join(OUT, `${LABEL}-results.json`), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => r.issues.length);
  console.log(`\n${results.length - failed.length}/${results.length} scenarios clean → ${path.join(OUT, `${LABEL}-results.json`)}`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((e) => {
  console.error("harness error:", e?.message ?? e);
  process.exitCode = 2;
});
