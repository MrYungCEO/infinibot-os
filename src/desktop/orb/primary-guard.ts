/**
 * Only the PRIMARY gateway may own the owner's desktop hotkeys / orb shell.
 * Side/test gateways (other ports, started by agents from worktrees) used to
 * bind SUPER+SPACE / SUPER+SHIFT+X to their own orb-shell + config; Hyprland
 * kept those binds, so the hotkey launched stale unauthenticated orbs.
 */

export const DEFAULT_PRIMARY_PORT = 18789;

export function resolveRunningPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.INFINIBOT_GATEWAY_PORT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PRIMARY_PORT;
}

export function resolvePrimaryPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.INFINIBOT_PRIMARY_GATEWAY_PORT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PRIMARY_PORT;
}

const truthy = (v: string | undefined) => /^(1|true|yes|on)$/i.test((v ?? "").trim());

/**
 * Kill switch INFINIBOT_DISABLE_DESKTOP_ORB=1 always wins. Otherwise the
 * gateway must run on the primary port, or the operator must force-enable it
 * with INFINIBOT_ENABLE_DESKTOP_ORB=1 (the settings file is shared state, so
 * `enabled: true` alone never makes a side gateway primary).
 */
export function isPrimaryOrbGateway(env: NodeJS.ProcessEnv = process.env): boolean {
  if (truthy(env.INFINIBOT_DISABLE_DESKTOP_ORB)) return false;
  if (truthy(env.INFINIBOT_ENABLE_DESKTOP_ORB)) return true;
  return resolveRunningPort(env) === resolvePrimaryPort(env);
}

/** Hyprland rows (`hyprctl -j binds`) that launch some orb-shell for our two combos. */
export function isOrbShellBind(
  b: { arg?: string; dispatcher?: string },
  marker = "orb-shell.py",
): boolean {
  return String(b.arg ?? "").includes(marker);
}
