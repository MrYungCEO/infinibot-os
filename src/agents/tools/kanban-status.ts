/**
 * Status vocabulary for the kanban agent tool's list reads.
 *
 * Project rows carry Notion-style labels ("Not started", "In progress",
 * "Reviewing", "Completed", "Paused", "Cancelled"); task rows carry ids
 * ("backlog", "todo", "in_progress", "review", "done"). The agent and the
 * owner use neither consistently ("in progress", "active", "doing", "wip").
 * Everything is mapped onto one small set of buckets so a status filter
 * applies the same way to projects and tasks.
 */

export type StatusBucket =
  | "backlog"
  | "todo"
  | "in_progress"
  | "review"
  | "done"
  | "paused"
  | "cancelled";

export const STATUS_BUCKETS: readonly StatusBucket[] = [
  "backlog",
  "todo",
  "in_progress",
  "review",
  "done",
  "paused",
  "cancelled",
];

function squash(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_\-/]+/g, " ")
    .trim();
}

const BUCKET_SYNONYMS: Record<string, StatusBucket> = {
  backlog: "backlog",
  later: "backlog",
  someday: "backlog",
  icebox: "backlog",
  idea: "backlog",
  ideas: "backlog",
  todo: "todo",
  "to do": "todo",
  "not started": "todo",
  "not yet started": "todo",
  planned: "todo",
  queued: "todo",
  ready: "todo",
  new: "todo",
  "in progress": "in_progress",
  inprogress: "in_progress",
  progress: "in_progress",
  active: "in_progress",
  doing: "in_progress",
  wip: "in_progress",
  working: "in_progress",
  "working on": "in_progress",
  started: "in_progress",
  ongoing: "in_progress",
  current: "in_progress",
  running: "in_progress",
  underway: "in_progress",
  "under way": "in_progress",
  updating: "in_progress",
  building: "in_progress",
  review: "review",
  reviewing: "review",
  "in review": "review",
  "needs review": "review",
  qa: "review",
  testing: "review",
  done: "done",
  complete: "done",
  completed: "done",
  finished: "done",
  shipped: "done",
  closed: "done",
  resolved: "done",
  paused: "paused",
  "on hold": "paused",
  hold: "paused",
  blocked: "paused",
  waiting: "paused",
  stalled: "paused",
  cancelled: "cancelled",
  canceled: "cancelled",
  abandoned: "cancelled",
  dropped: "cancelled",
  archived: "cancelled",
};

/** Map one stored status label/id onto a bucket (null when unrecognised/empty). */
export function statusBucket(raw: unknown): StatusBucket | null {
  if (typeof raw !== "string") return null;
  const key = squash(raw);
  if (!key) return null;
  return BUCKET_SYNONYMS[key] ?? BUCKET_SYNONYMS[key.replace(/ /g, "")] ?? null;
}

/** Filter words that mean "more than one bucket". */
const MULTI_FILTERS: Record<string, StatusBucket[]> = {
  open: ["backlog", "todo", "in_progress", "review", "paused"],
  "not done": ["backlog", "todo", "in_progress", "review", "paused"],
  unfinished: ["backlog", "todo", "in_progress", "review", "paused"],
  incomplete: ["backlog", "todo", "in_progress", "review", "paused"],
  pending: ["backlog", "todo", "in_progress", "review"],
  "in flight": ["in_progress", "review"],
  inflight: ["in_progress", "review"],
};

export type StatusFilter = {
  /** The caller's words, echoed back in the result. */
  input: string;
  buckets: Set<StatusBucket>;
};

/**
 * Parse a status filter. Accepts a single word/label, a synonym, or a comma
 * list ("todo, in progress"). `all`/`any`/`*` mean no filter. Returns
 * `{ error }` for a word that maps to nothing so the agent hears about the
 * typo instead of silently getting the whole board back.
 */
export function parseStatusFilter(raw: unknown): StatusFilter | null | { error: string } {
  if (typeof raw !== "string") return null;
  const input = raw.trim();
  if (!input) return null;
  const whole = squash(input);
  if (whole === "all" || whole === "any" || whole === "*") return null;
  const buckets = new Set<StatusBucket>();
  const parts = input.includes(",") || input.includes("|") ? input.split(/[,|]/) : [input];
  for (const part of parts) {
    const key = squash(part);
    if (!key) continue;
    const multi = MULTI_FILTERS[key];
    if (multi) {
      for (const b of multi) buckets.add(b);
      continue;
    }
    const b = statusBucket(part);
    if (!b) {
      return {
        error: `Unknown status "${part.trim()}". Use one of: ${STATUS_BUCKETS.join(", ")} (synonyms like active/doing/wip/"In progress" and "open" also work).`,
      };
    }
    buckets.add(b);
  }
  if (buckets.size === 0) return null;
  return { input, buckets };
}

export function matchesStatusFilter(raw: unknown, filter: StatusFilter | null): boolean {
  if (!filter) return true;
  const b = statusBucket(raw);
  return b !== null && filter.buckets.has(b);
}
