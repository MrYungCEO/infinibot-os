/**
 * `content.api` — the desktop / self-host side of the ONE content catalog.
 *
 * Courses, Resources, Learn (path, points, quizzes, projects, arcade) all live
 * behind InfiniBot Cloud's `/api/content/*` (served from the content store).
 * A hosted workspace calls it same-origin; a desktop / self-host control UI
 * calls this RPC and the gateway forwards the request to the Cloud with:
 *   - the signed-in InfiniBot account token (Authorization: Bearer), and
 *   - the install's older content-account credential, when one exists
 *     (x-ib-legacy-content-token) so members who linked before the one-product
 *     switch keep their access without a new sign-in step.
 * With neither, the request is anonymous: the free catalog + locked cards.
 *
 * There is NO user-visible linking step anywhere; this is plumbing only.
 */

import {
  readAccountCache,
  DEFAULT_CLOUD_URL,
  accountState,
} from "../../license/account-entitlements.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

/** Paths the proxy will forward (nothing else on the Cloud is reachable through it). */
const ALLOWED = [
  /^\/api\/content(\/|\?|$)/,
  /^\/api\/me\/entitlements$/,
  /^\/api\/plans(\?|$)/,
  /^\/api\/promo(\?|$)/,
  // Nudge caps served by the Cloud.
  /^\/api\/nudges\/config$/,
  // Welcome / checklist / cancel, same account-token auth.
  /^\/api\/retention\/(state|event|cancel)$/,
];
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const TIMEOUT_MS = 45_000;

export function cloudBase(env: NodeJS.ProcessEnv = process.env): string {
  let file: { cloudUrl?: string | null } = {};
  try {
    file = readAccountCache(env);
  } catch {
    /* no cache */
  }
  return (env.INFINIBOT_CLOUD_URL?.trim() || file.cloudUrl || DEFAULT_CLOUD_URL).replace(
    /\/+$/,
    "",
  );
}

export function contentPathAllowed(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length < 2048 &&
    !path.includes("..") &&
    ALLOWED.some((re) => re.test(path))
  );
}

export interface ContentProxyDeps {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  accountToken?: () => string | null;
  legacyToken?: () => Promise<string | null>;
}

function defaultAccountToken(env: NodeJS.ProcessEnv): string | null {
  try {
    const file = readAccountCache(env);
    const st = accountState(file.token);
    return st.state === "none" || st.state === "invalid" ? null : file.token;
  } catch {
    return null;
  }
}

async function defaultLegacyToken(): Promise<string | null> {
  try {
    return null;
  } catch {
    return null;
  }
}

export type ContentProxyResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; status: number; error: string; message: string };

export async function proxyContent(
  req: { path: string; method?: string; body?: unknown },
  deps: ContentProxyDeps = {},
): Promise<ContentProxyResult> {
  const env = deps.env ?? process.env;
  const method = (req.method ?? "GET").toUpperCase();
  if (!METHODS.has(method))
    return { ok: false, status: 400, error: "bad_method", message: "Unsupported method." };
  if (!contentPathAllowed(req.path))
    return {
      ok: false,
      status: 400,
      error: "bad_path",
      message: "Path is not part of the content API.",
    };
  const headers: Record<string, string> = {
    accept: "application/json",
    "x-infinibot-client": "gateway",
  };
  const acct = (deps.accountToken ?? (() => defaultAccountToken(env)))();
  if (acct) headers.authorization = `Bearer ${acct}`;
  const legacy = await (deps.legacyToken ?? defaultLegacyToken)();
  if (legacy) headers["x-ib-legacy-content-token"] = legacy;
  const hasBody = req.body !== undefined && method !== "GET";
  if (hasBody) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${cloudBase(env)}${req.path}`, {
      method,
      headers,
      ...(hasBody ? { body: JSON.stringify(req.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    return {
      ok: false,
      status: 0,
      error: "offline",
      message: `Cloud unreachable: ${(e as Error)?.message ?? e}`,
    };
  }
  let body: unknown = null;
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("json")) {
    try {
      body = await res.json();
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const b = (body ?? {}) as { error?: unknown; message?: unknown };
    return {
      ok: false,
      status: res.status,
      // Never the words "not found": the UI treats those as "RPC missing".
      error: typeof b.error === "string" ? b.error : `http_${res.status}`,
      message: typeof b.message === "string" ? b.message : `Content API answered ${res.status}.`,
    };
  }
  return { ok: true, status: res.status, body };
}

export const contentApiHandlers: GatewayRequestHandlers = {
  "content.api": async ({ params, respond }) => {
    const p = (params ?? {}) as { path?: unknown; method?: unknown; body?: unknown };
    if (!contentPathAllowed(p.path)) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "path must be a /api/content/* path"),
      );
      return;
    }
    const out = await proxyContent({
      path: p.path,
      method: typeof p.method === "string" ? p.method : "GET",
      body: p.body,
    });
    if (out.ok) respond(true, out.body);
    else
      respond(
        false,
        undefined,
        errorShape(
          out.status === 0 ? ErrorCodes.UNAVAILABLE : ErrorCodes.INVALID_REQUEST,
          `content_${out.error}: ${out.message}`,
        ),
      );
  },
};
