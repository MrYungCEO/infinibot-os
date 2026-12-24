import { describe, expect, it } from "vitest";
import { matchesStatusFilter, parseStatusFilter, statusBucket } from "./kanban-status.js";

const parse = (raw: string) => {
  const f = parseStatusFilter(raw);
  if (!f || "error" in f) throw new Error(`expected a filter for ${raw}`);
  return f;
};

describe("kanban status vocabulary", () => {
  it("maps project labels and task ids onto the same buckets", () => {
    expect(statusBucket("In progress")).toBe("in_progress");
    expect(statusBucket("in_progress")).toBe("in_progress");
    expect(statusBucket("Not started")).toBe("todo");
    expect(statusBucket("Reviewing")).toBe("review");
    expect(statusBucket("Completed")).toBe("done");
    expect(statusBucket("Cancelled")).toBe("cancelled");
    expect(statusBucket("Paused")).toBe("paused");
    expect(statusBucket("")).toBeNull();
    expect(statusBucket(undefined)).toBeNull();
  });

  it.each([
    "in_progress",
    "In progress",
    "in-progress",
    "inprogress",
    "active",
    "doing",
    "WIP",
    "working",
    "ongoing",
  ])("filter %s means in_progress", (raw) => {
    expect([...parse(raw).buckets]).toEqual(["in_progress"]);
  });

  it("supports multi-bucket words and comma lists", () => {
    expect([...parse("open").buckets].sort()).toEqual(
      ["backlog", "in_progress", "paused", "review", "todo"].sort(),
    );
    expect([...parse("todo, review").buckets].sort()).toEqual(["review", "todo"]);
  });

  it("treats all/any/empty as no filter and reports unknown words", () => {
    expect(parseStatusFilter("all")).toBeNull();
    expect(parseStatusFilter("")).toBeNull();
    expect(parseStatusFilter(undefined)).toBeNull();
    const bad = parseStatusFilter("banana");
    expect(bad && "error" in bad ? bad.error : "").toMatch(/Unknown status "banana"/);
  });

  it("applies the filter to both vocabularies", () => {
    const f = parse("in progress");
    expect(matchesStatusFilter("In progress", f)).toBe(true);
    expect(matchesStatusFilter("in_progress", f)).toBe(true);
    expect(matchesStatusFilter("Not started", f)).toBe(false);
    expect(matchesStatusFilter("done", f)).toBe(false);
    expect(matchesStatusFilter("anything", null)).toBe(true);
  });
});
