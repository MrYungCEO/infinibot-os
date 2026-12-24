/**
 * Composer tokens: `[kind:value]` refs, trigger detection and insertion.
 * Pure string logic shared by the modal, the composer attacher and tests.
 * The gateway parses the same grammar (src/gateway/command-refs.ts).
 */
import type { CommandItem, RefKind, TriggerChar } from "./types";

export const REF_KINDS: readonly RefKind[] = [
  "skill",
  "project",
  "task",
  "file",
  "report",
  "doc",
  "note",
  "kg",
  "research",
  "memory",
  "mcp",
  "canvas",
  "video",
  "template",
  "prompt",
  "agent",
  "session",
  "workflow",
  "plugin",
];

/** `]` and newlines would end the token early — percent-encode them. */
export function encodeRefValue(value: string): string {
  return value.replace(/%/g, "%25").replace(/\]/g, "%5D").replace(/\r?\n/g, " ").trim();
}

export function decodeRefValue(value: string): string {
  return value.replace(/%5D/gi, "]").replace(/%25/g, "%");
}

export function formatRef(kind: RefKind, value: string): string {
  return `[${kind}:${encodeRefValue(value)}]`;
}

export interface ParsedRef {
  kind: RefKind;
  value: string;
  raw: string;
  index: number;
}

const REF_RE = new RegExp(`\\[(${REF_KINDS.join("|")}):([^\\]\\n]{1,400})\\]`, "g");

export function parseRefs(text: string): ParsedRef[] {
  const out: ParsedRef[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(REF_RE)) {
    const kind = m[1] as RefKind;
    const value = decodeRefValue(m[2].trim());
    const dedupe = `${kind}:${value}`;
    if (!value || seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ kind, value, raw: m[0], index: m.index ?? 0 });
  }
  return out;
}

/** What gets typed into the composer for an item. */
export function itemInsertText(item: CommandItem): string {
  if (item.insert) return item.insert;
  if (item.ref) return formatRef(item.ref.kind, item.ref.value);
  return item.title;
}

export interface Trigger {
  char: TriggerChar;
  /** Index of the trigger character in the value. */
  start: number;
  /** Text typed after the trigger, up to the caret. */
  query: string;
}

/**
 * A trigger is "/" or "@" at the start of the token the caret is in, i.e.
 * preceded by start-of-text or whitespace ("src/x" and "a@b.co" never open).
 */
export function detectTrigger(value: string, caret: number): Trigger | null {
  if (caret < 1 || caret > value.length) return null;
  let i = caret - 1;
  while (i >= 0 && !/\s/.test(value[i])) i--;
  const start = i + 1;
  const ch = value[start];
  if (ch !== "/" && ch !== "@") return null;
  const query = value.slice(start + 1, caret);
  if (query.length > 64) return null;
  // "//" (comment / url) and "@@" are not triggers.
  if (query.startsWith(ch)) return null;
  return { char: ch, start, query };
}

/**
 * While the modal is open the query is read from the anchored trigger
 * position, so drilled-in searches may contain spaces ("content plan").
 */
export function readAnchoredQuery(
  value: string,
  anchor: { char: TriggerChar; start: number },
  caret: number,
): string | null {
  if (value[anchor.start] !== anchor.char) return null;
  if (caret <= anchor.start) return null;
  if (anchor.start > 0 && !/\s/.test(value[anchor.start - 1])) return null;
  const q = value.slice(anchor.start + 1, caret);
  if (q.includes("\n") || q.length > 80 || /\s{2,}/.test(q)) return null;
  return q;
}

export interface Insertion {
  value: string;
  caret: number;
}

/**
 * Replace value[start, end) with `text`, guaranteeing one space after it so
 * the user can keep typing (commands that take args already end with one).
 */
export function insertAt(value: string, start: number, end: number, text: string): Insertion {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const needsLead = before.length > 0 && !/\s$/.test(before);
  const lead = needsLead ? " " : "";
  const trail = /\s$/.test(text) || /^\s/.test(after) ? "" : " ";
  const next = `${before}${lead}${text}${trail}${after}`;
  return { value: next, caret: before.length + lead.length + text.length + trail.length };
}

/** Reset the trigger token to just its character (used when drilling in). */
export function clearTriggerQuery(value: string, trigger: { char: TriggerChar; start: number }, caret: number): Insertion {
  const next = value.slice(0, trigger.start + 1) + value.slice(caret);
  return { value: next, caret: trigger.start + 1 };
}
