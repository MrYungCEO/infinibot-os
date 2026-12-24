/**
 * The public booking page — one self-contained HTML document served by the
 * relay site (Netlify) AND by the gateway itself (direct mode). The browser
 * code is the `bookingPageApp` function below, shipped via `toString()` with
 * the shared crypto factory, so it is type-checked here and needs no bundler.
 *
 * Views (query string): ?e=<slug> book · ?r=<requestId> status ·
 * ?m=<manageToken> view / reschedule / cancel · (none) list · &embed=1 compact.
 *
 * Prefill (embedding sites): name, email, phone, a.<questionId>=<answer>,
 * ia=1 (the embedder already asked the intake questions → skip the form),
 * ln=1 (the embedder already recorded the lead → no lead envelope),
 * src=<source label>, utm_*. Embeds receive postMessage events:
 * ib-booking:height · ib-booking:step {step, slug} · ib-booking:done {state, eventSlug}.
 */

import { createHash } from "node:crypto";
import { createBookingCrypto } from "./relay/webcrypto.js";

export type PageConfig = {
  /** API root the page calls (relay site: "/api", gateway: "<prefix>/api"). */
  apiBase: string;
  /** Page root for building links (relay site: "/", gateway: "<prefix>/"). */
  pageBase: string;
  title?: string;
};

/* eslint-disable */
// Runs in the browser. Must stay self-contained: no imports, no outer references.
export function bookingPageApp(IBC: any, cfg: { apiBase: string; pageBase: string }) {
  const $ = (sel: string, root: any = document) => root.querySelector(sel);
  const app = $("#app");
  const qs = new URLSearchParams(location.search);
  const embed = qs.get("embed") === "1";
  if (embed) document.documentElement.classList.add("embed");
  if (embed && qs.get("ia") === "1") document.documentElement.classList.add("asked");
  const theme = qs.get("theme");
  if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
  // Embedder prefill (kept across in-page navigation).
  const PF = {
    name: (qs.get("name") || "").slice(0, 120),
    email: (qs.get("email") || "").slice(0, 200),
    phone: (qs.get("phone") || "").slice(0, 40),
    answers: {} as Record<string, string>,
    asked: qs.get("ia") === "1",
    leadDone: qs.get("ln") === "1",
    src: (qs.get("src") || "").replace(/[^\w.-]/g, "").slice(0, 40),
    utm: {} as Record<string, string>,
  };
  qs.forEach((v, k) => {
    if (k.startsWith("a.") && k.length > 2) PF.answers[k.slice(2, 60)] = v.slice(0, 500);
    if (k.startsWith("utm_")) PF.utm[k.slice(4, 20)] = v.slice(0, 120);
  });
  const KEEP = ["embed", "theme", "name", "email", "phone", "ia", "ln", "src"];
  const viewerTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  })();
  let tz = viewerTz;
  const esc = (v: any) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
    );
  const safeImg = (u: any) => {
    const s = String(u || "");
    return /^\/(?!\/)[\w\-./]+$/.test(s) || /^https:\/\/[^\s"'<>]+$/.test(s) ? s : "";
  };
  const safeHref = (u: any) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || "")) ? String(u) : "");
  const api = async (path: string, init?: RequestInit) => {
    const res = await fetch(cfg.apiBase + path, {
      ...init,
      headers: { "content-type": "application/json" },
    });
    let body: any = null;
    try {
      body = await res.json();
    } catch {}
    return { status: res.status, body: body || {} };
  };
  const fmt = (ms: number, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(undefined, { timeZone: tz, ...o }).format(new Date(ms));
  const dayKey = (ms: number) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  const timeLabel = (ms: number) => fmt(ms, { hour: "numeric", minute: "2-digit" });
  const longWhen = (ms: number) =>
    fmt(ms, {
      weekday: "long",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  const link = (params: Record<string, string>) => {
    const p = new URLSearchParams(params);
    const cur = new URLSearchParams(location.search);
    for (const k of KEEP) if (cur.get(k) && !p.has(k)) p.set(k, cur.get(k)!);
    cur.forEach((v, k) => {
      if ((k.startsWith("a.") || k.startsWith("utm_")) && !p.has(k)) p.set(k, v);
    });
    return cfg.pageBase + "?" + p.toString();
  };
  const go = (params: Record<string, string>) => {
    history.pushState(null, "", link(params));
    route();
  };
  const post = (msg: any) => {
    if (embed && parent !== window) parent.postMessage(msg, "*");
  };
  const reportHeight = () =>
    post({ type: "ib-booking:height", height: document.documentElement.scrollHeight });
  const step = (s: string, slug?: string) =>
    post({ type: "ib-booking:step", step: s, slug: slug || null });
  if (embed && "ResizeObserver" in window) new ResizeObserver(reportHeight).observe(document.body);

  // ── icons (inline SVG, stroke = currentColor) ─────────────────────────
  const sv = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const icons: Record<string, string> = {
    clock: sv('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    video: sv('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>'),
    globe: sv(
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    ),
    check: sv('<path d="m5 12 5 5 9-10"/>'),
    back: sv('<path d="M15 6l-6 6 6 6"/>'),
    next: sv('<path d="M9 6l6 6-6 6"/>'),
    arrow: sv('<path d="M5 12h14M13 6l6 6-6 6"/>'),
    cal: sv('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
    lock: sv(
      '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    ),
    home: sv('<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>'),
    heart: sv('<path d="M12 20s-7-4.4-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.6-9 9-9 9z"/>'),
    brief: sv('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2M3 13h18"/>'),
    cart: sv(
      '<path d="M3 4h2l2.4 11h11L21 8H6.2"/><circle cx="9" cy="19" r="1.4"/><circle cx="18" cy="19" r="1.4"/>',
    ),
    mic: sv(
      '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    ),
    mega: sv('<path d="M3 10v4l11 5V5z"/><path d="M14 8a4 4 0 0 1 0 8M6 15l1.5 5h3L9 16"/>'),
    spark: sv(
      '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
    ),
    bolt: sv('<path d="M13 3 5 14h6l-1 7 8-11h-6z"/>'),
    cloud: sv(
      '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 9.5z"/><path d="m10 13.5 2-2 2 2M12 11.5V16"/>',
    ),
    compass: sv('<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>'),
    ucheck: sv(
      '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 11l2 2 4-4"/>',
    ),
    users: sv(
      '<circle cx="8" cy="8" r="3.2"/><circle cx="16.5" cy="9" r="2.6"/><path d="M2.5 20c0-3 2.5-5.5 5.5-5.5S13.5 17 13.5 20M14 14.6c3.4-.6 7 1.4 7.5 5.4"/>',
    ),
    ux: sv(
      '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 9l4 4M20 9l-4 4"/>',
    ),
    dot: sv('<circle cx="12" cy="12" r="4"/>'),
  };
  const bars = (n: number, of: number) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true" class="bars">${Array.from(
      { length: of },
      (_, i) => {
        const h = 5 + (i * 13) / Math.max(1, of - 1);
        const x = 3 + i * (18 / of) + 1;
        return `<rect x="${x.toFixed(1)}" y="${(20 - h).toFixed(1)}" width="${(18 / of - 2.2).toFixed(1)}" height="${h.toFixed(1)}" rx="1.2" class="${i < n ? "on" : ""}"/>`;
      },
    ).join("")}</svg>`;
  /** Icon for a choice: budget-like questions get rising bars, others a keyword icon. */
  const choiceIcon = (q: any, opt: string, i: number) => {
    const ql = (q.id + " " + q.label).toLowerCase();
    const o = opt.toLowerCase();
    if (/budget|invest|revenue|spend/.test(ql)) return bars(i + 1, (q.options || []).length || 4);
    const map: Array<[RegExp, string]> = [
      [/explor|not sure|later|research/, "compass"],
      [/now|asap|immediate|urgent|this week/, "bolt"],
      [/month|week|quarter|soon/, "cal"],
      [/partner|team|together|with /, "users"],
      [/^yes|it'?s my call|i decide/, "ucheck"],
      [/^no\b|someone else/, "ux"],
      [/home|trade|plumb|roof|hvac|clean|construct/, "home"],
      [/health|beauty|wellness|clinic|salon|spa|med/, "heart"],
      [/commerce|retail|shop|store|product/, "cart"],
      [/creator|coach|educat|course|podcast/, "mic"],
      [/agency|marketing|media|ads/, "mega"],
      [/professional|consult|legal|account|finance|real estate|service/, "brief"],
      [/other|something else/, "spark"],
    ];
    for (const [re, k] of map) if (re.test(o)) return icons[k];
    return icons.dot;
  };
  const shell = (inner: string) => {
    app.innerHTML = inner;
    reportHeight();
  };
  const loading = () =>
    shell(
      '<div class="card loading" aria-busy="true"><div class="spinner"></div><p class="muted">Loading…</p></div>',
    );
  const offlineNote = (online: boolean) =>
    online
      ? ""
      : '<div class="note warn" role="status">The host\'s assistant is offline right now. You can still request a time — it will be confirmed by email as soon as it is back. Nothing is confirmed until then.</div>';
  const tzOptions = () => {
    const zones = Array.from(
      new Set([
        viewerTz,
        tz,
        "UTC",
        "America/Los_Angeles",
        "America/Denver",
        "America/Chicago",
        "America/New_York",
        "Europe/London",
        "Europe/Paris",
        "Asia/Dubai",
        "Asia/Bangkok",
        "Asia/Singapore",
        "Australia/Sydney",
      ]),
    );
    return zones
      .map(
        (z) =>
          `<option value="${esc(z)}" ${z === tz ? "selected" : ""}>${esc(z.replace(/_/g, " "))}</option>`,
      )
      .join("");
  };
  let hostCache: any = null;
  const avatar = (host: any, size = "") => {
    const img = safeImg(host?.avatar);
    const name = String(host?.name || "?");
    return img
      ? `<span class="avatar ${size}"><img src="${esc(img)}" alt="" width="56" height="56" decoding="async"></span>`
      : `<span class="avatar mono ${size}" aria-hidden="true">${esc(name.slice(0, 1))}</span>`;
  };
  const cover = (ev: any, cls: string) => {
    const img = safeImg(ev?.coverImage);
    return `<div class="cover ${cls}${img ? "" : " art"}">${img ? `<img src="${esc(img)}" alt="" decoding="async">` : ""}<span class="cover-glow"></span></div>`;
  };
  /** Stepper: steps list + current index. */
  const stepper = (steps: string[], cur: number) =>
    `<ol class="stepper" aria-label="Progress">${steps
      .map(
        (s, i) =>
          `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}" ${i === cur ? 'aria-current="step"' : ""}><span class="n">${i < cur ? icons.check : i + 1}</span><span class="t">${esc(s)}</span></li>`,
      )
      .join(
        '<li class="bar" aria-hidden="true"></li>',
      )}</ol><p class="sr">Step ${cur + 1} of ${steps.length}: ${esc(steps[cur])}</p>`;
  const stepsFor = (hasIntake: boolean) =>
    hasIntake ? ["Your details", "Pick a time", "Confirm"] : ["Pick a time", "Confirm"];

  // ── list ──────────────────────────────────────────────────────────────
  async function viewList() {
    loading();
    const r = await api("/event-types");
    hostCache = r.body.host || hostCache;
    const ets = r.body.eventTypes || [];
    shell(`<main class="card list rise">
      <header class="list-head">${avatar(r.body.host)}
      <div><p class="eyebrow">Book a time</p><h1>${esc(r.body.host?.name || "Booking")}</h1></div></header>
      ${offlineNote(r.body.online !== false || !r.body.configured)}
      ${
        ets.length
          ? `<ul class="et-list">${ets
              .map(
                (
                  e: any,
                ) => `<li><a class="et" href="${esc(link({ e: e.slug }))}" data-slug="${esc(e.slug)}">
            ${cover(e, "thumb")}
            <span class="et-body"><span class="et-name">${esc(e.name)}</span>
            <span class="meta"><span class="pill">${icons.clock}${e.durationMin} min</span><span class="pill">${icons.video}${esc(e.locationLabel)}</span></span>
            ${e.description ? `<span class="et-desc">${esc(e.description)}</span>` : ""}</span>
            <span class="et-go" aria-hidden="true">${icons.arrow}</span></a></li>`,
              )
              .join("")}</ul>`
          : `<p class="muted">${r.body.configured === false ? "Booking is being set up. Please check back soon." : "No meeting types are open right now."}</p>`
      }
      <footer class="powered">${icons.lock}<span>Encrypted in your browser · Scheduling by InfiniBot</span></footer></main>`);
    app.querySelectorAll("a.et").forEach((a: any) =>
      a.addEventListener("click", (ev: Event) => {
        ev.preventDefault();
        go({ e: a.dataset.slug });
      }),
    );
  }

  // ── book / reschedule ─────────────────────────────────────────────────
  type IntakeData = {
    name: string;
    email: string;
    phone: string;
    answers: Record<string, any>;
  } | null;
  type EvState = {
    ev: any;
    online: boolean;
    encKey: any;
    powBits: number;
    host: any;
    month: string;
    day: string | null;
    slot: number | null;
    step: "intake" | "calendar";
    intake: IntakeData;
    hadIntake: boolean;
  };
  /** Intake carried across a routing hop (so the routed event never re-asks). */
  let carried: { slug: string; intake: NonNullable<IntakeData> } | null = null;

  async function viewEvent(slug: string, mode: { reschedule?: { token: string; appt: any } } = {}) {
    loading();
    const r = mode.reschedule
      ? await api(
          "/manage?k=" + encodeURIComponent(await IBC.sha256Hex("manage:" + mode.reschedule.token)),
        )
      : await api("/event?slug=" + encodeURIComponent(slug));
    const ev = r.body.eventType;
    if (r.status !== 200 || !ev) {
      shell(
        `<main class="card narrow rise"><p class="eyebrow">Booking</p><h1>Link not available</h1><p class="muted">${esc(r.body.error || "This booking link is not active.")}</p><a class="btn ghost" href="${esc(link({}))}">See all times</a></main>`,
      );
      return;
    }
    hostCache = r.body.host || hostCache;
    const slots: number[] = (ev.slots || []).filter((s: number) => s > Date.now());
    const first = slots[0] ?? Date.now();
    const hasIntake =
      !mode.reschedule && ev.intake?.enabled !== false && (ev.questions || []).length > 0;
    const st: EvState = {
      ev,
      online: r.body.online !== false,
      encKey: r.body.encKey,
      powBits: r.body.powBits || 0,
      host: r.body.host || hostCache || { name: r.body.appointment?.hostName },
      month: dayKey(first).slice(0, 7),
      day: null,
      slot: null,
      step: hasIntake ? "intake" : "calendar",
      intake: null,
      hadIntake: hasIntake,
    };
    if (carried && carried.slug === ev.slug && !mode.reschedule) {
      st.intake = carried.intake;
      st.step = "calendar";
      st.hadIntake = true;
    }
    const byDay = () => {
      const m = new Map<string, number[]>();
      for (const s of slots) {
        const k = dayKey(s);
        m.set(k, [...(m.get(k) || []), s]);
      }
      return m;
    };
    const render = () => {
      step("calendar", ev.slug);
      const days = byDay();
      if (!st.day || !days.has(st.day))
        st.day =
          [...days.keys()].find((k) => k.startsWith(st.month)) || [...days.keys()][0] || null;
      const [y, mo] = st.month.split("-").map(Number);
      const firstDow = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
      const nDays = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      const today = dayKey(Date.now());
      const cells: string[] = [];
      for (let i = 0; i < firstDow; i++) cells.push('<span class="cell empty"></span>');
      for (let d = 1; d <= nDays; d++) {
        const k = `${st.month}-${String(d).padStart(2, "0")}`;
        const has = days.has(k);
        cells.push(
          `<button type="button" class="cell${has ? " open" : ""}${k === st.day ? " sel" : ""}${k === today ? " today" : ""}" ${has ? "" : "disabled"} data-day="${k}" aria-label="${k}${has ? `, ${days.get(k)!.length} times available` : ""}" aria-pressed="${k === st.day}">${d}</button>`,
        );
      }
      const monthName = new Intl.DateTimeFormat(undefined, {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(Date.UTC(y, mo - 1, 1)));
      const months = [...new Set(slots.map((s) => dayKey(s).slice(0, 7)))];
      const mi = months.indexOf(st.month);
      const daySlots = st.day ? days.get(st.day) || [] : [];
      const resched = mode.reschedule;
      const steps = stepsFor(st.hadIntake);
      shell(`<main class="card book rise">
        <aside class="info">
          ${resched ? "" : st.intake && !PF.asked ? `<button type="button" class="back" data-nav="intake">${icons.back}<span>Edit your details</span></button>` : PF.asked ? "" : `<a class="back" href="${esc(link({}))}" data-nav="list">${icons.back}<span>All meeting types</span></a>`}
          ${cover(ev, "banner")}
          <div class="host">${avatar(st.host, "sm")}<span>${esc(st.host?.name || "")}</span></div>
          <h1>${resched ? "Reschedule: " : ""}${esc(ev.name)}</h1>
          <ul class="facts"><li>${icons.clock}${ev.durationMin}\u00a0minutes</li><li>${icons.video}${esc(ev.locationLabel)}</li>
          <li>${icons.globe}<label class="sr" for="tz">Time zone</label><select id="tz">${tzOptions()}</select></li></ul>
          ${resched ? `<div class="note">Currently: <strong>${esc(longWhen(resched.appt.startsAt))}</strong></div>` : ""}
          ${ev.description ? `<p class="desc">${esc(ev.description)}</p>` : ""}
          ${st.intake ? `<div class="who">${icons.check}<span>Booking as <strong>${esc(st.intake.name)}</strong></span></div>` : ""}
          ${offlineNote(st.online)}
        </aside>
        <section class="picker" aria-label="Pick a date and time">
          ${resched ? "" : stepper(steps, steps.indexOf("Pick a time"))}
          <div class="cal-head"><button type="button" class="icon-btn" data-m="-1" ${mi <= 0 ? "disabled" : ""} aria-label="Previous month">${icons.back}</button><h2>${esc(monthName)}</h2><button type="button" class="icon-btn" data-m="1" ${mi < 0 || mi >= months.length - 1 ? "disabled" : ""} aria-label="Next month">${icons.next}</button></div>
          <div class="dow">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => `<span>${d}</span>`).join("")}</div>
          <div class="grid">${cells.join("")}</div>
          ${slots.length ? "" : '<p class="muted center">No open times in the booking window. Please check back soon.</p>'}
        </section>
        <section class="times" aria-label="Available times">
          <h3>${st.day ? esc(fmt(days.get(st.day)![0], { weekday: "long", month: "short", day: "numeric" })) : "Pick a day"}</h3>
          <div class="slot-list">${daySlots
            .map(
              (s) =>
                `<button type="button" class="slot${s === st.slot ? " sel" : ""}" data-slot="${s}"><span>${esc(timeLabel(s))}</span></button>`,
            )
            .join("")}</div>
        </section>
      </main>`);
      app.querySelector("#tz").addEventListener("change", (e: any) => {
        tz = e.target.value;
        st.day = null;
        render();
      });
      app
        .querySelectorAll("[data-day]")
        .forEach((b: any) =>
          b.addEventListener("click", () => ((st.day = b.dataset.day), (st.slot = null), render())),
        );
      app.querySelectorAll("[data-m]").forEach((b: any) =>
        b.addEventListener("click", () => {
          const next = months[mi + Number(b.dataset.m)];
          if (next) ((st.month = next), (st.day = null), render());
        }),
      );
      app.querySelectorAll("[data-slot]").forEach((b: any) =>
        b.addEventListener("click", () => {
          st.slot = Number(b.dataset.slot);
          if (resched) confirmReschedule(st, resched);
          else form(st);
        }),
      );
      const back = app.querySelector("[data-nav=list]");
      if (back) back.addEventListener("click", (e: Event) => (e.preventDefault(), go({})));
      const edit = app.querySelector("[data-nav=intake]");
      if (edit) edit.addEventListener("click", () => viewIntake(st, render));
    };
    if (st.step === "intake") {
      // Embedder already asked everything → skip the form entirely.
      const pre = prefilledIntake(ev);
      if (pre) return submitIntake(st, pre, render);
      viewIntake(st, render);
    } else render();
  }

  /** Prefill answers mapped onto this event's questions (select values must match an option). */
  function prefillAnswers(ev: any): Record<string, any> {
    const out: Record<string, any> = {};
    for (const q of ev.questions || []) {
      const v = PF.answers[q.id];
      if (v == null || v === "") continue;
      if (q.type === "select") {
        const hit = (q.options || []).find((o: string) => o.toLowerCase() === v.toLowerCase());
        if (hit) out[q.id] = hit;
      } else if (q.type === "multiselect") {
        out[q.id] = v
          .split(",")
          .map((x) => x.trim())
          .filter((x) => (q.options || []).includes(x));
      } else out[q.id] = v;
    }
    return out;
  }

  /**
   * ia=1: the embedder asked the questions. Use the prefill when it holds a
   * valid name + email and every question a routing rule depends on.
   */
  function prefilledIntake(ev: any): NonNullable<IntakeData> | null {
    if (!PF.asked) return null;
    if (!PF.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(PF.email)) return null;
    const answers = prefillAnswers(ev);
    for (const r of ev.intake?.routing || []) if (!answers[r.questionId]) return null;
    return { name: PF.name, email: PF.email, phone: PF.phone, answers };
  }

  async function sendLead(st: EvState, data: NonNullable<IntakeData>) {
    if (PF.leadDone) return;
    // Fire-and-forget partial lead: sealed, queued on the relay, pulled by the
    // host. Even if the visitor abandons before picking a slot, the lead is
    // captured and scored server-side.
    try {
      const leadId = IBC.randomId(16);
      const envelope = await IBC.seal(
        st.encKey,
        {
          v: 1,
          kind: "lead",
          requestId: leadId,
          ts: Date.now(),
          eventSlug: st.ev.slug,
          name: data.name,
          email: data.email,
          phone: data.phone,
          timezone: tz,
          answers: data.answers,
          partial: true,
          source: PF.src || undefined,
          utm: PF.utm,
        },
        { requestId: leadId, powBits: st.powBits },
      );
      await api("/request", { method: "POST", body: JSON.stringify({ envelope }) });
    } catch {
      // Non-fatal: booking still proceeds; lead capture is best-effort.
    }
  }

  async function submitIntake(st: EvState, data: NonNullable<IntakeData>, proceed: () => void) {
    await sendLead(st, data);
    st.intake = data;
    const out = routeClient(st.ev, data.answers);
    if (out?.action === "thank_you") return viewAltOffer(st, data);
    if (out?.action === "route" && out.slug !== st.ev.slug) {
      carried = { slug: out.slug, intake: data };
      go({ e: out.slug });
      return;
    }
    st.step = "calendar";
    proceed();
  }

  /** Name + email: a compact "Booking as" row when already known (embed prefill / earlier step). */
  function whoFields(nameId: string, emailId: string, name: string, email: string) {
    const fields = `<div class="field"><label for="${nameId}">Your name <span aria-hidden="true">*</span></label><input id="${nameId}" name="name" autocomplete="name" required maxlength="120" value="${esc(name)}"></div>
        <div class="field"><label for="${emailId}">Email <span aria-hidden="true">*</span></label><input id="${emailId}" name="email" type="email" autocomplete="email" required maxlength="200" value="${esc(email)}"></div>`;
    const known = name && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (!known) return `<div class="two">${fields}</div>`;
    return `<div class="who"><span class="who-av" aria-hidden="true">${esc(name.trim().charAt(0).toUpperCase())}</span><div class="who-t"><b>${esc(name)}</b><span>${esc(email)}</span></div><button type="button" class="who-edit" data-who>Change</button></div>
        <div class="two" data-who-fields hidden>${fields}</div>`;
  }
  function bindWho(root: Element) {
    const b = root.querySelector("[data-who]");
    if (!b) return;
    b.addEventListener("click", () => {
      const f = root.querySelector("[data-who-fields]") as HTMLElement;
      f.hidden = false;
      (b.closest(".who") as HTMLElement).hidden = true;
      (f.querySelector("input") as HTMLInputElement)?.focus();
    });
  }

  function viewIntake(st: EvState, proceed: () => void) {
    const ev = st.ev;
    step("intake", ev.slug);
    const pre = st.intake || {
      name: PF.name,
      email: PF.email,
      phone: PF.phone,
      answers: prefillAnswers(ev),
    };
    shell(`<main class="card narrow intake rise">
      ${cover(ev, "hero")}
      <div class="pad">
      ${PF.asked || embed ? "" : `<button type="button" class="back" id="back">${icons.back}<span>All meeting types</span></button>`}
      <div class="host">${avatar(st.host, "sm")}<span>${esc(st.host?.name || "")}</span></div>
      ${stepper(stepsFor(true), 0)}
      <p class="eyebrow">${esc(ev.name)} · ${ev.durationMin}\u00a0min</p>
      <h1>A few quick questions</h1>
      <p class="muted lede">So the call starts with your situation, not a script. Takes under a minute.</p>
      ${offlineNote(st.online)}
      <form id="intake" novalidate>
        ${whoFields("iname", "iemail", pre.name || "", pre.email || "")}
        ${(ev.questions || []).map((q: any) => question(q, pre.answers)).join("")}
        ${pre.phone ? `<input type="hidden" name="phone" value="${esc(pre.phone)}">` : `<div class="field"><label for="iphone">Phone <span class="opt">optional</span></label><input id="iphone" name="phone" type="tel" autocomplete="tel" maxlength="40"></div>`}
        <div class="hp" aria-hidden="true"><label for="iwebsite">Website</label><input id="iwebsite" name="website" tabindex="-1" autocomplete="off"></div>
        <p class="err" id="err" role="alert"></p>
        <button class="btn" type="submit" id="igo"><span>Continue</span>${icons.arrow}</button>
        <p class="fine">${icons.lock}<span>Encrypted in your browser and only readable by ${esc(st.host?.name || "the host")}'s assistant.</span></p>
      </form></div></main>`);
    const formEl = app.querySelector("#intake") as HTMLFormElement;
    bindWho(formEl);
    const qs = ev.questions || [];
    const reevaluate = () => applyConditionals(formEl, qs);
    formEl.addEventListener("input", reevaluate);
    formEl.addEventListener("change", reevaluate);
    reevaluate();
    const back = app.querySelector("#back");
    if (back) back.addEventListener("click", () => go({}));
    formEl.addEventListener("submit", async (e: Event) => {
      e.preventDefault();
      const err = app.querySelector("#err");
      const fd = new FormData(formEl);
      if (String(fd.get("website") || "")) return; // honeypot
      const name = String(fd.get("name") || "").trim();
      const email = String(fd.get("email") || "").trim();
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        err.textContent = "Please enter your name and a valid email.";
        return;
      }
      const answers = collectAnswers(formEl, qs);
      if (!validateAnswers(qs, answers, err)) return;
      const phone = String(fd.get("phone") || "").trim();
      const btn = app.querySelector("#igo") as HTMLButtonElement;
      btn.disabled = true;
      btn.innerHTML = "<span>Securing your details…</span>";
      await submitIntake(st, { name, email, phone, answers }, proceed);
    });
    const firstEmpty =
      app.querySelector("#iname:placeholder-shown, #iname[value='']") ||
      app.querySelector("#iname");
    if (!embed) (firstEmpty as HTMLInputElement)?.focus();
  }

  function routeClient(
    ev: any,
    answers: Record<string, any>,
  ): { action: "route"; slug: string } | { action: "thank_you" } | null {
    const routing = ev.intake?.routing || [];
    for (const r of routing) {
      const a = answers[r.questionId];
      if (a == null) continue;
      const hit =
        (r.op === "eq" && a === r.value) ||
        (r.op === "contains" && String(a).includes(r.value)) ||
        (r.op === "in" && Array.isArray(r.value) && r.value.includes(a));
      if (!hit) continue;
      if (r.action === "thank_you") return { action: "thank_you" };
      if (r.toEventSlug) return { action: "route", slug: r.toEventSlug };
    }
    return null;
  }

  function viewAltOffer(st: EvState, data: NonNullable<IntakeData>) {
    const o = st.ev.intake?.altOffer || {};
    const cta = safeHref(o.ctaUrl);
    const sec = safeHref(o.secondaryUrl);
    step("thankyou", st.ev.slug);
    post({ type: "ib-booking:done", state: "thank_you", eventSlug: st.ev.slug });
    shell(`<main class="card narrow alt rise" aria-live="polite">
      <div class="alt-glow" aria-hidden="true"></div>
      <div class="okmark gold">${icons.cloud}</div>
      <p class="eyebrow">Thanks, ${esc(data.name.split(" ")[0])}</p>
      <h1>${esc(o.title || "Thanks — we'll be in touch")}</h1>
      ${o.body ? `<p class="muted lede">${esc(o.body)}</p>` : ""}
      ${cta ? `<a class="btn" href="${esc(cta)}" target="_blank" rel="noopener"><span>${esc(o.ctaLabel || "Continue")}</span>${icons.arrow}</a>` : ""}
      ${sec ? `<a class="btn ghost" href="${esc(sec)}" target="_blank" rel="noopener">${esc(o.secondaryLabel || "Learn more")}</a>` : ""}
      <p class="fine">${icons.check}<span>Your answers were sent to ${esc(st.host?.name || "the team")}. No call needed right now.</span></p>
    </main>`);
  }

  function question(q: any, pre: Record<string, any> = {}): string {
    const id = "q_" + esc(q.id);
    const req = q.required ? " required" : "";
    const star = q.required
      ? ' <span aria-hidden="true">*</span>'
      : ' <span class="opt">optional</span>';
    const label = `<label for="${id}">${esc(q.label)}${star}</label>`;
    const ph = q.placeholder ? ` placeholder="${esc(q.placeholder)}"` : "";
    const showIf = q.showIf
      ? ` data-show-if="${esc(JSON.stringify(q.showIf))}" style="display:none"`
      : "";
    const wrap = (inner: string, cls = "") =>
      `<div class="field${cls}"${showIf} data-q="${esc(q.id)}">${inner}</div>`;
    const val = pre[q.id];
    const sval = val == null ? "" : String(val);
    if (q.type === "textarea")
      return wrap(
        `${label}<textarea id="${id}" name="${id}" rows="3"${req}${ph}>${esc(sval)}</textarea>`,
      );
    if (q.type === "select" || q.type === "multiselect") {
      const multi = q.type === "multiselect";
      const chosen: string[] = Array.isArray(val) ? val : sval ? [sval] : [];
      const opts = q.options || [];
      const cols = opts.length <= 3 ? " c3" : opts.length === 4 ? " c4" : "";
      return wrap(
        `<fieldset class="choices${cols}" id="${id}"><legend>${esc(q.label)}${star}</legend>${multi ? '<p class="fine tight">Pick all that apply.</p>' : ""}<div class="choice-grid">${opts
          .map(
            (o: string, i: number) =>
              `<label class="choice"><input type="${multi ? "checkbox" : "radio"}" name="${id}" value="${esc(o)}"${chosen.includes(o) ? " checked" : ""}${!multi && q.required && i === 0 ? " required" : ""}><span class="ci">${choiceIcon(q, o, i)}</span><span class="cl">${esc(o)}</span><span class="tick" aria-hidden="true">${icons.check}</span></label>`,
          )
          .join("")}</div></fieldset>`,
        " is-choice",
      );
    }
    if (q.type === "checkbox")
      return wrap(
        `<span class="field check"><input type="checkbox" id="${id}" name="${id}" value="yes"${req}${sval === "yes" ? " checked" : ""}><label for="${id}">${esc(q.label)}</label></span>`,
      );
    if (q.type === "consent")
      return wrap(
        `<span class="field check"><input type="checkbox" id="${id}" name="${id}" value="yes"${req}${sval === "yes" ? " checked" : ""}><label for="${id}">${esc(q.consentText || q.label)}</label></span>`,
      );
    if (q.type === "number")
      return wrap(
        `${label}<input id="${id}" name="${id}" type="number" inputmode="numeric"${req}${ph} value="${esc(sval)}">`,
      );
    if (q.type === "currency") {
      const cur = String(q.currency || "USD")
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, 3);
      return wrap(
        `${label}<span class="money"><span class="cur" aria-hidden="true">${esc(cur)}</span><input id="${id}" name="${id}" type="text" inputmode="decimal" autocomplete="off" aria-label="${esc(q.label)} (${esc(cur)})"${req}${ph || ' placeholder="0"'} value="${esc(sval)}"></span>`,
      );
    }
    if (q.type === "date")
      return wrap(
        `${label}<input id="${id}" name="${id}" type="date"${req}${ph} value="${esc(sval)}">`,
      );
    if (q.type === "email")
      return wrap(
        `${label}<input id="${id}" name="${id}" type="email" autocomplete="email"${req}${ph} value="${esc(sval)}">`,
      );
    if (q.type === "phone")
      return wrap(
        `${label}<input id="${id}" name="${id}" type="tel" autocomplete="tel"${req}${ph} value="${esc(sval)}">`,
      );
    return wrap(
      `${label}<input id="${id}" name="${id}" type="text" maxlength="300"${req}${ph} value="${esc(sval)}">`,
    );
  }

  /** Current value of one question in a form ("" when unanswered; multiselect → string[]). */
  function readQ(formEl: HTMLFormElement, q: any): any {
    const id = "q_" + q.id;
    if (q.type === "select")
      return (
        (formEl.querySelector(`input[name="${CSS.escape(id)}"]:checked`) as HTMLInputElement | null)
          ?.value || ""
      );
    if (q.type === "multiselect")
      return Array.from(formEl.querySelectorAll(`input[name="${CSS.escape(id)}"]:checked`)).map(
        (x: any) => x.value,
      );
    const el = formEl.querySelector("#" + CSS.escape(id)) as HTMLInputElement | null;
    if (!el) return "";
    if (q.type === "checkbox" || q.type === "consent") return el.checked ? "yes" : "";
    return String(el.value || "").trim();
  }

  /** Re-evaluate conditional question visibility after every input. */
  function applyConditionals(formEl: HTMLFormElement, questions: any[]) {
    const vals: Record<string, string> = {};
    for (const q of questions) {
      const v = readQ(formEl, q);
      vals[q.id] = Array.isArray(v) ? v.join(",") : v;
    }
    formEl.querySelectorAll("[data-show-if]").forEach((wrap: any) => {
      const cond = JSON.parse(wrap.dataset.showIf);
      const dep = vals[cond.questionId] ?? "";
      const met =
        (cond.equals != null && dep === cond.equals) ||
        (cond.in != null && cond.in.includes(dep)) ||
        (cond.contains != null && dep.split(",").includes(cond.contains));
      wrap.style.display = met ? "" : "none";
      if (!met)
        wrap.querySelectorAll("input,textarea,select").forEach((inp: any) => {
          if (inp.type === "radio" || inp.type === "checkbox") inp.checked = false;
          else inp.value = "";
        });
    });
  }

  function collectAnswers(formEl: HTMLFormElement, questions: any[]): Record<string, any> {
    const answers: Record<string, any> = {};
    for (const q of questions) {
      const wrap = formEl.querySelector(`[data-q="${CSS.escape(q.id)}"]`) as HTMLElement | null;
      if (wrap && wrap.style.display === "none") continue; // conditional + unmet
      const v = readQ(formEl, q);
      if (Array.isArray(v)) answers[q.id] = v.filter(Boolean);
      else answers[q.id] = v;
    }
    return answers;
  }

  function validateAnswers(
    questions: any[],
    answers: Record<string, any>,
    errEl: Element,
  ): boolean {
    for (const q of questions) {
      // Conditional required check uses the published showIf (client mirror).
      if (q.showIf && q.showIf.questionId) {
        const dep = answers[q.showIf.questionId] ?? "";
        const met =
          (q.showIf.equals != null && dep === q.showIf.equals) ||
          (q.showIf.in != null && q.showIf.in.includes(dep)) ||
          (q.showIf.contains != null && String(dep).split(",").includes(q.showIf.contains));
        if (!met) continue;
      }
      const v = answers[q.id];
      if (q.required && (!v || (Array.isArray(v) && !v.length)) && v !== 0) {
        errEl.textContent = `Please answer: ${q.label}`;
        const t = document.querySelector(`[data-q="${CSS.escape(q.id)}"]`) as HTMLElement | null;
        if (t) {
          t.classList.add("bad");
          t.scrollIntoView({ block: "center", behavior: "smooth" });
          setTimeout(() => t.classList.remove("bad"), 1600);
        }
        return false;
      }
      if (
        v &&
        (q.type === "number" || q.type === "currency") &&
        !/\d/.test(String(v).replace(/,/g, ""))
      ) {
        errEl.textContent = `Please enter a number for: ${q.label}`;
        return false;
      }
    }
    return true;
  }

  function form(st: EvState) {
    const startedAt = Date.now();
    const ev = st.ev;
    const pre = st.intake;
    const intakeAnswers = pre?.answers ?? {};
    step("details", ev.slug);
    const steps = stepsFor(st.hadIntake);
    const askQs = (ev.questions || []).length && !pre;
    shell(`<main class="card narrow rise">
      <div class="pad">
      <button type="button" class="back" id="back">${icons.back}<span>Change time</span></button>
      ${stepper(steps, steps.length - 1)}
      <div class="when-card">${cover(ev, "mini")}<div><p class="eyebrow">${esc(ev.name)} · ${ev.durationMin}\u00a0min</p><p class="when-big">${esc(longWhen(st.slot!))}</p><p class="muted small">${icons.video}<span>${esc(ev.locationLabel)}</span></p></div></div>
      ${offlineNote(st.online)}
      <form id="f" novalidate>
        ${whoFields("name", "email", pre?.name || PF.name || "", pre?.email || PF.email || "")}
        ${askQs ? (ev.questions || []).map((q: any) => question(q, prefillAnswers(ev))).join("") : ""}
        <div class="field"><label for="notes">Anything to share before the call? <span class="opt">optional</span></label><textarea id="notes" name="notes" rows="3" maxlength="2000"></textarea></div>
        <div class="hp" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
        <p class="err" id="err" role="alert"></p>
        <button class="btn" type="submit" id="go"><span>${st.online ? "Confirm booking" : "Request this time"}</span>${icons.arrow}</button>
        <p class="fine">${icons.lock}<span>Encrypted in your browser and only readable by ${esc(st.host?.name || "the host")}'s assistant.</span></p>
      </form></div></main>`);
    const f0 = app.querySelector("#f") as HTMLFormElement;
    bindWho(f0);
    if (askQs) {
      const re = () => applyConditionals(f0, ev.questions || []);
      f0.addEventListener("input", re);
      f0.addEventListener("change", re);
      re();
    }
    app.querySelector("#back").addEventListener("click", () => {
      carried = pre ? { slug: ev.slug, intake: pre } : carried;
      viewEvent(ev.slug);
    });
    f0.addEventListener("submit", async (e: Event) => {
      e.preventDefault();
      const f = e.target as HTMLFormElement;
      const err = app.querySelector("#err");
      const fd = new FormData(f);
      const name = String(fd.get("name") || "").trim();
      const email = String(fd.get("email") || "").trim();
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        err.textContent = "Please enter your name and a valid email.";
        return;
      }
      // Answers come from the intake step (if any); else collect from inline questions.
      const answers = pre ? intakeAnswers : collectAnswers(f, ev.questions || []);
      if (!pre && !validateAnswers(ev.questions || [], answers, err)) return;
      const btn = app.querySelector("#go");
      btn.disabled = true;
      btn.innerHTML = "<span>Securing your request…</span>";
      err.textContent = "";
      try {
        if (Date.now() - startedAt < 1500) await new Promise((r) => setTimeout(r, 1500));
        const requestId = IBC.randomId(16);
        const payload = {
          v: 1,
          kind: "book",
          requestId,
          ts: Date.now(),
          eventSlug: ev.slug,
          startsAt: st.slot,
          name,
          email,
          phone: pre?.phone || PF.phone || "",
          timezone: tz,
          answers,
          notes: String(fd.get("notes") || "").trim(),
          source: PF.src || undefined,
          utm: PF.utm,
          intakeAsked: PF.asked ? true : undefined,
        };
        const envelope = await IBC.seal(st.encKey, payload, { requestId, powBits: st.powBits });
        const r = await api("/request", {
          method: "POST",
          body: JSON.stringify({ envelope, website: String(fd.get("website") || "") }),
        });
        if (r.status !== 202) throw new Error(r.body.error || "Could not send your request.");
        go({ r: r.body.requestId });
      } catch (e2: any) {
        err.textContent = e2?.message || "Could not send your request.";
        btn.disabled = false;
        btn.innerHTML = `<span>${st.online ? "Confirm booking" : "Request this time"}</span>${icons.arrow}`;
      }
    });
    if (!embed) (app.querySelector(pre ? "#notes" : "#name") as HTMLInputElement)?.focus();
  }

  async function confirmReschedule(st: EvState, resched: { token: string; appt: any }) {
    shell(`<main class="card narrow rise"><div class="pad"><p class="eyebrow">Reschedule</p><h1>${esc(longWhen(st.slot!))}</h1>
      <p class="muted">Instead of ${esc(longWhen(resched.appt.startsAt))}.</p>${offlineNote(st.online)}<p class="err" id="err" role="alert"></p>
      <div class="row"><button class="btn" id="yes">Move my appointment</button><button class="btn ghost" id="no">Pick another time</button></div></div></main>`);
    app
      .querySelector("#no")
      .addEventListener("click", () => viewEvent(st.ev.slug, { reschedule: resched }));
    app.querySelector("#yes").addEventListener("click", async () => {
      const b = app.querySelector("#yes");
      b.disabled = true;
      b.textContent = "Sending…";
      const requestId = IBC.randomId(16);
      const envelope = await IBC.seal(
        st.encKey,
        {
          v: 1,
          kind: "reschedule",
          requestId,
          ts: Date.now(),
          manageToken: resched.token,
          startsAt: st.slot,
        },
        { requestId, powBits: st.powBits },
      );
      const r = await api("/request", { method: "POST", body: JSON.stringify({ envelope }) });
      if (r.status !== 202) {
        app.querySelector("#err").textContent = r.body.error || "Could not send.";
        b.disabled = false;
        return;
      }
      go({ r: r.body.requestId });
    });
  }

  // ── status ────────────────────────────────────────────────────────────
  function icsFor(a: any): string {
    const d = (ms: number) =>
      new Date(ms)
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "Z");
    const e = (s: string) =>
      String(s || "")
        .replace(/\\/g, "\\\\")
        .replace(/\n/g, "\\n")
        .replace(/[,;]/g, (m) => "\\" + m);
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//InfiniBot//Scheduler//EN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      "UID:" + a.uid,
      "SEQUENCE:" + (a.sequence || 0),
      "DTSTAMP:" + d(Date.now()),
      "DTSTART:" + d(a.startsAt),
      "DTEND:" + d(a.endsAt),
      "SUMMARY:" + e(a.title + " with " + (a.hostName || "")),
      "DESCRIPTION:" + e(a.locationLabel + "\nManage: " + location.href),
      a.joinUrl ? "LOCATION:" + e(a.joinUrl) : "",
      "STATUS:CONFIRMED",
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .filter(Boolean)
      .join("\r\n");
  }
  function apptCard(a: any, token: string | null) {
    const d = (ms: number) =>
      new Date(ms)
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "Z");
    const gcal =
      "https://calendar.google.com/calendar/render?" +
      new URLSearchParams({
        action: "TEMPLATE",
        text: a.title + " with " + (a.hostName || ""),
        dates: d(a.startsAt) + "/" + d(a.endsAt),
        details: a.locationLabel,
        location: a.joinUrl || "",
      }).toString();
    return `<div class="appt">
      <div class="appt-row">${icons.cal}<div><strong>${esc(a.title)}</strong><span class="when">${esc(longWhen(a.startsAt))}</span></div></div>
      <div class="appt-row">${icons.video}<div><span>${a.joinUrl ? `<a href="${esc(a.joinUrl)}" rel="noopener" target="_blank">${esc(a.joinUrl)}</a>` : esc(a.locationLabel)}</span></div></div>
      ${a.status === "confirmed" ? `<div class="row"><button class="btn ghost" id="ics">${icons.cal}<span>Download invite (.ics)</span></button><a class="btn ghost" href="${esc(gcal)}" target="_blank" rel="noopener">Add to Google Calendar</a></div>` : ""}
      ${token && (a.status === "confirmed" || a.status === "pending") ? `<p class="fine">Need to change it? <a href="${esc(link({ m: token }))}">Reschedule or cancel</a> — this link is also in your email.</p>` : ""}
    </div>`;
  }
  function bindIcs(a: any) {
    const b = app.querySelector("#ics");
    if (!b) return;
    b.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([icsFor(a)], { type: "text/calendar" }));
      const el = document.createElement("a");
      el.href = url;
      el.download = (a.eventSlug || "meeting") + ".ics";
      el.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
  async function viewStatus(id: string) {
    let tries = 0;
    const poll = async (): Promise<void> => {
      const r = await api("/status?id=" + encodeURIComponent(id));
      const s = r.body;
      if (r.status !== 200) {
        shell(
          `<main class="card narrow rise"><div class="pad"><h1>Request not found</h1><p class="muted">It may have expired.</p><a class="btn ghost" href="${esc(link({}))}">Book a time</a></div></main>`,
        );
        return;
      }
      if (s.state === "pending") {
        step("pending");
        shell(`<main class="card narrow status rise" aria-live="polite"><div class="pad"><div class="spinner"></div><p class="eyebrow">Request received</p><h1>Locking in your time…</h1>
          <p class="muted">Your request is encrypted and queued. It is <strong>not confirmed yet</strong> — this page updates by itself, and you'll get an email once it is.</p>
          <p class="fine">Keep this page's link to check back later.</p></div></main>`);
        tries++;
        setTimeout(poll, tries < 40 ? 3000 : 15000);
        return;
      }
      const a = s.appointment;
      const titles: Record<string, string> = {
        confirmed: "You're booked",
        awaiting_approval: "Request sent",
        rescheduled: "Appointment moved",
        cancelled: "Appointment cancelled",
        declined: "Not confirmed",
        error: "Something went wrong",
      };
      const good = s.state === "confirmed" || s.state === "rescheduled";
      const brandedTitle = good && s.thankYou?.title ? s.thankYou.title : null;
      const brandedBody = good && s.thankYou?.body ? s.thankYou.body : null;
      step("done");
      post({ type: "ib-booking:done", state: s.state, eventSlug: a?.eventSlug || null });
      shell(`<main class="card narrow status rise ${good ? "ok" : ""}" aria-live="polite"><div class="pad">${good ? `<div class="okmark">${icons.check}</div>` : ""}
        <p class="eyebrow">${esc(s.state === "confirmed" ? "Confirmed" : titles[s.state] || s.state)}</p><h1>${esc(brandedTitle || (s.state === "confirmed" ? "You're booked" : s.message || titles[s.state] || ""))}</h1>
        ${brandedBody ? `<p class="muted lede">${esc(brandedBody)}</p>` : ""}
        ${a && s.state !== "declined" && s.state !== "error" ? apptCard(a, s.manageToken || null) : ""}
        ${s.state === "declined" || s.state === "error" || s.state === "cancelled" ? `<a class="btn" href="${esc(link(a?.eventSlug ? { e: a.eventSlug } : {}))}">Pick a new time</a>` : ""}
      </div></main>`);
      if (a) bindIcs(a);
    };
    await poll();
  }

  // ── manage ────────────────────────────────────────────────────────────
  async function viewManage(token: string) {
    loading();
    const r = await api("/manage?k=" + encodeURIComponent(await IBC.sha256Hex("manage:" + token)));
    if (r.status !== 200) {
      shell(
        `<main class="card narrow rise"><div class="pad"><h1>Link not available</h1><p class="muted">${esc(r.body.error || "")}</p></div></main>`,
      );
      return;
    }
    const a = r.body.appointment;
    const live = a.status === "confirmed" || a.status === "pending";
    shell(`<main class="card narrow rise"><div class="pad"><p class="eyebrow">Your appointment · ${esc(a.status === "pending" ? "awaiting confirmation" : a.status)}</p><h1>${esc(a.title)}</h1>
      ${apptCard(a, null)}${offlineNote(r.body.online !== false)}
      ${
        live
          ? `<div class="row"><button class="btn ghost" id="move">Reschedule</button><button class="btn danger" id="cancel">Cancel</button></div>
      <form id="cf" class="hidden"><div class="field"><label for="reason">Reason <span class="opt">optional</span></label><textarea id="reason" rows="2" maxlength="500"></textarea></div><button class="btn danger" type="submit">Confirm cancellation</button></form>`
          : `<a class="btn" href="${esc(link({ e: a.eventSlug }))}">Book again</a>`
      }
      <p class="err" id="err" role="alert"></p></div></main>`);
    bindIcs(a);
    if (!live) return;
    app
      .querySelector("#move")
      .addEventListener("click", () => viewEvent(a.eventSlug, { reschedule: { token, appt: a } }));
    app
      .querySelector("#cancel")
      .addEventListener("click", () => app.querySelector("#cf").classList.remove("hidden"));
    app.querySelector("#cf").addEventListener("submit", async (e: Event) => {
      e.preventDefault();
      const requestId = IBC.randomId(16);
      const envelope = await IBC.seal(
        r.body.encKey,
        {
          v: 1,
          kind: "cancel",
          requestId,
          ts: Date.now(),
          manageToken: token,
          reason: (app.querySelector("#reason") as HTMLTextAreaElement).value,
        },
        { requestId, powBits: r.body.powBits },
      );
      const res = await api("/request", { method: "POST", body: JSON.stringify({ envelope }) });
      if (res.status !== 202) {
        app.querySelector("#err").textContent = res.body.error || "Could not send.";
        return;
      }
      go({ r: res.body.requestId });
    });
  }

  function route() {
    const p = new URLSearchParams(location.search);
    if (p.get("r")) return viewStatus(p.get("r")!);
    if (p.get("m")) return viewManage(p.get("m")!);
    if (p.get("e")) return viewEvent(p.get("e")!);
    return viewList();
  }
  window.addEventListener("popstate", route);
  route().catch?.(() =>
    shell(
      '<main class="card narrow"><div class="pad"><h1>Could not load</h1><p class="muted">Please refresh the page.</p></div></main>',
    ),
  );
}
/* eslint-enable */

// Film-grain noise (tiny inline SVG, allowed by img-src data:).
const NOISE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .55 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`;

const STYLES = `
:root{color-scheme:dark;--bg:#060608;--bg2:#0c0b0f;--panel:rgba(17,16,21,.78);--panel-solid:#111015;--glass:rgba(255,255,255,.035);--line:rgba(255,255,255,.08);--line2:rgba(240,196,98,.38);--ink:#f6f2e8;--muted:#a9a296;--dim:#7d776d;--gold:#f0c462;--gold2:#ffe3a3;--gold3:#c8902f;--amber:#ff9d2e;--on-accent:#1a1204;--ok:#5fd39a;--warn:#f2b45c;--danger:#ff7a7a;--ring:0 0 0 3px rgba(240,196,98,.28);--r:22px;--ease:cubic-bezier(.2,.8,.2,1);--gborder:linear-gradient(140deg,rgba(255,227,163,.7),rgba(240,196,98,.2) 32%,rgba(240,196,98,.12) 60%,rgba(255,157,46,.55));font-family:"Manrope","Inter","SF Pro Text",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
:root[data-theme=light]{color-scheme:light;--bg:#f7f4ec;--bg2:#efe9dc;--panel:rgba(255,255,255,.86);--panel-solid:#fff;--glass:rgba(20,16,8,.03);--line:rgba(20,18,12,.1);--line2:rgba(168,121,30,.45);--ink:#17140d;--muted:#5d564a;--dim:#7a7264;--gold:#a8791e;--gold2:#7c5810;--gold3:#a8791e;--on-accent:#fff;--gborder:linear-gradient(140deg,rgba(168,121,30,.5),rgba(168,121,30,.06) 40%,rgba(168,121,30,.35))}
*{box-sizing:border-box}@font-face{font-family:"Manrope";font-style:normal;font-weight:200 800;font-display:swap;src:url(/fonts/manrope-latin.woff2) format("woff2")}
html,body{margin:0}
body{min-height:100vh;background:radial-gradient(900px 520px at 12% -8%,rgba(240,196,98,.16),transparent 62%),radial-gradient(700px 480px at 96% 8%,rgba(255,157,46,.10),transparent 60%),radial-gradient(900px 600px at 50% 120%,rgba(200,144,47,.12),transparent 60%),linear-gradient(180deg,var(--bg2),var(--bg));color:var(--ink);display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;align-items:center;padding:clamp(12px,4vw,44px);-webkit-font-smoothing:antialiased;position:relative}
body::before{content:"";position:fixed;inset:0;background-image:${NOISE};opacity:.06;pointer-events:none;mix-blend-mode:overlay}
#app{width:100%;display:grid;justify-items:center;position:relative;z-index:1}
html.embed body{background:transparent;padding:6px;min-height:0;display:block}html.embed body::before{display:none}
svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
a{color:var(--gold2)}
h1{font-size:clamp(24px,3.1vw,34px);line-height:1.1;margin:8px 0 10px;letter-spacing:-.025em;font-weight:760}
h2{font-size:16px;margin:0;font-weight:700;letter-spacing:-.01em}h3{font-size:15px;margin:0 0 12px;font-weight:650}
.card{width:min(1080px,100%);position:relative;background:linear-gradient(rgba(17,16,21,.94),rgba(14,13,18,.96)) padding-box,var(--gborder) border-box;border:1px solid transparent;border-radius:var(--r);box-shadow:0 1px 0 rgba(255,255,255,.06) inset,0 40px 120px -30px rgba(0,0,0,.65),0 0 80px -40px rgba(240,196,98,.25);overflow:hidden}
.card.narrow{width:min(600px,100%)}.pad{padding:clamp(20px,3.4vw,36px)}
.card.loading{width:min(600px,100%);min-height:260px;display:grid;place-items:center;align-content:center;gap:6px}
.list{padding:clamp(20px,3.4vw,36px)}
.rise{animation:rise .45s var(--ease) both}@keyframes rise{from{opacity:0}to{opacity:1}}
.eyebrow{text-transform:uppercase;letter-spacing:.16em;font-size:11px;font-weight:750;margin:0;background:linear-gradient(90deg,var(--gold2),var(--gold) 50%,var(--amber));-webkit-background-clip:text;background-clip:text;color:transparent}
.muted{color:var(--muted)}.small{font-size:13px}.center{text-align:center}.lede{font-size:15.5px;line-height:1.55;margin:0 0 18px}
.fine{display:flex;gap:8px;align-items:flex-start;font-size:12.5px;color:var(--muted);margin:14px 0 0;line-height:1.45}.fine svg{width:14px;height:14px;margin-top:1px}.fine.tight{margin:0 0 8px}
.opt{font-weight:500;color:var(--muted);font-size:12px;letter-spacing:.02em;margin-left:4px}
.avatar{width:56px;height:56px;border-radius:18px;display:grid;place-items:center;overflow:hidden;flex:none;background:linear-gradient(140deg,var(--gold2),var(--gold) 45%,var(--amber));box-shadow:0 10px 30px -10px rgba(240,196,98,.6),0 0 0 1px rgba(255,255,255,.12) inset}
.avatar img{width:100%;height:100%;object-fit:cover}.avatar.mono{font-weight:850;font-size:22px;color:var(--on-accent)}
.avatar.sm{width:30px;height:30px;border-radius:10px;font-size:13px}
.list-head{display:flex;gap:16px;align-items:center;margin-bottom:8px}
.et-list{list-style:none;margin:20px 0 0;padding:0;display:grid;gap:12px}
.et{display:grid;grid-template-columns:148px 1fr auto;gap:18px;align-items:center;padding:12px 16px 12px 12px;border-radius:18px;text-decoration:none;color:var(--ink);background:linear-gradient(var(--glass),var(--glass)) padding-box,linear-gradient(140deg,var(--line),var(--line)) border-box;border:1px solid transparent;transition:transform .25s var(--ease),background .25s,box-shadow .25s}
.et:hover,.et:focus-visible{background:linear-gradient(rgba(240,196,98,.05),rgba(240,196,98,.05)) padding-box,var(--gborder) border-box;transform:translateY(-2px);box-shadow:0 18px 50px -24px rgba(240,196,98,.45);outline:none}
.et-body{display:grid;gap:7px;min-width:0}.et-name{font-weight:750;font-size:18px;letter-spacing:-.01em}.et-desc{color:var(--muted);font-size:14px;line-height:1.5}
.et-go{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;border:1px solid var(--line2);color:var(--gold2);transition:transform .25s var(--ease),background .25s}.et:hover .et-go{transform:translateX(3px);background:rgba(240,196,98,.12)}
.meta{display:flex;flex-wrap:wrap;gap:6px}.pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--glass);color:var(--muted);font-size:12.5px;font-weight:550}.pill svg{width:14px;height:14px}
.cover{position:relative;overflow:hidden;background:radial-gradient(120% 90% at 20% 0%,rgba(255,227,163,.55),transparent 55%),radial-gradient(90% 120% at 100% 100%,rgba(255,157,46,.45),transparent 60%),linear-gradient(140deg,#2a1f0d,#0d0b08)}
.cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .6s var(--ease)}
.cover.art::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(115deg,rgba(255,255,255,.05) 0 1px,transparent 1px 14px)}
.cover-glow{position:absolute;inset:0;background:linear-gradient(180deg,transparent 40%,rgba(6,6,8,.55)),radial-gradient(60% 50% at 80% 0%,rgba(255,227,163,.25),transparent 70%);pointer-events:none}
.cover.thumb{aspect-ratio:16/10;border-radius:12px;box-shadow:0 0 0 1px rgba(255,255,255,.08) inset}
.et:hover .cover img{transform:scale(1.04)}
.cover.banner{aspect-ratio:16/9;border-radius:16px;margin:0 0 16px;box-shadow:0 0 0 1px rgba(255,255,255,.08) inset,0 20px 50px -30px rgba(0,0,0,.8)}
.cover.hero{height:clamp(110px,22vw,168px)}.cover.hero .cover-glow{background:linear-gradient(180deg,transparent 30%,var(--panel-solid)),radial-gradient(60% 60% at 80% 0%,rgba(255,227,163,.3),transparent 70%)}
.cover.mini{width:64px;height:64px;border-radius:14px;flex:none}
.intake .pad{margin-top:-14px;position:relative}
.powered{margin-top:22px;display:flex;gap:8px;justify-content:center;align-items:center;font-size:11.5px;color:var(--dim);letter-spacing:.03em}.powered svg{width:13px;height:13px}
.stepper{list-style:none;display:flex;align-items:center;gap:8px;margin:0 0 18px;padding:0}
.stepper li{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--dim);white-space:nowrap}
.stepper .n{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-size:12px;border:1px solid var(--line);background:var(--glass)}
.stepper .n svg{width:13px;height:13px;stroke-width:2.6}
.stepper .cur{color:var(--ink)}.stepper .cur .n{border-color:transparent;background:linear-gradient(140deg,var(--gold2),var(--gold) 50%,var(--amber));color:var(--on-accent);box-shadow:0 0 0 4px rgba(240,196,98,.16)}
.stepper .done{color:var(--muted)}.stepper .done .n{border-color:var(--line2);color:var(--gold2)}
.stepper .bar{flex:1;min-width:12px;height:2px;border-radius:2px;background:linear-gradient(90deg,var(--line2),var(--line))}
.book{display:grid;grid-template-columns:minmax(240px,310px) minmax(300px,1fr) minmax(180px,230px);gap:0;padding:0;height:min(640px,calc(100vh - 64px));min-height:520px}
.info{padding:26px;border-right:1px solid var(--line);overflow:auto;background:linear-gradient(180deg,rgba(240,196,98,.04),transparent 40%)}
.picker{padding:26px 28px;overflow:auto}
.times{padding:0 20px;border-left:1px solid var(--line);overflow:auto;display:flex;flex-direction:column;background:var(--panel-solid)}
.who{display:flex;align-items:center;gap:12px;padding:11px 12px;border-radius:14px;border:1px solid var(--line);background:linear-gradient(165deg,rgba(240,196,98,.08),rgba(255,255,255,.015));margin-bottom:16px}
.who-av{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-weight:750;color:var(--on-accent);background:linear-gradient(140deg,var(--gold2),var(--gold) 50%,var(--amber));flex:none}
.who-t{display:flex;flex-direction:column;min-width:0;flex:1}.who-t b{font-size:14px}.who-t span{font-size:12.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.who-edit{background:none;border:1px solid var(--line);color:var(--ink);border-radius:999px;padding:6px 12px;font:inherit;font-size:12.5px;cursor:pointer}.who-edit:hover{border-color:rgba(240,196,98,.4)}
[hidden]{display:none!important}
.intake .host{margin:2px 0 16px}
.facts li select{-webkit-appearance:none;appearance:none;padding:7px 30px 7px 12px;border-radius:999px;border:1px solid var(--line2);background:rgba(240,196,98,.06) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23f0c462' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 10px center/14px;cursor:pointer;font-weight:600}
.facts li select:focus-visible{outline:none;box-shadow:var(--ring)}
.choices:not(.c3):not(.c4) .choice:last-child:nth-child(3n+1){grid-column:1/-1;flex-direction:row;align-items:center;min-height:0}
html.embed .card{background:transparent!important;border:0!important;box-shadow:none!important}
html.embed .book{height:auto;min-height:0}html.embed .info,html.embed .times{background:transparent}html.embed .info,html.embed .picker,html.embed .times{overflow:visible}html.embed .times::after{display:none}html.embed .times h3{position:static;margin:0 0 12px;padding:22px 0 0;background:none}html.embed .slot-list{padding-bottom:20px}
html.embed.asked .stepper{display:none}
html.embed .card{border-color:transparent;background:linear-gradient(var(--panel),var(--panel)) padding-box;box-shadow:none}
.times h3{position:sticky;top:0;margin:0 -20px 12px;padding:28px 20px 12px;background:var(--panel-solid);z-index:1;font-size:14px}
.slot-list{padding-bottom:56px}
.times::after{content:"";position:sticky;bottom:0;display:block;min-height:64px;margin:-64px -20px 0;background:linear-gradient(rgba(0,0,0,0),var(--panel-solid) 70%);pointer-events:none}
.back{display:inline-flex;align-items:center;gap:6px;color:var(--muted);text-decoration:none;font-size:13px;background:none;border:0;padding:0;cursor:pointer;margin-bottom:16px;font:inherit;font-size:13px}.back:hover{color:var(--ink)}.back svg{width:16px;height:16px}
.host{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:13.5px;font-weight:600}
.facts{list-style:none;padding:0;margin:4px 0 14px;display:grid;gap:10px;color:var(--muted);font-size:14px}.facts li{display:flex;align-items:center;gap:10px}.facts svg{color:var(--gold)}
.facts select{background:var(--glass);color:var(--ink);border:1px solid var(--line);border-radius:10px;padding:6px 8px;font:inherit;font-size:13px;max-width:100%}
.desc{color:var(--muted);line-height:1.6;font-size:14px;white-space:pre-line}
.who{display:flex;gap:8px;align-items:center;font-size:13px;color:var(--muted);padding:10px 12px;border-radius:12px;background:rgba(95,211,154,.07);border:1px solid rgba(95,211,154,.22)}.who svg{color:var(--ok);width:15px;height:15px}
.cal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}
.icon-btn{width:38px;height:38px;border-radius:12px;border:1px solid var(--line);background:var(--glass);color:var(--ink);cursor:pointer;display:grid;place-items:center;transition:background .2s,border-color .2s}.icon-btn:hover:not(:disabled){border-color:var(--line2);background:rgba(240,196,98,.08)}.icon-btn:disabled{opacity:.3;cursor:default}
.dow,.grid{display:grid;grid-template-columns:repeat(7,1fr);gap:7px;text-align:center}.dow{margin-bottom:6px}.dow span{font-size:10.5px;color:var(--dim);font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding-bottom:4px}
.cell{aspect-ratio:1;max-height:56px;border-radius:14px;border:1px solid transparent;background:transparent;color:var(--dim);font:inherit;font-size:14px;opacity:.5;position:relative;transition:background .2s,border-color .2s,transform .2s var(--ease)}
.cell.open{opacity:1;color:var(--ink);background:linear-gradient(160deg,rgba(240,196,98,.13),rgba(240,196,98,.04));border-color:rgba(240,196,98,.16);font-weight:700;cursor:pointer}
.cell.open::after{content:"";position:absolute;left:50%;bottom:6px;width:4px;height:4px;margin-left:-2px;border-radius:50%;background:var(--gold)}
.cell.open:hover{border-color:var(--line2);transform:translateY(-1px)}
.cell.today{box-shadow:inset 0 0 0 1px var(--line)}
.cell.sel{background:linear-gradient(140deg,var(--gold2),var(--gold) 50%,var(--amber));color:var(--on-accent);border-color:transparent;box-shadow:0 10px 26px -10px rgba(240,196,98,.7)}.cell.sel::after{background:var(--on-accent)}
.cell.empty{visibility:hidden}
.slot-list{display:grid;gap:8px}
.slot{padding:12px;border-radius:13px;border:1px solid var(--line2);background:linear-gradient(160deg,rgba(240,196,98,.07),transparent);color:var(--gold2);font:inherit;font-weight:700;font-size:14.5px;cursor:pointer;transition:background .2s,transform .2s var(--ease),box-shadow .2s;font-variant-numeric:tabular-nums}
.slot:hover,.slot:focus-visible{background:linear-gradient(140deg,var(--gold2),var(--gold) 50%,var(--amber));color:var(--on-accent);outline:none;transform:translateY(-1px);box-shadow:0 12px 28px -14px rgba(240,196,98,.8)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
.field{display:grid;gap:7px;margin-bottom:16px}.field>label,.choices legend{font-size:13.5px;font-weight:650;color:var(--ink)}
.field input,.field textarea,.field select{width:100%;padding:13px 14px;border-radius:13px;border:1px solid var(--line);background:rgba(0,0,0,.22);color:var(--ink);font:inherit;font-size:15.5px;text-overflow:ellipsis}
:root[data-theme=light] .field input,:root[data-theme=light] .field textarea{background:#fff}
:root[data-theme=light] .choice{--choice-bg:linear-gradient(165deg,#fffdf8,#f6f1e6)}
.field input:focus,.field textarea:focus,.field select:focus{outline:none;border-color:var(--line2);box-shadow:var(--ring);background:rgba(0,0,0,.3)}
.field.check{grid-template-columns:auto 1fr;align-items:center}.field.check input{width:18px;height:18px;accent-color:var(--gold)}
.field.bad .choice,.field.bad input{border-color:rgba(255,122,122,.55)!important}
.choices{border:0;margin:0;padding:0;min-width:0}.choices legend{padding:0;margin-bottom:9px}
.choice-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:9px}
.c3 .choice-grid{grid-template-columns:repeat(3,1fr)}.c4 .choice-grid{grid-template-columns:repeat(4,1fr)}
.choice{--choice-bg:linear-gradient(165deg,#1e1c21,#17161b);position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:9px;padding:13px 13px 12px;border-radius:15px;cursor:pointer;border:1px solid var(--line);background:var(--choice-bg);transition:border-color .2s,background .2s,box-shadow .2s;min-height:84px}
.choice:hover{border-color:rgba(240,196,98,.3);transform:translateY(-1px)}
.choice input{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
.choice .ci{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;color:var(--gold);background:rgba(240,196,98,.09);border:1px solid rgba(240,196,98,.18);transition:background .2s,color .2s}
.choice .ci svg{width:19px;height:19px}
.choice .bars rect{fill:currentColor;stroke:none;opacity:.25}.choice .bars rect.on{opacity:1}
.choice .cl{font-size:14px;font-weight:650;line-height:1.3}
.choice .tick{position:absolute;top:10px;right:10px;width:20px;height:20px;border-radius:50%;display:grid;place-items:center;border:1px solid var(--line);color:transparent;transition:all .2s}
.choice .tick svg{width:12px;height:12px;stroke-width:3}
.choice:has(input:checked){border-color:transparent;background:linear-gradient(165deg,rgba(240,196,98,.16),rgba(240,196,98,.04)) padding-box,var(--gborder) border-box;box-shadow:0 14px 34px -20px rgba(240,196,98,.7)}
.choice:has(input:checked) .ci{background:linear-gradient(140deg,var(--gold2),var(--gold) 50%,var(--amber));color:var(--on-accent);border-color:transparent}
.choice:has(input:checked) .tick{background:var(--gold);border-color:var(--gold);color:var(--on-accent)}
.choice:has(input:focus-visible){box-shadow:var(--ring)}
.money{position:relative;display:block}.money .cur{position:absolute;left:14px;top:50%;transform:translateY(-50%);font-size:12px;font-weight:700;letter-spacing:.06em;color:var(--muted);pointer-events:none}.field .money input{padding-left:54px}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.btn{position:relative;display:inline-flex;justify-content:center;align-items:center;gap:10px;min-height:50px;padding:13px 22px;border-radius:14px;border:0;background:linear-gradient(135deg,var(--gold2) 0%,var(--gold) 45%,var(--amber) 100%);color:var(--on-accent);font:inherit;font-weight:780;font-size:15.5px;letter-spacing:-.005em;cursor:pointer;text-decoration:none;width:100%;box-shadow:0 1px 0 rgba(255,255,255,.45) inset,0 14px 34px -14px rgba(240,196,98,.75);transition:transform .2s var(--ease),box-shadow .2s,filter .2s;overflow:hidden}
.btn::after{content:"";position:absolute;inset:0;background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.35) 50%,transparent 70%);transform:translateX(-120%);transition:transform .7s var(--ease)}
.btn:hover{transform:translateY(-1px);box-shadow:0 1px 0 rgba(255,255,255,.45) inset,0 20px 44px -16px rgba(240,196,98,.85)}.btn:hover::after{transform:translateX(120%)}
.btn:focus-visible{outline:none;box-shadow:var(--ring),0 14px 34px -14px rgba(240,196,98,.75)}
.btn svg{width:18px;height:18px;stroke-width:2.2}
.btn:disabled{opacity:.7;cursor:wait;transform:none}
.btn.ghost{background:var(--glass);color:var(--ink);border:1px solid var(--line);box-shadow:none}.btn.ghost:hover{border-color:var(--line2)}.btn.ghost::after{display:none}
.btn.danger{background:transparent;color:var(--danger);border:1px solid rgba(255,122,122,.4);box-shadow:none}.btn.danger::after{display:none}
.alt .btn+.btn{margin-top:10px}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}.row .btn{flex:1 1 200px;width:auto;white-space:nowrap}
.err{color:var(--danger);font-size:13.5px;min-height:1em;margin:2px 0 10px}
.note{border:1px solid var(--line);border-radius:12px;padding:12px 14px;font-size:13.5px;line-height:1.5;margin:12px 0;color:var(--muted)}.note.warn{border-color:rgba(242,180,92,.45);color:var(--warn);background:rgba(242,180,92,.07)}
.when-card{display:flex;gap:14px;align-items:center;padding:14px;border-radius:16px;margin:0 0 18px;background:linear-gradient(165deg,rgba(240,196,98,.1),rgba(240,196,98,.02)) padding-box,var(--gborder) border-box;border:1px solid transparent}
.when-big{margin:4px 0 4px;font-size:17px;font-weight:760;letter-spacing:-.01em}.when-card .small{display:flex;gap:6px;align-items:center;margin:0}.when-card .small svg{width:14px;height:14px}
.appt{border:1px solid var(--line);background:var(--glass);border-radius:16px;padding:16px;margin:16px 0;display:grid;gap:12px}.appt-row{display:flex;gap:12px;align-items:flex-start}.appt-row svg{color:var(--gold)}.appt-row div{display:grid;gap:2px}.appt-row span{color:var(--muted);font-size:14px;overflow-wrap:anywhere}.appt-row span.when{overflow-wrap:normal;word-break:normal}
.status{text-align:left}
.okmark{width:58px;height:58px;border-radius:18px;display:grid;place-items:center;background:radial-gradient(circle at 30% 20%,rgba(95,211,154,.35),rgba(95,211,154,.08));color:var(--ok);margin-bottom:14px;box-shadow:0 0 0 1px rgba(95,211,154,.3) inset,0 16px 40px -18px rgba(95,211,154,.6)}.okmark svg{width:28px;height:28px;stroke-width:2.4}
.okmark.gold{background:linear-gradient(140deg,var(--gold2),var(--gold) 50%,var(--amber));color:var(--on-accent);box-shadow:0 16px 40px -16px rgba(240,196,98,.8)}
.alt{padding:clamp(24px,4vw,40px)}.alt-glow{position:absolute;inset:-40% -20% auto;height:70%;background:radial-gradient(50% 60% at 50% 40%,rgba(240,196,98,.22),transparent 70%);pointer-events:none}
.alt>*:not(.alt-glow){position:relative}
.spinner{width:36px;height:36px;border-radius:50%;border:3px solid var(--line);border-top-color:var(--gold);animation:spin 1s linear infinite;margin-bottom:14px}@keyframes spin{to{transform:rotate(360deg)}}
.hidden{display:none}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media (max-width:900px){.book{grid-template-columns:1fr;height:auto;min-height:0}.times::after{display:none}.times h3{position:static;margin:0 0 12px;padding:0;background:none}.info{border-right:0;border-bottom:1px solid var(--line);padding:20px}.cover.banner{aspect-ratio:21/9}.picker{padding:20px}.times{border-left:0;border-top:1px solid var(--line);padding:20px;overflow:visible;background:none}.slot-list{grid-template-columns:repeat(auto-fill,minmax(104px,1fr));padding-bottom:0}}
@media (max-width:560px){.et{grid-template-columns:1fr;padding:10px}.cover.thumb{aspect-ratio:16/8}.et-go{display:none}.two{grid-template-columns:1fr}.c4 .choice-grid,.choice-grid{grid-template-columns:1fr 1fr}.c3 .choice-grid{grid-template-columns:1fr 1fr 1fr}.c3 .choice{padding:11px 10px;min-height:92px}.c3 .choice .cl{font-size:13px}.stepper .t{display:none}.stepper .cur .t{display:inline}.cell{border-radius:11px;font-size:13px}.dow,.grid{gap:5px}h1{font-size:25px}}
html.embed .card{box-shadow:0 1px 0 rgba(255,255,255,.05) inset;backdrop-filter:none;-webkit-backdrop-filter:none}
@media (max-width:900px){html.embed .info .cover.banner,html.embed .info .desc{display:none}html.embed .info{padding:16px 18px}html.embed .info h1{font-size:21px;margin:6px 0 8px}html.embed .facts{display:flex;flex-wrap:wrap;gap:8px 18px;margin-bottom:10px}html.embed .facts li:last-child{flex-basis:100%}html.embed .picker{padding:16px 18px}html.embed .times{padding:16px 18px}html.embed .back{margin-bottom:10px}}
@media (min-width:901px) and (max-width:1180px){.stepper li:not(.cur) .t{display:none}}
@media (max-width:560px){.info .cover.banner{display:none}.info .desc{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.choices:not(.c3):not(.c4) .choice:last-child:nth-child(3n+1){grid-column:auto;flex-direction:column;align-items:flex-start;min-height:84px}.choices:not(.c3):not(.c4) .choice:last-child:nth-child(odd){grid-column:1/-1;flex-direction:row;align-items:center;min-height:0}}
@media (max-width:380px){.c3 .choice-grid{grid-template-columns:1fr}.c3 .choice{flex-direction:row;align-items:center;min-height:0}}
`;

export function bookingPageScript(cfg: PageConfig): string {
  return `"use strict";\nvar __name = (f) => f;\nconst IBC = (${createBookingCrypto.toString()})();\n(${bookingPageApp.toString()})(IBC, ${JSON.stringify({ apiBase: cfg.apiBase, pageBase: cfg.pageBase })});\n`;
}

/** Full HTML + the CSP that allows exactly this inline script. */
export function renderBookingPage(cfg: PageConfig): { html: string; csp: string } {
  const script = bookingPageScript(cfg);
  const hash = createHash("sha256").update(script).digest("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${hash}'`,
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors *",
  ].join("; ");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><meta name="theme-color" content="#060608"><title>${(cfg.title ?? "Book a time").replace(/[<>&"]/g, "")}</title><style>${STYLES}</style></head><body><div id="app"><div class="card loading" aria-busy="true"><div class="spinner"></div></div></div><noscript><p style="text-align:center">Booking needs JavaScript (your details are encrypted in the browser).</p></noscript><script>${script}</script></body></html>`;
  return { html, csp };
}

/** Optional auto-resize helper for sites that embed the page in an iframe. */
export const EMBED_JS = `(function(){window.addEventListener("message",function(e){if(!e.data||e.data.type!=="ib-booking:height")return;document.querySelectorAll("iframe").forEach(function(f){if(f.contentWindow===e.source)f.style.height=e.data.height+"px";});});})();`;
