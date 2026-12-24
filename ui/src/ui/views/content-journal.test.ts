import { describe, expect, it } from "vitest";

import {
  contentPagesPath,
  emptyForm,
  entryTitle,
  formFromEntry,
  formToParams,
  lessonPath,
  mergeEntry,
  pickEntry,
  relativeTime,
  splitHooks,
  splitPillars,
  surfaceLabel,
  totalItems,
  validateForm,
  type JournalEntry,
} from "../content-journal-model";

function entry(id: string, journal: Partial<NonNullable<JournalEntry["journal"]>> | null = null): JournalEntry {
  return {
    page: { id, name: `Page ${id}`, surface: "instagram", handle: "@me", status: "active", updatedAt: 1 },
    journal: journal
      ? { niche: "", audience: "", angle: "", pillars: [], hooks: [], updatedAt: 2, ...journal }
      : null,
    counts: { scripts: 1, ideas: 2, content: 3, videos: 4, series: 5 },
    scripts: [],
    ideas: [],
    drafts: [],
    videos: [],
  };
}

describe("content journal model", () => {
  it("titles fall back from niche to page name", () => {
    expect(entryTitle(entry("a", { niche: "Budget travel" }))).toBe("Budget travel");
    expect(entryTitle(entry("b"))).toBe("Page b");
  });

  it("round-trips an entry through the form into RPC params", () => {
    const e = entry("a", {
      niche: "Budget travel",
      audience: "Students",
      angle: "Cheap but not sad",
      pillars: ["Flights", "Hostels"],
      hooks: ["I flew to Tokyo for $212", "Stop booking on Sundays"],
    });
    const form = formFromEntry(e);
    expect(form.pillars).toBe("Flights, Hostels");
    expect(form.hooks.split("\n")).toHaveLength(2);
    expect(formToParams(form, "a")).toEqual({
      pageId: "a",
      niche: "Budget travel",
      audience: "Students",
      angle: "Cheap but not sad",
      pillars: ["Flights", "Hostels"],
      hooks: ["I flew to Tokyo for $212", "Stop booking on Sundays"],
      surface: "instagram",
      handle: "@me",
    });
    expect(formToParams(emptyForm(), null)).not.toHaveProperty("pageId");
  });

  it("splits and caps pillars / hooks", () => {
    expect(splitPillars("a, b,, A, c, d, e, f, g")).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(splitHooks("one, with comma\n\n two \none, with comma")).toEqual(["one, with comma", "two"]);
    expect(splitHooks(Array.from({ length: 30 }, (_, i) => `h${i}`).join("\n"))).toHaveLength(20);
  });

  it("validates the niche", () => {
    expect(validateForm(emptyForm())).toMatch(/niche/);
    expect(validateForm({ ...emptyForm(), niche: "x" })).toBeNull();
  });

  it("picks and merges entries", () => {
    const list = [entry("a"), entry("b")];
    expect(pickEntry(list, "b")?.page.id).toBe("b");
    expect(pickEntry(list, "zzz")?.page.id).toBe("a");
    expect(pickEntry([], null)).toBeNull();
    const updated = entry("b", { niche: "New" });
    expect(mergeEntry(list, updated).map((e) => entryTitle(e))).toEqual(["Page a", "New"]);
    expect(mergeEntry(list, entry("c")).map((e) => e.page.id)).toEqual(["c", "a", "b"]);
  });

  it("builds routes and labels", () => {
    expect(contentPagesPath("p 1")).toBe("/content-pages?mode=channels&page=p%201");
    expect(lessonPath({ courseId: "c1", courseSlug: "creator-101", lessonId: "niche", title: "t" })).toBe(
      "/learn/creator-101/niche",
    );
    expect(lessonPath({ courseId: "", courseSlug: "", lessonId: "x", title: "t" })).toBeNull();
    expect(surfaceLabel("youtube")).toBe("YouTube");
    expect(totalItems(entry("a"))).toBe(10);
    expect(relativeTime(1000, 1000 + 5 * 60_000)).toBe("5m ago");
    expect(relativeTime(0)).toBe("");
  });
});
