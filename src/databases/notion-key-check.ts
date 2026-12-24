/**
 * Live "is this Notion key actually good?" check.
 *
 * The "Notion connected" badge / setup card used to mean "an env var is
 * non-empty", so a revoked key showed "connected" while every Notion call
 * returned 401. This asks Notion (`GET /v1/users/me` — the cheapest call
 * every integration token may make) and caches the answer:
 *
 *   valid   — 200                       → cached 5 min
 *   invalid — 401 (unauthorized)        → cached 10 min (a new key is a new
 *             cache entry, so reconnecting is seen at once)
 *   unknown — timeout, network, 429, 5xx, other → cached 30 s and treated as
 *             "connected": a Notion outage or rate limit must not flip a
 *             working key to "reconnect".
 *
 * The cache is keyed by a SHA-256 prefix of the key, never the key itself,
 * and concurrent checks of the same key share one request. Any Notion call
 * that gets a 401 reports it through `noteNotionAuthFailure`, so the badge
 * follows real failures without waiting for the TTL.
 */

import { createHash } from "node:crypto";

import { resolveNotionApiKey, type NotionKeySource } from "./notion-config.js";

export type NotionKeyState = "valid" | "invalid" | "unknown";

/** Same codes the import wizard / change-DB modal / products UI already understand. */
export const NOTION_KEY_INVALID_CODE = "NOTION_AUTH_FAILED";
export const NOTION_NOT_CONNECTED_CODE = "NOT_CONFIGURED";
export const NOTION_KEY_INVALID_MESSAGE =
  "Your Notion key is invalid or revoked. Reconnect Notion to keep using it.";
export const NOTION_NOT_CONNECTED_MESSAGE = "Notion isn't connected yet. Connect Notion to use it.";

const TTL_MS: Record<NotionKeyState, number> = {
  valid: 5 * 60_000,
  invalid: 10 * 60_000,
  unknown: 30_000,
};
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_ENTRIES = 32;
const NOTION_ME_URL = "https://api.notion.com/v1/users/me";
const NOTION_VERSION = "2022-06-28";

type Entry = { state: NotionKeyState; at: number; status?: number };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();

export interface NotionKeyCheckDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  /** Skip the cache (still updates it). */
  fresh?: boolean;
}

function keyId(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function remember(id: string, entry: Entry): Entry {
  cache.delete(id);
  cache.set(id, entry);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  return entry;
}

/**
 * Is this HTTP status Notion's "this token is no good" answer? Only 401: a
 * 403 means a page/database wasn't shared with the integration, not a bad key.
 */
export function isNotionAuthStatus(status: number | undefined): boolean {
  return status === 401;
}

/** Pull a Notion HTTP status out of an error thrown by any of our Notion clients. */
export function notionErrorStatus(err: unknown): number | undefined {
  const e = err as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
  for (const v of [e?.status, e?.statusCode]) if (typeof v === "number") return v;
  if (e?.code === "unauthorized") return 401;
  const m = String(e?.message ?? err ?? "").match(/Notion(?: API)?(?: error)?[^0-9]{0,12}(\d{3})/i);
  if (m) return Number(m[1]);
  if (
    /\bunauthorized\b|API token is invalid|invalid_token|invalid api token/i.test(
      String(e?.message ?? ""),
    )
  )
    return 401;
  return undefined;
}

/** A Notion call got 401/403 with `key`: mark it invalid right away. */
export function noteNotionAuthFailure(key: string | null | undefined, now = Date.now()): void {
  if (!key) return;
  remember(keyId(key), { state: "invalid", at: now, status: 401 });
}

/** True when `err` is a Notion auth failure (and records it against `key`). */
export function isNotionAuthError(err: unknown, key?: string | null): boolean {
  const bad = isNotionAuthStatus(notionErrorStatus(err));
  if (bad) noteNotionAuthFailure(key);
  return bad;
}

/** Drop every cached verdict (tests; also safe to call after a key change). */
export function clearNotionKeyCheckCache(): void {
  cache.clear();
  inflight.clear();
}

/** Ask Notion whether `key` works. Never throws. */
export async function checkNotionKey(
  key: string,
  deps: NotionKeyCheckDeps = {},
): Promise<NotionKeyState> {
  const now = deps.now ?? Date.now;
  const id = keyId(key);
  const hit = cache.get(id);
  if (!deps.fresh && hit && now() - hit.at < TTL_MS[hit.state]) return hit.state;
  const running = inflight.get(id);
  if (running) return (await running).state;
  const p = (async (): Promise<Entry> => {
    const fetchImpl = deps.fetchImpl ?? fetch;
    try {
      const res = await fetchImpl(NOTION_ME_URL, {
        method: "GET",
        headers: { Authorization: `Bearer ${key}`, "Notion-Version": NOTION_VERSION },
        signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      // Drain the body so the socket is reused; its content is not needed.
      await res.text().catch(() => "");
      const state: NotionKeyState = res.ok
        ? "valid"
        : isNotionAuthStatus(res.status)
          ? "invalid"
          : "unknown";
      return remember(id, { state, at: now(), status: res.status });
    } catch {
      return remember(id, { state: "unknown", at: now() });
    }
  })();
  inflight.set(id, p);
  try {
    return (await p).state;
  } finally {
    inflight.delete(id);
  }
}

export interface NotionConnectionStatus {
  /** A key is saved/resolvable at all. */
  configured: boolean;
  /** Live verdict; "missing" when nothing is configured. */
  state: NotionKeyState | "missing";
  /** Where the key came from (never the key). */
  source: NotionKeySource | null;
  /** Usable = configured and not known-bad (unknown counts as usable). */
  connected: boolean;
  /** Needs the person to (re)connect: missing or invalid. */
  needsReconnect: boolean;
  code?: typeof NOTION_KEY_INVALID_CODE | typeof NOTION_NOT_CONNECTED_CODE;
  message?: string;
}

/** The resolved key + its live verdict, in one place for the badge, cards and RPCs. */
export async function notionConnectionStatus(
  deps: NotionKeyCheckDeps & { resolve?: typeof resolveNotionApiKey } = {},
): Promise<NotionConnectionStatus> {
  const resolved = (deps.resolve ?? resolveNotionApiKey)();
  if (!resolved) {
    return {
      configured: false,
      state: "missing",
      source: null,
      connected: false,
      needsReconnect: true,
      code: NOTION_NOT_CONNECTED_CODE,
      message: NOTION_NOT_CONNECTED_MESSAGE,
    };
  }
  const state = await checkNotionKey(resolved.key, deps);
  const invalid = state === "invalid";
  return {
    configured: true,
    state,
    source: resolved.source,
    connected: !invalid,
    needsReconnect: invalid,
    ...(invalid ? { code: NOTION_KEY_INVALID_CODE, message: NOTION_KEY_INVALID_MESSAGE } : {}),
  };
}

/** Error carrying a stable code the UI turns into the Reconnect state. */
export class NotionKeyError extends Error {
  readonly code: typeof NOTION_KEY_INVALID_CODE | typeof NOTION_NOT_CONNECTED_CODE;
  constructor(code: typeof NOTION_KEY_INVALID_CODE | typeof NOTION_NOT_CONNECTED_CODE) {
    super(
      code === NOTION_KEY_INVALID_CODE ? NOTION_KEY_INVALID_MESSAGE : NOTION_NOT_CONNECTED_MESSAGE,
    );
    this.code = code;
    this.name = "NotionKeyError";
  }
}

/** Map any Notion failure to the gateway error shape (code + safe message). */
export function notionRpcError(
  err: unknown,
  key?: string | null,
): { code: string; message: string } {
  if (err instanceof NotionKeyError) return { code: err.code, message: err.message };
  if (isNotionAuthError(err, key)) {
    return { code: NOTION_KEY_INVALID_CODE, message: NOTION_KEY_INVALID_MESSAGE };
  }
  return { code: "INTERNAL_ERROR", message: String((err as Error)?.message ?? err) };
}
