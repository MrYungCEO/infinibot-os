/**
 * Human-readable chat session titles (gateway + control UI).
 *
 * A session's title is, in order: the user's own rename (`label`), a stored
 * auto-title (`autoTitle`, written lazily by the gateway: a fast-model summary
 * for fresh sessions, otherwise the heuristic below), then the heuristic of
 * the first user message. A raw session id or a bare date is never a title.
 */

/** Words kept in an auto-title. */
export const TITLE_MAX_WORDS = 6;
/** Hard cap on an auto-title's length (characters). */
export const TITLE_MAX_CHARS = 48;

const ENVELOPE_RE = /^\s*\[[^\]\n]{0,80}\]\s*/;
const ENVELOPE_HINT =
  /\d{4}-\d{2}-\d{2}|\b\d{1,2}:\d{2}\b|\bGMT|\bUTC|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|message_id|media attached|telegram|whatsapp|discord|signal|imessage/i;

/** Polite openers that carry no topic ("hey can you please …"). */
const FILLER_RE =
  /^(?:(?:hey|hi|hello|yo|ok(?:ay)?|so|um+|uh+|please|pls|plz|thanks?|thank you)\b[\s,!.:-]*)+/i;
const ASK_RE =
  /^(?:(?:can|could|would|will) you(?: please)?|i (?:want|need|would like|'d like) (?:you )?to|i want|i need|help me(?: to)?|let'?s|please|go ahead and|quick question[:,]?)\s+/i;

/** Trailing words that read badly at the end of a cut title. */
const DANGLING = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "of",
  "to",
  "for",
  "with",
  "in",
  "on",
  "at",
  "by",
  "from",
  "into",
  "my",
  "our",
  "your",
  "this",
  "that",
  "is",
  "are",
  "be",
  "so",
  "as",
  "if",
]);

function stripEnvelopes(text: string): string {
  let t = text;
  for (let i = 0; i < 3; i++) {
    const m = ENVELOPE_RE.exec(t);
    if (!m || !ENVELOPE_HINT.test(m[0])) break;
    t = t.slice(m[0].length);
  }
  return t;
}

/** Text a title can be cut from: envelopes, ids, tags, code and links removed. */
export function cleanTitleSource(raw: string | null | undefined): string {
  if (!raw) return "";
  let t = stripEnvelopes(String(raw));
  // KinglyVault AI Chat context envelope: title from what the member typed, not the page context.
  t = t.replace(/^\s*\[KinglyVault context\][\s\S]*?\[Message\]\s*/, "");
  t = t
    .replace(/<attachment_context\b[^>]*>[\s\S]*?<\/attachment_context>/gi, " ")
    .replace(/<screen_context>[\s\S]*?<\/screen_context>/gi, " ")
    .replace(/\[message_id:[^\]]*\]?/gi, " ")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/(?:www\.)?([^/\s]+)\S*/gi, "$1")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " ")
    .replace(/^[\s>#*_~-]+/gm, "")
    .replace(/[*_~#>|]+/g, " ");
  return t.replace(/\s+/g, " ").trim();
}

function firstSentence(text: string): string {
  const line = text.split(/\n/)[0] ?? "";
  const m = /^(.{8,}?[.!?])(?:\s|$)/.exec(line);
  return (m ? m[1] : line).trim();
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Cut to `maxWords` words / `maxChars` characters without a dangling "the". */
function cutWords(text: string, maxWords: number, maxChars: number): string {
  let words = text.split(/\s+/).filter(Boolean).slice(0, maxWords);
  while (words.join(" ").length > maxChars && words.length > 1) words = words.slice(0, -1);
  while (words.length > 2 && DANGLING.has(words[words.length - 1].toLowerCase())) {
    words = words.slice(0, -1);
  }
  let out = words.join(" ");
  if (out.length > maxChars) out = `${out.slice(0, maxChars - 1).trimEnd()}…`;
  return out.replace(/[\s,;:.!?-]+$/, "");
}

/**
 * Heuristic title from a first user message: cleaned first sentence with
 * filler removed, at most {@link TITLE_MAX_WORDS} words. "" when the message
 * has nothing usable (only an attachment, only an id…).
 */
export function heuristicTitle(
  raw: string | null | undefined,
  maxWords = TITLE_MAX_WORDS,
  maxChars = TITLE_MAX_CHARS,
): string {
  const cleaned = cleanTitleSource(raw);
  if (!cleaned) return "";
  let s = firstSentence(cleaned);
  for (let i = 0; i < 3; i++) {
    const next = s.replace(FILLER_RE, "").replace(ASK_RE, "").trim();
    if (next === s) break;
    s = next;
  }
  if (!s) s = firstSentence(cleaned);
  s = s
    .replace(/^["'“‘(]+|["'”’)]+$/g, "")
    .replace(/\?+$/, "")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(s)) return "";
  return capitalize(cutWords(s, maxWords, maxChars));
}

/** Clean a model's title reply ("Title: \"Fix login bug.\"" → "Fix login bug"). */
export function normalizeModelTitle(raw: string | null | undefined): string {
  if (!raw) return "";
  let t =
    String(raw)
      .split(/\n/)
      .find((l) => l.trim()) ?? "";
  // Same cleaning as the heuristic: no envelopes, ids, markdown or links.
  t = cleanTitleSource(t)
    .replace(/^\s*(?:title|chat title|session title)\s*[:\-–]\s*/i, "")
    .replace(/^[\s"'“‘`*#]+|[\s"'”’`*]+$/g, "")
    .replace(/[.!]+$/, "")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(t) || isRawIdTitle(t)) return "";
  return capitalize(cutWords(t, TITLE_MAX_WORDS, TITLE_MAX_CHARS));
}

/**
 * A title that is really an id or a timestamp ("abcd1234 (2024-03-15)",
 * a UUID, "2026-11-04 10:31", a key) — never shown as the primary label.
 */
export function isRawIdTitle(title: string | null | undefined): boolean {
  const t = (title ?? "").trim();
  if (!t) return true;
  return (
    /^[0-9a-f]{6,12}(?:\s*\(\d{4}-\d{2}-\d{2}\))?$/i.test(t) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t) ||
    /^\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?(?:\s*\S{0,6})?$/.test(t) ||
    /^agent:[^\s]+$/.test(t) ||
    // Session keys / routing ids: "webchat:g-agent-main-webchat:…", "telegram:12345".
    /^[a-z0-9_.-]+(?::[^\s:]*)+…?$/i.test(t) ||
    /^(?:session|chat|webchat)[-_ ]?[0-9a-z]{6,}$/i.test(t)
  );
}

/** Joined member names: "Claude Code + Codex", "A + B + 2 more". */
export function memberNamesTitle(names: string[]): string {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length <= 3) return clean.join(" + ");
  return `${clean.slice(0, 2).join(" + ")} + ${clean.length - 2} more`;
}

/** Default group chat title: member names, then the topic ("Claude Code + Codex · Fix login bug"). */
export function groupChatTitle(names: string[], topic?: string | null): string {
  const who = memberNamesTitle(names) || "Group chat";
  const t = (topic ?? "").trim();
  return (t ? `${who} · ${t}` : who).slice(0, 120);
}

/** Prompt for the fast-model title call. */
export const TITLE_SYSTEM_PROMPT =
  "You name chat conversations. Reply with ONLY a 3-6 word title in sentence case that says what the user wants. No quotes, no trailing punctuation, no emoji.";
