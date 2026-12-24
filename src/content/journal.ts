/**
 * Content Journal — a friendly niche notebook built ON TOP of content pages.
 *
 * No new store: a "niche" is a content page whose `features.journal` holds
 * { niche, audience, angle, pillars, hooks, lesson?, updatedAt }. Scripts,
 * ideas, drafts (the page's "content" child db), videos and series are the
 * page's existing child databases.
 *
 * Shared by the content.pages.journal(.set) RPCs and the content_pages tool.
 */

import { getBusinessBranding } from "../business/branding.js";
import type { ContentPagesStore } from "./pages-store.js";
import type { ContentChildKind, ContentPage, ContentSurface } from "./types.js";
import type { DatabaseProperty, DatabaseRow } from "../databases/types.js";

export const JOURNAL_FEATURE = "journal";

export const JOURNAL_LIMITS = {
  niche: 120,
  audience: 200,
  angle: 200,
  pillarCount: 6,
  pillar: 60,
  hookCount: 20,
  hook: 200,
  lessonField: 200,
} as const;

const SURFACES: readonly ContentSurface[] = [
  "instagram",
  "youtube",
  "tiktok",
  "blog",
  "linkedin",
  "twitter",
  "facebook",
  "newsletter",
  "podcast",
  "other",
];

export type JournalLesson = {
  courseId: string;
  courseSlug: string;
  lessonId: string;
  title: string;
};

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
    surface: ContentSurface;
    handle: string | null;
    status: ContentPage["status"];
    updatedAt: number;
  };
  journal: ContentJournal | null;
  counts: { scripts: number; ideas: number; content: number; videos: number; series: number };
  scripts: JournalRow[];
  ideas: JournalRow[];
  drafts: JournalRow[];
  videos: JournalRow[];
};

/** Fields accepted when writing a journal (everything optional; normalized). */
export type JournalInput = {
  niche?: unknown;
  audience?: unknown;
  angle?: unknown;
  pillars?: unknown;
  hooks?: unknown;
  lesson?: unknown;
  courseId?: unknown;
  courseSlug?: unknown;
  lessonId?: unknown;
  lessonTitle?: unknown;
};

export type JournalUpsertInput = JournalInput & {
  pageId?: string;
  name?: string;
  surface?: string;
  handle?: string;
  businessId?: string;
};

const ROW_LIMIT = 8;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** Array, or a comma / newline separated string → trimmed, de-duplicated list. */
function cleanList(
  value: unknown,
  maxItems: number,
  maxLen: number,
  splitCommas: boolean,
): string[] {
  let raw: unknown[] = [];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === "string") raw = value.split(splitCommas ? /[,\n]/ : /\n/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const text = cleanText(item, maxLen);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanLesson(input: JournalInput): JournalLesson | undefined {
  const nested =
    input.lesson && typeof input.lesson === "object"
      ? (input.lesson as Record<string, unknown>)
      : {};
  const L = JOURNAL_LIMITS.lessonField;
  const courseId = cleanText(nested.courseId ?? input.courseId, L);
  const courseSlug = cleanText(nested.courseSlug ?? input.courseSlug, L);
  const lessonId = cleanText(nested.lessonId ?? input.lessonId, L);
  const title = cleanText(nested.title ?? input.lessonTitle, L);
  if (!lessonId && !courseSlug && !courseId) return undefined;
  return {
    courseId,
    courseSlug: courseSlug || courseId,
    lessonId,
    title: title || lessonId || courseSlug,
  };
}

/** Normalize untrusted journal input: trim, collapse whitespace, cap lengths. */
export function normalizeJournalInput(input: JournalInput): Omit<ContentJournal, "updatedAt"> {
  const out: Omit<ContentJournal, "updatedAt"> = {
    niche: cleanText(input.niche, JOURNAL_LIMITS.niche),
    audience: cleanText(input.audience, JOURNAL_LIMITS.audience),
    angle: cleanText(input.angle, JOURNAL_LIMITS.angle),
    pillars: cleanList(input.pillars, JOURNAL_LIMITS.pillarCount, JOURNAL_LIMITS.pillar, true),
    // Hooks are sentences and may contain commas: split strings on newlines only.
    hooks: cleanList(input.hooks, JOURNAL_LIMITS.hookCount, JOURNAL_LIMITS.hook, false),
  };
  const lesson = cleanLesson(input);
  if (lesson) out.lesson = lesson;
  return out;
}

/** Read the journal stored on a page, or null when the page has none. */
export function readJournal(page: ContentPage): ContentJournal | null {
  const raw = page.features?.[JOURNAL_FEATURE];
  if (!raw || typeof raw !== "object") return null;
  const norm = normalizeJournalInput(raw as JournalInput);
  if (!norm.niche && !norm.audience && !norm.angle && !norm.pillars.length && !norm.hooks.length) {
    return null;
  }
  const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : page.updatedAt;
  return { ...norm, updatedAt };
}

function stageLabel(
  row: DatabaseRow,
  statusProp: DatabaseProperty | undefined,
): string | undefined {
  if (!statusProp) return undefined;
  const value = row.values[statusProp.id];
  if (!value || (value.type !== "status" && value.type !== "select") || !value.optionId) {
    return undefined;
  }
  const options = (statusProp.config as { options?: Array<{ id: string; name: string }> } | null)
    ?.options;
  return options?.find((o) => o.id === value.optionId)?.name ?? value.optionId;
}

function childSummary(
  store: ContentPagesStore,
  page: ContentPage,
  kind: ContentChildKind,
): { count: number; rows: JournalRow[] } {
  let rows: DatabaseRow[] = [];
  let props: DatabaseProperty[] = [];
  try {
    rows = store.childRows(page, kind);
    props = rows.length ? store.childProperties(page, kind) : [];
  } catch {
    return { count: 0, rows: [] };
  }
  const statusProp = props.find((p) => p.type === "status");
  const newest = [...rows]
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, ROW_LIMIT)
    .map((row) => {
      const stage = stageLabel(row, statusProp);
      const item: JournalRow = {
        id: row.id,
        title: row.title || "Untitled",
        updatedAt: row.updatedAt,
      };
      if (stage) item.stage = stage;
      return item;
    });
  return { count: rows.length, rows: newest };
}

/** Everything the Journal UI / agent needs for one page. */
export function journalEntry(store: ContentPagesStore, page: ContentPage): JournalEntry {
  const scripts = childSummary(store, page, "scripts");
  const ideas = childSummary(store, page, "ideas");
  const content = childSummary(store, page, "content");
  const videos = childSummary(store, page, "videos");
  const series = childSummary(store, page, "series");
  return {
    page: {
      id: page.id,
      name: page.name,
      surface: page.surface,
      handle: page.handle ?? null,
      status: page.status,
      updatedAt: page.updatedAt,
    },
    journal: readJournal(page),
    counts: {
      scripts: scripts.count,
      ideas: ideas.count,
      content: content.count,
      videos: videos.count,
      series: series.count,
    },
    scripts: scripts.rows,
    ideas: ideas.rows,
    drafts: content.rows,
    videos: videos.rows,
  };
}

/** All non-archived pages: journal pages first, then newest first. */
export function listJournalEntries(store: ContentPagesStore): JournalEntry[] {
  const entries = store.list().map((p) => journalEntry(store, p));
  const stamp = (e: JournalEntry) => Math.max(e.journal?.updatedAt ?? 0, e.page.updatedAt);
  return entries.sort((a, b) => {
    const ja = a.journal ? 1 : 0;
    const jb = b.journal ? 1 : 0;
    if (ja !== jb) return jb - ja;
    return stamp(b) - stamp(a);
  });
}

/**
 * Pick the business for a page created from the Journal: an explicit id,
 * else the business of the newest existing page, else the active business
 * from business.json, else "default".
 */
export function resolveJournalBusinessId(
  store: ContentPagesStore,
  explicit?: string,
  fallback: () => string | null | undefined = () => getBusinessBranding()?.id,
): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const existing = store.list({ includeArchived: true }).find((p) => p.businessId);
  if (existing) return existing.businessId;
  try {
    const id = fallback();
    if (id) return id;
  } catch {
    /* no business file */
  }
  return "default";
}

function asSurface(value: unknown): ContentSurface | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  return (SURFACES as readonly string[]).includes(v) ? (v as ContentSurface) : undefined;
}

export class JournalError extends Error {
  constructor(
    public code: "INVALID_PARAMS" | "NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "JournalError";
  }
}

/**
 * Create or update a niche. Without pageId a new content page is created
 * (name defaults to the niche, surface to instagram). Fields left out of
 * `input` keep their stored value when updating an existing journal.
 */
export function upsertJournal(
  store: ContentPagesStore,
  input: JournalUpsertInput,
  opts: { defaultBusinessId?: () => string | null | undefined } = {},
): { page: ContentPage; entry: JournalEntry; created: boolean } {
  const pageId = typeof input.pageId === "string" ? input.pageId.trim() : "";
  let page: ContentPage | null = null;
  let created = false;
  const rawSurface = input.surface;
  const surface = asSurface(rawSurface);
  if (rawSurface !== undefined && rawSurface !== "" && !surface) {
    throw new JournalError("INVALID_PARAMS", `Unknown surface: ${String(rawSurface)}`);
  }

  if (pageId) {
    page = store.get(pageId);
    if (!page || page.deletedAt) throw new JournalError("NOT_FOUND", "Page not found");
  }

  const previous = page ? readJournal(page) : null;
  const has = (k: keyof JournalInput) => input[k] !== undefined;
  const norm = normalizeJournalInput(input);
  const lessonGiven =
    has("lesson") || has("courseId") || has("courseSlug") || has("lessonId") || has("lessonTitle");

  const next: ContentJournal = {
    niche: has("niche") ? norm.niche : (previous?.niche ?? ""),
    audience: has("audience") ? norm.audience : (previous?.audience ?? ""),
    angle: has("angle") ? norm.angle : (previous?.angle ?? ""),
    pillars: has("pillars") ? norm.pillars : (previous?.pillars ?? []),
    hooks: has("hooks") ? norm.hooks : (previous?.hooks ?? []),
    updatedAt: Date.now(),
  };
  const lesson = lessonGiven ? norm.lesson : previous?.lesson;
  if (lesson) next.lesson = lesson;

  if (!page) {
    if (!next.niche) throw new JournalError("INVALID_PARAMS", "niche is required for a new niche");
    const name = cleanText(input.name, 120) || next.niche;
    page = store.create({
      name,
      surface: surface ?? "instagram",
      handle: cleanText(input.handle, 120) || undefined,
      businessId: resolveJournalBusinessId(store, input.businessId, opts.defaultBusinessId),
    });
    created = true;
  } else if (surface || input.name || input.handle !== undefined) {
    const patch: Parameters<ContentPagesStore["update"]>[1] = {};
    if (surface && surface !== page.surface) patch.surface = surface;
    const name = cleanText(input.name, 120);
    if (name && name !== page.name) patch.name = name;
    if (typeof input.handle === "string") {
      const handle = cleanText(input.handle, 120);
      if (handle !== (page.handle ?? "")) patch.handle = handle;
    }
    if (Object.keys(patch).length) page = store.update(page.id, patch) ?? page;
  }

  const saved = store.setFeatures(page.id, JOURNAL_FEATURE, { ...next });
  if (!saved) throw new JournalError("NOT_FOUND", "Page not found");
  return { page: saved, entry: journalEntry(store, saved), created };
}
