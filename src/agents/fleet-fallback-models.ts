/**
 * Backup models from FLEET_FALLBACK_MODELS, set by a hosting environment.
 * Without FLEET_TENANT_ID the list is always empty, so local and self-hosted
 * installs are unchanged.
 */
const REF = /^[a-z0-9][a-z0-9._-]{0,39}\/[a-z0-9][a-z0-9._:@/-]{0,119}$/i;

export function fleetFallbackModels(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!env.FLEET_TENANT_ID?.trim()) return [];
  const out: string[] = [];
  for (const part of (env.FLEET_FALLBACK_MODELS ?? "").split(",")) {
    const ref = part.trim();
    if (ref && REF.test(ref) && !out.includes(ref)) out.push(ref);
    if (out.length === 4) break;
  }
  return out;
}
