/**
 * Rich chat rendering — gateway side.
 *
 *   GET /api/chat/file?path=<abs|~/|file://>[&download=1]
 *       Serve a local file an agent mentioned in a reply (image, video, audio,
 *       PDF, HTML artifact, any file chip) to the control UI. Only files under
 *       the allowlisted roots are served; `..` and symlink escapes are
 *       rejected, secret-looking files are refused, Range is supported for
 *       video/audio scrubbing, and HTML/SVG are sent with a CSP sandbox so an
 *       agent-written page can never script the gateway origin.
 *
 *   GET /api/chat/unfurl?url=<http(s)>
 *       Link-preview metadata (title, description, site, favicon, og:image)
 *       plus whether the page allows framing. SSRF-guarded: every hop resolves
 *       DNS through src/infra/net/ssrf.ts and pins the connection to the vetted
 *       public addresses; private hosts are refused unless allowlisted
 *       (INFINIBOT_UNFURL_ALLOW_HOSTS). The UI previews loopback/tailnet URLs
 *       itself (browser-side iframe), so the gateway never fetches them.
 *
 *   GET /api/chat/reader?url=<http(s)>
 *       Reader-view text for sites that refuse to be framed (same guard).
 *
 * All three live under /api/, so the HTTP security gate in server-http.ts
 * (classifyHttpRoute → "protected") authenticates them before they run; the
 * control UI's httpOnly session cookie lets <img>/<video>/<iframe> load them.
 */
import { ensureLocal, isArchivedElsewhere, storageErrorMessage } from "../open-core/hosted-compat/storage/tiering.js";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { listAgentIds, resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import {
  closeDispatcher,
  createPinnedDispatcher,
  resolvePinnedHostname,
  SsrFBlockedError,
} from "../infra/net/ssrf.js";

export const CHAT_FILE_ROUTE = "/api/chat/file";
export const CHAT_UNFURL_ROUTE = "/api/chat/unfurl";
export const CHAT_READER_ROUTE = "/api/chat/reader";

// ── Local file allowlist ─────────────────────────────────────────────────────

export type ChatFileRoots = {
  /** Directories whose whole subtree may be served. */
  dirs: string[];
  /** Temp dirs: only children whose first segment starts with "infinibot". */
  tmpDirs: string[];
  /**
   * InfiniBot state dirs (also listed in `dirs`). Inside these, private state
   * (other users, paired devices, browser profiles, per-agent model keys…) is
   * never served even though the rest of the tree is.
   */
  stateDirs?: string[];
};

function splitRoots(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[,\n]/)
    .flatMap((s) => s.split(path.delimiter))
    .map((s) => s.trim())
    .filter(Boolean);
}

function expandHome(p: string, home = os.homedir()): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) return path.join(home, p.slice(2));
  return p;
}

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** Injected by server-http (keeps SQLite out of this module's import graph). */
let directoryStoreLoader: (() => string[]) | null = null;
export function setChatFileDirectoryLoader(loader: (() => string[]) | null): void {
  directoryStoreLoader = loader;
}

/**
 * The roots a chat may show files from: the state dir (~/.infinibot/**), every
 * agent workspace, the Workspace page's project folders, /tmp/infinibot*, plus
 * INFINIBOT_CHAT_FILE_ROOTS (comma / path-delimiter separated).
 */
export function resolveChatFileRoots(env: NodeJS.ProcessEnv = process.env): ChatFileRoots {
  const dirs = new Set<string>();
  const add = (p: string | undefined | null) => {
    if (!p) return;
    const abs = path.resolve(expandHome(p));
    if (abs === path.parse(abs).root || abs === os.homedir()) return; // never "/" or all of $HOME
    dirs.add(abs);
  };
  add(resolveStateDir(env));
  add(path.join(os.homedir(), ".infinibot"));
  try {
    const cfg = loadConfig();
    for (const id of listAgentIds(cfg)) add(resolveAgentWorkspaceDir(cfg, id));
  } catch {
    /* config unreadable — state dir still works */
  }
  try {
    for (const entry of directoryStoreLoader?.() ?? []) add(entry.replace(/\\/g, "/"));
  } catch {
    /* no workspace store */
  }
  for (const extra of splitRoots(env.INFINIBOT_CHAT_FILE_ROOTS)) add(extra);
  const tmpDirs = Array.from(new Set(["/tmp", os.tmpdir()].map((d) => path.resolve(d))));
  const stateDirs = Array.from(
    new Set(
      [resolveStateDir(env), path.join(os.homedir(), ".infinibot")].map((d) => path.resolve(d)),
    ),
  );
  return { dirs: Array.from(dirs), tmpDirs, stateDirs };
}

/** Files that are never served even inside an allowed root (keys, configs, vaults). */
const DENY_SEGMENT = /^(credentials|identity|vault|secrets?|\.ssh|\.gnupg|\.aws|keys)$/i;
const DENY_BASENAME =
  /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|kdbx|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|auth-profiles.*\.json|infinibot\.json.*|.*\.secret.*|.*token.*\.json|known_hosts|authorized_keys)$/i;
/**
 * More never-served names: auth/model-key stores, secrets/keypairs, raw tokens,
 * device pairing lists, browser cookie/password stores and databases (chat
 * media is never a SQLite file; app data is read through RPCs, not this route).
 */
const DENY_BASENAME_EXTRA =
  /^(auth\.json|models\.json|.*secrets?.*\.json|.*\.token|.*keypair.*|paired\.json|pending\.json|push-devices\.json|oauth-clients\.json|cookies(-journal)?|login data(-journal)?|web data(-journal)?|.*\.(db|sqlite3?)(-wal|-shm|-journal)?)$/i;
/** Top-level state-dir folders that hold private state, not chat media. */
const DENY_STATE_TOP =
  /^(users|devices|nodes|federation|browser|chrome-wall|access|credentials|identity|vault|secrets?)$/i;

function isDeniedPath(abs: string, root: string, isStateRoot = false): boolean {
  const rel = path.relative(root, abs);
  const parts = rel.split(path.sep);
  const base = parts[parts.length - 1] ?? "";
  if (DENY_BASENAME.test(base) || DENY_BASENAME_EXTRA.test(base)) return true;
  if (isStateRoot && parts.length > 1) {
    if (DENY_STATE_TOP.test(parts[0] ?? "")) return true;
    // agents/<id>/agent/** holds per-agent auth + provider keys.
    if (parts[0] === "agents" && parts[2] === "agent") return true;
  }
  return parts.slice(0, -1).some((seg) => DENY_SEGMENT.test(seg));
}

function within(abs: string, root: string): boolean {
  return abs === root || abs.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

export type ResolvedChatFile =
  | { ok: true; path: string; size: number }
  | { ok: false; status: 400 | 403 | 404; reason: string };

/**
 * Turn a raw reference (absolute path, ~/path, file:// URL) into a servable
 * absolute path, or a refusal. Pure apart from fs.stat/realpath.
 */
export function resolveChatFilePath(
  raw: string | null | undefined,
  roots: ChatFileRoots,
  home = os.homedir(),
): ResolvedChatFile {
  if (typeof raw !== "string") return { ok: false, status: 400, reason: "missing path" };
  let p = raw.trim();
  if (!p || p.length > 4096 || p.includes("\0"))
    return { ok: false, status: 400, reason: "bad path" };
  if (/^file:\/\//i.test(p)) {
    try {
      p = fileURLToPath(p);
    } catch {
      return { ok: false, status: 400, reason: "bad file url" };
    }
  }
  p = expandHome(p, home);
  if (!path.isAbsolute(p)) return { ok: false, status: 400, reason: "path must be absolute" };
  // Refuse any explicit parent segment, even when it would normalise back inside.
  if (p.split(/[\\/]+/).includes("..")) return { ok: false, status: 403, reason: "traversal" };
  const lexical = path.resolve(p);

  const allowedRoot = (abs: string): string | null => {
    for (const d of roots.dirs) {
      const real = realOrSelf(d);
      if (within(abs, real)) return real;
      if (within(abs, d)) return d;
    }
    for (const t of roots.tmpDirs) {
      for (const b of new Set([t, realOrSelf(t)])) {
        if (!within(abs, b) || abs === b) continue;
        const first = path.relative(b, abs).split(path.sep)[0] ?? "";
        if (/^infinibot/i.test(first)) return b;
      }
    }
    return null;
  };

  if (!allowedRoot(lexical)) return { ok: false, status: 403, reason: "outside allowed roots" };
  let real: string;
  let stat: fs.Stats;
  try {
    real = fs.realpathSync(lexical);
    stat = fs.statSync(real);
  } catch {
    return { ok: false, status: 404, reason: "not found" };
  }
  // Symlinks must still land inside an allowed root.
  const root = allowedRoot(real);
  if (!root) return { ok: false, status: 403, reason: "symlink escapes allowed roots" };
  const stateRoots = new Set(
    (roots.stateDirs ?? []).flatMap((d) => [path.resolve(d), realOrSelf(d)]),
  );
  if (isDeniedPath(real, root, stateRoots.has(root)))
    return { ok: false, status: 403, reason: "refused (sensitive file)" };
  if (!stat.isFile()) return { ok: false, status: 404, reason: "not a file" };
  return { ok: true, path: real, size: stat.size };
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const TEXTISH =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|sh|sql|css|scss|ya?ml|toml|xml|ini|conf|java|kt|swift|c|h|cpp|hpp|rb|php|lua|vue|svelte)$/i;

export function chatFileContentType(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (MIME[ext]) return MIME[ext];
  if (TEXTISH.test(file)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

/** Parse a single `bytes=a-b` range. null = absent/unsupported (send the full body). */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  if (m[1] === "" && m[2] === "") return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size)
    return "invalid";
  return { start, end };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function sendText(res: ServerResponse, status: number, text: string) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(text);
}

export function handleChatFileRequest(
  req: IncomingMessage,
  res: ServerResponse,
  opts: { roots?: ChatFileRoots } = {},
): boolean {
  const url = new URL(req.url ?? "/", "http://gateway.local");
  if (url.pathname !== CHAT_FILE_ROUTE) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    sendText(res, 405, "method not allowed");
    return true;
  }
  // A file archived to cloud storage: restore it, then serve as usual.
  const rawPath = url.searchParams.get("path");
  if (rawPath && path.isAbsolute(rawPath) && isArchivedElsewhere(rawPath)) {
    void ensureLocal(rawPath).then(
      () => handleChatFileRequest(req, res, opts),
      (err) => sendText(res, 503, storageErrorMessage(err) ?? "storage unavailable"),
    );
    return true;
  }
  const resolved = resolveChatFilePath(
    url.searchParams.get("path"),
    opts.roots ?? resolveChatFileRoots(),
  );
  if (!resolved.ok) {
    sendText(res, resolved.status, resolved.reason);
    return true;
  }
  const { path: file, size } = resolved;
  const type = chatFileContentType(file);
  res.setHeader("Content-Type", type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("Accept-Ranges", "bytes");
  if (/^(text\/html|image\/svg)/.test(type)) {
    // Opaque origin: an agent-written page runs scripts but can't reach the gateway.
    res.setHeader(
      "Content-Security-Policy",
      "sandbox allow-scripts allow-popups allow-forms allow-modals",
    );
  }
  const name = path.basename(file).replace(/["\\\r\n]/g, "_");
  const disposition = url.searchParams.get("download") === "1" ? "attachment" : "inline";
  res.setHeader("Content-Disposition", `${disposition}; filename="${name}"`);

  const range = parseRange(req.headers.range, size);
  if (range === "invalid") {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${size}`);
    res.end();
    return true;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  res.statusCode = range ? 206 : 200;
  if (range) res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  res.setHeader("Content-Length", String(size === 0 ? 0 : end - start + 1));
  if (req.method === "HEAD" || size === 0) {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on("error", () => {
    if (!res.headersSent) sendText(res, 500, "read failed");
    else res.destroy();
  });
  stream.pipe(res);
  return true;
}

// ── Unfurl (SSRF-guarded) ────────────────────────────────────────────────────

export type UnfurlResult = {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  image: string | null;
  favicon: string | null;
  /** false when X-Frame-Options / CSP frame-ancestors refuse other origins. */
  frameable: boolean;
};

type FetchLike = (url: URL, init: RequestInit & { dispatcher?: unknown }) => Promise<Response>;
type LookupFn = Parameters<typeof resolvePinnedHostname>[1];

export type UnfurlOptions = {
  fetchImpl?: FetchLike;
  lookupFn?: LookupFn;
  /** host or host:port entries allowed to resolve to private addresses. */
  allowPrivateHosts?: string[];
  timeoutMs?: number;
  maxBytes?: number;
};

const UNFURL_TIMEOUT_MS = 6_000;
const UNFURL_MAX_BYTES = 768 * 1024;
const MAX_REDIRECTS = 4;
const UA = "Mozilla/5.0 (compatible; InfiniBot-LinkPreview/1.0)";

export class UnfurlError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function defaultUnfurlAllowHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.INFINIBOT_UNFURL_ALLOW_HOSTS ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isAllowedPrivate(u: URL, allow: string[]): boolean {
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  return allow.some((a) => a === host || a === `${host}:${port}` || a === u.host.toLowerCase());
}

/** Validate a user-supplied URL before any network work. */
export function parseUnfurlUrl(raw: string | null | undefined): URL {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) {
    throw new UnfurlError("missing or oversized url", 400);
  }
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new UnfurlError("invalid url", 400);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new UnfurlError("only http(s) urls", 400);
  if (u.username || u.password) throw new UnfurlError("credentials in url refused", 400);
  return u;
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.byteLength;
  }
  void reader.cancel().catch(() => {});
  return Buffer.concat(chunks.map((c) => Buffer.from(c)))
    .subarray(0, max)
    .toString("utf8");
}

/** Fetch with per-hop SSRF pinning. Returns the final response, URL and capped text body. */
export async function guardedFetch(
  start: URL,
  opts: UnfurlOptions = {},
): Promise<{ res: Response; url: URL; body: string }> {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((u, init) => fetch(u, init as RequestInit));
  const allow = opts.allowPrivateHosts ?? defaultUnfurlAllowHosts();
  const signal = AbortSignal.timeout(opts.timeoutMs ?? UNFURL_TIMEOUT_MS);
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new UnfurlError("redirect to non-http url refused", 400);
    }
    if (current.username || current.password)
      throw new UnfurlError("credentials in url refused", 400);
    let dispatcher: ReturnType<typeof createPinnedDispatcher> | undefined;
    if (!isAllowedPrivate(current, allow)) {
      try {
        dispatcher = createPinnedDispatcher(
          await resolvePinnedHostname(current.hostname, opts.lookupFn),
        );
      } catch (e) {
        if (e instanceof SsrFBlockedError) throw new UnfurlError(`blocked: ${e.message}`, 403);
        throw new UnfurlError(e instanceof Error ? e.message : "dns failed", 502);
      }
    }
    try {
      const res = await fetchImpl(current, {
        method: "GET",
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
        redirect: "manual",
        signal,
        ...(dispatcher ? { dispatcher } : {}),
      });
      const location = res.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(res.status) && location) {
        void res.body?.cancel().catch(() => {});
        current = new URL(location, current);
        continue;
      }
      const type = res.headers.get("content-type") ?? "";
      const body = /html|xml|text\/plain/i.test(type)
        ? await readCapped(res, opts.maxBytes ?? UNFURL_MAX_BYTES)
        : "";
      if (!body) void res.body?.cancel().catch(() => {});
      return { res, url: current, body };
    } catch (e) {
      if (e instanceof UnfurlError) throw e;
      const name = (e as { name?: string })?.name;
      throw new UnfurlError(
        name === "TimeoutError" || name === "AbortError" ? "timed out" : "fetch failed",
        504,
      );
    } finally {
      await closeDispatcher(dispatcher);
    }
  }
  throw new UnfurlError("too many redirects", 502);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16) || 32);
    if (k.startsWith("#")) return String.fromCodePoint(Number(k.slice(1)) || 32);
    return ENTITIES[k] ?? m;
  });
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? null) : null;
}

type HtmlMeta = Pick<UnfurlResult, "title" | "description" | "siteName" | "image" | "favicon">;

/** Pull preview metadata out of an HTML head. Pure. */
export function parseHtmlMeta(html: string, base: URL): HtmlMeta {
  const head = html.slice(0, 400_000);
  const metas = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
    const content = attr(tag, "content");
    if (key && content != null && !metas.has(key)) metas.set(key, decodeEntities(content).trim());
  }
  const abs = (v: string | null | undefined) => {
    if (!v) return null;
    try {
      const u = new URL(v, base);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  };
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  let favicon: string | null = null;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attr(m[0], "rel") ?? "").toLowerCase();
    if (/(^|\s)(icon|apple-touch-icon)(\s|$)/.test(rel)) {
      favicon = abs(attr(m[0], "href"));
      if (favicon) break;
    }
  }
  const clip = (s: string | null | undefined, n: number) => {
    const t = s ? decodeEntities(s).replace(/\s+/g, " ").trim() : "";
    return t ? (t.length > n ? `${t.slice(0, n - 1)}…` : t) : null;
  };
  return {
    title: clip(metas.get("og:title") ?? metas.get("twitter:title") ?? titleTag, 200),
    description: clip(
      metas.get("og:description") ?? metas.get("twitter:description") ?? metas.get("description"),
      400,
    ),
    siteName: clip(metas.get("og:site_name") ?? base.hostname.replace(/^www\./, ""), 80),
    image: abs(metas.get("og:image") ?? metas.get("og:image:url") ?? metas.get("twitter:image")),
    favicon: favicon ?? abs("/favicon.ico"),
  };
}

/** Would a browser let another origin frame this response? Pure. */
export function isFrameable(headers: Headers): boolean {
  const xfo = (headers.get("x-frame-options") ?? "").toLowerCase();
  if (/deny|sameorigin/.test(xfo)) return false;
  const csp = headers.get("content-security-policy") ?? "";
  const fa = /frame-ancestors([^;]*)/i.exec(csp);
  if (fa) {
    const v = fa[1]!.trim();
    if (!/(^|\s)\*(\s|$)/.test(v) && !/(^|\s)https?:(\s|$)/.test(v)) return false;
  }
  return true;
}

type CacheEntry<T> = { at: number; ttl: number; value: T | UnfurlError };
const UNFURL_CACHE = new Map<string, CacheEntry<UnfurlResult>>();
const READER_CACHE = new Map<string, CacheEntry<ReaderResult>>();
const CACHE_MAX = 300;

function cacheGet<T>(map: Map<string, CacheEntry<T>>, key: string): CacheEntry<T> | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > hit.ttl) {
    map.delete(key);
    return null;
  }
  return hit;
}
function cacheSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T | UnfurlError) {
  map.set(key, {
    at: Date.now(),
    ttl: value instanceof UnfurlError ? 5 * 60_000 : 60 * 60_000,
    value,
  });
  if (map.size > CACHE_MAX) map.delete(map.keys().next().value!);
}
export function _clearUnfurlCache() {
  UNFURL_CACHE.clear();
  READER_CACHE.clear();
}

export async function unfurlUrl(raw: string, opts: UnfurlOptions = {}): Promise<UnfurlResult> {
  const u = parseUnfurlUrl(raw);
  const hit = cacheGet(UNFURL_CACHE, u.href);
  if (hit) {
    if (hit.value instanceof UnfurlError) throw hit.value;
    return hit.value;
  }
  try {
    const { res, url, body } = await guardedFetch(u, opts);
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const meta: HtmlMeta =
      body && /html/.test(contentType)
        ? parseHtmlMeta(body, url)
        : {
            title: decodeURIComponent(url.pathname.split("/").pop() || url.hostname),
            description: null,
            siteName: url.hostname.replace(/^www\./, ""),
            image: contentType.startsWith("image/") ? url.href : null,
            favicon: new URL("/favicon.ico", url).href,
          };
    const result: UnfurlResult = {
      url: u.href,
      finalUrl: url.href,
      status: res.status,
      contentType,
      ...meta,
      frameable: isFrameable(res.headers),
    };
    cacheSet(UNFURL_CACHE, u.href, result);
    return result;
  } catch (e) {
    const err = e instanceof UnfurlError ? e : new UnfurlError(String(e), 502);
    cacheSet(UNFURL_CACHE, u.href, err);
    throw err;
  }
}

export type ReaderResult = {
  url: string;
  title: string | null;
  siteName: string | null;
  blocks: { tag: "h" | "p" | "li"; text: string }[];
};

/** Very small readability: main/article text as heading/paragraph/list blocks. Pure. */
export function extractReaderBlocks(html: string, max = 30_000): ReaderResult["blocks"] {
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style|noscript|template|svg|iframe|form|nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi,
      " ",
    );
  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(body);
  if (main) body = main[2]!;
  const blocks: ReaderResult["blocks"] = [];
  let total = 0;
  for (const m of body.matchAll(/<(h[1-4]|p|li|pre|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = decodeEntities(m[2]!.replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (text.length < 2) continue;
    const t = m[1]!.toLowerCase();
    blocks.push({ tag: t.startsWith("h") ? "h" : t === "li" ? "li" : "p", text });
    total += text.length;
    if (total > max) break;
  }
  return blocks;
}

export async function readerView(raw: string, opts: UnfurlOptions = {}): Promise<ReaderResult> {
  const u = parseUnfurlUrl(raw);
  const hit = cacheGet(READER_CACHE, u.href);
  if (hit) {
    if (hit.value instanceof UnfurlError) throw hit.value;
    return hit.value;
  }
  try {
    const { url, body } = await guardedFetch(u, { ...opts, maxBytes: 2 * 1024 * 1024 });
    const meta = body ? parseHtmlMeta(body, url) : null;
    const result: ReaderResult = {
      url: url.href,
      title: meta?.title ?? null,
      siteName: meta?.siteName ?? null,
      blocks: body ? extractReaderBlocks(body) : [],
    };
    cacheSet(READER_CACHE, u.href, result);
    return result;
  } catch (e) {
    const err = e instanceof UnfurlError ? e : new UnfurlError(String(e), 502);
    cacheSet(READER_CACHE, u.href, err);
    throw err;
  }
}

export async function handleChatUnfurlRequest(
  req: IncomingMessage,
  res: ServerResponse,
  opts: UnfurlOptions = {},
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://gateway.local");
  if (url.pathname !== CHAT_UNFURL_ROUTE && url.pathname !== CHAT_READER_ROUTE) return false;
  if (req.method !== "GET") {
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return true;
  }
  try {
    const target = url.searchParams.get("url") ?? "";
    const out =
      url.pathname === CHAT_UNFURL_ROUTE
        ? await unfurlUrl(target, opts)
        : await readerView(target, opts);
    sendJson(res, 200, { ok: true, ...out });
  } catch (e) {
    const err = e instanceof UnfurlError ? e : new UnfurlError("unfurl failed", 502);
    sendJson(res, err.status, { ok: false, error: err.message });
  }
  return true;
}
