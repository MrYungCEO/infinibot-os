/**
 * Content Journal — pure helpers for views/content-journal.ts.
 *
 * Shapes mirror src/content/journal.ts (content.pages.journal RPCs). Kept
 * DOM-free so they can be unit tested without a browser.
 */

export type JournalLesson = { courseId: string; courseSlug: string; lessonId: string; title: string };

export type ContentJournal = {
  niche: string;
  audience: string;
  angle: string;
  pillars: string[];
  hooks: string[];
  lesson?: JournalLesson;
  updatedAt: number;
};

export type JournalRow = { id: string; title: string; stage?: string; updatedAt: number };

export type JournalEntry = {
  page: {
    id: string;
    name: string;
    surface: string;
    handle: string | null;
    status: string;
    updatedAt: number;
  };
  journal: ContentJournal | null;
  counts: { scripts: number; ideas: number; content: number; videos: number; series: number };
  scripts: JournalRow[];
  ideas: JournalRow[];
  drafts: JournalRow[];
  videos: JournalRow[];
};

export type JournalForm = {
  niche: string;
  audience: string;
  angle: string;
  /** Comma separated in the form. */
  pillars: string;
  /** One per line in the form. */
  hooks: string;
  surface: string;
  handle: string;
};

export const JOURNAL_SURFACES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "instagram", label: "Instagram" },
  { id: "youtube", label: "YouTube" },
  { id: "tiktok", label: "TikTok" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "twitter", label: "X / Twitter" },
  { id: "facebook", label: "Facebook" },
  { id: "blog", label: "Blog" },
  { id: "newsletter", label: "Newsletter" },
  { id: "podcast", label: "Podcast" },
  { id: "other", label: "Other" },
];

export const JOURNAL_FORM_LIMITS = {
  niche: 120,
  audience: 200,
  angle: 200,
  pillars: 6,
  pillar: 60,
  hooks: 20,
  hook: 200,
} as const;

export function surfaceLabel(surface: string): string {
  return JOURNAL_SURFACES.find((s) => s.id === surface)?.label ?? (surface || "Other");
}

/** Card / detail heading: the niche, falling back to the page name. */
export function entryTitle(entry: JournalEntry): string {
  return entry.journal?.niche || entry.page.name || "Untitled page";
}

export function emptyForm(): JournalForm {
  return { niche: "", audience: "", angle: "", pillars: "", hooks: "", surface: "instagram", handle: "" };
}

export function formFromEntry(entry: JournalEntry): JournalForm {
  const j = entry.journal;
  return {
    niche: j?.niche ?? entry.page.name ?? "",
    audience: j?.audience ?? "",
    angle: j?.angle ?? "",
    pillars: (j?.pillars ?? []).join(", "),
    hooks: (j?.hooks ?? []).join("\n"),
    surface: entry.page.surface || "instagram",
    handle: entry.page.handle ?? "",
  };
}

export function splitPillars(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[,\n]/)) {
    const v = raw.replace(/\s+/g, " ").trim().slice(0, JOURNAL_FORM_LIMITS.pillar);
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length >= JOURNAL_FORM_LIMITS.pillars) break;
  }
  return out;
}

export function splitHooks(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const v = raw.replace(/\s+/g, " ").trim().slice(0, JOURNAL_FORM_LIMITS.hook);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= JOURNAL_FORM_LIMITS.hooks) break;
  }
  return out;
}

/** Validation message for the form, or null when it can be saved. */
export function validateForm(form: JournalForm): string | null {
  if (!form.niche.trim()) return "Give the niche a name first.";
  return null;
}

/** Params for content.pages.journal.set. `pageId` null → create a new page. */
export function formToParams(form: JournalForm, pageId: string | null): Record<string, unknown> {
  const params: Record<string, unknown> = {
    niche: form.niche.trim(),
    audience: form.audience.trim(),
    angle: form.angle.trim(),
    pillars: splitPillars(form.pillars),
    hooks: splitHooks(form.hooks),
    surface: form.surface || "instagram",
    handle: form.handle.trim(),
  };
  if (pageId) params.pageId = pageId;
  return params;
}

/** Pick the entry to show: the requested one, else the first entry. */
export function pickEntry(entries: JournalEntry[], pageId: string | null | undefined): JournalEntry | null {
  if (pageId) {
    const hit = entries.find((e) => e.page.id === pageId);
    if (hit) return hit;
  }
  return entries[0] ?? null;
}

/** Replace (or prepend) an entry after a save, keeping the rest in order. */
export function mergeEntry(entries: JournalEntry[], entry: JournalEntry): JournalEntry[] {
  const idx = entries.findIndex((e) => e.page.id === entry.page.id);
  if (idx === -1) return [entry, ...entries];
  const next = entries.slice();
  next[idx] = entry;
  return next;
}

/** The existing place a page's rows live: Content Studio › Channels for that page. */
export function contentPagesPath(pageId: string): string {
  return `/content-pages?mode=channels&page=${encodeURIComponent(pageId)}`;
}

export function lessonPath(lesson: JournalLesson): string | null {
  const course = lesson.courseSlug || lesson.courseId;
  if (!course) return null;
  return lesson.lessonId
    ? `/learn/${encodeURIComponent(course)}/${encodeURIComponent(lesson.lessonId)}`
    : `/learn/${encodeURIComponent(course)}`;
}

export function totalItems(entry: JournalEntry): number {
  const c = entry.counts;
  return c.scripts + c.ideas + c.content + c.videos;
}

export function relativeTime(ts: number, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diff = Math.max(0, now - ts);
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (diff < min) return "just now";
  if (diff < hour) return `${Math.floor(diff / min)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 30 * day) return `${Math.floor(diff / day)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export const JET_NEW_NICHE_QUESTION =
  "Help me create a new niche in my Content Journal: ask me 3 quick questions, then save it with content_pages journal_set.";
