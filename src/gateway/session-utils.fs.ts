import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveSessionTranscriptPath } from "../config/sessions.js";
import { stripEnvelope } from "./chat-sanitize.js";
import type { SessionPreviewItem } from "./session-utils.types.js";

export function readSessionMessages(
  sessionId: string,
  storePath: string | undefined,
  sessionFile?: string,
): unknown[] {
  const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile);

  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return [];

  const lines = fs.readFileSync(filePath, "utf-8").split(/\r?\n/);
  const messages: unknown[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed?.message) {
        messages.push(parsed.message);
      }
    } catch {
      // ignore bad lines
    }
  }
  return messages;
}

export function resolveSessionTranscriptCandidates(
  sessionId: string,
  storePath: string | undefined,
  sessionFile?: string,
  agentId?: string,
): string[] {
  const candidates: string[] = [];
  if (sessionFile) candidates.push(sessionFile);
  if (storePath) {
    const dir = path.dirname(storePath);
    candidates.push(path.join(dir, `${sessionId}.jsonl`));
  }
  if (agentId) {
    candidates.push(resolveSessionTranscriptPath(sessionId, agentId));
  }
  candidates.push(path.join(os.homedir(), ".infinibot", "sessions", `${sessionId}.jsonl`));
  return candidates;
}

export function archiveFileOnDisk(filePath: string, reason: string): string {
  const ts = new Date().toISOString().replaceAll(":", "-");
  const archived = `${filePath}.${reason}.${ts}`;
  fs.renameSync(filePath, archived);
  return archived;
}

function jsonUtf8Bytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return Buffer.byteLength(String(value), "utf8");
  }
}

export function capArrayByJsonBytes<T>(
  items: T[],
  maxBytes: number,
): { items: T[]; bytes: number } {
  if (items.length === 0) return { items, bytes: 2 };
  const parts = items.map((item) => jsonUtf8Bytes(item));
  let bytes = 2 + parts.reduce((a, b) => a + b, 0) + (items.length - 1);
  let start = 0;
  while (bytes > maxBytes && start < items.length - 1) {
    bytes -= parts[start] + 1;
    start += 1;
  }
  const next = start > 0 ? items.slice(start) : items;
  return { items: next, bytes };
}

const MAX_LINES_TO_SCAN = 10;

type TranscriptMessage = {
  role?: string;
  content?: string | Array<{ type: string; text?: string }>;
};

function extractTextFromContent(content: TranscriptMessage["content"]): string | null {
  if (typeof content === "string") return content.trim() || null;
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (!part || typeof part.text !== "string") continue;
    if (part.type === "text" || part.type === "output_text" || part.type === "input_text") {
      const trimmed = part.text.trim();
      if (trimmed) return trimmed;
    }
  }
  return null;
}

export function readFirstUserMessageFromTranscript(
  sessionId: string,
  storePath: string | undefined,
  sessionFile?: string,
  agentId?: string,
): string | null {
  const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile, agentId);
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return null;

  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(8192);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead === 0) return null;
    const chunk = buf.toString("utf-8", 0, bytesRead);
    const lines = chunk.split(/\r?\n/).slice(0, MAX_LINES_TO_SCAN);

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        const msg = parsed?.message as TranscriptMessage | undefined;
        if (msg?.role === "user") {
          const text = extractTextFromContent(msg.content);
          if (text) return text;
        }
      } catch {
        // skip malformed lines
      }
    }
  } catch {
    // file read error
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}

const LAST_MSG_MAX_BYTES = 16384;
const LAST_MSG_MAX_LINES = 20;

export function readLastMessagePreviewFromTranscript(
  sessionId: string,
  storePath: string | undefined,
  sessionFile?: string,
  agentId?: string,
): string | null {
  const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile, agentId);
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return null;

  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd);
    const size = stat.size;
    if (size === 0) return null;

    const readStart = Math.max(0, size - LAST_MSG_MAX_BYTES);
    const readLen = Math.min(size, LAST_MSG_MAX_BYTES);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, readStart);

    const chunk = buf.toString("utf-8");
    const lines = chunk.split(/\r?\n/).filter((l) => l.trim());
    const tailLines = lines.slice(-LAST_MSG_MAX_LINES);

    for (let i = tailLines.length - 1; i >= 0; i--) {
      const line = tailLines[i];
      try {
        const parsed = JSON.parse(line);
        const msg = parsed?.message as TranscriptMessage | undefined;
        if (msg?.role === "user" || msg?.role === "assistant") {
          const text = extractTextFromContent(msg.content);
          if (text) return text;
        }
      } catch {
        // skip malformed
      }
    }
  } catch {
    // file error
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}

const PREVIEW_READ_SIZES = [64 * 1024, 256 * 1024, 1024 * 1024];
const PREVIEW_MAX_LINES = 200;

type TranscriptContentEntry = {
  type?: string;
  text?: string;
  name?: string;
  /** tool_use blocks carry the model's call arguments here. */
  input?: unknown;
  /** tool_result blocks carry either a plain string or a list of text parts. */
  content?: string | TranscriptContentEntry[];
};

type TranscriptPreviewMessage = {
  role?: string;
  content?: string | TranscriptContentEntry[];
  text?: string;
  toolName?: string;
  tool_name?: string;
};

function normalizeRole(role: string | undefined, isTool: boolean): SessionPreviewItem["role"] {
  if (isTool) return "tool";
  switch ((role ?? "").toLowerCase()) {
    case "user":
      return "user";
    case "assistant":
      return "assistant";
    case "system":
      return "system";
    case "tool":
      return "tool";
    default:
      return "other";
  }
}

function truncatePreviewText(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 3)}...`;
}

function extractPreviewText(message: TranscriptPreviewMessage): string | null {
  if (typeof message.content === "string") {
    const trimmed = message.content.trim();
    return trimmed ? trimmed : null;
  }
  if (Array.isArray(message.content)) {
    const parts = message.content
      .map((entry) => (typeof entry?.text === "string" ? entry.text : ""))
      .filter((text) => text.trim().length > 0);
    if (parts.length > 0) {
      return parts.join("\n").trim();
    }
  }
  if (typeof message.text === "string") {
    const trimmed = message.text.trim();
    return trimmed ? trimmed : null;
  }
  return null;
}

function isToolCall(message: TranscriptPreviewMessage): boolean {
  if (message.toolName || message.tool_name) return true;
  if (!Array.isArray(message.content)) return false;
  return message.content.some((entry) => {
    if (entry?.name) return true;
    const raw = typeof entry?.type === "string" ? entry.type.toLowerCase() : "";
    return raw === "toolcall" || raw === "tool_call";
  });
}

function extractToolNames(message: TranscriptPreviewMessage): string[] {
  const names: string[] = [];
  if (Array.isArray(message.content)) {
    for (const entry of message.content) {
      if (typeof entry?.name === "string" && entry.name.trim()) {
        names.push(entry.name.trim());
      }
    }
  }
  const toolName = typeof message.toolName === "string" ? message.toolName : message.tool_name;
  if (typeof toolName === "string" && toolName.trim()) {
    names.push(toolName.trim());
  }
  return names;
}

function extractMediaSummary(message: TranscriptPreviewMessage): string | null {
  if (!Array.isArray(message.content)) return null;
  for (const entry of message.content) {
    const raw = typeof entry?.type === "string" ? entry.type.trim().toLowerCase() : "";
    if (!raw || raw === "text" || raw === "toolcall" || raw === "tool_call") continue;
    return `[${raw}]`;
  }
  return null;
}

/**
 * Pull the readable text out of a `tool_result` block. Claude's transcripts
 * put the result either as a plain string under `entry.content`, or as an
 * array of `{ type: "text", text }` parts (rich content / image results).
 */
function extractToolResultText(entry: TranscriptContentEntry): string {
  if (typeof entry.content === "string") return entry.content;
  if (Array.isArray(entry.content)) {
    return entry.content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .filter((s) => s.length > 0)
      .join("\n");
  }
  return "";
}

/**
 * Format a `tool_use` block as a single line the activity feed can detect.
 * The client's `previewItemsToSteps` watches for the "⚡ " prefix to classify
 * an item as a tool_call, with the second token taken as the tool name and
 * the trailing string as the arguments JSON.
 */
function formatToolUseText(entry: TranscriptContentEntry, maxChars: number): string {
  const name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : "tool";
  const head = `⚡ ${name}`;
  if (entry.input === undefined) return head;
  let serialized = "";
  try {
    serialized = typeof entry.input === "string" ? entry.input : JSON.stringify(entry.input);
  } catch {
    serialized = String(entry.input);
  }
  serialized = serialized.trim();
  if (!serialized) return head;
  const room = Math.max(0, maxChars - head.length - 1);
  if (room <= 0) return head;
  if (serialized.length > room) serialized = serialized.slice(0, room);
  return `${head} ${serialized}`;
}

/**
 * Walk a message whose `content` is an array of blocks (Claude's standard
 * transcript shape) and emit one preview item per significant block:
 *   • text part → role-preserving text item
 *   • tool_use → role:"assistant", text:"⚡ <name> <argsJSON>"
 *   • tool_result → role:"tool", text:"<full result text>"
 * Returns [] for messages that don't contain any tool blocks — the caller
 * falls back to the legacy collapsed-to-one-item logic in that case so the
 * existing "call <toolname>" preview format keeps working.
 */
function expandStructuredContent(
  message: TranscriptPreviewMessage,
  maxChars: number,
): SessionPreviewItem[] {
  if (!Array.isArray(message.content)) return [];
  const blocks = message.content;
  const hasToolBlock = blocks.some((entry) => {
    const t = typeof entry?.type === "string" ? entry.type.toLowerCase() : "";
    return t === "tool_use" || t === "tool_result";
  });
  if (!hasToolBlock) return [];

  const baseRole = normalizeRole(message.role, false);
  const out: SessionPreviewItem[] = [];
  let textBuf: string[] = [];

  const flushText = () => {
    if (textBuf.length === 0) return;
    let combined = textBuf.join("\n").trim();
    textBuf = [];
    if (!combined) return;
    if (baseRole === "user") combined = stripEnvelope(combined);
    combined = truncatePreviewText(combined, maxChars);
    out.push({ role: baseRole, text: combined });
  };

  for (const entry of blocks) {
    const entryType = typeof entry?.type === "string" ? entry.type.toLowerCase() : "";
    if (entryType === "tool_use") {
      flushText();
      out.push({
        role: "assistant",
        text: truncatePreviewText(formatToolUseText(entry, maxChars), maxChars),
      });
      continue;
    }
    if (entryType === "tool_result") {
      flushText();
      const raw = extractToolResultText(entry).trim();
      const text = raw || "[tool_result]";
      out.push({ role: "tool", text: truncatePreviewText(text, maxChars) });
      continue;
    }
    if (typeof entry?.text === "string" && entry.text.trim()) {
      textBuf.push(entry.text);
    }
  }
  flushText();
  return out;
}

function buildPreviewItems(
  messages: TranscriptPreviewMessage[],
  maxItems: number,
  maxChars: number,
): SessionPreviewItem[] {
  const items: SessionPreviewItem[] = [];
  for (const message of messages) {
    // Try the structured path first — Claude transcripts encode tool calls
    // and results as separate content blocks that should each surface as
    // their own activity row.
    const expanded = expandStructuredContent(message, maxChars);
    if (expanded.length > 0) {
      items.push(...expanded);
      continue;
    }

    const toolCall = isToolCall(message);
    const role = normalizeRole(message.role, toolCall);
    let text = extractPreviewText(message);
    if (!text) {
      const toolNames = extractToolNames(message);
      if (toolNames.length > 0) {
        const shown = toolNames.slice(0, 2);
        const overflow = toolNames.length - shown.length;
        text = `call ${shown.join(", ")}`;
        if (overflow > 0) text += ` +${overflow}`;
      }
    }
    if (!text) {
      text = extractMediaSummary(message);
    }
    if (!text) continue;
    let trimmed = text.trim();
    if (!trimmed) continue;
    if (role === "user") {
      trimmed = stripEnvelope(trimmed);
    }
    trimmed = truncatePreviewText(trimmed, maxChars);
    items.push({ role, text: trimmed });
  }

  if (items.length <= maxItems) return items;
  return items.slice(-maxItems);
}

function readRecentMessagesFromTranscript(
  filePath: string,
  maxMessages: number,
  readBytes: number,
): TranscriptPreviewMessage[] {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd);
    const size = stat.size;
    if (size === 0) return [];

    const readStart = Math.max(0, size - readBytes);
    const readLen = Math.min(size, readBytes);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, readStart);

    const chunk = buf.toString("utf-8");
    const lines = chunk.split(/\r?\n/).filter((l) => l.trim());
    const tailLines = lines.slice(-PREVIEW_MAX_LINES);

    const collected: TranscriptPreviewMessage[] = [];
    for (let i = tailLines.length - 1; i >= 0; i--) {
      const line = tailLines[i];
      try {
        const parsed = JSON.parse(line);
        const msg = parsed?.message as TranscriptPreviewMessage | undefined;
        if (msg && typeof msg === "object") {
          collected.push(msg);
          if (collected.length >= maxMessages) break;
        }
      } catch {
        // skip malformed lines
      }
    }
    return collected.reverse();
  } catch {
    return [];
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function readSessionPreviewItemsFromTranscript(
  sessionId: string,
  storePath: string | undefined,
  sessionFile: string | undefined,
  agentId: string | undefined,
  maxItems: number,
  maxChars: number,
): SessionPreviewItem[] {
  const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile, agentId);
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return [];

  // Caps used to be 50 / 2000 — too tight for Claude Coder runs whose
  // activity feed surfaces every tool call. Raised so a Coder session's full
  // action stream survives the round trip without being silently truncated.
  const boundedItems = Math.max(1, Math.min(maxItems, 200));
  const boundedChars = Math.max(20, Math.min(maxChars, 8000));

  for (const readSize of PREVIEW_READ_SIZES) {
    const messages = readRecentMessagesFromTranscript(filePath, boundedItems, readSize);
    if (messages.length > 0 || readSize === PREVIEW_READ_SIZES[PREVIEW_READ_SIZES.length - 1]) {
      return buildPreviewItems(messages, boundedItems, boundedChars);
    }
  }

  return [];
}

// ── Indexed transcript pages (chat.history) ─────────────────────────────────
//
// chat.history used to read and JSON-parse the WHOLE transcript on every call,
// then keep only the newest page. Transcripts are append-only JSONL, so we keep
// a per-file index of where each message line starts/ends, extend it with only
// the bytes appended since the last call, and parse just the page asked for.

type TranscriptIndex = {
  ino: number;
  /** Bytes scanned; always just past a newline (complete lines only). */
  scannedTo: number;
  /** Up to 64 bytes ending at scannedTo, to detect an in-place rewrite. */
  tail: Buffer;
  starts: number[];
  ends: number[];
};

const TRANSCRIPT_INDEX_LIMIT = 64;
const transcriptIndexCache = new Map<string, TranscriptIndex>();
const MESSAGE_PREFIX = Buffer.from('{"type":"message"');
const SCAN_CHUNK = 4 * 1024 * 1024;

/** Test hook: forget every cached transcript index. */
export function __resetTranscriptIndexCacheForTest(): void {
  transcriptIndexCache.clear();
}

function isMessageLine(buf: Buffer, start: number, end: number): boolean {
  // Every writer serialises records as {"type":"message",…,"message":{…}}; an
  // exact prefix check keeps the scan free of JSON.parse. Anything else gets
  // the precise (slow) check so odd records keep the old semantics.
  if (
    end - start >= MESSAGE_PREFIX.length &&
    buf.compare(MESSAGE_PREFIX, 0, MESSAGE_PREFIX.length, start, start + MESSAGE_PREFIX.length) ===
      0
  ) {
    return true;
  }
  if (end - start < 12) return false;
  const line = buf.toString("utf8", start, end);
  if (!line.includes('"message"')) return false;
  try {
    return Boolean(JSON.parse(line)?.message);
  } catch {
    return false;
  }
}

function readTail(fd: number, at: number): Buffer {
  const len = Math.min(64, at);
  const buf = Buffer.alloc(len);
  if (len > 0) fs.readSync(fd, buf, 0, len, at - len);
  return buf;
}

/** Scan [from, size) for complete lines and append message offsets to idx. */
function extendIndex(fd: number, idx: TranscriptIndex, size: number): void {
  let pos = idx.scannedTo;
  let carry = Buffer.alloc(0);
  let carryStart = pos;
  while (pos < size) {
    const len = Math.min(SCAN_CHUNK, size - pos);
    const chunk = Buffer.alloc(len);
    const read = fs.readSync(fd, chunk, 0, len, pos);
    if (read <= 0) break;
    const buf = carry.length
      ? Buffer.concat([carry, chunk.subarray(0, read)])
      : chunk.subarray(0, read);
    const base = carryStart;
    let lineStart = 0;
    let nl = buf.indexOf(0x0a, lineStart);
    while (nl !== -1) {
      let lineEnd = nl;
      if (lineEnd > lineStart && buf[lineEnd - 1] === 0x0d) lineEnd -= 1;
      if (lineEnd > lineStart && isMessageLine(buf, lineStart, lineEnd)) {
        idx.starts.push(base + lineStart);
        idx.ends.push(base + lineEnd);
      }
      lineStart = nl + 1;
      idx.scannedTo = base + lineStart;
      nl = buf.indexOf(0x0a, lineStart);
    }
    carry = buf.subarray(lineStart);
    carryStart = base + lineStart;
    pos += read;
  }
  idx.tail = readTail(fd, idx.scannedTo);
}

function loadTranscriptIndex(
  filePath: string,
): { idx: TranscriptIndex; size: number; fd: number } | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    let idx = transcriptIndexCache.get(filePath);
    if (idx) {
      const reusable =
        idx.ino === st.ino &&
        st.size >= idx.scannedTo &&
        readTail(fd, idx.scannedTo).equals(idx.tail);
      if (!reusable) idx = undefined;
    }
    if (!idx) idx = { ino: st.ino, scannedTo: 0, tail: Buffer.alloc(0), starts: [], ends: [] };
    if (st.size > idx.scannedTo) extendIndex(fd, idx, st.size);
    transcriptIndexCache.delete(filePath);
    transcriptIndexCache.set(filePath, idx);
    while (transcriptIndexCache.size > TRANSCRIPT_INDEX_LIMIT) {
      const oldest = transcriptIndexCache.keys().next().value;
      if (oldest === undefined) break;
      transcriptIndexCache.delete(oldest);
    }
    return { idx, size: st.size, fd };
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

/**
 * One page of a transcript's messages without parsing the rest of the file:
 * the `limit` newest messages, or with `beforeIndex` the `limit` messages that
 * end just before that absolute index. Same messages/order/indices as
 * `readSessionMessages(...).slice(start, end)`.
 */
export function readSessionMessagesPage(
  sessionId: string,
  storePath: string | undefined,
  sessionFile: string | undefined,
  opts: { limit: number; beforeIndex?: number },
): { messages: unknown[]; total: number; start: number; end: number } {
  const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile);
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return { messages: [], total: 0, start: 0, end: 0 };
  const loaded = loadTranscriptIndex(filePath);
  if (!loaded) return { messages: [], total: 0, start: 0, end: 0 };
  const { idx, size, fd } = loaded;
  try {
    // A final line still being written (no trailing newline yet) counts if it
    // already parses — the old full read included it too.
    let partial: unknown;
    if (size > idx.scannedTo) {
      const buf = Buffer.alloc(size - idx.scannedTo);
      fs.readSync(fd, buf, 0, buf.length, idx.scannedTo);
      const line = buf.toString("utf8").trim();
      if (line) {
        try {
          const parsed = JSON.parse(line);
          if (parsed?.message) partial = parsed.message;
        } catch {
          /* incomplete line */
        }
      }
    }
    const total = idx.starts.length + (partial !== undefined ? 1 : 0);
    const end =
      typeof opts.beforeIndex === "number"
        ? Math.max(0, Math.min(total, Math.floor(opts.beforeIndex)))
        : total;
    const start = Math.max(0, end - Math.max(1, opts.limit));
    const messages: unknown[] = [];
    const indexedEnd = Math.min(end, idx.starts.length);
    if (start < indexedEnd) {
      const from = idx.starts[start];
      const to = idx.ends[indexedEnd - 1];
      const buf = Buffer.alloc(to - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      for (let i = start; i < indexedEnd; i++) {
        const line = buf.toString("utf8", idx.starts[i] - from, idx.ends[i] - from);
        try {
          messages.push(JSON.parse(line)?.message ?? null);
        } catch {
          messages.push(null);
        }
      }
    }
    if (partial !== undefined && end > idx.starts.length) messages.push(partial);
    return { messages, total, start, end };
  } finally {
    fs.closeSync(fd);
  }
}

/** Default cap for one tool result's text in a compact chat.history page. */
export const HISTORY_TOOL_RESULT_PREVIEW_CHARS = 8000;
const MEDIA_LINE_RE = /^[ \t]*MEDIA:[ \t]*\S.*$/gim;

export type TruncatedMarker = { chars: number; index: number };

/**
 * Compact a history page for display: tool results keep the first
 * `maxChars` of their text (plus any `MEDIA:` lines from the cut part, so media
 * cards still render) and drop `details` (never rendered). Truncated messages
 * get `__truncated: { chars, index }`; the full message is one
 * `chat.history { beforeIndex: index + 1, limit: 1 }` away.
 */
export function compactHistoryMessages(
  messages: unknown[],
  startIndex: number,
  maxChars = HISTORY_TOOL_RESULT_PREVIEW_CHARS,
): unknown[] {
  return messages.map((raw, i) => {
    const m = raw as Record<string, unknown> | null;
    if (!m || typeof m !== "object") return raw;
    const role = String(m.role ?? "").toLowerCase();
    if (role !== "toolresult" && role !== "tool") return raw;
    let chars = 0;
    let cut = false;
    const capText = (text: string): string => {
      chars += text.length;
      if (text.length <= maxChars) return text;
      cut = true;
      const rest = text.slice(maxChars);
      const media = rest.match(MEDIA_LINE_RE) ?? [];
      return `${text.slice(0, maxChars)}\n… (truncated)${media.length ? `\n${media.join("\n")}` : ""}`;
    };
    let content = m.content;
    if (typeof content === "string") content = capText(content);
    else if (Array.isArray(content)) {
      content = content.map((part) => {
        const p = part as Record<string, unknown> | null;
        if (p && typeof p === "object" && typeof p.text === "string") {
          const text = capText(p.text);
          return text === p.text ? p : { ...p, text };
        }
        return part;
      });
    }
    const hasDetails = m.details !== undefined;
    if (!cut && !hasDetails) return raw;
    const { details: _details, ...rest } = m;
    const out: Record<string, unknown> = { ...rest, content };
    if (cut) out.__truncated = { chars, index: startIndex + i } satisfies TruncatedMarker;
    return out;
  });
}
