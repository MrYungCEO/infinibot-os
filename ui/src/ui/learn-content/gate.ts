import { SUITE_PRICING_URL } from "../cloud/upgrade.js";

/** Open the unified Suite Pro checkout / pricing page (InfiniBot + RoboVoice + FlyPic). */
export function startUpgrade(_plan: string, _from: string): boolean {
  window.open(SUITE_PRICING_URL, "_blank", "noopener,noreferrer");
  return true;
}
