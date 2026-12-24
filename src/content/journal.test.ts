import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { getDatabasesStore } from "../databases/store.js";
import {
  journalEntry,
  listJournalEntries,
  normalizeJournalInput,
  readJournal,
  resolveJournalBusinessId,
  upsertJournal,
} from "./journal.js";
import { getContentPagesStore } from "./pages-store.js";
import { ContentSeriesService } from "./series.js";

const tmpDirs: string[] = [];
function tmpState(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-journal-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const noBusiness = () => null;

describe("normalizeJournalInput", () => {
  it("trims, collapses whitespace and caps lengths", () => {
    const out = normalizeJournalInput({
      niche: `  ${"n".repeat(200)}  `,
      audience: "  busy   founders \n in SEA ",
      angle: "a".repeat(300),
      pillars: Array.from({ length: 10 }, (_, i) => `pillar ${i} ${"x".repeat(80)}`),
      hooks: Array.from({ length: 30 }, (_, i) => `hook ${i}`),
    });
    expect(out.niche).toHaveLength(120);
    expect(out.audience).toBe("busy founders in SEA");
    expect(out.angle).toHaveLength(200);
    expect(out.pillars).toHaveLength(6);
    expect(out.pillars.every((p) => p.length <= 60)).toBe(true);
    expect(out.hooks).toHaveLength(20);
    expect(out.lesson).toBeUndefined();
  });

  it("accepts comma strings for pillars, drops blanks + duplicates, keeps commas in hooks", () => {
    const out = normalizeJournalInput({
      pillars: "AI tools, , Workflows,ai tools,  Case studies ",
      hooks: "Stop doing this, seriously\nThe 3-minute trick",
    });
    expect(out.pillars).toEqual(["AI tools", "Workflows", "Case studies"]);
    expect(out.hooks).toEqual(["Stop doing this, seriously", "The 3-minute trick"]);
  });

  it("ignores non-string junk", () => {
    const out = normalizeJournalInput({ niche: 42, pillars: [1, null, "ok"], hooks: {} });
    expect(out).toEqual({ niche: "", audience: "", angle: "", pillars: ["ok"], hooks: [] });
  });

  it("builds a lesson from flat or nested fields", () => {
    expect(
      normalizeJournalInput({
        courseId: "c1",
        courseSlug: "ai-101",
        lessonId: "l2",
        lessonTitle: "Hooks",
      }).lesson,
    ).toEqual({ courseId: "c1", courseSlug: "ai-101", lessonId: "l2", title: "Hooks" });
    expect(normalizeJournalInput({ lesson: { courseId: "c1", lessonId: "l2" } }).lesson).toEqual({
      courseId: "c1",
      courseSlug: "c1",
      lessonId: "l2",
      title: "l2",
    });
  });
});

describe("upsertJournal", () => {
  it("creates a page for a new niche with defaults and reads it back", () => {
    const store = getContentPagesStore(tmpState());
    const { page, entry, created } = upsertJournal(
      store,
      {
        niche: "AI for realtors",
        audience: "Solo agents",
        angle: "Show the workflow, not the tool",
        pillars: "Listings, Follow-ups",
        hooks: ["Your CRM is lying to you"],
        courseId: "c1",
        courseSlug: "content-101",
        lessonId: "find-your-niche",
        lessonTitle: "Find your niche",
      },
      { defaultBusinessId: () => "biz-active" },
    );
    expect(created).toBe(true);
    expect(page.name).toBe("AI for realtors");
    expect(page.surface).toBe("instagram");
    expect(page.businessId).toBe("biz-active");
    expect(entry.journal?.pillars).toEqual(["Listings", "Follow-ups"]);
    expect(entry.journal?.lesson?.courseSlug).toBe("content-101");
    expect(readJournal(store.get(page.id)!)?.niche).toBe("AI for realtors");
    expect(entry.counts).toEqual({ scripts: 0, ideas: 0, content: 0, videos: 0, series: 0 });
  });

  it("requires a niche for a new page and rejects unknown surfaces / pages", () => {
    const store = getContentPagesStore(tmpState());
    expect(() =>
      upsertJournal(store, { audience: "x" }, { defaultBusinessId: noBusiness }),
    ).toThrow(/niche is required/);
    expect(() =>
      upsertJournal(store, { niche: "x", surface: "myspace" }, { defaultBusinessId: noBusiness }),
    ).toThrow(/Unknown surface/);
    expect(() => upsertJournal(store, { pageId: "nope", niche: "x" })).toThrow(/not found/);
  });

  it("reuses the business of an existing page and updates in place, keeping omitted fields", () => {
    const store = getContentPagesStore(tmpState());
    const existing = store.create({ name: "Main IG", surface: "instagram", businessId: "b1" });
    expect(resolveJournalBusinessId(store, undefined, noBusiness)).toBe("b1");

    const first = upsertJournal(store, {
      pageId: existing.id,
      niche: "Home cooking",
      hooks: ["One pan, five dinners"],
    });
    expect(first.created).toBe(false);
    expect(first.page.name).toBe("Main IG");

    const second = upsertJournal(store, {
      pageId: existing.id,
      audience: "Parents",
      surface: "tiktok",
    });
    expect(second.entry.journal).toMatchObject({
      niche: "Home cooking",
      audience: "Parents",
      hooks: ["One pan, five dinners"],
    });
    expect(second.page.surface).toBe("tiktok");

    const fresh = upsertJournal(
      store,
      { niche: "Second niche" },
      { defaultBusinessId: noBusiness },
    );
    expect(fresh.page.businessId).toBe("b1");
  });

  it("falls back to 'default' business when nothing is configured", () => {
    const store = getContentPagesStore(tmpState());
    expect(resolveJournalBusinessId(store, undefined, noBusiness)).toBe("default");
    expect(resolveJournalBusinessId(store, " explicit ", noBusiness)).toBe("explicit");
  });
});

describe("journalEntry + listJournalEntries", () => {
  it("summarizes child rows newest first with stage labels", () => {
    const dir = tmpState();
    const store = getContentPagesStore(dir);
    const databases = getDatabasesStore(dir);
    const page = store.create({
      name: "IG",
      surface: "instagram",
      handle: "@me",
      businessId: "b1",
    });
    const series = new ContentSeriesService(store, databases);
    for (let i = 0; i < 10; i++) series.addIdea(page.id, { title: `Idea ${i}` });
    databases.upsertRow({ databaseId: page.databaseIds.scripts, title: "Script A" });

    const entry = journalEntry(store, store.get(page.id)!);
    expect(entry.page).toMatchObject({ id: page.id, handle: "@me", surface: "instagram" });
    expect(entry.journal).toBeNull();
    expect(entry.counts.ideas).toBe(10);
    expect(entry.counts.scripts).toBe(1);
    expect(entry.ideas).toHaveLength(8);
    expect(entry.scripts[0]).toMatchObject({ title: "Script A" });
    expect(entry.ideas[0]!.stage).toBeTruthy();
  });

  it("lists journal pages first and skips archived pages", () => {
    const store = getContentPagesStore(tmpState());
    const a = store.create({ name: "A", surface: "instagram", businessId: "b1" });
    const b = store.create({ name: "B", surface: "youtube", businessId: "b1" });
    const gone = store.create({ name: "Gone", surface: "blog", businessId: "b1" });
    store.delete(gone.id);
    upsertJournal(store, { pageId: a.id, niche: "Niche A" });
    store.update(b.id, { name: "B2" }); // b is now the newest page, but has no journal
    const ids = listJournalEntries(store).map((e) => e.page.id);
    expect(ids).toEqual([a.id, b.id]);
  });
});

describe("content_pages tool journal actions", () => {
  it("journal_set creates a niche and journal_get reads it back", async () => {
    const dir = tmpState();
    const prev = process.env.INFINIBOT_STATE_DIR;
    process.env.INFINIBOT_STATE_DIR = dir;
    try {
      const { createContentPagesTool } = await import("../agents/tools/content-pages-tool.js");
      const tool = createContentPagesTool();
      getContentPagesStore(dir).create({ name: "Existing", surface: "youtube", businessId: "b9" });
      const set = (await tool.execute("t1", {
        action: "journal_set",
        niche: "Budget travel",
        pillars: "Flights, Hostels",
        hooks: ["I flew to Tokyo for $212"],
        lessonId: "niche-lesson",
        courseSlug: "creator-101",
      })) as { details: { created: boolean; entry: { page: { id: string; surface: string } } } };
      expect(set.details.created).toBe(true);
      expect(set.details.entry.page.surface).toBe("instagram");
      const pageId = set.details.entry.page.id;
      expect(getContentPagesStore(dir).get(pageId)!.businessId).toBe("b9");

      const got = (await tool.execute("t2", { action: "journal_get", pageId })) as {
        details: {
          entries: Array<{ journal: { pillars: string[]; lesson?: { courseSlug: string } } }>;
        };
      };
      expect(got.details.entries[0]!.journal.pillars).toEqual(["Flights", "Hostels"]);
      expect(got.details.entries[0]!.journal.lesson?.courseSlug).toBe("creator-101");

      const all = (await tool.execute("t3", { action: "journal_get" })) as {
        details: { entries: unknown[] };
      };
      expect(all.details.entries).toHaveLength(2);
    } finally {
      if (prev === undefined) delete process.env.INFINIBOT_STATE_DIR;
      else process.env.INFINIBOT_STATE_DIR = prev;
    }
  });
});
