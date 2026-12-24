import { describe, expect, it, vi } from "vitest";

import {
  filterSchedules,
  groupRecurring,
  initialSchedulesState,
  loadSchedules,
  occurrencesInRange,
  relTime,
  toggleSchedule,
  type ScheduleEntry,
} from "./schedules";

const NOW = Date.UTC(2026, 10, 3, 12);

function entry(over: Partial<ScheduleEntry>): ScheduleEntry {
  return {
    id: "cron:a",
    source: "cron",
    sourceId: "a",
    name: "A",
    cadence: { kind: "cron", expr: "0 9 * * *" },
    cadenceLabel: "Daily at 9:00",
    bucket: "daily",
    tz: "UTC",
    enabled: true,
    nextRunAtMs: NOW + 3_600_000,
    upcoming: [NOW + 3_600_000],
    lastRunAtMs: null,
    lastStatus: null,
    owner: null,
    target: "x",
    actions: ["run", "toggle", "edit", "delete", "history"],
    ...over,
  };
}

describe("schedules controller", () => {
  it("groups recurring schedules Daily → Weekly → Monthly → … and skips one-time ones", () => {
    const groups = groupRecurring([
      entry({ id: "m", bucket: "monthly" }),
      entry({ id: "w-off", bucket: "weekly", enabled: false }),
      entry({ id: "w", bucket: "weekly" }),
      entry({ id: "d", bucket: "daily" }),
      entry({ id: "c", bucket: "custom" }),
      entry({ id: "o", bucket: "once" }),
      entry({ id: "goal:g1", source: "goal", bucket: "once" }),
      entry({ id: "queue:q1", source: "queue", bucket: "once" }),
    ]);
    expect(groups.map((g) => [g.bucket, g.entries.map((e) => e.id)])).toEqual([
      ["daily", ["d"]],
      ["weekly", ["w", "w-off"]],
      ["monthly", ["m"]],
      ["custom", ["c"]],
    ]);
    expect(groups[3]!.label).toBe("Custom cron");
  });

  it("labels goal + queue runs and keeps them out of Recurring (they run once)", async () => {
    const { SOURCE_LABEL } = await import("./schedules");
    expect(SOURCE_LABEL.goal).toBe("Goal run");
    expect(SOURCE_LABEL.queue).toBe("Queue run");
    const ids = groupRecurring([entry({ id: "goal:g1", source: "goal", bucket: "once" })]).flatMap((g) => g.entries.map((e) => e.id));
    expect(ids).toEqual([]);
    expect(filterSchedules([entry({ id: "goal:g1", source: "goal", bucket: "once" })], { source: "goal", query: "" })).toHaveLength(1);
  });

  it("filters by source and text", () => {
    const list = [entry({ id: "1", name: "Morning brief" }), entry({ id: "2", source: "reminder", name: "Standup" })];
    expect(filterSchedules(list, { source: "reminder", query: "" }).map((e) => e.id)).toEqual(["2"]);
    expect(filterSchedules(list, { source: "", query: "brief" }).map((e) => e.id)).toEqual(["1"]);
  });

  it("lays upcoming runs onto the calendar range, filling long intervals", () => {
    const occ = occurrencesInRange(
      [
        entry({ id: "a" }),
        entry({ id: "b", cadence: { kind: "every", everyMs: 86_400_000 }, nextRunAtMs: NOW, upcoming: [NOW] }),
        entry({ id: "off", enabled: false }),
      ],
      NOW - 1,
      NOW + 3 * 86_400_000,
    );
    expect(occ.filter((o) => o.entry.id === "b")).toHaveLength(3);
    expect(occ.some((o) => o.entry.id === "off")).toBe(false);
    expect(relTime(NOW + 7_200_000, NOW)).toBe("in 2h");
    expect(relTime(NOW - 120_000, NOW)).toBe("2m ago");
  });

  it("loads schedules.list and toggles optimistically with a reload", async () => {
    const host: { schedulesState?: ReturnType<typeof initialSchedulesState>; requestUpdate: () => void } = { requestUpdate: () => {} };
    const request = vi.fn(async (method: string) =>
      method === "schedules.list" ? { entries: [entry({})], sources: [{ source: "cron", count: 1 }], ownerTz: "Asia/Bangkok" } : { ok: true },
    );
    // RequestClient.request is generic; a vi.fn mock can't express that, so cast once.
    const client = { request } as unknown as Parameters<typeof loadSchedules>[1] & { request: typeof request };
    await loadSchedules(host, client);
    expect(host.schedulesState).toMatchObject({ ownerTz: "Asia/Bangkok", supported: true });
    expect(host.schedulesState!.entries).toHaveLength(1);
    await toggleSchedule(host, client!, host.schedulesState!.entries[0]!);
    expect(client.request).toHaveBeenCalledWith("schedules.toggle", { id: "cron:a", enabled: false });

    const old = { request: vi.fn(), supports: () => false };
    const h2: typeof host = { requestUpdate: () => {} };
    await loadSchedules(h2, old);
    expect(h2.schedulesState!.supported).toBe(false);
    expect(old.request).not.toHaveBeenCalled();
  });
});
