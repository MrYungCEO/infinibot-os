/**
 * Satellite UI auth — lets a paired satellite's desktop app show the MASTER's
 * control UI (same data as opening the master's Tailscale link).
 *
 * The satellite app runs a loopback reverse proxy (electron/master-proxy.js)
 * so the page is a browser secure context, and stamps every proxied request
 * with the satellite's signed device credential in
 * `x-infinibot-satellite-token` (base64 JSON, same header the replica sync
 * uses). The browser itself cannot set that header, and the proxy strips any
 * copy a page tries to send.
 *
 * A valid, non-revoked credential stands in for per-browser device pairing,
 * exactly like the `*.ts.net` shared-auth bypass: the connection still has to
 * pass the gateway password/token check. The credential alone never
 * authenticates anything.
 */
import type { IncomingMessage } from "node:http";
import { getFederationHub } from "./hub.js";

export const SATELLITE_TOKEN_HEADER = "x-infinibot-satellite-token";

export function parseSatelliteTokenHeader(raw: unknown): unknown {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return JSON.parse(Buffer.from(value.trim(), "base64").toString("utf-8"));
  } catch {
    return null;
  }
}

/** The authenticated satellite id behind a proxied UI request, or null. */
export function authenticateSatelliteUiRequest(
  req: Pick<IncomingMessage, "headers"> | undefined,
  hub: { authenticateSatelliteToken(token: unknown): string | null } | null = getFederationHub(),
): string | null {
  if (!req || !hub) return null;
  const token = parseSatelliteTokenHeader(req.headers?.[SATELLITE_TOKEN_HEADER]);
  if (!token) return null;
  try {
    return hub.authenticateSatelliteToken(token);
  } catch {
    return null;
  }
}
