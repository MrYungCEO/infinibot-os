/**
 * Plain-language outbound network errors, plus a small "test connection" probe.
 *
 * `fetch` (undici) throws `TypeError("fetch failed")` and hides the real reason
 * in `err.cause` (ENOTFOUND, EAI_AGAIN, ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT…);
 * an AbortSignal timeout throws a DOMException named "TimeoutError". Surfaces
 * that only said "Couldn't reach X." gave the user (and support) nothing to act
 * on. This module turns any of those into a stable `kind` + a short sentence,
 * never including the URL (some checks carry the key in the URL).
 */

export type NetworkErrorKind =
  | "dns"
  | "timeout"
  | "refused"
  | "reset"
  | "unreachable"
  | "tls"
  | "aborted"
  | "unknown";

export interface NetworkErrorInfo {
  kind: NetworkErrorKind;
  /** Low-level code when known (EAI_AGAIN, ECONNRESET, UND_ERR_CONNECT_TIMEOUT…). */
  code?: string;
  /** One short sentence, safe to show to the user (no URL, no key). */
  hint: string;
}

const KIND_BY_CODE: Record<string, NetworkErrorKind> = {
  ENOTFOUND: "dns",
  EAI_AGAIN: "dns",
  EAI_FAIL: "dns",
  EAI_NONAME: "dns",
  ETIMEDOUT: "timeout",
  UND_ERR_CONNECT_TIMEOUT: "timeout",
  UND_ERR_HEADERS_TIMEOUT: "timeout",
  UND_ERR_BODY_TIMEOUT: "timeout",
  ECONNREFUSED: "refused",
  ECONNRESET: "reset",
  EPIPE: "reset",
  UND_ERR_SOCKET: "reset",
  UND_ERR_CLOSED: "reset",
  ENETUNREACH: "unreachable",
  EHOSTUNREACH: "unreachable",
  ENETDOWN: "unreachable",
  EADDRNOTAVAIL: "unreachable",
  CERT_HAS_EXPIRED: "tls",
  DEPTH_ZERO_SELF_SIGNED_CERT: "tls",
  SELF_SIGNED_CERT_IN_CHAIN: "tls",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "tls",
  ERR_TLS_CERT_ALTNAME_INVALID: "tls",
};

const HINTS: Record<NetworkErrorKind, string> = {
  dns: "its address could not be looked up (DNS)",
  timeout: "the connection timed out",
  refused: "the connection was refused",
  reset: "the connection was dropped",
  unreachable: "the network route is unavailable",
  tls: "the secure (TLS) connection could not be verified",
  aborted: "the request was cancelled",
  unknown: "the request failed before a response arrived",
};

function readCode(err: unknown): string | undefined {
  // Walk err → err.cause → AggregateError.errors[0]: undici nests the socket
  // error, and Happy Eyeballs (autoSelectFamily) wraps per-address failures.
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur && typeof cur === "object"; depth += 1) {
    const rec = cur as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof rec.code === "string" && rec.code) return rec.code;
    if (Array.isArray(rec.errors) && rec.errors.length > 0) {
      cur = rec.errors[0];
      continue;
    }
    cur = rec.cause;
  }
  return undefined;
}

export function classifyNetworkError(err: unknown): NetworkErrorInfo {
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "TimeoutError")
    return { kind: "timeout", code: "TimeoutError", hint: HINTS.timeout };
  const code = readCode(err);
  if (code && KIND_BY_CODE[code]) {
    const kind = KIND_BY_CODE[code];
    return { kind, code, hint: HINTS[kind] };
  }
  if (name === "AbortError") return { kind: "aborted", code: "AbortError", hint: HINTS.aborted };
  if (code && /CERT|TLS|SSL/i.test(code)) return { kind: "tls", code, hint: HINTS.tls };
  return { kind: "unknown", ...(code ? { code } : {}), hint: HINTS.unknown };
}

/** "Couldn't reach OpenAI: the connection timed out (TimeoutError)." */
export function describeNetworkError(label: string, err: unknown): string {
  const info = classifyNetworkError(err);
  const code = info.code ? ` (${info.code})` : "";
  return `Couldn't reach ${label}: ${info.hint}${code}. Use "Test connection" to check this workspace's internet access.`;
}

// ── Test connection ─────────────────────────────────────────────────────────

export interface ConnectivityTarget {
  label: string;
  url: string;
}

export interface ConnectivityResult {
  label: string;
  host: string;
  ok: boolean;
  /** HTTP status when a response arrived (any status proves the network path works). */
  status?: number;
  ms: number;
  kind?: NetworkErrorKind;
  code?: string;
  hint?: string;
}

/**
 * Public, unauthenticated endpoints: any HTTP answer (even 401/404) proves DNS,
 * routing and TLS work from this process. No keys are sent.
 */
export const DEFAULT_CONNECTIVITY_TARGETS: ConnectivityTarget[] = [
  { label: "OpenAI", url: "https://api.openai.com/v1/models" },
  { label: "Anthropic", url: "https://api.anthropic.com/v1/models" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1/models" },
  { label: "Google AI", url: "https://generativelanguage.googleapis.com/" },
  { label: "Discord", url: "https://discord.com/api/v10/gateway" },
  { label: "Telegram", url: "https://api.telegram.org/" },
  { label: "Slack", url: "https://slack.com/api/api.test" },
  { label: "GitHub", url: "https://api.github.com/" },
];

export async function testOutboundConnectivity(
  targets: ConnectivityTarget[] = DEFAULT_CONNECTIVITY_TARGETS,
  opts?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<{ ok: boolean; reachable: number; total: number; results: ConnectivityResult[] }> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const timeoutMs = opts?.timeoutMs ?? 8_000;
  const results = await Promise.all(
    targets.map(async ({ label, url }): Promise<ConnectivityResult> => {
      const host = new URL(url).host;
      const started = Date.now();
      try {
        const res = await fetchImpl(url, {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        await res.body?.cancel().catch(() => undefined);
        return { label, host, ok: true, status: res.status, ms: Date.now() - started };
      } catch (err) {
        const info = classifyNetworkError(err);
        return {
          label,
          host,
          ok: false,
          ms: Date.now() - started,
          kind: info.kind,
          ...(info.code ? { code: info.code } : {}),
          hint: info.hint,
        };
      }
    }),
  );
  const reachable = results.filter((r) => r.ok).length;
  return { ok: reachable === results.length, reachable, total: results.length, results };
}
