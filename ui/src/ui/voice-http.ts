/**
 * Resilient POSTs for the browser voice routes (/api/voice/stt, /api/voice/tts).
 *
 * A voice request is short and its body (the recorded utterance / the reply
 * sentence) is still in memory, so a transport drop is worth one resend
 * instead of losing what the user said. Two drops were seen on the owner's
 * machine (2026-11-04):
 *
 *  - Chrome aborts in-flight requests with net::ERR_NETWORK_CHANGED whenever
 *    the host's interfaces change (Docker veth churn from a crash-looping
 *    container, IPv6 address refreshes). fetch rejects with a TypeError
 *    ("Failed to fetch") — the utterance was lost.
 *  - `tailscale serve` reuses a keep-alive connection the gateway already
 *    closed → "connection reset by peer" → an empty-body 502.
 *
 * Only those are retried: a gateway answer with a JSON error (model missing,
 * GPU busy, auth) is real and goes straight back to the caller.
 */

export type VoiceRetryReason = "network" | "gateway";

export type VoiceFetchOptions = {
  signal?: AbortSignal;
  /** Resends after the first try (default 1). */
  retries?: number;
  /** Pause before a resend (default 250 ms). */
  backoffMs?: number;
  onRetry?: (reason: VoiceRetryReason, detail: string) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/** Proxy statuses that mean "the request never reached a gateway handler". */
const PROXY_STATUSES = new Set([502, 504]);

function isAbort(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === "AbortError";
}

/** POST `url` with `makeInit()` (called again for each try), retrying transport drops. */
export async function voiceFetch(url: string, makeInit: () => RequestInit, opts: VoiceFetchOptions = {}): Promise<Response> {
  const doFetch = opts.fetchImpl ?? fetch;
  const retries = opts.retries ?? 1;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(url, { ...makeInit(), signal: opts.signal });
    } catch (err) {
      if (isAbort(err, opts.signal) || attempt >= retries) throw err;
      opts.onRetry?.("network", err instanceof Error ? err.message : String(err));
      await sleep(opts.backoffMs ?? 250);
      continue;
    }
    if (PROXY_STATUSES.has(res.status) && attempt < retries) {
      // A proxy-made 502/504 has no gateway JSON body; the gateway's own
      // upstream errors (Speaches down …) are JSON and are not retried.
      const body = await res.clone().text().catch(() => "");
      if (!looksLikeJson(body)) {
        opts.onRetry?.("gateway", `HTTP ${res.status}`);
        await sleep(opts.backoffMs ?? 250);
        continue;
      }
    }
    return res;
  }
}

function looksLikeJson(body: string): boolean {
  const t = body.trim();
  return t.startsWith("{") || t.startsWith("[");
}

/**
 * A readable message from a voice-route error body: `{error: "…"}`,
 * `{error: {message, reason}}` (gateway auth) or `{detail: "…"}` (Speaches).
 */
export function voiceErrorText(data: unknown, fallback: string): string {
  if (!data || typeof data !== "object") return fallback;
  const d = data as { error?: unknown; detail?: unknown };
  const e = d.error ?? d.detail;
  if (typeof e === "string" && e) return e;
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; reason?: unknown; type?: unknown };
    const m = [o.message, o.reason, o.type].find((x) => typeof x === "string" && x) as string | undefined;
    if (m) {
      if (o.type === "unauthorized" || /unauthori[sz]ed/i.test(m)) return `not signed in to the gateway (401${typeof o.reason === "string" ? `: ${o.reason}` : ""})`;
      return m;
    }
  }
  return fallback;
}

/** "Failed to fetch" → something a person can act on. */
export function voiceNetworkText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed|network ?changed/i.test(msg)) {
    return "the request to the gateway was dropped (network changed or the gateway restarted)";
  }
  return msg;
}
