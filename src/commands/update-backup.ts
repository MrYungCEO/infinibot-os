import {
  createUpdateBackup,
  formatBytes,
  listUpdateBackups,
  resolveUpdateBackupRoot,
  restoreUpdateBackup,
  UpdateBackupError,
  verifyUpdateBackup,
} from "../infra/update-backup.js";
import type { RuntimeEnv } from "../runtime.js";
import { defaultRuntime } from "../runtime.js";
import { shortenHomePath } from "../utils.js";

/** `infinibot backup list` */
export async function updateBackupListCommand(
  opts: { json?: boolean } = {},
  runtime: RuntimeEnv = defaultRuntime,
): Promise<void> {
  const all = await listUpdateBackups();
  if (opts.json) {
    runtime.log(JSON.stringify({ root: resolveUpdateBackupRoot(), backups: all }, null, 2));
    return;
  }
  if (all.length === 0) {
    runtime.log(`No backups yet (${shortenHomePath(resolveUpdateBackupRoot())}).`);
    return;
  }
  runtime.log(`Backups in ${shortenHomePath(resolveUpdateBackupRoot())} (newest first):`);
  for (const b of all) {
    runtime.log(
      `  ${b.id}  ${b.reason.padEnd(14)}  v${b.appVersion ?? "?"}  ${b.fileCount} files  ${formatBytes(b.archive.bytes)}`,
    );
  }
}

/** `infinibot backup create` */
export async function updateBackupCreateCommand(
  opts: {
    reason?: string;
    appVersion?: string;
    targetVersion?: string;
    json?: boolean;
    progress?: boolean;
  } = {},
  runtime: RuntimeEnv = defaultRuntime,
): Promise<void> {
  const b = await createUpdateBackup({
    reason: opts.reason ?? "manual",
    appVersion: opts.appVersion ?? null,
    targetVersion: opts.targetVersion ?? null,
    logger: { warn: (m) => runtime.error(m) },
    // Read by the desktop updater (electron/desktop-update.js) from stderr.
    ...(opts.progress ? { onProgress: (p) => void process.stderr.write(`progress ${p}\n`) } : {}),
  }).catch((err: unknown) => {
    if (!opts.json) throw err;
    const code = err instanceof UpdateBackupError ? err.code : "create-failed";
    const error = err instanceof Error ? err.message : String(err);
    runtime.log(JSON.stringify({ ok: false, code, error }));
    runtime.exit(1);
    return null;
  });
  if (!b) return;
  if (opts.json) {
    runtime.log(JSON.stringify({ ok: true, backup: b }, null, 2));
    return;
  }
  runtime.log(
    `Backup verified: ${b.id} (${b.fileCount} files, ${formatBytes(b.archive.bytes)}) → ${shortenHomePath(b.dir)}`,
  );
}

/** `infinibot backup verify [id]` */
export async function updateBackupVerifyCommand(
  opts: { id?: string; json?: boolean } = {},
  runtime: RuntimeEnv = defaultRuntime,
): Promise<void> {
  const r = await verifyUpdateBackup(opts.id ?? "latest");
  if (opts.json) runtime.log(JSON.stringify(r, null, 2));
  else runtime.log(`Backup ${r.id} is intact (${r.fileCount} files, every checksum matches).`);
}

/** `infinibot backup restore [id]` */
export async function updateBackupRestoreCommand(
  opts: { id?: string; json?: boolean } = {},
  runtime: RuntimeEnv = defaultRuntime,
): Promise<void> {
  const r = await restoreUpdateBackup({ id: opts.id, logger: { info: (m) => runtime.error(m) } });
  if (opts.json) {
    runtime.log(JSON.stringify({ ok: true, ...r }, null, 2));
    return;
  }
  runtime.log(
    `Restored ${r.restoredFiles} files from ${r.id} into ${shortenHomePath(r.targetDir)}.`,
  );
  if (r.safetyBackupId)
    runtime.log(`Your data from just before the restore is in backup ${r.safetyBackupId}.`);
  runtime.log("Restart InfiniBot (or `infinibot gateway restart`) to load the restored data.");
}
