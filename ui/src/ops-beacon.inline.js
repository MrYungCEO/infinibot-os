/* InfiniBot reliability beacon (reliability A1). Inlined into ui/index.html (Cloud /app)
   and the marketing site. Off on any other host (local gateways never report).
   Sends at most a handful of tiny events per page view with navigator.sendBeacon:
   JS errors, failed /api calls (status only), blank / slow / abandoned loads and web
   vitals (LCP, CLS, INP, FCP, TTFB). No content, no form values, no query strings,
   no cookies; the server reduces the user agent to a coarse label. */
(function () {
  try {
    var H = location.hostname;
    var SITE = /(^|\.)infinibotos\.com$/.test(H) && H.indexOf("cloud.") !== 0 ? "marketing" : /^cloud\.infinibotos\.com$|infinibot-cloud\.netlify\.app$/.test(H) ? (location.pathname.indexOf("/app") === 0 ? "app" : "cloud-site") : "";
    if (!SITE || !navigator.sendBeacon || window.__ibOps) return;
    // Automated browsers (E2E suites, screenshot tools) would pollute real-user numbers.
    var forced = false; try { forced = localStorage.getItem("ib.ops.beacon") === "on"; } catch (e) {}
    if (navigator.webdriver && !forced) return;
    window.__ibOps = 1;
    var EP = "https://cloud.infinibotos.com/api/ops/beacon";
    var SAMPLE = 0.5; // web-vitals sampling; errors / blank loads are always sent (capped)
    var vitalsOn = Math.random() < SAMPLE;
    var q = [], sent = 0, MAX = 12, errs = 0, t0 = Date.now();
    var V = { lcp: null, cls: 0, inp: 0, fcp: null };
    function route() { return location.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":id").slice(0, 120); }
    function strip(s) { return String(s || "").replace(/https?:\/\/[^\s"')]+/g, function (u) { return u.split(/[?#]/)[0]; }).slice(0, 300); }
    function push(kind, extra) {
      if (sent + q.length >= MAX) return;
      var e = { kind: kind, route: route(), detail: {} };
      for (var k in extra) if (extra.hasOwnProperty(k)) { if (k === "detail") { for (var d in extra.detail) e.detail[d] = extra.detail[d]; } else e[k] = extra[k]; }
      q.push(e);
    }
    function flush() {
      if (!q.length) return;
      var body = JSON.stringify({ site: SITE, events: q.splice(0, q.length) });
      sent += JSON.parse(body).events.length;
      try { navigator.sendBeacon(EP, new Blob([body], { type: "text/plain" })); } catch (e) {}
    }
    // JS errors (first 5 per page view).
    addEventListener("error", function (ev) {
      if (++errs > 5) return;
      if (ev && ev.target && ev.target !== window && (ev.target.src || ev.target.href)) {
        push("client.js_error", { errorClass: "ResourceLoad", message: "failed to load " + strip(ev.target.src || ev.target.href) });
      } else {
        push("client.js_error", { errorClass: (ev.error && ev.error.name) || "Error", message: strip(ev.message), detail: { file: strip(ev.filename).split("/").pop(), line: ev.lineno, col: ev.colno } });
      }
      setTimeout(flush, 1000);
    }, true);
    addEventListener("unhandledrejection", function (ev) {
      if (++errs > 5) return;
      var r = ev && ev.reason;
      push("client.js_error", { errorClass: (r && r.name) || "UnhandledRejection", message: strip(r && r.message ? r.message : r) });
      setTimeout(flush, 1000);
    });
    // Failed API calls: same-origin /api/* 5xx or network errors (path + status only).
    if (window.fetch) {
      var of = window.fetch;
      window.fetch = function (input, init) {
        var url = typeof input === "string" ? input : (input && input.url) || "";
        var p = of.apply(this, arguments);
        if (/\/api\//.test(url) && url.indexOf("/api/ops/") < 0) {
          var path = url.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":id").slice(0, 120);
          var m = (init && init.method) || "GET";
          p.then(function (res) {
            if (res && res.status >= 500) { push("client.fetch_failed", { route: path, status: res.status, errorClass: "http_" + res.status, detail: { method: m } }); setTimeout(flush, 1000); }
          }, function (err) {
            if (err && err.name === "AbortError") return;
            push("client.fetch_failed", { route: path, errorClass: "network", message: strip(err && err.message), detail: { method: m } });
            setTimeout(flush, 1000);
          });
        }
        return p;
      };
    }
    // Web vitals (LCP, CLS, INP, FCP) via PerformanceObserver.
    function po(type, cb) { try { new PerformanceObserver(function (l) { l.getEntries().forEach(cb); }).observe({ type: type, buffered: true }); } catch (e) {} }
    po("largest-contentful-paint", function (e) { V.lcp = e.startTime; });
    po("paint", function (e) { if (e.name === "first-contentful-paint") V.fcp = e.startTime; });
    po("layout-shift", function (e) { if (!e.hadRecentInput) V.cls += e.value; });
    po("event", function (e) { if (e.interactionId && e.duration > V.inp) V.inp = e.duration; });
    function nav() { try { return performance.getEntriesByType("navigation")[0] || null; } catch (e) { return null; } }
    function conn() { try { return (navigator.connection && navigator.connection.effectiveType) || ""; } catch (e) { return ""; } }
    // Text + media actually rendered, including inside shadow roots (Lit / web components).
    function rendered() {
      var text = 0, media = 0, seen = 0, stack = [document.body];
      while (stack.length && seen < 6000) {
        var n = stack.pop(); seen++;
        if (!n) continue;
        if (n.nodeType === 3) { text += n.nodeValue.replace(/\s+/g, "").length; continue; }
        if (n.nodeType !== 1 && n.nodeType !== 11) continue;
        var tag = n.tagName || "";
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") continue;
        if (tag === "IMG" || tag === "CANVAS" || tag === "VIDEO" || tag === "svg" || tag === "SVG") media++;
        if (n.shadowRoot) stack.push(n.shadowRoot);
        for (var c = n.childNodes, i = 0; i < c.length; i++) stack.push(c[i]);
        if (text > 200) break;
      }
      return { text: text, media: media, nodes: seen };
    }
    function contentShown() { var r = rendered(); return r.text > 40 || r.media > 3; }
    // Blank-screen: nothing meaningful painted 10 s after navigation start.
    setTimeout(function () {
      if (document.visibilityState === "hidden") return;
      if (!contentShown()) {
        var r = rendered();
        push("client.blank", { errorClass: "blank_10s", detail: { phase: "10s", textLen: r.text, nodes: r.nodes, conn: conn() } });
        flush();
      }
    }, 10000);
    var done = false;
    function finish() {
      if (done) return; done = true;
      var n = nav(), ms = Date.now() - t0;
      var loaded = n ? n.loadEventEnd > 0 : document.readyState === "complete";
      // Left before the page finished loading or before anything was painted: "didn't load in full".
      if (!loaded || V.lcp === null) push("client.abandoned", { errorClass: loaded ? "no_paint" : "left_while_loading", detail: { ms: ms, conn: conn(), visibility: document.visibilityState } });
      else if (V.lcp > 6000 || (n && n.loadEventEnd > 12000)) push("client.slow_load", { errorClass: "slow", detail: { lcp: Math.round(V.lcp), load: n ? Math.round(n.loadEventEnd) : null, conn: conn() } });
      if (vitalsOn && V.lcp !== null) {
        push("client.vitals", { detail: { lcp: Math.round(V.lcp), fcp: V.fcp && Math.round(V.fcp), cls: Math.round(V.cls * 1000) / 1000, inp: Math.round(V.inp), ttfb: n ? Math.round(n.responseStart) : null, dcl: n ? Math.round(n.domContentLoadedEventEnd) : null, load: n ? Math.round(n.loadEventEnd) : null, conn: conn() } });
      }
      flush();
    }
    addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") finish(); });
    addEventListener("pagehide", finish);
  } catch (e) {}
})();
