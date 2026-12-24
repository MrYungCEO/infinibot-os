// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
// Self-hosted: there is no hosted account to link.
export type AccountState = any;
export const DEFAULT_CLOUD_URL = "";
export function readAccountCache(_env?: NodeJS.ProcessEnv): any {
  return { session: null, token: null, cloudUrl: "" };
}
export function accountState(..._a: unknown[]): any {
  return { state: "none", entitlements: null, email: null };
}
export function currentAccountEntitlements(): any {
  return { linked: false, state: "none" };
}
export async function linkAccount(..._a: unknown[]): Promise<any> {
  return { ok: false, error: "not available in the open-source build" };
}
export async function refreshAccountEntitlements(): Promise<any> {
  return { ok: false };
}
export function startAccountEntitlementSync(..._a: unknown[]): any {
  return null;
}
export function unlinkAccount(): void {}
export function accountAllowsPlugin(
  ..._a: unknown[]
): { state: "valid" | "grace"; source: string; graceEndsAt?: string | number | null } | null {
  return null;
}
export function __setAccountEntitlementPublicKeyForTests(..._a: unknown[]): void {}
