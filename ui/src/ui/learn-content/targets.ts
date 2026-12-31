/** Which plugins require Suite Pro ($49/mo · InfiniBot + RoboVoice + FlyPic). */
export type PluginTier = "free" | "pro";
const PAID: ReadonlySet<string> = new Set([
  "business-agency",
  "content-studio",
  "community-manager",
  "canvas-library",
  "discipline",
  "solidcraft",
  "infinitrade",
  "solatrix",
  "omniclinic",
  "droid-swarm",
  "infinicode",
  "products",
  "flypic",
]);
export function pluginTier(id: string, hint?: { paid?: boolean; firstParty?: boolean }): PluginTier {
  return PAID.has(id) || (hint?.paid && hint.firstParty) ? "pro" : "free";
}
