/**
 * Workspace storage RPCs (hosted tenants; src/saas/storage).
 *
 *   storage.status        → quota (used / included / add-ons), hot volume, cold bytes,
 *                           breakdown by type, read-only, packs to buy (read)
 *   storage.freeUp        {aggressive?} → run the janitor + a tiering pass now (write)
 *   storage.restore       {path} → bring one archived file back (write)
 *   storage.burst.run     {cwd, cmd[], size?, outputDir?, timeoutSec?} → run on a burst
 *                         Machine and sync the output back (write)
 *
 * Off the fleet every method answers {available:false} instead of failing, so the
 * same UI renders on desktop (where the disk is the user's own).
 */
import { storageClientFromEnv } from "../../open-core/hosted-compat/storage/client.js";
import { storageKeyFromEnv } from "../../open-core/hosted-compat/storage/crypto.js";
import {
  startStorageGuard,
  statVolume,
  storageGuard,
  storageSettingsUrl,
} from "../../open-core/hosted-compat/storage/guard.js";
import { runTenantJanitor } from "../../open-core/hosted-compat/storage/janitor.js";
import { ensureLocal, storageErrorMessage, tierEngine } from "../../open-core/hosted-compat/storage/tiering.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

const dataDir = () =>
  process.env.INFINIBOT_STATE_DIR?.trim() || process.env.SAAS_DATA_ROOT?.trim() || "";

export const storageHandlers: GatewayRequestHandlers = {
  "storage.status": async ({ respond, params }) => {
    const g = startStorageGuard();
    if (!g) {
      const v = dataDir() ? statVolume(dataDir()) : null;
      respond(true, { available: false, volume: v });
      return;
    }
    const refresh = (params as { refresh?: boolean } | undefined)?.refresh === true;
    if (refresh || !g.quota) await g.report().catch(() => null);
    const sync = await storageClientFromEnv()
      ?.call<{ packs?: unknown[] }>("/fleet/storage/sync", {})
      .catch(() => null);
    respond(true, {
      available: true,
      ...g.view(),
      packs: (sync?.status === 200 && sync.body.packs) || null,
      settingsUrl: storageSettingsUrl(),
    });
  },

  "storage.freeUp": async ({ respond, params }) => {
    const dir = dataDir();
    if (!dir) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "no state dir"));
      return;
    }
    const aggressive = (params as { aggressive?: boolean } | undefined)?.aggressive === true;
    const before = statVolume(dir);
    const janitor = await runTenantJanitor(dir, { aggressive });
    const tier = await tierEngine()
      ?.pass({ aggressive: true, maxFiles: 300 })
      .catch((e) => ({ error: String(e) }));
    const after = statVolume(dir);
    await storageGuard()
      ?.report()
      .catch(() => null);
    respond(true, {
      freedBytes:
        before && after ? Math.max(0, before.usedBytes - after.usedBytes) : janitor.freedBytes,
      janitor: {
        freedBytes: janitor.freedBytes,
        removed: janitor.removed.slice(0, 50),
        checkpointed: janitor.checkpointed,
      },
      tiering: tier ?? null,
      volume: after,
    });
  },

  "storage.restore": async ({ respond, params }) => {
    const p = String((params as { path?: unknown } | undefined)?.path ?? "");
    if (!p.startsWith("/")) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "absolute path required"));
      return;
    }
    try {
      const e = tierEngine();
      const was = e?.isArchived(p) ?? false;
      await ensureLocal(p);
      respond(true, { restored: was, path: p });
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, storageErrorMessage(err) ?? String(err)),
      );
    }
  },

  "storage.burst.run": async ({ respond, params }) => {
    const client = storageClientFromEnv();
    const key = storageKeyFromEnv();
    if (!client || !key) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          "burst compute runs on InfiniBot Cloud workspaces only",
        ),
      );
      return;
    }
    const p = (params ?? {}) as {
      cwd?: string;
      cmd?: unknown;
      size?: "medium" | "large";
      outputDir?: string;
      timeoutSec?: number;
      exclude?: string[];
    };
    const cmd = Array.isArray(p.cmd)
      ? p.cmd.map(String)
      : typeof p.cmd === "string"
        ? ["bash", "-lc", p.cmd]
        : [];
    if (!p.cwd || !cmd.length) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "cwd and cmd are required"));
      return;
    }
    try {
      const { runBurst } = await import("../../open-core/hosted-compat/storage/burst.js");
      const r = await runBurst(client, key, {
        cwd: p.cwd,
        cmd,
        size: p.size,
        outputDir: p.outputDir,
        timeoutSec: p.timeoutSec,
        exclude: p.exclude,
        kind: "rpc",
      });
      respond(true, r);
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, storageErrorMessage(err) ?? String(err)),
      );
    }
  },
};
