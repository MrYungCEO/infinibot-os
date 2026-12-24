/** HTTP transport for replica exchanges (no gateway deps — also bundled into the standalone agent). */

import zlib from "node:zlib";
import type { ExchangeRequest, ExchangeResponse } from "./types.js";

/** ws://host:port/federation → http://host:port/federation/replica/exchange */
export function exchangeUrlFromMasterUrl(masterUrl: string): string {
  const u = new URL(masterUrl);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = "/federation/replica/exchange";
  u.search = "";
  return u.toString();
}

export async function postExchange(
  url: string,
  token: unknown,
  req: ExchangeRequest,
  timeoutMs = 300_000,
): Promise<ExchangeResponse> {
  const body = zlib.gzipSync(Buffer.from(JSON.stringify(req)));
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
      "Accept-Encoding": "gzip",
      "X-Infinibot-Satellite-Token": Buffer.from(JSON.stringify(token)).toString("base64"),
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`exchange HTTP ${res.status}`);
  }
  if (!res.ok)
    throw new Error(`exchange HTTP ${res.status}: ${(parsed as { error?: string })?.error ?? ""}`);
  return parsed as ExchangeResponse;
}
