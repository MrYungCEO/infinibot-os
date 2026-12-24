/** Which plugins are paid: not part of the open-source build. */
export type PluginTier = "free" | "pro";
const PAID: ReadonlySet<string> = new Set(["infinitrade", "solatrix", "omniclinic", "droid-swarm", "infinicode", "products", "flypic"]);
export function pluginTier(id: string, hint?: { paid?: boolean; firstParty?: boolean }): PluginTier {
  return PAID.has(id) || (hint?.paid && hint.firstParty) ? "pro" : "free";
}
