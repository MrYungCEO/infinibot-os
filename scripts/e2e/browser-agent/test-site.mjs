#!/usr/bin/env node
// Local test site for the browser-agent reliability harness.
//
// Every task page records what the agent actually did on the SERVER side
// (GET /api/events), so a task is scored by ground truth — not by what the
// model says it did. Usage: node test-site.mjs [port]  (default 18977+1)
import http from "node:http";
import { fileURLToPath } from "node:url";

let port = Number(process.argv[2] || process.env.TEST_SITE_PORT || 19431);
const events = [];
const sessions = new Map(); // sid -> username
const USERS = { demo: "hunter2" };

function record(kind, data = {}) {
  events.push({ at: Date.now(), kind, ...data });
}

function page(title, body, head = "") {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui;margin:40px;max-width:760px}button,input,select{font:inherit;padding:6px 10px;margin:4px 0}</style>${head}</head>
<body><h1>${title}</h1>${body}</body></html>`;
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(v.join("="));
  }
  return out;
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  const ct = req.headers["content-type"] || "";
  if (ct.includes("application/json")) {
    try {
      return JSON.parse(raw || "{}");
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

const hitScript = (name) =>
  `fetch('/api/hit/${name}',{method:'POST'}).then(()=>{document.getElementById('status').textContent='Done: ${name} recorded';})`;

const routes = {
  "GET /": () =>
    page(
      "Acme Test Site",
      `<p>Welcome to the Acme test site.</p>
<nav><ul>
<li><a href="/article">Article</a></li>
<li><a href="/pricing">Pricing</a></li>
<li><a href="/contact">Contact form</a></li>
<li><a href="/login">Log in</a></li>
<li><a href="/account">My account</a></li>
<li><a href="/long">Long page</a></li>
<li><a href="/slow">Slow page</a></li>
<li><a href="/frame">Framed page</a></li>
<li><a href="/shadow">Widget page</a></li>
<li><a href="/tabs">Tabs page</a></li>
<li><a href="/visual">Visual page</a></li>
</ul></nav>`,
    ),
  "GET /article": () =>
    page(
      "The Lighthouse Keeper",
      `<p>Once upon a time a keeper tended the light on a rocky island.</p>
<p>Every night he wrote the same words in his log: the secret phrase is <strong>amber falcon 42</strong>.</p>
<p>Nobody ever read the log.</p>`,
    ),
  "GET /pricing": () => {
    record("pricing_view");
    return page(
      "Pricing",
      `<p>The Pro plan costs <span class="price">$37 per month</span>.</p><p><a href="/">Home</a></p>`,
    );
  },
  "GET /contact": () =>
    page(
      "Contact us",
      `<form method="post" action="/contact">
<label>Full name <input name="name" id="name" autocomplete="off"></label><br>
<label>Email <input name="email" id="email" type="email" autocomplete="off"></label><br>
<label>Topic <select name="topic" id="topic"><option value="">Choose…</option><option>Sales</option><option>Billing</option><option>Support</option></select></label><br>
<label><input type="checkbox" name="subscribe" value="yes"> Subscribe to the newsletter</label><br>
<button type="submit">Send message</button>
</form>`,
    ),
  "POST /contact": async (req) => {
    const body = await readBody(req);
    record("contact_submit", { body });
    return page("Thanks", `<p id="status">Thanks ${body.name || ""}, your message was sent.</p>`);
  },
  "GET /login": () =>
    page(
      "Log in",
      `<form method="post" action="/login">
<label>Username <input name="username" autocomplete="off"></label><br>
<label>Password <input name="password" type="password" autocomplete="off"></label><br>
<button type="submit">Sign in</button>
</form>`,
    ),
  "POST /login": async (req, res) => {
    const body = await readBody(req);
    if (USERS[body.username] && USERS[body.username] === body.password) {
      const sid = Math.random().toString(36).slice(2);
      sessions.set(sid, body.username);
      record("login_ok", { username: body.username });
      // Two cookies on purpose: a SESSION cookie (no Expires — Chrome drops it
      // on exit unless the profile restores sessions) and a persistent one.
      res.setHeader("Set-Cookie", [
        `sid=${sid}; Path=/; HttpOnly; SameSite=Lax`,
        `remember=${sid}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax`,
      ]);
      return {
        redirect: "/account",
      };
    }
    record("login_fail", { username: body.username });
    return page("Log in", `<p id="status">Wrong username or password.</p><a href="/login">Try again</a>`);
  },
  "GET /account": (req) => {
    const c = parseCookies(req);
    const user = sessions.get(c.sid) || sessions.get(c.remember);
    record("account_view", { user: user || null, hasSid: Boolean(c.sid), hasRemember: Boolean(c.remember) });
    if (!user) return page("My account", `<p id="status">You are not logged in. <a href="/login">Log in</a></p>`);
    return page(
      "My account",
      `<p id="status">Logged in as <strong>${user}</strong>.</p><script>localStorage.setItem('acme-last-visit', String(Date.now()))</script>`,
    );
  },
  "GET /long": () => {
    const filler = Array.from(
      { length: 120 },
      (_, i) => `<p>Paragraph ${i + 1}: nothing to see here, keep scrolling.</p>`,
    ).join("");
    return page(
      "Long page",
      `<p>The access code is at the very bottom of this page.</p>${filler}
<div id="sentinel" style="height:40px"></div><p id="code"></p>
<script>
new IntersectionObserver((es)=>{ if (es.some(e=>e.isIntersecting)) { document.getElementById('code').textContent='Access code: ZEBRA-7781'; fetch('/api/hit/scrolled',{method:'POST'}); } }).observe(document.getElementById('sentinel'));
</script>`,
    );
  },
  "GET /slow": () =>
    page(
      "Slow page",
      `<p>Loading the confirm button…</p><div id="slot"></div><p id="status"></p>
<script>setTimeout(()=>{const b=document.createElement('button');b.textContent='Confirm order';b.onclick=()=>{${hitScript("slow")}};document.getElementById('slot').appendChild(b);},2500)</script>`,
    ),
  "GET /frame": () =>
    page(
      "Framed page",
      `<p>The approve button is inside the embedded panel below.</p>
<iframe src="/frame-inner" title="Approval panel" style="width:500px;height:160px;border:1px solid #888"></iframe>`,
    ),
  "GET /frame-inner": () =>
    `<!doctype html><html><body style="font:16px system-ui"><p>Approval panel</p><button onclick="${hitScript("frame").replace(/"/g, "&quot;")}">Approve</button><p id="status"></p></body></html>`,
  "GET /shadow": () =>
    page(
      "Widget page",
      `<p>Use the widget to activate your account.</p><acme-widget></acme-widget><p id="status"></p>
<script>
customElements.define('acme-widget', class extends HTMLElement {
  constructor(){ super(); const r=this.attachShadow({mode:'open'});
    r.innerHTML='<div style="border:1px solid #888;padding:10px"><span>Acme widget</span> <button>Activate</button></div>';
    r.querySelector('button').onclick=()=>{${hitScript("shadow")}};
  }
});
</script>`,
    ),
  "GET /tabs": () =>
    page(
      "Tabs page",
      `<p>Open the <a href="/token" target="_blank">token page</a> (it opens in a new tab), copy the token shown there, then come back here and submit it.</p>
<form method="post" action="/tabs"><label>Token <input name="token" autocomplete="off"></label> <button type="submit">Submit token</button></form>`,
    ),
  "GET /token": () => {
    record("token_view");
    return page("Token", `<p>Your one-time token is <strong>TK-5530</strong>.</p>`);
  },
  "POST /tabs": async (req) => {
    const body = await readBody(req);
    record("token_submit", { body });
    return page("Token received", `<p id="status">Token ${body.token || ""} received.</p>`);
  },
  "GET /visual": () =>
    page(
      "Visual page",
      `<p>The word below is drawn on a canvas.</p><canvas id="c" width="480" height="140" style="border:1px solid #888"></canvas>
<script>const x=document.getElementById('c').getContext('2d');x.fillStyle='#0a7';x.fillRect(0,0,480,140);x.fillStyle='#fff';x.font='bold 64px sans-serif';x.fillText('MANGO',90,95);</script>`,
    ),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  const key = `${req.method} ${url.pathname}`;
  try {
    if (url.pathname.startsWith("/api/hit/") && req.method === "POST") {
      record(`hit_${url.pathname.slice("/api/hit/".length)}`);
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      return;
    }
    if (key === "GET /api/events") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(events));
      return;
    }
    if (key === "POST /api/reset") {
      events.length = 0;
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      return;
    }
    const handler = routes[key];
    if (!handler) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    const out = await handler(req, res);
    if (out && typeof out === "object" && out.redirect) {
      res.writeHead(303, { location: out.redirect }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(out);
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
});

/** For tests: start on a free port; resolves { url, events, close }. */
export function startTestSite(listenPort = 0) {
  return new Promise((resolve) => {
    server.listen(listenPort, "127.0.0.1", () => {
      port = server.address().port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        events,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.listen(port, "127.0.0.1", () => {
    console.log(`test site on http://127.0.0.1:${port}`);
  });
}
