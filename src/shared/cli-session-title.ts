/**
 * Display title for a coding-CLI session row (CLI sessions picker): the CLI's
 * own title when it reads like one, else a 3-6 word summary of the first
 * prompt — never the whole prompt, an id or a date. A user rename wins.
 */
import { heuristicTitle, isRawIdTitle } from "./session-title.js";

export type TitledRow = {
  backend: string;
  id: string;
  title: string;
  firstPrompt?: string;
  lastPrompt?: string;
};

function norm(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The row's title when the CLI gave none of its own (it is the prompt, cut, or an id). */
function isPromptOrIdTitle(row: TitledRow): boolean {
  const t = norm(row.title).replace(/…$/, "");
  if (!t || isRawIdTitle(row.title) || t === norm(row.id).slice(0, t.length)) return true;
  for (const p of [row.firstPrompt, row.lastPrompt]) {
    const n = norm(p);
    if (n && (n === t || n.startsWith(t))) return true;
  }
  return false;
}

export function displayCliTitle(row: TitledRow, renamed?: string | null): string {
  if (renamed?.trim()) return renamed.trim();
  if (!isPromptOrIdTitle(row) && row.title.length <= 80) return row.title;
  return (
    heuristicTitle(row.firstPrompt) ||
    heuristicTitle(row.lastPrompt) ||
    (isRawIdTitle(row.title) ? "" : heuristicTitle(row.title)) ||
    "Untitled session"
  );
}
