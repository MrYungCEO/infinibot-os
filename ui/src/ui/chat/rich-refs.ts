/**
 * Rich chat references — pure detection for the message RENDERING layer.
 *
 * Finds what an assistant reply (or tool result) points at so <ib-chat-rich>
 * can show it inline:
 *   - media: local paths (absolute, ~/, file://, `MEDIA:` lines, markdown
 *     image/link targets) and media URLs → image / video / audio / pdf / html / file
 *   - links: standalone http(s) URLs (own line / bullet) → link preview cards
 *   - choices: a fenced ```choices block (or trailing numbered options after a
 *     question) → quick-reply buttons
 *   - sources: footnote / reference definitions with URLs → numbered chips
 *
 * Fenced code blocks are never mined. Inline `code` is still searched for media
 * (agents usually backtick the path they saved) but never rewritten.
 *
 * The convention is documented for agents in src/agents/system-prompt.ts
 * ("Rich chat replies").
 */

export type RichKind = "image" | "video" | "audio" | "pdf" | "html" | "file";

export type MediaRef = {
  kind: RichKind;
  /** Browser-loadable URL (gateway file route for local paths). */
  url: string;
  /** Local absolute/~ path when the ref is a file on the gateway host. */
  path: string | null;
  name: string;
  /** Detected loosely (bare path with spaces) — UI should confirm it exists. */
  tentative?: boolean;
};

export type ChoiceType = "single" | "multi" | "confirm" | "text";
export type ChoiceSpec = {
  prompt: string | null;
  type: ChoiceType;
  options: string[];
  placeholder: string | null;
  /** "block" = ```choices fence (stripped from the text); "list" = trailing numbered list (kept). */
  source: "block" | "list";
};

export type SourceRef = { n: number; label: string; url: string };

export type RichRefs = {
  media: MediaRef[];
  links: string[];
  choices: ChoiceSpec | null;
  sources: SourceRef[];
};

const EXT_KIND: Record<string, RichKind> = {};
for (const e of ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"]) EXT_KIND[e] = "image";
for (const e of ["mp4", "m4v", "mov", "webm", "mkv"]) EXT_KIND[e] = "video";
for (const e of ["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac"]) EXT_KIND[e] = "audio";
EXT_KIND.pdf = "pdf";
EXT_KIND.html = "html";
EXT_KIND.htm = "html";

/** Extensions that get a file chip (documents, archives, data, code). */
const FILE_EXT =
  /^(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|xml|log|zip|tar|gz|tgz|7z|rar|docx?|xlsx?|pptx?|odt|ods|key|numbers|pages|epub|srt|vtt|psd|ai|sketch|fig|blend|glb|gltf|obj|stl|wasm|apk|ipa|dmg|exe|deb|appimage|ts|tsx|js|jsx|mjs|py|rs|go|sh|sql|css|scss)$/i;

export function kindForName(name: string): RichKind | null {
  const ext = /\.([a-z0-9]{1,10})$/i.exec(name.split(/[?#]/)[0] ?? "")?.[1]?.toLowerCase();
  if (!ext) return null;
  if (EXT_KIND[ext]) return EXT_KIND[ext]!;
  return FILE_EXT.test(ext) ? "file" : null;
}

function baseName(p: string): string {
  const clean = p.split(/[?#]/)[0] ?? p;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  try {
    return decodeURIComponent(parts[parts.length - 1] ?? clean);
  } catch {
    return parts[parts.length - 1] ?? clean;
  }
}

// ── URL builder (injectable so the pure tests need no window) ───────────────

let httpBase: () => string = () => "";
export function setRichHttpBase(fn: () => string): void {
  httpBase = fn;
}

export const CHAT_FILE_PATH = "/api/chat/file";

export function chatFileUrl(path: string, opts: { download?: boolean } = {}): string {
  return `${httpBase()}${CHAT_FILE_PATH}?path=${encodeURIComponent(path)}${opts.download ? "&download=1" : ""}`;
}

/** Local path a /api/chat/file URL points at (for click handling). */
export function pathFromChatFileUrl(href: string): { path: string; line: number | null } | null {
  try {
    const u = new URL(href, "http://x.local");
    if (!u.pathname.endsWith(CHAT_FILE_PATH)) return null;
    const p = u.searchParams.get("path");
    if (!p) return null;
    const line = Number(u.searchParams.get("line"));
    return { path: p, line: Number.isFinite(line) && line > 0 ? line : null };
  } catch {
    return null;
  }
}

// ── Code masking ─────────────────────────────────────────────────────────────

const FENCE_RE = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})([^\n]*)\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g;

/** Same-length copy with fenced blocks (and optionally inline code) blanked. */
export function maskCode(text: string, inline = false): string {
  let out = text.replace(FENCE_RE, (m) => m.replace(/[^\n]/g, " "));
  if (inline) out = out.replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g, (m) => m.replace(/[^\n]/g, " "));
  return out;
}

// ── Local path detection ─────────────────────────────────────────────────────

export type PathHit = { start: number; end: number; path: string; line: number | null; spaced: boolean };

const START_RE = /(?:file:\/\/|~\/|\/(?!\/))/g;
// Characters that end a bare path (markdown/HTML syntax, quotes).
const HARD_STOP = /[`"'<>|*\]\[)(\n\t{}]/;
const EXT_END = /\.([A-Za-z0-9]{1,10})(?=(:\d+(?::\d+)?)?(?:$|[\s,;!?'")\]>]|\.(?:\s|$)|:(?:\s|$)))/g;

function isBoundary(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1]!;
  return /[\s("'`<[=:]/.test(prev) && !(prev === ":" && /[a-z]$/i.test(text.slice(Math.max(0, i - 8), i - 1)) && text.startsWith("//", i));
}

/**
 * Find local file paths in already-masked text. A bare path may contain spaces
 * only inside its final segment(s) and never " /" (that starts a new path);
 * those hits are flagged `spaced` so the UI confirms they exist.
 */
export function findLocalPaths(masked: string, opts: { anyExt?: boolean } = {}): PathHit[] {
  const hits: PathHit[] = [];
  START_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = START_RE.exec(masked))) {
    const start = m.index;
    if (!isBoundary(masked, start)) continue;
    // Skip URL paths ("example.com/x.png" has no boundary; "https://…" is handled as a URL).
    if (masked.startsWith("//", start)) continue;
    let rest = masked.slice(start);
    const stop = rest.search(HARD_STOP);
    if (stop >= 0) rest = rest.slice(0, stop);
    EXT_END.lastIndex = 0;
    let e: RegExpExecArray | null;
    let found: PathHit | null = null;
    while ((e = EXT_END.exec(rest))) {
      const candidate = rest.slice(0, e.index + e[0].length);
      const ext = e[1]!.toLowerCase();
      if (/\s\/|\s{2}|,\s/.test(candidate)) break; // crossed into another path / sentence
      const body = candidate.replace(/^file:\/\//i, "");
      if (body.length < 3 || /\/\.[a-z0-9]+$/i.test(body) && !/\/\.[^/]+\.[a-z0-9]+$/i.test(body)) continue;
      if (!opts.anyExt && !EXT_KIND[ext] && !FILE_EXT.test(ext)) continue;
      const lineM = e[2] ? /^:(\d+)/.exec(e[2]) : null;
      found = {
        start,
        end: start + candidate.length + (e[2]?.length ?? 0),
        path: decodeFileUrl(candidate),
        line: lineM ? Number(lineM[1]) : null,
        spaced: /\s/.test(candidate),
      };
      break;
    }
    if (found) {
      hits.push(found);
      START_RE.lastIndex = found.end;
    }
  }
  return hits;
}

function decodeFileUrl(p: string): string {
  if (!/^file:\/\//i.test(p)) return p;
  const rest = p.replace(/^file:\/\/(localhost)?/i, "");
  try {
    return decodeURI(rest);
  } catch {
    return rest;
  }
}

// ── URLs ─────────────────────────────────────────────────────────────────────

const URL_RE = /\bhttps?:\/\/[^\s<>"'`\]]+/g;

export function trimUrl(u: string): string {
  let s = u.replace(/[.,;:!?]+$/, "");
  // Drop unbalanced trailing ")" (markdown/prose parens).
  while (s.endsWith(")") && (s.match(/\(/g)?.length ?? 0) < (s.match(/\)/g)?.length ?? 0)) s = s.slice(0, -1).replace(/[.,;:!?]+$/, "");
  return s;
}

function urlKind(u: string): RichKind | null {
  try {
    const k = kindForName(new URL(u).pathname);
    // Remote pages (.html) are link cards; only real media URLs embed.
    return k && k !== "file" && k !== "html" ? k : null;
  } catch {
    return null;
  }
}

// ── Choices ──────────────────────────────────────────────────────────────────

const CHOICES_INFO = /^\s*(choices|options|quick-?replies)\s*$/i;

/** The first top-level ```choices fence: { start, end, body } (never one nested in a bigger fence). */
function findChoicesFence(text: string): { start: number; end: number; body: string } | null {
  FENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE_RE.exec(text))) {
    if (!CHOICES_INFO.test(m[3] ?? "")) continue;
    const start = m.index + (m[1]?.length ?? 0);
    const block = text.slice(start, m.index + m[0].length);
    const lines = block.split("\n");
    const closed = lines.length > 1 && /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.test(lines[lines.length - 1]!);
    if (!closed) return null; // still streaming
    return { start, end: m.index + m[0].length, body: lines.slice(1, -1).join("\n") };
  }
  return null;
}
const OPTION_LINE = /^\s*(?:[-*+•]|\d{1,2}[.)]|\[\s?\])\s+(.+?)\s*$/;

function cleanOption(s: string): string {
  return s.replace(/^\*\*(.+)\*\*$/, "$1").replace(/^`(.+)`$/, "$1").trim();
}

export function parseChoicesBody(body: string): Omit<ChoiceSpec, "source"> | null {
  const raw = body.trim();
  if (!raw) return null;
  if (raw.startsWith("{")) {
    try {
      const j = JSON.parse(raw) as { question?: unknown; prompt?: unknown; type?: unknown; multi?: unknown; options?: unknown; placeholder?: unknown };
      const type = normType(j.type, j.multi === true);
      const options = Array.isArray(j.options)
        ? j.options.map((o) => (typeof o === "string" ? o : o && typeof o === "object" ? String((o as { label?: unknown; value?: unknown }).label ?? (o as { value?: unknown }).value ?? "") : "")).map((s) => s.trim()).filter(Boolean)
        : [];
      const prompt = typeof j.question === "string" ? j.question : typeof j.prompt === "string" ? j.prompt : null;
      return finish({ prompt, type, options, placeholder: typeof j.placeholder === "string" ? j.placeholder : null });
    } catch {
      /* fall through to the line format */
    }
  }
  let prompt: string | null = null;
  let type: ChoiceType | null = null;
  let placeholder: string | null = null;
  const options: string[] = [];
  const loose: string[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const kv = /^(type|multi|question|prompt|placeholder)\s*:\s*(.*)$/i.exec(t);
    if (kv) {
      const k = kv[1]!.toLowerCase();
      const v = kv[2]!.trim();
      if (k === "type") type = normType(v, false);
      else if (k === "multi") type = /^(true|yes|1)$/i.test(v) ? "multi" : type;
      else if (k === "placeholder") placeholder = v;
      else prompt = v;
      continue;
    }
    if (t.startsWith("?")) {
      prompt = t.slice(1).trim();
      continue;
    }
    const o = OPTION_LINE.exec(t);
    if (o) options.push(cleanOption(o[1]!));
    else loose.push(t);
  }
  if ((type === "confirm" || type === "text") && !prompt && loose.length) prompt = loose.join(" ");
  else if (options.length === 0 && loose.length) options.push(...loose.map(cleanOption));
  else if (!prompt && loose.length) prompt = loose.join(" ");
  return finish({ prompt, type: type ?? "single", options, placeholder });
}

function normType(v: unknown, multi: boolean): ChoiceType {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (s === "multi" || s === "multiple" || s === "checkbox" || multi) return "multi";
  if (s === "confirm" || s === "yesno" || s === "yes/no" || s === "boolean") return "confirm";
  if (s === "text" || s === "input" || s === "free") return "text";
  return "single";
}

function finish(c: Omit<ChoiceSpec, "source">): Omit<ChoiceSpec, "source"> | null {
  const options = Array.from(new Set(c.options.map((o) => o.slice(0, 120)))).slice(0, 12);
  if (c.type === "confirm") return { ...c, options: options.length >= 2 ? options.slice(0, 2) : ["Yes", "No"] };
  if (c.type === "text") return { ...c, options };
  if (options.length === 0) return null;
  return { ...c, options };
}

/** Trailing "1. … 2. …" options right after a question → quick replies. */
export function trailingNumberedChoices(masked: string, text: string): ChoiceSpec | null {
  const lines = text.replace(/\s+$/, "").split("\n");
  const mlines = masked.replace(/\s+$/, "").split("\n");
  const items: string[] = [];
  let i = lines.length - 1;
  for (; i >= 0; i--) {
    const ml = mlines[i] ?? "";
    if (!ml.trim()) {
      if (items.length) break;
      continue;
    }
    const m = /^\s*(\d{1,2})[.)]\s+(.+?)\s*$/.exec(ml);
    if (!m) break;
    items.unshift(cleanOption(lines[i]!.replace(/^\s*\d{1,2}[.)]\s+/, "")));
  }
  if (items.length < 2 || items.length > 6 || items.some((s) => s.length > 80)) return null;
  // The paragraph just before the list must ask something.
  let j = i;
  while (j >= 0 && !(mlines[j] ?? "").trim()) j--;
  const lead = j >= 0 ? (mlines[j] ?? "") : "";
  if (!/\?\s*(\*\*)?\s*:?\s*$/.test(lead) && !/\?[^?]*:\s*$/.test(lead)) return null;
  return { prompt: null, type: "single", options: items.map((s) => s.replace(/\s+[—–-]\s+.*$/, "").replace(/\*\*/g, "")), placeholder: null, source: "list" };
}

// ── Sources (footnotes / reference definitions with URLs) ───────────────────

function findSources(masked: string, text: string): SourceRef[] {
  const out: SourceRef[] = [];
  const re = /^\[\^?([^\]\n]{1,40})\]:[ \t]+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    const line = text.slice(m.index, m.index + m[0].length);
    const url = /https?:\/\/[^\s<>"')\]]+/.exec(line)?.[0];
    if (!url) continue;
    const id = m[1]!.trim();
    const label = line.replace(/^\[\^?[^\]]+\]:\s*/, "").replace(url, "").replace(/[<>()"'\s—–-]+$/, "").replace(/^[\s<>"'—–-]+/, "").trim();
    out.push({ n: out.length + 1, label: label || id, url: trimUrl(url) });
  }
  return out;
}

// ── Main entry points ────────────────────────────────────────────────────────

const MEDIA_LINE = /^[ \t]*MEDIA:[ \t]*(.+?)[ \t]*$/gim;

function unquote(s: string): string {
  const t = s.trim();
  const m = /^(["'`<])(.*)(["'`>])$/.exec(t);
  return m ? m[2]!.trim() : t;
}

function mediaFromTarget(target: string, tentative = false): MediaRef | null {
  const t = unquote(target);
  if (/^https?:\/\//i.test(t)) {
    const kind = urlKind(t);
    return kind ? { kind, url: t, path: null, name: baseName(t) } : null;
  }
  if (/^(\/(?!\/)|~\/|file:\/\/)/i.test(t)) {
    const p = decodeFileUrl(t);
    const kind = kindForName(p);
    if (!kind) return null;
    return { kind, url: chatFileUrl(p), path: p, name: baseName(p), ...(tentative ? { tentative: true } : {}) };
  }
  if (/^\/(api\/chat\/file|media)\//.test(t)) {
    const kind = kindForName(t.startsWith("/media/") ? t : (new URL(t, "http://x").searchParams.get("path") ?? ""));
    return kind ? { kind, url: `${httpBase()}${t}`, path: null, name: baseName(t) } : null;
  }
  return null;
}

/** Remove ```choices fences and `MEDIA:` lines (they render as cards/buttons). */
export function stripRichDirectives(text: string): string {
  const masked = maskCode(text);
  // MEDIA: lines outside code
  let out = "";
  let last = 0;
  MEDIA_LINE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MEDIA_LINE.exec(masked))) {
    out += text.slice(last, m.index);
    last = m.index + m[0].length;
  }
  out += text.slice(last);
  const fence = findChoicesFence(out);
  if (fence) out = out.slice(0, fence.start) + out.slice(fence.end);
  return out.replace(/\n{3,}/g, "\n\n");
}

/** Everything a reply references, deduped, in reading order. Pure. */
export function extractRichRefs(text: string, opts: { links?: boolean; choices?: boolean } = {}): RichRefs {
  const media: MediaRef[] = [];
  const seen = new Set<string>();
  const push = (r: MediaRef | null) => {
    if (!r) return;
    const key = r.path ?? r.url;
    if (seen.has(key)) return;
    seen.add(key);
    media.push(r);
  };
  if (!text) return { media, links: [], choices: null, sources: [] };

  // Choices first: the fence itself is a code block for the masker.
  let choices: ChoiceSpec | null = null;
  if (opts.choices !== false) {
    const fence = findChoicesFence(text);
    if (fence) {
      const spec = parseChoicesBody(fence.body);
      if (spec) choices = { ...spec, source: "block" };
    }
  }
  const masked = maskCode(text);
  if (!choices && opts.choices !== false) choices = trailingNumberedChoices(maskCode(text, true), text);

  type Hit = { at: number; ref: MediaRef | null };
  const hits: Hit[] = [];
  // 1. MEDIA: lines
  MEDIA_LINE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MEDIA_LINE.exec(masked))) {
    const value = text.slice(m.index, m.index + m[0].length).replace(/^[ \t]*MEDIA:[ \t]*/i, "");
    hits.push({ at: m.index, ref: mediaFromTarget(value) ?? fileChipFor(unquote(value)) });
  }
  // 2. markdown image / link targets: ![alt](target) [text](target) incl. <spaced target>
  const mdRe = /(!?)\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
  while ((m = mdRe.exec(masked))) {
    const target = unquote(text.slice(m.index, m.index + m[0].length).replace(/^!?\[[^\]]*\]\(\s*/, "").replace(/(?:\s+"[^"]*")?\s*\)$/, ""));
    // Linked remote pages are link cards, not media; linked/embedded media and local files are media.
    const ref = mediaFromTarget(target) ?? (/^(\/|~\/|file:)/.test(target) ? fileChipFor(target) : null);
    hits.push({ at: m.index, ref });
  }
  // 3. quoted / backticked paths (spaces allowed), then bare paths
  const quoted = /(["'`])((?:file:\/\/|~\/|\/(?!\/))[^"'`\n]+?)\1/g;
  while ((m = quoted.exec(masked))) {
    const inner = text.slice(m.index + 1, m.index + m[0].length - 1);
    hits.push({ at: m.index, ref: mediaFromTarget(inner) ?? fileChipFor(inner) });
  }
  for (const h of findLocalPaths(maskMarkdownTargets(masked))) {
    hits.push({ at: h.start, ref: mediaFromTarget(h.path, h.spaced) ?? fileChipFor(h.path, h.spaced) });
  }
  // 4. media URLs anywhere in prose
  const urls: { at: number; url: string }[] = [];
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(masked))) urls.push({ at: m.index, url: trimUrl(text.slice(m.index, m.index + m[0].length)) });
  for (const u of urls) if (urlKind(u.url)) hits.push({ at: u.at, ref: mediaFromTarget(u.url) });

  hits.sort((a, b) => a.at - b.at).forEach((h) => push(h.ref));

  const sources = findSources(masked, text);
  const sourceUrls = new Set(sources.map((s) => s.url));
  const links = opts.links === false ? [] : standaloneLinks(masked, text).filter((u) => !urlKind(u) && !sourceUrls.has(u));
  return { media, links, choices, sources };
}

function fileChipFor(p: string, tentative = false): MediaRef | null {
  if (!/^(\/(?!\/)|~\/|file:\/\/)/i.test(p)) return null;
  const path = decodeFileUrl(p);
  if (kindForName(path) !== "file") return null;
  return { kind: "file", url: chatFileUrl(path), path, name: baseName(path), ...(tentative ? { tentative: true } : {}) };
}

/** Blank `](target)` parts so bare-path detection doesn't double count them. */
function maskMarkdownTargets(masked: string): string {
  return masked
    .replace(/\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (s) => s.replace(/[^\n]/g, " "))
    .replace(/(["'`])((?:file:\/\/|~\/|\/(?!\/))[^"'`\n]+?)\1/g, (s) => s.replace(/[^\n]/g, " "))
    .replace(/^[ \t]*MEDIA:.*$/gim, (s) => s.replace(/[^\n]/g, " "));
}

/** URLs alone on their line (optionally bulleted, <wrapped> or [url](url)). Max 4. */
export function standaloneLinks(masked: string, text: string): string[] {
  const out: string[] = [];
  const lines = masked.split("\n");
  let offset = 0;
  for (const ml of lines) {
    const real = text.slice(offset, offset + ml.length);
    offset += ml.length + 1;
    if (!ml.trim()) continue;
    const t = real
      .trim()
      .replace(/^(?:[-*+•]|\d{1,2}[.)])\s+/, "")
      .replace(/(>|\))[.,;:!]+$/, "$1");
    let url: string | null = null;
    let m = /^<?(https?:\/\/[^\s<>]+?)>?$/.exec(t);
    if (m) url = m[1]!;
    else if ((m = /^\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.exec(t))) url = m[2]!;
    else if ((m = /^(?:\*\*)?[^:\n]{1,40}(?:\*\*)?:\s+<?(https?:\/\/[^\s<>]+?)>?$/.exec(t))) url = m[1]!;
    if (!url) continue;
    url = trimUrl(url);
    if (!out.includes(url)) out.push(url);
    if (out.length >= 4) break;
  }
  return out;
}

/**
 * Markdown pre-pass for chat replies: strip directives, turn bare local paths
 * in prose into links to the gateway file route (path:line keeps its line),
 * and point markdown image/link targets at local files through the route.
 * Code (fenced and inline) is left untouched.
 */
export function prepareChatMarkdown(text: string): string {
  const src = stripRichDirectives(text);
  const masked = maskCode(src, true);
  const edits: { start: number; end: number; replace: string }[] = [];
  // Markdown targets → route (images and links)
  const mdRe = /(!?\[[^\]\n]*\]\()\s*(<[^>\n]+>|[^)\s]+)((?:\s+"[^"]*")?\s*\))/g;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(masked))) {
    const whole = src.slice(m.index, m.index + m[0].length);
    const head = m[1]!;
    const targetRaw = whole.slice(head.length, whole.length - m[3]!.length).trim();
    const target = unquote(targetRaw);
    if (!/^(\/(?!\/)|~\/|file:\/\/)/i.test(target)) continue;
    const local = decodeFileUrl(target);
    edits.push({ start: m.index, end: m.index + m[0].length, replace: `${src.slice(m.index, m.index + head.length)}<${chatFileUrl(local)}>${m[3]}` });
  }
  const covered = (i: number) => edits.some((e) => i >= e.start && i < e.end);
  for (const h of findLocalPaths(maskMarkdownTargets(masked).replace(/^[ \t]*\[\^?[^\]\n]+\]:.*$/gm, (s) => s.replace(/[^\n]/g, " ")), { anyExt: true })) {
    if (h.spaced || covered(h.start)) continue;
    const shown = src.slice(h.start, h.end);
    const href = `${chatFileUrl(h.path)}${h.line ? `&line=${h.line}` : ""}`;
    edits.push({ start: h.start, end: h.end, replace: `[${shown.replace(/([\\[\]_*])/g, "\\$1")}](<${href}>)` });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  for (const e of edits) out = out.slice(0, e.start) + e.replace + out.slice(e.end);
  return out;
}
