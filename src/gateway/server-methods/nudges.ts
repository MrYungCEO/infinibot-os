/**
 * Plan nudges — the desktop / npm / self-host side:
 *
 *   nudges.config     → { config, learningTips, owner, free, plan } — the caps this machine
 *                       honors (~/.infinibot/free-nudges.json, src/growth/free-nudges.ts).
 *                       The UI turns every Starter nudge off when `owner` or `!free`.
 *   nudges.prefs.set  { learningTips?: boolean } → the Settings toggle ("Show learning tips"),
 *                       shared with the agent's course tip and the CLI.
 */
import { loadConfig } from "../../config/config.js";
import { freeStatus, writeNudgePrefs } from "../../growth/free-nudges.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

export const NUDGES_READ_METHODS = ["nudges.config"] as const;
export const NUDGES_WRITE_METHODS = ["nudges.prefs.set"] as const;

function safeCfg() {
  try {
    return loadConfig();
  } catch {
    return null;
  }
}

export const nudgesHandlers: GatewayRequestHandlers = {
  "nudges.config": async ({ respond }) => {
    const s = freeStatus(safeCfg() as never);
    respond(true, {
      config: s.config,
      learningTips: s.learningTips,
      owner: s.owner,
      free: s.free,
      plan: s.plan,
    });
  },
  "nudges.prefs.set": async ({ params, respond }) => {
    const p = (params ?? {}) as { learningTips?: unknown };
    if (typeof p.learningTips !== "boolean") {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "learningTips must be a boolean"),
      );
      return;
    }
    try {
      const prefs = writeNudgePrefs({ learningTips: p.learningTips });
      respond(true, { learningTips: prefs.learningTips });
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, `could not save: ${String(err)}`),
      );
    }
  },
};
