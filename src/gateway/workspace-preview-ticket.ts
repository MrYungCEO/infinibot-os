/**
 * Ticketed workspace previews for the hosted cloud.
 *
 * On InfiniBot Cloud the control UI is a static site on another origin than the
 * member's tenant gateway, so the Workspace preview <iframe> can carry neither
 * the Clerk Bearer nor the (SameSite) session cookie. Same problem the
 * Documents originals solved with a signed, expiring, tenant-bound ticket
 * (server-documents-http.ts). An iframe page also loads its own CSS / JS /
 * images, and those requests can't carry a `?t=` query, so here the ticket is
 * a PATH mount instead:
 *
 *   /~wt/<ticket>/api/workspace/preview/<id>/<rel>   (static HTML preview)
 *   /~wt/<ticket>/api/workspace/dev/<id>/<path>      (dev-server proxy)
 *
 * Relative sub-resources inherit the mount automatically; the dev proxy
 * rewrites root-absolute paths onto it (preview-proxy.ts, `mount`).
 *
 * Hosted fleet only (FLEET_TENANT_ID), GET/HEAD only, workspace preview paths
 * only. Self-host is unchanged: same origin, the session cookie covers it.
 */
import type { IncomingMessage } from "node:http";

import { verifyDocumentsTicket } from "./server-documents-http.js";

export const WORKSPACE_TICKET_MOUNT = "/~wt/";

const INNER_PREFIXES = [
  "/api/workspace/preview/",
  "/api/workspace/dev/",
  "/api/workspace/forge/",
  "/api/workspace/library/",
] as const;

const MOUNT_KEY = Symbol.for("infinibot.workspaceTicketMount");

export type UnwrappedWorkspaceTicket = {
  /** The request URL without the ticket mount (what the handlers route on). */
  url: string;
  /** "/~wt/<ticket>" — prepended to rewritten absolute preview paths. */
  mount: string;
};

/**
 * Strip and verify a ticket mount. Returns null when the URL has no mount, the
 * request isn't a hosted-fleet GET/HEAD of a workspace preview path, or the
 * ticket is invalid / expired.
 */
export function unwrapWorkspaceTicketUrl(
  rawUrl: string | undefined,
  method: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): UnwrappedWorkspaceTicket | null {
  if (!rawUrl || !rawUrl.startsWith(WORKSPACE_TICKET_MOUNT)) return null;
  if (!env.FLEET_TENANT_ID?.trim()) return null;
  const m = (method ?? "GET").toUpperCase();
  if (m !== "GET" && m !== "HEAD") return null;
  const rest = rawUrl.slice(WORKSPACE_TICKET_MOUNT.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  let ticket: string;
  try {
    ticket = decodeURIComponent(rest.slice(0, slash));
  } catch {
    return null;
  }
  const url = rest.slice(slash);
  if (!INNER_PREFIXES.some((p) => url.startsWith(p))) return null;
  // No traversal out of the preview routes through the mount.
  if (/(^|\/)\.\.(\/|$)/.test(url.split("?")[0] ?? "")) return null;
  if (!verifyDocumentsTicket(ticket)?.u) return null;
  return {
    url,
    mount: `${WORKSPACE_TICKET_MOUNT}${encodeURIComponent(ticket)}`.replace(/\/$/, ""),
  };
}

/** Remember the mount on the request so the preview proxy can rewrite onto it. */
export function setWorkspaceTicketMount(req: IncomingMessage, mount: string): void {
  (req as unknown as Record<symbol, string>)[MOUNT_KEY] = mount;
}

/** The mount the request arrived on ("" for a normal same-origin request). */
export function workspaceTicketMountOf(req: IncomingMessage): string {
  return (req as unknown as Record<symbol, string | undefined>)[MOUNT_KEY] ?? "";
}
