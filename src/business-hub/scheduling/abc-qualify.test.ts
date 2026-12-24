import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openHubDb, type HubDb } from "../db.js";
import { mockCalendarBackend } from "./calendars.js";
import { book, captureLead, routeOutcome, type SchedulerDeps } from "./engine.js";
import { formatLeadAlert, leadTier, withTierTag } from "./lead-alerts.js";
import { bookingPageScript, renderBookingPage } from "./public-page.js";
import { publicEventType } from "./relay/worker.js";
import { availableSlots } from "./engine.js";
import {
  cleanImageRef,
  getEventType,
  getSettings,
  listLeads,
  saveEventType,
  saveSchedule,
  saveSettings,
} from "./store.js";
import type { EventType } from "./types.js";

const PRESET = JSON.parse(
  readFileSync(join(import.meta.dirname, "presets", "abc-qualified-call.json"), "utf8"),
);
const MON = Date.UTC(2026, 2, 2, 5, 0);
const NY = "America/New_York";

function deps(db: HubDb) {
  const sent = { owner: [] as string[], leads: [] as string[], dm: [] as string[] };
  const d: SchedulerDeps = {
    db,
    calendar: mockCalendarBackend().backend,
    now: () => MON,
    notify: {
      async email() {
        return true;
      },
      async owner(t) {
        sent.owner.push(t);
        return true;
      },
      async leads(t) {
        sent.leads.push(t);
        return true;
      },
      async ownerDm(t) {
        sent.dm.push(t);
        return true;
      },
    },
  };
  return { d, sent };
}

function setup(db: HubDb) {
  saveSchedule(db, {
    name: "Hours",
    timezone: NY,
    isDefault: true,
    weekly: Object.fromEntries(
      ["1", "2", "3", "4", "5"].map((k) => [k, [{ start: "09:00", end: "17:00" }]]),
    ),
  });
  const intake = {
    enabled: true,
    capturePartialLeads: true,
    qualification: PRESET.qualification,
    altOffer: PRESET.altOffer,
  };
  const intro = saveEventType(db, {
    name: "Intro call",
    slug: "intro-call",
    durationMin: 15,
    minNoticeMin: 0,
    visibility: "secret",
    questions: PRESET.questions,
    intake: { ...intake, routing: [] },
    coverImage: "/covers/intro-call.webp",
  } as Partial<EventType>);
  const main = saveEventType(db, {
    name: "Product demo",
    slug: "strategy-call",
    durationMin: 30,
    minNoticeMin: 0,
    questions: PRESET.questions,
    intake: { ...intake, routing: PRESET.routing },
    coverImage: "/covers/strategy-call.webp",
  } as Partial<EventType>);
  return { intro, main };
}

const base = {
  industry: "Education",
  decision: "Yes",
  outcome: "A short tour",
};
const A = { ...base, team_size: "11–50 people", timeline: "This month" };
const B = { ...base, team_size: "2–10 people", timeline: "This quarter" };
const C1 = { ...base, team_size: "Just me", timeline: "This month" };
const C2 = { ...base, team_size: "51+ people", timeline: "Just looking" };

describe("A/B/C qualification preset", () => {
  let db: HubDb;
  beforeEach(() => {
    db = openHubDb(":memory:");
  });
  afterEach(() => db.close());

  it("routes A → main call, B → intro call, C → no-call offer", () => {
    const { main } = setup(db);
    expect(routeOutcome(main, A)).toBeNull();
    expect(routeOutcome(main, B)).toEqual({ action: "route", slug: "intro-call" });
    expect(routeOutcome(main, C1)).toEqual({ action: "thank_you" });
    expect(routeOutcome(main, C2)).toEqual({ action: "thank_you" });
  });

  it("captures each lead with its tier, tags, alert channel and owner DM only for A", async () => {
    setup(db);
    const { d, sent } = deps(db);
    const ra = await captureLead(d, {
      eventSlug: "strategy-call",
      name: "Ann A",
      email: "a@x.test",
      answers: A,
      sourceLabel: "website",
    });
    const rb = await captureLead(d, {
      eventSlug: "strategy-call",
      name: "Ben B",
      email: "b@x.test",
      answers: B,
    });
    const rc = await captureLead(d, {
      eventSlug: "strategy-call",
      name: "Cat C",
      email: "c@x.test",
      answers: C2,
    });
    expect([ra.tier, rb.tier, rc.tier]).toEqual(["A", "B", "C"]);
    expect([ra.outcome, rb.outcome, rc.outcome]).toEqual(["book", "book", "thank_you"]);
    expect(rb.routedToSlug).toBe("intro-call");
    expect(getEventType(db, rb.lead.eventTypeId)!.slug).toBe("intro-call");
    expect(ra.lead.tags).toContain("tier-A");
    expect(rc.lead.tags).toContain("tier-C");
    expect(ra.lead.source).toBe("website");
    expect(sent.leads).toHaveLength(3);
    expect(sent.leads[0]).toMatch(/^🅰️ A-lead · New lead · Product demo/);
    expect(sent.leads[1]).toMatch(/^🅱️ B-lead · New lead · Intro call/);
    expect(sent.leads[2]).toContain("no call — shown the alternative offer");
    expect(sent.leads[0]).toContain("• How big is your team?: 11–50 people");
    expect(sent.dm).toHaveLength(1); // A only
    expect(sent.owner).toHaveLength(0); // the channel replaced the old owner ping
  });

  it("books with the tier in the booking alert, and keeps the lead's source", async () => {
    setup(db);
    const { d, sent } = deps(db);
    await captureLead(d, {
      eventSlug: "strategy-call",
      name: "Ann A",
      email: "a@x.test",
      answers: A,
      notified: true,
      sourceLabel: "website",
    });
    expect(sent.leads).toHaveLength(0); // already announced by the site
    const slot = availableSlots(d, "strategy-call", { max: 5 }).slots[0].startsAt;
    const r = await book(d, {
      eventType: "strategy-call",
      startsAt: slot,
      name: "Ann A",
      email: "a@x.test",
      answers: A,
      source: "relay",
      sourceLabel: "website",
    });
    expect(r.appointment.status).toBe("confirmed");
    expect(sent.leads).toHaveLength(1);
    expect(sent.leads[0]).toMatch(/^🅰️ A-lead · 📅 Booked · Product demo/);
    expect(sent.leads[0]).toContain("Source: website");
    expect(sent.dm).toHaveLength(1);
    const lead = listLeads(db, {}).find((l) => l.email === "a@x.test")!;
    expect(lead.status).toBe("booked");
    expect(lead.grade).toBe("hot");
    expect(lead.tags).toContain("tier-A");
  });

  it("re-alerts a lead first announced unscored once it is tiered, but not a same-tier repeat", async () => {
    setup(db);
    const { d, sent } = deps(db);
    // Contact form: announced unscored by the site, recorded without qualification answers.
    await captureLead(d, {
      partial: true,
      eventSlug: "strategy-call",
      name: "Dee",
      email: "d@x.test",
      answers: { outcome: "Help" },
      notified: true,
      announcedTier: null,
      sourceLabel: "site-contact",
    });
    expect(sent.leads).toHaveLength(0);
    // The visitor then answers the qualification in the booking embed (A).
    const r = await captureLead(d, {
      partial: true,
      eventSlug: "strategy-call",
      name: "Dee",
      email: "d@x.test",
      answers: A,
    });
    expect(r.tier).toBe("A");
    expect(sent.leads).toHaveLength(1);
    expect(sent.leads[0]).toMatch(/^🅰️ A-lead/);
    // Same answers again: quiet.
    await captureLead(d, {
      partial: true,
      eventSlug: "strategy-call",
      name: "Dee",
      email: "d@x.test",
      answers: A,
    });
    expect(sent.leads).toHaveLength(1);
    // A /start lead announced as A by the site: the embed's later A lead stays quiet.
    await captureLead(d, {
      partial: true,
      eventSlug: "strategy-call",
      name: "Eve",
      email: "e@x.test",
      answers: A,
      notified: true,
      announcedTier: "A",
    });
    await captureLead(d, {
      partial: true,
      eventSlug: "strategy-call",
      name: "Eve",
      email: "e@x.test",
      answers: A,
    });
    expect(sent.leads).toHaveLength(1);
  });

  it("accepts a site-asked booking with the optional decision left blank", async () => {
    setup(db);
    const { d } = deps(db);
    const slot = availableSlots(d, "strategy-call", { max: 5 }).slots[0].startsAt;
    const partialAnswers = {
      team_size: "11–50 people",
      timeline: "This month",
      outcome: "A short tour",
    };
    await expect(
      book(d, {
        eventType: "strategy-call",
        startsAt: slot,
        source: "relay",
        name: "Fay",
        email: "f@x.test",
        answers: partialAnswers,
      }),
    ).rejects.toThrow(/required/);
    const r = await book(d, {
      eventType: "strategy-call",
      startsAt: slot,
      source: "relay",
      name: "Fay",
      email: "f@x.test",
      answers: partialAnswers,
      intakeAsked: true,
    });
    expect(r.appointment.id).toBeTruthy();
  });

  it("falls back to the owner DM when the channel post fails", async () => {
    setup(db);
    const { d, sent } = deps(db);
    d.notify.leads = async () => false;
    await captureLead(d, {
      eventSlug: "strategy-call",
      name: "Ben B",
      email: "b@x.test",
      answers: B,
    });
    expect(sent.dm).toHaveLength(1);
    expect(sent.dm[0]).toContain("Leads channel post failed");
  });

  it("publishes cover, routing actions and the no-call offer (never the rules)", () => {
    setup(db);
    const { d } = deps(db);
    const pub = publicEventType(d, getEventType(db, "strategy-call")!);
    expect(pub.coverImage).toBe("/covers/strategy-call.webp");
    expect(pub.intake?.routing[0]).toMatchObject({ action: "thank_you" });
    expect(pub.intake?.altOffer?.ctaUrl).toBe("https://example.com/guide");
    expect(JSON.stringify(pub)).not.toContain("qualifyThreshold");
  });

  it("validates images, links and settings", () => {
    expect(cleanImageRef("/covers/a.webp")).toBe("/covers/a.webp");
    expect(cleanImageRef("https://x.test/a.png")).toBe("https://x.test/a.png");
    expect(() => cleanImageRef("javascript:alert(1)")).toThrow();
    expect(() => cleanImageRef("//evil.test/a.png")).toThrow();
    expect(() => cleanImageRef("/../etc/passwd")).toThrow();
    expect(() =>
      saveEventType(db, {
        name: "X",
        intake: {
          enabled: true,
          altOffer: { title: "t", ctaLabel: "go", ctaUrl: "http://x.test" },
        },
      } as never),
    ).toThrow(/https/);
    saveSettings(db, {
      leadAlertChannel: "kis",
      followUp: { projectId: "p1", tiers: ["A", "b", "Z"] },
    } as never);
    expect(getSettings(db).followUp).toEqual({ projectId: "p1", tiers: ["A", "B"] });
    expect(getSettings(db).leadAlertChannel).toBe("kis");
  });

  it("tier helpers + alert text", () => {
    expect([leadTier("hot"), leadTier("warm"), leadTier("cold"), leadTier(null)]).toEqual([
      "A",
      "B",
      "C",
      "C",
    ]);
    expect(withTierTag(["x", "tier-C"], "A")).toEqual(["x", "tier-A"]);
    const t = formatLeadAlert({
      kind: "lead",
      tier: "B",
      et: { name: "Intro", questions: PRESET.questions },
      name: "N",
      email: "n@x.test",
      answers: { ...B, utm_x: "1" },
    });
    expect(t.split("\n")[0]).toBe("🅱️ B-lead · New lead · Intro");
    expect(t).toContain("• utm_x: 1");
  });
});

describe("public booking page", () => {
  it("ships a script that parses and a CSP that allows only it", () => {
    const { html, csp } = renderBookingPage({ apiBase: "/api", pageBase: "/" });
    const script = bookingPageScript({ apiBase: "/api", pageBase: "/" });
    expect(() => new Function(script)).not.toThrow();
    expect(html).toContain(script);
    expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
    expect(csp).toContain("img-src 'self' data: https:");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("connect-src 'self'");
  });
});
