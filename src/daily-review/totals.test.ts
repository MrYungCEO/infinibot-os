import { describe, expect, it } from "vitest";
import { compactDay, compactRange } from "./compact.js";
import {
  cumulativeByDay,
  entriesInRange,
  lastHoursWindow,
  lifetimeLine,
  sumTotals,
  totalHoursLine,
  windowDays,
  windowText,
} from "./totals.js";
import type { DayIndexEntry, DayRollup } from "./types.js";

function entry(date: string, o: Partial<DayIndexEntry> = {}): DayIndexEntry {
  return {
    date,
    score: 50,
    grade: "B",
    net: 10,
    verified: 2,
    unverified: 0,
    failed: 0,
    runs: 3,
    commits: 10,
    deploys: 1,
    costUsd: 5.5,
    agentMinutes: 90,
    kanbanCompleted: 0,
    activeHours: 4,
    projects: [],
    categories: [],
    ...o,
  };
}

describe("daily review totals", () => {
  const days = [
    entry("2026-11-24"),
    entry("2026-11-25", {
      agentMinutes: 600,
      activeHours: 10,
      commits: 40,
      deploys: 3,
      verified: 5,
      costUsd: 100,
    }),
    entry("2026-11-26", {
      agentMinutes: 30,
      activeHours: 1,
      commits: 0,
      deploys: 0,
      verified: 0,
      costUsd: 0,
      net: 0,
    }),
  ];

  it("sums agent + active hours into a combined total", () => {
    const t = sumTotals(days);
    expect(t.agentHours).toBe(12); // (90+600+30)/60
    expect(t.activeHours).toBe(15);
    expect(t.totalHours).toBe(27);
    expect(t.commits).toBe(50);
    expect(t.deploys).toBe(4);
    expect(t.verified).toBe(7);
    expect(t.costUsd).toBe(105.5);
    expect(t.days).toBe(3);
    expect(t.activeDays).toBe(3);
    expect(t.from).toBe("2026-11-24");
    expect(t.to).toBe("2026-11-26");
    expect(totalHoursLine(t)).toBe("Total hours: 12.0 h agent + 15.0 h active = 27.0 h");
    expect(lifetimeLine(t)).toContain("since 2026-11-24");
  });

  it("builds running totals by day regardless of input order", () => {
    const c = cumulativeByDay([days[2]!, days[0]!, days[1]!]);
    expect(c.map((p) => p.date)).toEqual(["2026-11-24", "2026-11-25", "2026-11-26"]);
    expect(c.map((p) => p.commits)).toEqual([10, 50, 50]);
    expect(c.map((p) => p.deploys)).toEqual([1, 4, 4]);
    expect(c[2]!.totalHours).toBe(27);
    expect(c[0]!.totalHours).toBe(5.5);
  });

  it("selects trailing day ranges inclusive of the end day", () => {
    expect(entriesInRange(days, "day", "2026-11-26").map((e) => e.date)).toEqual(["2026-11-26"]);
    expect(entriesInRange(days, "week", "2026-11-26")).toHaveLength(3);
    expect(entriesInRange(days, "week", "2026-11-25")).toHaveLength(2);
    expect(entriesInRange(days, "all", "2026-11-26")).toHaveLength(3);
  });

  it("sums the last 8 clock hours across midnight from hour buckets", () => {
    const now = new Date(2026, 10, 26, 3, 20).getTime(); // 03:20 → window 20:00..03:59
    expect(windowDays(now, 8)).toEqual(["2026-11-25", "2026-11-26"]);
    const deployAt = (h: number, d: number) => ({ ts: new Date(2026, 10, d, h, 5).getTime() });
    const w = lastHoursWindow(
      [
        {
          date: "2026-11-25",
          hours: [
            { h: 19, agentMinutes: 600, commits: 50 }, // outside the window
            { h: 20, agentMinutes: 60, commits: 2 },
            { h: 23, agentMinutes: 0, messages: 3 },
          ],
          deploys: [deployAt(19, 25), deployAt(22, 25)],
        },
        {
          date: "2026-11-26",
          hours: [
            { h: 1, agentMinutes: 120, commits: 1 },
            { h: 3, agentMinutes: 0.2 },
          ],
          deploys: [deployAt(2, 26)],
        },
      ],
      now,
      8,
    );
    expect(w.buckets.map((b) => b.label)).toEqual([
      "20:00",
      "21:00",
      "22:00",
      "23:00",
      "00:00",
      "01:00",
      "02:00",
      "03:00",
    ]);
    expect(w.agentHours).toBe(3); // (60+120+0.2)/60 → 3.0
    expect(w.activeHours).toBe(3); // 20:00, 23:00 (message), 01:00
    expect(w.totalHours).toBe(6);
    expect(w.commits).toBe(3);
    expect(w.deploys).toBe(2);
    expect(w.complete).toBe(true);
    expect(windowText(w)).toContain(
      "Last 8 hours (20:00 to 03:20): Total hours: 3.0 h agent + 3.0 h active = 6.0 h.",
    );
    expect(lastHoursWindow([], now, 8).complete).toBe(false);
  });

  it("puts total hours and lifetime totals in the tool text", () => {
    const text = compactRange(days.slice(1), 6000, days);
    expect(text).toContain("Total hours: 10.5 h agent + 11.0 h active = 21.5 h.");
    expect(text).toContain(
      "All time since 2026-11-24: 12.0 h agent + 15.0 h active = 27.0 h; 50 commits, 4 deploys, 7 verified tasks, $105.50 spent",
    );
    const day = {
      date: "2026-11-26",
      partial: true,
      totals: {
        runs: 1,
        verified: 1,
        unverified: 0,
        failed: 0,
        needsYou: 0,
        running: 0,
        agentMinutes: 1062,
        activeHours: 12,
        costUsd: 3,
        commits: 4,
        merges: 0,
        reposTouched: 1,
        deploys: 1,
        kanbanCompleted: 0,
        kanbanCreated: 0,
        reports: 0,
        telegramSends: 0,
        incidents: 0,
        oomKills: 0,
      },
      score: { value: 70, grade: "A", net: 20, baseline: 10, ratio: 2 },
      byProject: [],
      byCategory: [],
      byBackend: [],
      accomplishments: [],
      needsYou: [],
      inProgress: [],
    } as unknown as DayRollup;
    expect(compactDay(day)).toContain("Total hours: 17.7 h agent + 12.0 h active = 29.7 h.");
  });
});
