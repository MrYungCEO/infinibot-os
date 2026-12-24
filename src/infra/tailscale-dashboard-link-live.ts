/**
 * Read the live Tailscale dashboard link for THIS instance's config.
 *
 * One reader for `network.tailscale.dashboardLink` (gateway RPC) and the CLI
 * (`infinibot transfer receive` puts the same Tailscale addresses into the
 * pairing code that the Backup & Transfer page does). The URL policy itself is
 * pure and lives in ./tailscale-dashboard-link.ts.
 */
import { loadConfig, type InfinibotConfig } from "../config/config.js";
import { resolveGatewayPort } from "../config/paths.js";
import { resolveGatewayAuth } from "../gateway/auth.js";
import { isCloudSetupMode } from "../gateway/setup-status/registry.js";
import { buildDashboardLink, type DashboardLink } from "./tailscale-dashboard-link.js";
import { readRemoteStatus } from "./tailscale-remote.js";
import { pickPrimaryTailnetIPv4 } from "./tailnet.js";

export async function readLiveDashboardLink(
  opts: { cfg?: InfinibotConfig; port?: number } = {},
): Promise<{ link: DashboardLink; token: string | undefined }> {
  const cfg = opts.cfg ?? loadConfig();
  const gw = cfg.gateway ?? {};
  const cloud = isCloudSetupMode();
  const port = opts.port ?? resolveGatewayPort(cfg);
  const status = cloud ? null : await readRemoteStatus(port);
  const auth = resolveGatewayAuth({ authConfig: gw.auth, tailscaleMode: gw.tailscale?.mode });
  const link = buildDashboardLink({
    cloud,
    status,
    tailnetIPv4: cloud ? null : (pickPrimaryTailnetIPv4() ?? null),
    bind: gw.bind,
    customBindHost: gw.customBindHost,
    gatewayTls: gw.tls?.enabled === true,
    basePath: gw.controlUi?.basePath,
    auth: {
      mode: auth.mode,
      hasToken: Boolean(auth.token),
      allowTailscale: auth.allowTailscale,
    },
    allowInsecureAuth: gw.controlUi?.allowInsecureAuth === true,
  });
  return { link, token: auth.token };
}
