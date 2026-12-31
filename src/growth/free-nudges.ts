// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
// A self-hosted install has no plans, so nothing is ever nudged.
import { DEFAULT_NUDGE_CONFIG } from "../open-core/hosted-compat/plans/free-nudges.js";

export type NudgePrefs = { learningTips?: boolean; cliFirstRunAt?: number };
export function readNudgePrefs(..._a: unknown[]): NudgePrefs {
  return { learningTips: false };
}
export function writeNudgePrefs(p: NudgePrefs, ..._a: unknown[]): NudgePrefs {
  return { learningTips: false, ...p };
}
export function freeStatus(..._a: unknown[]): any {
  return {
    config: DEFAULT_NUDGE_CONFIG,
    learningTips: false,
    owner: true,
    free: false,
    plan: "self-hosted",
  };
}
export function courseTipForTurn(..._a: unknown[]): any {
  return null;
}
