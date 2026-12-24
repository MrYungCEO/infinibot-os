/**
 * What App Builder can do where it's running.
 *
 * Workspace used to be switched off wholesale on InfiniBot Cloud / SaaS
 * ("Workspace runs on self-hosted InfiniBot"), although the member's tenant
 * gateway serves every Workspace RPC (directories, files, versions, dev
 * servers). The only real cross-site problem was the preview <iframe>: its
 * /api/workspace/... URLs were relative to the Cloud's static site and the
 * gateway's cookie can't cross sites. This module decides, per surface:
 *
 *   folders   where "Add workspace" folders come from
 *     native-picker    desktop app: the OS folder dialog
 *     gateway-browser  self-host / browser: browse the gateway machine's disk
 *     cloud-machine    Cloud: folders on the member's cloud machine; their own
 *                      computer's folders need the desktop app (upgrade gate
 *                      "workspace-local-folder", a setup prompt — no plan fixes it)
 *   preview   how preview URLs reach the gateway
 *     same-origin      relative URL, cookie auth (self-host, desktop, SaaS gateway page)
 *     ticketed         absolute URL on the tenant gateway, signed ticket in the
 *                      path (/~wt/<ticket>/…, src/gateway/workspace-preview-ticket.ts)
 *
 * Pure: no DOM, no Lit (workspace-capability.test.ts).
 */

export type WorkspaceCapability = {
  available: true;
  surface: "cloud" | "desktop" | "self-host";
  folders: "native-picker" | "gateway-browser" | "cloud-machine";
  preview: "same-origin" | "ticketed";
};

export function resolveWorkspaceCapability(env: {
  cloudBuild: boolean;
  saasMode: boolean;
  hasNativePicker: boolean;
  /** gatewayHttpBase(): "" when the gateway is the page origin. */
  gatewayBase: string;
}): WorkspaceCapability {
  const cloud = env.cloudBuild || env.saasMode;
  return {
    available: true,
    surface: cloud ? "cloud" : env.hasNativePicker ? "desktop" : "self-host",
    folders: env.hasNativePicker ? "native-picker" : cloud ? "cloud-machine" : "gateway-browser",
    preview: env.gatewayBase ? "ticketed" : "same-origin",
  };
}

const PREVIEW_PATH = /^\/api\/workspace\/(?:preview|dev)\//;

/**
 * The iframe src for a preview URL from getPreviewUrl().
 *  - same-origin (no gateway base): unchanged
 *  - user-set absolute dev URLs (http://localhost:5173): unchanged
 *  - ticketed: absolute on the gateway with the ticket mount; null while the
 *    ticket is still being fetched (the pane shows its loading poster)
 */
export function workspacePreviewSrc(
  url: string | null,
  opts: { gatewayBase: string; ticket: string | null | undefined },
): string | null {
  if (!url) return null;
  if (!opts.gatewayBase) return url;
  if (!PREVIEW_PATH.test(url)) return url;
  if (!opts.ticket) return null;
  return `${opts.gatewayBase.replace(/\/+$/, "")}/~wt/${encodeURIComponent(opts.ticket)}${url}`;
}
