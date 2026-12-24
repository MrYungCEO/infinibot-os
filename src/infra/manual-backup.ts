/**
 * The way on when the automatic pre-update backup fails: the user copies the
 * data folder by hand and says so. Updates still refuse without a verified
 * backup by default (update-backup.ts); this only carries that explicit yes.
 *
 * Over the gateway the yes is a one-time token. It is handed out after a backup
 * really failed, only to a window a person is using (webchat / ui). Agents,
 * CLI calls, in-process calls and timers get the plain refusal and no token.
 */
import { randomUUID } from "node:crypto";

import { resolveSharedDir } from "../config/paths.js";

export type ManualBackupOffer = { token: string; dataDir: string };
type CallerLike = { connect?: { client?: { mode?: string } } } | null | undefined;

/** Copying a big folder takes a while; a forgotten offer must not stay valid for days. */
const OFFER_TTL_MS = 2 * 60 * 60_000;
const INTERACTIVE_MODES = new Set(["ui", "webchat"]);
/** scope → the one open offer for that update. */
const offers = new Map<string, { token: string; expiresAt: number }>();

const isPerson = (client: CallerLike) =>
  INTERACTIVE_MODES.has(String(client?.connect?.client?.mode ?? ""));

/** Call after a failed backup. `scope` names the update (e.g. `npm:2026.12.20`). */
export function offerManualBackup(
  client: CallerLike,
  scope: string,
  now = Date.now(),
): ManualBackupOffer | undefined {
  if (!isPerson(client)) return undefined;
  const token = randomUUID();
  offers.set(scope, { token, expiresAt: now + OFFER_TTL_MS });
  return { token, dataDir: resolveSharedDir() };
}

/** True once per offer, for the same update, from a person's window. */
export function redeemManualBackup(
  client: CallerLike,
  scope: string,
  token: unknown,
  now = Date.now(),
): boolean {
  if (typeof token !== "string" || !token || !isPerson(client)) return false;
  const offer = offers.get(scope);
  if (!offer || offer.token !== token) return false;
  offers.delete(scope);
  return now < offer.expiresAt;
}

/** What to do and what the risk is, for terminals. */
export function manualBackupSteps(dataDir = resolveSharedDir()): string[] {
  return [
    `1. Copy this whole folder: ${dataDir}`,
    "2. Put the copy somewhere outside that folder, like your Documents folder or a USB drive.",
    "InfiniBot can't check your copy. If the update goes wrong, your data can't be restored automatically. You would have to put the copy back yourself.",
  ];
}
