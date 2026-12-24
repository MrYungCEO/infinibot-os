/**
 * Settings › Backups: the verified snapshots made before every update
 * (src/infra/update-backup.ts) — list, make one now, restore one.
 */
import {
  createUpdateBackup,
  listUpdateBackups,
  resolveUpdateBackupKeep,
  resolveUpdateBackupRoot,
  restoreUpdateBackup,
  UpdateBackupError,
} from "../../infra/update-backup.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

let busy = false;

export const updateBackupHandlers: GatewayRequestHandlers = {
  "backup.update.list": async ({ respond }) => {
    const backups = await listUpdateBackups();
    respond(true, {
      root: resolveUpdateBackupRoot(),
      keep: resolveUpdateBackupKeep(),
      busy,
      backups,
    });
  },

  "backup.update.create": async ({ respond, context }) => {
    if (busy) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, "A backup or restore is already running"),
      );
      return;
    }
    busy = true;
    try {
      const backup = await createUpdateBackup({ reason: "manual" });
      context.broadcast("backup.update.changed", { id: backup.id, kind: "created" });
      respond(true, { ok: true, backup });
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, err instanceof Error ? err.message : String(err)),
      );
    } finally {
      busy = false;
    }
  },

  /** Restore one backup (default: the newest update backup). The current data is backed up first. */
  "backup.update.restore": async ({ params, respond, context }) => {
    const id =
      typeof (params as { id?: unknown } | undefined)?.id === "string"
        ? (params as { id: string }).id
        : undefined;
    if (busy) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, "A backup or restore is already running"),
      );
      return;
    }
    busy = true;
    try {
      const result = await restoreUpdateBackup({ id });
      context.broadcast("backup.update.changed", { id: result.id, kind: "restored" });
      respond(true, { ok: true, ...result, restartRecommended: true });
    } catch (err) {
      const code =
        err instanceof UpdateBackupError && err.code === "not-found"
          ? ErrorCodes.INVALID_REQUEST
          : ErrorCodes.UNAVAILABLE;
      respond(false, undefined, errorShape(code, err instanceof Error ? err.message : String(err)));
    } finally {
      busy = false;
    }
  },
};
