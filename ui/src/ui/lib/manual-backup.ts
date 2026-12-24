/**
 * The automatic backup failed on a gateway update (npm / source install): the
 * user copies the data folder and says so. The gateway hands out a one-time
 * token with the failure (src/infra/manual-backup.ts); the yes sends it back.
 */
export interface ManualBackupOffer {
  token: string;
  dataDir: string;
}

/** Older gateways send nothing here; agents and timers never get one. */
export function readManualBackupOffer(response: unknown): ManualBackupOffer | null {
  const o = (response as { manualBackup?: Partial<ManualBackupOffer> } | null)?.manualBackup;
  return o && typeof o.token === "string" && o.token && typeof o.dataDir === "string"
    ? { token: o.token, dataDir: o.dataDir }
    : null;
}

export const MANUAL_BACKUP_RISK =
  "InfiniBot can't check your copy. If the update goes wrong, your data can't be restored automatically. You would have to put the copy back yourself.";

/** The browser's own dialog on purpose: page scripts and agents can't press it. */
export function confirmManualBackup(offer: ManualBackupOffer): boolean {
  return window.confirm(
    `Did you copy this folder to a place outside it?\n\n${offer.dataDir}\n\n${MANUAL_BACKUP_RISK}\n\nPress OK only if you've made a copy and want to update now.`,
  );
}
