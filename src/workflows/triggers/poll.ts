/**
 * Poll API trigger: call an external HTTP API, extract an items array, and
 * work out which items are NEW (n8n "new item" semantics, persisted state).
 *
 * SSRF guard: every request (and every redirect hop) resolves the hostname
 * through src/infra/net/ssrf.ts and pins the connection to the vetted
 * addresses. Private / loopback / link-local targets are refused unless the
 * hostname is listed in `hooks.workflowTriggers.allowPrivatePollHosts`.
 */

import { createHash } from "node:crypto";

import {
  closeDispatcher,
  createPinnedDispatcher,
  resolvePinnedHostname,
  SsrFBlockedError,
} from "../../infra/net/ssrf.js";
import { getPath } from "./conditions.js";
import type { TriggerSecretStore } from "./secrets.js";
import { REDACTED } from "./secrets.js";
import type { PollTriggerConfig } from "./types.js";

export const POLL_MIN_INTERVAL_SECONDS = 60;
export const POLL_DEFAULT_INTERVAL_SECONDS = 300;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;

export interface PollResponse {
  status: number;
  ok: boolean;
  contentType: string;
  body: unknown;
  items: unknown[];
  /** Request as sent, with credentials redacted (for the UI test panel). */
  request: { method: string; url: string; headers: Record<string, string> };
}

export type FetchLike = (
  url: URL,
  init: RequestInit & { dispatcher?: unknown },
) => Promise<Response>;

export interface PollRequestOptions {
  secrets: TriggerSecretStore;
  /** Hostnames allowed to resolve to private ranges ("*" = any). */
  allowPrivateHosts?: string[];
  fetchImpl?: FetchLike;
  /** Test hook: skip DNS resolution (still blocks literal private IPs). */
  lookupFn?: Parameters<typeof resolvePinnedHostname>[1];
}

function isAllowedPrivate(hostname: string, allow: string[] | undefined): boolean {
  if (!allow || allow.length === 0) return false;
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return allow.some((a) => a === "*" || a.toLowerCase() === h);
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error(`response exceeds ${MAX_RESPONSE_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Build the request (URL + headers) with credentials applied from the vault. */
async function buildRequest(
  config: PollTriggerConfig,
  secrets: TriggerSecretStore,
): Promise<{
  url: URL;
  headers: Record<string, string>;
  redacted: Record<string, string>;
  redactedUrl: string;
}> {
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    throw new Error("poll URL is not a valid absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("poll URL must be http or https");
  }
  const headers: Record<string, string> = { accept: "application/json", ...(config.headers ?? {}) };
  const redacted: Record<string, string> = { ...headers };
  let redactedUrl = url.toString();
  if (config.auth !== "none") {
    const secret = config.secretRef ? await secrets.get(config.secretRef) : undefined;
    if (!secret) throw new Error("poll credential is not configured");
    switch (config.auth) {
      case "bearer":
        headers.authorization = `Bearer ${secret}`;
        redacted.authorization = `Bearer ${REDACTED}`;
        break;
      case "api_key_header": {
        const name = (config.authName || "x-api-key").toLowerCase();
        headers[name] = secret;
        redacted[name] = REDACTED;
        break;
      }
      case "api_key_query": {
        const name = config.authName || "api_key";
        url.searchParams.set(name, secret);
        const shown = new URL(url.toString());
        shown.searchParams.set(name, REDACTED);
        redactedUrl = shown.toString();
        break;
      }
      case "basic": {
        const token = Buffer.from(`${config.username ?? ""}:${secret}`).toString("base64");
        headers.authorization = `Basic ${token}`;
        redacted.authorization = `Basic ${REDACTED}`;
        break;
      }
    }
  }
  if (
    config.method === "POST" &&
    config.body &&
    !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")
  ) {
    headers["content-type"] = "application/json";
    redacted["content-type"] = "application/json";
  }
  return { url, headers, redacted, redactedUrl };
}

/** Extract the items array from a response body. Non-array → single-item list. */
export function extractItems(body: unknown, itemsPath?: string): unknown[] {
  const target = itemsPath?.trim() ? getPath(body, itemsPath.trim()) : body;
  if (Array.isArray(target)) return target;
  if (target === undefined || target === null) return [];
  return [target];
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const keys = Object.keys(v as object).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

/** Dedupe key for an item: `id:<value>` from the id field, or `h:<sha256>` of the item. */
export function itemKey(
  item: unknown,
  config: Pick<PollTriggerConfig, "dedupe" | "idField">,
): string {
  if (config.dedupe === "id") {
    const v = getPath(item, config.idField?.trim() || "id");
    if (v !== undefined && v !== null && v !== "") return `id:${String(v)}`;
  }
  return `h:${createHash("sha256").update(stableStringify(item)).digest("hex").slice(0, 32)}`;
}

/** Perform one poll request (SSRF-guarded). */
export async function executePollRequest(
  config: PollTriggerConfig,
  opts: PollRequestOptions,
): Promise<PollResponse> {
  const { url, headers, redacted, redactedUrl } = await buildRequest(config, opts.secrets);
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((u, init) => fetch(u, init as RequestInit));
  const method = config.method === "POST" ? "POST" : "GET";
  let current = url;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new Error("redirect to a non-http URL refused");
    }
    let dispatcher: ReturnType<typeof createPinnedDispatcher> | undefined;
    if (!isAllowedPrivate(current.hostname, opts.allowPrivateHosts)) {
      try {
        dispatcher = createPinnedDispatcher(
          await resolvePinnedHostname(current.hostname, opts.lookupFn),
        );
      } catch (e) {
        if (e instanceof SsrFBlockedError) {
          throw new SsrFBlockedError(
            `${e.message} (add the host to hooks.workflowTriggers.allowPrivatePollHosts to allow it)`,
          );
        }
        throw e;
      }
    }
    try {
      const res = await fetchImpl(current, {
        method,
        headers,
        body: method === "POST" ? config.body : undefined,
        redirect: "manual",
        signal,
        ...(dispatcher ? { dispatcher } : {}),
      });
      const location = res.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(res.status) && location) {
        void res.body?.cancel();
        const next = new URL(location, current);
        // Never forward credentials to another origin.
        if (next.origin !== current.origin) {
          delete headers.authorization;
          if (config.auth === "api_key_header")
            delete headers[(config.authName || "x-api-key").toLowerCase()];
        }
        current = next;
        continue;
      }
      const contentType = res.headers.get("content-type") ?? "";
      const text = await readCapped(res);
      let body: unknown = text;
      if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }
      return {
        status: res.status,
        ok: res.ok,
        contentType,
        body,
        items: res.ok ? extractItems(body, config.itemsPath) : [],
        request: { method, url: redactedUrl, headers: redacted },
      };
    } finally {
      await closeDispatcher(dispatcher);
    }
  }
  throw new Error(`too many redirects (limit ${MAX_REDIRECTS})`);
}
