import { describe, expect, it } from "vitest";

import { bucketByDate, calendarDay, dateBucketFor, validTs } from "./date-buckets";

const H = 3_600_000;
const D = 24 * H;

describe("dateBucketFor", () => {
  // 2026-11-04 10:00 in New York (EST, UTC-5) = 15:00Z
  const now = Date.UTC(2026, 10, 4, 15, 0);
  const ny = { now, timeZone: "America/New_York" };

  it("today / yesterday / previous 7 / previous 30", () => {
    expect(dateBucketFor(now - H, ny).id).toBe("today");
    expect(dateBucketFor(now - 9 * H, ny).id).toBe("today"); // 01:00 local
    expect(dateBucketFor(now - 11 * H, ny).id).toBe("yesterday"); // 23:00 local Nov 3
    expect(dateBucketFor(now - 2 * D, ny).id).toBe("prev7");
    expect(dateBucketFor(now - 7 * D, ny).id).toBe("prev7");
    expect(dateBucketFor(now - 8 * D, ny).id).toBe("prev30");
    expect(dateBucketFor(now - 30 * D, ny).id).toBe("prev30");
  });

  it("falls back to calendar months with readable labels", () => {
    const b = dateBucketFor(Date.UTC(2026, 8, 20, 12), ny);
    expect(b).toMatchObject({ id: "month:2026-09", label: "September 2026" });
    expect(dateBucketFor(Date.UTC(2025, 11, 31, 12), ny).label).toBe("December 2025");
  });

  it("uses the given zone for the calendar day, not UTC", () => {
    // 03:00Z Nov 4 is still Nov 3 in New York, already Nov 4 in Tokyo.
    const ts = Date.UTC(2026, 10, 4, 3, 0);
    expect(dateBucketFor(ts, ny).id).toBe("yesterday");
    expect(dateBucketFor(ts, { now, timeZone: "Asia/Tokyo" }).id).toBe("yesterday");
    expect(dateBucketFor(ts, { now: Date.UTC(2026, 10, 4, 10), timeZone: "Asia/Tokyo" }).id).toBe("today");
  });

  it("is DST-safe (US fall-back day has 25 hours)", () => {
    // DST ends 2026-11-01 in New York. Now = Nov 2 00:30 local (05:30Z).
    const n = Date.UTC(2026, 10, 2, 5, 30);
    // Nov 1 00:10 local EDT (04:10Z) is more than 24h earlier but still "yesterday".
    expect(dateBucketFor(Date.UTC(2026, 10, 1, 4, 10), { now: n, timeZone: "America/New_York" }).id).toBe("yesterday");
  });

  it("puts missing / invalid timestamps in Earlier and future ones in Today", () => {
    for (const bad of [null, undefined, 0, -5, Number.NaN, "x", Infinity]) {
      expect(dateBucketFor(bad, ny).id).toBe("earlier");
    }
    expect(dateBucketFor(now + 5 * H, ny).id).toBe("today");
  });

  it("accepts second-resolution timestamps", () => {
    expect(validTs(Math.floor((now - H) / 1000))).toBe(Math.floor((now - H) / 1000) * 1000);
    expect(dateBucketFor(Math.floor((now - H) / 1000), ny).id).toBe("today");
  });
});

describe("bucketByDate", () => {
  const now = Date.UTC(2026, 10, 4, 15, 0);
  const opts = { now, timeZone: "UTC" };
  const rows = [
    { k: "old-sep", t: Date.UTC(2026, 8, 3) },
    { k: "none", t: null },
    { k: "today-a", t: now - 2 * H },
    { k: "today-b", t: now - H },
    { k: "aug", t: Date.UTC(2026, 7, 9) },
    { k: "yday", t: now - D },
    { k: "week", t: now - 4 * D },
    { k: "month", t: now - 20 * D },
  ];

  it("orders buckets newest first and rows newest first, Earlier last", () => {
    const out = bucketByDate(rows, (r) => r.t, opts);
    expect(out.map((b) => b.label)).toEqual([
      "Today",
      "Yesterday",
      "Previous 7 days",
      "Previous 30 days",
      "September 2026",
      "August 2026",
      "Earlier",
    ]);
    expect(out[0].rows.map((r) => r.k)).toEqual(["today-b", "today-a"]);
  });

  it("returns no empty buckets", () => {
    expect(bucketByDate([], (r: { t: number }) => r.t, opts)).toEqual([]);
    expect(bucketByDate([{ t: now }], (r) => r.t, opts).map((b) => b.id)).toEqual(["today"]);
  });

  it("calendarDay reads the zone's date", () => {
    expect(calendarDay(Date.UTC(2026, 0, 1, 2), "America/Los_Angeles")).toEqual({ y: 2025, m: 12, d: 31 });
  });
});
