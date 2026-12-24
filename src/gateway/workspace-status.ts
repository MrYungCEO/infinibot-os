/**
 * `workspace.status`: what a workspace restart would interrupt, and what this
 * gateway runs. Used by the hosted update popup before "Restart now" and by
 * "restart when idle" / the required-update deadline (ui/src/ui/cloud/update-popup.ts).
 */
import { VERSION } from "../version.js";

export interface WorkspaceBusyStatus {
  busy: boolean;
  chatTurns: number;
  coders: number;
  builds: number;
  /** registry.fly.io/infinibot-gateway:<tag>@sha256 on a Fly Machine, else null. */
  image: string | null;
  version: string;
  at: number;
}

export async function workspaceBusyStatus(now = Date.now()): Promise<WorkspaceBusyStatus> {
  let chatTurns = 0;
  let coders = 0;
  let builds = 0;
  try {
    const { listLiveTurns } = await import("./chat-live-turns.js");
    chatTurns = listLiveTurns(now).length;
  } catch {
    /* not loaded */
  }
  try {
    const { listActiveSubagentRuns } = await import("../agents/subagent-registry.js");
    coders = listActiveSubagentRuns().length;
  } catch {
    /* not loaded */
  }
  try {
    const { getHeavyOpSemaphore } = await import("../agents/build-queue.js");
    builds = getHeavyOpSemaphore().running;
  } catch {
    /* not loaded */
  }
  return {
    busy: chatTurns + coders + builds > 0,
    chatTurns,
    coders,
    builds,
    image: process.env.FLY_IMAGE_REF?.trim() || null,
    version: VERSION,
    at: now,
  };
}
