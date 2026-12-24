/**
 * CLI sessions in the chat composer's backend dropdown — every session each
 * coding CLI's own /resume would list (gateway `cli.resume.*`), grouped by
 * CLI, searchable, filterable by project, with an "open now" badge.
 *
 * Pure helpers (unit-tested): row shape, grouping, filtering, merging live
 * `cli.resume.changed` pushes, picking the thread to open.
 */

import { displayCliTitle } from "../../../../src/shared/cli-session-title.js";
import { CLI_BACKENDS, CLI_LABELS, folderName, normalizeBackend, type ChatRoute, type CliBackendId } from "./chat-route";

export type CliSessionOrigin =
  | { kind: "chat"; sessionKey: string; label?: string }
  | { kind: "coder"; runId: string; label?: string; tmux?: string; running?: boolean }
  | { kind: "terminal"; tmux?: string; name?: string };

export type CliSessionRow = {
  backend: CliBackendId;
  id: string;
  title: string;
  firstPrompt?: string;
  lastPrompt?: string;
  cwd?: string;
  model?: string;
  gitBranch?: string;
  createdAt?: number;
  updatedAt: number;
  messageCount: number | null;
  open: boolean;
  openVia?: string;
  status?: string;
  source?: string;
  origins?: CliSessionOrigin[];
  resumeCommand: string;
  sizeBytes?: number;
  /** The user renamed it in the picker (cli.resume.rename). */
  renamed?: boolean;
};

export type CliSessionsQuery = {
  backend: CliBackendId | null;
  query: string;
  cwd: string;
  openOnly: boolean;
};

export const EMPTY_SESSIONS_QUERY: CliSessionsQuery = { backend: null, query: "", cwd: "", openOnly: false };

export type CliSessionsList = {
  sessions: CliSessionRow[];
  total: number;
  nextOffset: number | null;
  backends: Array<{ backend: CliBackendId; total: number; open: number }>;
  projects: Array<{ cwd: string; count: number }>;
};

export const EMPTY_SESSIONS_LIST: CliSessionsList = { sessions: [], total: 0, nextOffset: null, backends: [], projects: [] };

/** Gateway payload → typed rows (drops anything malformed or for an unknown CLI). */
export function parseSessionRows(raw: unknown): CliSessionRow[] {
  if (!Array.isArray(raw)) return [];
  const out: CliSessionRow[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const backend = normalizeBackend(o.backend);
    if (!backend || typeof o.id !== "string" || !o.id) continue;
    out.push({
      ...(o as unknown as CliSessionRow),
      backend,
      // Readable title: the CLI's own, else a short summary of the first prompt (never the id).
      title:
        o.renamed === true && typeof o.title === "string" && o.title.trim()
          ? o.title.trim()
          : displayCliTitle({
              backend,
              id: o.id,
              title: typeof o.title === "string" ? o.title : "",
              firstPrompt: typeof o.firstPrompt === "string" ? o.firstPrompt : undefined,
              lastPrompt: typeof o.lastPrompt === "string" ? o.lastPrompt : undefined,
            }),
      updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : 0,
      messageCount: typeof o.messageCount === "number" ? o.messageCount : null,
      open: o.open === true,
      resumeCommand: typeof o.resumeCommand === "string" ? o.resumeCommand : "",
    });
  }
  return out;
}

export function parseSessionsList(raw: unknown): CliSessionsList {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const backends = Array.isArray(o.backends)
    ? (o.backends as Array<Record<string, unknown>>)
        .map((b) => ({ backend: normalizeBackend(b.backend), total: Number(b.total) || 0, open: Number(b.open) || 0 }))
        .filter((b): b is { backend: CliBackendId; total: number; open: number } => Boolean(b.backend))
    : [];
  const projects = Array.isArray(o.projects)
    ? (o.projects as Array<Record<string, unknown>>)
        .filter((p) => typeof p.cwd === "string")
        .map((p) => ({ cwd: p.cwd as string, count: Number(p.count) || 0 }))
    : [];
  return {
    sessions: parseSessionRows(o.sessions),
    total: Number(o.total) || 0,
    nextOffset: typeof o.nextOffset === "number" ? o.nextOffset : null,
    backends,
    projects,
  };
}

/** "now", "5m", "3h", "2d", then a date. */
export function relativeTime(ms: number, now = Date.now()): string {
  if (!ms) return "";
  const d = Math.max(0, now - ms);
  if (d < 45_000) return "now";
  if (d < 3_600_000) return `${Math.round(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)}h ago`;
  if (d < 7 * 86_400_000) return `${Math.round(d / 86_400_000)}d ago`;
  const date = new Date(ms);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d > 300 * 86_400_000 ? { year: "numeric" } : {}) });
}

export function sessionKeyOf(s: Pick<CliSessionRow, "backend" | "id">): string {
  return `${s.backend}:${s.id}`;
}

/** Open first, then newest. */
export function sortSessions(rows: CliSessionRow[]): CliSessionRow[] {
  return [...rows].sort((a, b) => Number(b.open) - Number(a.open) || b.updatedAt - a.updatedAt);
}

/** Client-side filter (same rules as the gateway) so typing feels instant. */
export function filterSessions(rows: CliSessionRow[], q: CliSessionsQuery): CliSessionRow[] {
  const words = q.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((s) => {
    if (q.backend && s.backend !== q.backend) return false;
    if (q.openOnly && !s.open) return false;
    if (q.cwd && s.cwd !== q.cwd) return false;
    if (!words.length) return true;
    const hay = `${s.id} ${s.title} ${s.firstPrompt ?? ""} ${s.lastPrompt ?? ""} ${s.cwd ?? ""} ${s.model ?? ""} ${s.gitBranch ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Rows grouped under their CLI, in the switcher's CLI order; empty groups dropped. */
export function groupSessionsByBackend(
  rows: CliSessionRow[],
  order: readonly CliBackendId[] = CLI_BACKENDS,
): Array<{ backend: CliBackendId; label: string; sessions: CliSessionRow[] }> {
  return order
    .map((backend) => ({ backend, label: CLI_LABELS[backend], sessions: rows.filter((r) => r.backend === backend) }))
    .filter((g) => g.sessions.length > 0);
}

/** Apply a live `cli.resume.changed` push to the loaded rows (update in place, add new ones). */
export function mergeChangedSessions(rows: CliSessionRow[], changed: CliSessionRow[], q: CliSessionsQuery = EMPTY_SESSIONS_QUERY): CliSessionRow[] {
  if (!changed.length) return rows;
  const byKey = new Map(rows.map((r) => [sessionKeyOf(r), r]));
  for (const c of changed) {
    const k = sessionKeyOf(c);
    if (byKey.has(k)) byKey.set(k, { ...byKey.get(k)!, ...c });
    else if (filterSessions([c], q).length) byKey.set(k, c);
  }
  return sortSessions([...byKey.values()]);
}

/** One-line detail under a row's title. */
export function sessionSubtitle(s: CliSessionRow, now = Date.now()): string {
  const parts = [
    s.cwd ? folderName(s.cwd) : "",
    relativeTime(s.updatedAt, now),
    s.messageCount != null ? `${s.messageCount} msg${s.messageCount === 1 ? "" : "s"}` : "",
    s.model ?? "",
    s.gitBranch ? `⎇ ${s.gitBranch}` : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

/** Badge for a session that's open right now. */
export function openBadge(s: CliSessionRow): { text: string; tone: "busy" | "open" } | null {
  if (!s.open) return null;
  if (s.status === "busy" || s.openVia === "chat-turn") return { text: "Working", tone: "busy" };
  if (s.openVia === "tmux") return { text: "Open · tmux", tone: "open" };
  if (s.openVia === "coder-run") return { text: "Coder run", tone: "busy" };
  return { text: "Open", tone: "open" };
}

/** The chat thread already bound to this session, if one of `knownKeys` is. */
export function boundThreadFor(s: CliSessionRow, knownKeys: Iterable<string>): string | null {
  const known = new Set(knownKeys);
  for (const o of s.origins ?? []) if (o.kind === "chat" && known.has(o.sessionKey)) return o.sessionKey;
  return null;
}

/** The thread's CLI route after binding it to `s` (continues in the session's own folder). */
export function routeForSession(s: CliSessionRow): Extract<ChatRoute, { mode: "cli" }> {
  return { mode: "cli", backend: s.backend, ...(s.cwd ? { cwd: s.cwd } : {}) };
}

export type CliLink = { backend: CliBackendId; id: string; cwd?: string; title?: string };

export function parseLink(raw: unknown): CliLink | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const backend = normalizeBackend(o.backend);
  if (!backend || typeof o.id !== "string" || !o.id) return null;
  return {
    backend,
    id: o.id,
    ...(typeof o.cwd === "string" ? { cwd: o.cwd } : {}),
    ...(typeof o.title === "string" ? { title: o.title } : {}),
  };
}

/** Should a `cli.resume.changed` push reload the open thread's history? */
export function changeTouchesLink(link: CliLink | null, changed: CliSessionRow[]): boolean {
  return Boolean(link && changed.some((c) => c.backend === link.backend && c.id === link.id));
}
