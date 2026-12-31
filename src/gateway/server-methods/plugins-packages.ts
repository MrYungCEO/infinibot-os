/**
 * Plugin package Gateway handlers — zip import, updates, rollback, marketplace.
 *
 * Import is review-first, in three calls:
 *   plugins.install.begin / .chunk   upload a zip in base64 chunks (to disk)
 *   plugins.install.inspect          verify + validate WITHOUT installing;
 *                                    source = { uploadId } | { url } |
 *                                    { registry: { id, version?, token? } }  (token: the
 *                                    entitlement from a marketplace purchase page; never stored)
 *   plugins.install.commit           install what was reviewed, with the
 *                                    permissions the owner accepted
 *   plugins.install.cancel
 * A committed install is OFF (the owner turns it on in Setup › Plugins) and
 * gated permissions stay ungranted.
 *
 * Updates (every registry-managed plugin, first-party or not):
 *   plugins.updates.check / .status / .setAuto
 *   plugins.update                   applies, or returns a review when the
 *                                    new version asks for new permissions
 *   plugins.rollback                 back to the one kept previous version
 *
 * Marketplace: plugins.marketplace.list / .get (registry contract:
 * docs/plugins/registry-api.md).
 *
 * All are admin-only: none is listed in READ/WRITE_METHODS.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { InfinibotConfig } from "../../config/config.js";
import { normalizePluginsConfig, resolveEnableState } from "../../plugins/config-state.js";
import {
  buildPluginRecordFromManifest,
  rebindActivePluginRegistry,
  supersededPluginRoots,
} from "../../plugins/loader.js";
import { loadPluginManifestRegistry } from "../../plugins/manifest-registry.js";
import { PACKAGE_LIMITS, isAllowedPackageUrl } from "../../plugins/packages/format.js";
import {
  commitPluginPackage,
  inspectPluginPackage,
  rollbackPluginPackage,
  tenantInstallRefusal,
  type CommitResult,
  type PackageInspection,
} from "../../plugins/packages/install.js";
import {
  createRegistryClient,
  fetchPackage,
  formatPrice,
  PaymentRequiredError,
} from "../../plugins/packages/registry-client.js";
import { hostSatisfiesMin, isNewerVersion } from "../../plugins/packages/semver.js";
import {
  readUpdateState,
  resolvePackagePaths,
  sweepStaleStaging,
  writeUpdateState,
} from "../../plugins/packages/store.js";
import {
  checkPluginUpdates,
  isRegistryManaged,
  marketplaceRegistryUrl,
  prepareRegistryInstall,
  registryUrlForPlugin,
  setAutoUpdateInConfig,
  updateTrustRefusal,
  type InstalledPluginRef,
  type UpdateContext,
} from "../../plugins/packages/updates.js";
import { compareSemver, isValidSemver } from "../../plugins/packages/semver.js";
import { resolveGithubPackageUrl } from "../../plugins/packages/github-source.js";
import { PackageError } from "../../plugins/packages/zip-read.js";
import { pluginAccessDecision } from "../../plugins/entitlements/access.js";
import { kinglyVaultWebUrl } from "../../plugins/entitlements/store.js";
import { hotReloadBlocker, hotReloadPlugin } from "../../plugins/hot-reload.js";
import { loadConfig } from "../../config/config.js";
import { appendPluginLog } from "../../plugins/plugin-logs.js";
import { getActivePluginRegistry } from "../../plugins/runtime.js";
import { cloudPluginDecision, isFleetTenantMachine } from "../../open-core/hosted-compat/fleet-plugins.js";
import { VERSION } from "../../version.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import {
  bad,
  readConfigFileSnapshot,
  scheduleRestart,
  writeConfig,
  writeConfigFile,
} from "./plugins.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";

type Respond = GatewayRequestHandlerOptions["respond"];

const UPLOAD_CHUNK_BYTES = 256 * 1024;
const SESSION_TTL_MS = 20 * 60_000;
const MAX_SESSIONS = 8;
const UPDATE_CACHE_FRESH_MS = 10 * 60_000;
const MARKET_CACHE_MS = 5 * 60_000;

type Upload = {
  id: string;
  file: string;
  fileName: string;
  size: number;
  received: number;
  next: number;
  at: number;
};
type Review = { id: string; inspection: PackageInspection; at: number };

const uploads = new Map<string, Upload>();
const reviews = new Map<string, Review>();

function token(): string {
  return randomBytes(12).toString("hex");
}

function expire(): void {
  const now = Date.now();
  for (const [id, u] of uploads) {
    if (now - u.at > SESSION_TTL_MS) {
      fs.rmSync(u.file, { force: true });
      uploads.delete(id);
    }
  }
  for (const [id, r] of reviews) if (now - r.at > SESSION_TTL_MS) reviews.delete(id);
}

/** "plan:ceo" → "CEO", "purchase" → "Purchased"; null when unknown. */
export function planLabel(source: string | null | undefined): string | null {
  if (!source) return null;
  const m = /^plan:(.+)$/i.exec(source);
  if (m) return m[1].trim().toUpperCase();
  if (/^purchase/i.test(source)) return "Purchased";
  return source;
}

/**
 * Why a paid download was refused, from what this install knows:
 * rejected = the local KinglyVault token covers the plugin (valid/grace) but
 *            the registry still said 402 (bad/expired signature, registry bug);
 * expired  = the plan/purchase or the token has ended;
 * none     = this device has no KinglyVault access for the plugin.
 */
export function paymentReason(err: PaymentRequiredError): "rejected" | "expired" | "none" {
  // Cloud workspace: the registry says what it found. A workspace with the CEO
  // bundle that still got 402, or a registry that didn't recognise the workspace
  // (older Functions), is our problem — never "your plan doesn't include it".
  if (err.entitlement?.cloud) {
    if (!err.workspace || err.workspace.ceo) return "rejected";
    return "none";
  }
  const st = err.entitlement?.state;
  if (st === "valid" || st === "grace") return "rejected";
  if (st === "expired") return "expired";
  return "none";
}

/**
 * Machine-readable error details the Plugins page turns into one clear next
 * step: buy / unlock on KinglyVault, update InfiniBot, retry when online.
 */
export function packageErrorDetails(err: unknown): Record<string, unknown> {
  if (err instanceof PaymentRequiredError) {
    const ent = err.entitlement;
    return {
      code: "payment_required",
      // "rejected": this install HAS access (its KinglyVault token covers the
      // plugin) but the store refused it — a token or registry problem, never
      // "your plan doesn't include it". "none"/"expired": no live access here.
      reason: paymentReason(err),
      action: paymentReason(err) === "rejected" ? "retry" : "unlock",
      retryable: true,
      purchaseUrl: err.purchaseUrl,
      pluginId: err.pluginId,
      serverError: err.serverError,
      entitlementSent: ent?.sent ?? false,
      entitlementState: ent?.state ?? "none",
      plan: err.workspace?.label ?? (err.workspace?.ceo ? "CEO" : null) ?? planLabel(ent?.source),
      cloud: ent?.cloud === true,
      workspacePlan: err.workspace?.plan ?? null,
      planUntil: ent?.until ?? null,
      tokenExpiresAt: ent?.tokenExpiresAt ?? null,
      // Paid first-party plugins are unlocked by a KinglyVault plan (CEO = all).
      upgradeUrl: `${kinglyVaultWebUrl()}/infinibot-plugins`,
    };
  }
  const code = err instanceof PackageError ? err.code : "error";
  const message = err instanceof Error ? err.message : String(err);
  const details: Record<string, unknown> = { code, detail: message, retryable: false };
  if (code === "host") {
    const m = /needs InfiniBot (\S+) or newer/.exec(message);
    details.action = "update-host";
    details.minHostVersion = m?.[1] ?? null;
    details.hostVersion = VERSION;
  } else if (code === "network") {
    details.action = "retry";
    details.retryable = true;
    details.offline =
      /could not reach|fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|timed? ?out|aborted/i.test(
        message,
      );
  } else if (code === "checksum") {
    details.action = "retry";
    details.retryable = true;
  }
  return details;
}

/** One honest sentence for a registry 402 (see paymentReason). */
export function paymentMessage(err: PaymentRequiredError): string {
  const reason = paymentReason(err);
  const plan = planLabel(err.entitlement?.source);
  if (err.entitlement?.cloud) {
    const label = err.workspace?.label ?? (err.workspace?.ceo ? "CEO" : null);
    if (reason === "rejected") {
      return `The plugin store didn't accept this Cloud workspace's access for ${err.pluginId}${label ? ` (your plan: ${label})` : ""} just now. That's on our side, not your plan. Retry in a moment; your current version keeps working.`;
    }
    return `${err.message}. This Cloud workspace's plan (${err.workspace?.plan ?? "current plan"}) doesn't include it: a KinglyVault CEO plan unlocks every InfiniBot plugin, then retry.`;
  }
  if (reason === "rejected") {
    return `The plugin store didn't accept this device's KinglyVault access for ${err.pluginId}${plan ? ` (your plan: ${plan})` : ""}. That's a store or sign-in problem, not your plan. Retry in a moment; if it keeps happening, reconnect KinglyVault.`;
  }
  if (reason === "expired") {
    return `${err.message}. Your KinglyVault access for it has ended on this device: renew or reconnect KinglyVault, then retry.`;
  }
  return `${err.message}. This device has no KinglyVault access for it: connect KinglyVault (or unlock it there), then retry.`;
}

function fail(respond: Respond, err: unknown): void {
  if (err instanceof PaymentRequiredError) {
    respond(
      false,
      undefined,
      errorShape(ErrorCodes.INVALID_REQUEST, paymentMessage(err), {
        details: packageErrorDetails(err),
      }),
    );
    return;
  }
  const code = err instanceof PackageError ? err.code : "error";
  const message = err instanceof Error ? err.message : String(err);
  bad(respond, plainPackageError(code, message), packageErrorDetails(err));
}

/**
 * The refusal in plain words first, the technical detail after. Only real
 * reasons refuse an import (damaged file, wrong fingerprint, unsafe content,
 * not a plugin, needs a newer InfiniBot, blocked by policy).
 */
export function plainPackageError(code: string, message: string): string {
  switch (code) {
    case "bad-zip":
      return `This file is damaged or isn't a plugin package. Download it again and retry. (${message})`;
    case "checksum":
      return `This file doesn't match its published fingerprint, so it may be damaged or altered. Download it again from where you got it. (${message})`;
    case "unsafe-path":
    case "symlink":
      return `This package tries to put files outside its own folder, so it was refused for your safety. (${message})`;
    case "layout":
    case "manifest":
      return `This doesn't look like an InfiniBot plugin: ${message}`;
    case "host":
      return `This plugin needs a newer InfiniBot. Update InfiniBot, then import it again. (${message})`;
    case "too-large":
      return `This file is too big to import. (${message})`;
    case "network":
      return `Couldn't download the plugin: ${message}`;
    default:
      return message;
  }
}

/** One ref per plugin id (the active record), for the update engine. */
export function installedPluginRefs(): InstalledPluginRef[] {
  const seen = new Set<string>();
  const out: InstalledPluginRef[] = [];
  for (const p of getActivePluginRegistry()?.plugins ?? []) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({
      id: p.id,
      version: p.version,
      origin: p.origin,
      publisher: p.publisher,
      updateRegistryUrl: p.updateRegistryUrl,
      loaded: p.status === "loaded",
    });
  }
  return out;
}

function isLoaded(id: string): boolean {
  return (getActivePluginRegistry()?.plugins ?? []).some(
    (p) => p.id === id && p.status === "loaded",
  );
}

/**
 * Re-list one plugin from disk without loading its code, so a just-installed
 * (still off) plugin shows up — and a rolled-back one shows its old version —
 * with no gateway restart. Only for plugins that are not running.
 */
export function refreshPluginRecordFromDisk(id: string, config: InfinibotConfig): boolean {
  const registry = getActivePluginRegistry();
  if (!registry) return false;
  const manifests = loadPluginManifestRegistry({ config, cache: false });
  const superseded = supersededPluginRoots(manifests.plugins);
  const winner = manifests.plugins.find((m) => m.id === id && !superseded.has(m.rootDir));
  const kept = registry.plugins.filter((p) => p.id !== id);
  registry.plugins.length = 0;
  registry.plugins.push(...kept);
  if (!winner) return false;
  const state = resolveEnableState(id, winner.origin, normalizePluginsConfig(config.plugins));
  const record = buildPluginRecordFromManifest(winner, {
    source: winner.source,
    origin: winner.origin,
    workspaceDir: winner.workspaceDir,
    enabled: false,
  });
  record.status = "disabled";
  record.error = state.enabled ? "restart the gateway to load it" : state.reason;
  registry.plugins.push(record);
  // The install record (version, sha256) is part of the loader's cache key:
  // without this, the next plugin lookup (every agent run) re-loads every
  // plugin into a new registry, or a rollback re-activates an old cached one
  // that still lists the previous version.
  rebindActivePluginRegistry(registry, config);
  return true;
}

/** Why applying a change to a RUNNING plugin needs a gateway restart (null: it reloads in place). */
function restartNote(id: string): string | null {
  const registry = getActivePluginRegistry();
  const record = registry?.plugins.find((p) => p.id === id && p.status === "loaded");
  if (!registry || !record) return null;
  const why = hotReloadBlocker(record, registry);
  return why
    ? `This plugin needs a gateway restart to load a new version (${why}). You'll be asked before it restarts; your session stays signed in.`
    : null;
}

function reviewPayload(review: Review) {
  const i = review.inspection;
  const blockedPermissions = isFleetTenantMachine()
    ? (cloudPluginDecision(i.manifest.id, "global")?.blockedPermissions ?? {})
    : {};
  return {
    reviewId: review.id,
    plugin: {
      id: i.manifest.id,
      name: i.manifest.name,
      version: i.manifest.version,
      publisher: i.manifest.publisher,
      description: i.manifest.description,
      license: i.manifest.license,
      homepage: i.manifest.homepage,
      minHostVersion: i.manifest.minHostVersion,
    },
    action: i.action,
    currentVersion: i.currentVersion ?? null,
    sha256: i.sha256,
    sizeBytes: i.sizeBytes,
    unpackedBytes: i.unpackedBytes,
    files: i.files,
    source: i.source.kind,
    firstParty: i.source.kind === "registry" && i.source.firstParty,
    permissions: i.permissions.map((p) => ({
      key: p.key,
      category: p.category,
      value: p.value,
      label: p.label,
      consent: p.consent,
      isNew: i.newPermissions.includes(p.key),
      gated: p.category === "gated",
      blocked: blockedPermissions[p.key] ?? null,
    })),
    newPermissions: i.newPermissions,
    needsOverrideConfirmation: i.needsOverrideConfirmation,
    ...(i.action === "already-installed"
      ? { existing: existingPluginState(i.manifest.id, i.existingOrigin) }
      : {}),
    warnings: i.warnings,
    changelog: i.changelog ?? null,
    notes: {
      enable:
        "Installing does not turn the plugin on. Turn it on in Setup › Plugins when you are ready.",
      gated: "High-risk permissions stay off until you grant them one by one.",
      restart: restartNote(i.manifest.id),
      live:
        isLoaded(i.manifest.id) && !restartNote(i.manifest.id)
          ? "This plugin is running: the new version is swapped in place, with no gateway restart. If it doesn't start, the current version is put back automatically."
          : null,
    },
  };
}

/** For an import that is already here: is it on, and may it be turned on? */
function existingPluginState(id: string, origin: PackageInspection["existingOrigin"]) {
  const record = (getActivePluginRegistry()?.plugins ?? []).find((p) => p.id === id);
  const access = pluginAccessDecision(id, { manifestAccess: record?.manifestAccess });
  let enabled = Boolean(record?.enabled);
  try {
    const entry = (
      loadConfig().plugins?.entries as Record<string, { enabled?: boolean }> | undefined
    )?.[id];
    enabled = enabled || entry?.enabled === true;
  } catch {
    // config unreadable: the registry answer stands
  }
  return {
    origin: origin ?? "bundled",
    name: record?.name ?? id,
    version: record?.version ?? null,
    enabled,
    loaded: record?.status === "loaded",
    access,
  };
}

function remember(inspection: PackageInspection): Review {
  expire();
  while (reviews.size >= MAX_SESSIONS) {
    const oldest = [...reviews.values()].sort((a, b) => a.at - b.at)[0];
    if (!oldest) break;
    reviews.delete(oldest.id);
  }
  const review: Review = { id: token(), inspection, at: Date.now() };
  reviews.set(review.id, review);
  return review;
}

/** Stages of one update, broadcast as `plugins.update.progress` for the Plugins page. */
export type UpdateStage =
  | "downloading"
  | "verifying"
  | "installing"
  | "reloading"
  | "rolling-back"
  | "done"
  | "failed"
  | "needs-review";

export const UPDATE_PROGRESS_EVENT = "plugins.update.progress";
/** Fired when the cached update state changes (the sidebar badge re-reads plugins.catalog). */
export const UPDATES_CHANGED_EVENT = "plugins.updates.changed";

type Broadcast = GatewayRequestHandlerOptions["context"]["broadcast"] | undefined;

function emit(broadcast: Broadcast, event: string, payload: Record<string, unknown>): void {
  try {
    broadcast?.(event, payload, { dropIfSlow: true });
  } catch {
    /* progress is best effort */
  }
}

/** Progress reporter for one plugin update: stage changes + throttled download bytes. */
function progressFor(broadcast: Broadcast, id: string, version?: string) {
  let lastPct = -1;
  const send = (stage: UpdateStage, extra: Record<string, unknown> = {}) =>
    emit(broadcast, UPDATE_PROGRESS_EVENT, {
      id,
      version: version ?? null,
      stage,
      ts: Date.now(),
      ...extra,
    });
  return {
    stage: send,
    bytes: (received: number, total: number | null) => {
      const pct = total ? Math.min(100, Math.floor((received / total) * 100)) : null;
      if (pct !== null && pct - lastPct < 5 && pct < 100) return;
      lastPct = pct ?? lastPct;
      send("downloading", { received, total, pct });
    },
  };
}

type PersistOutcome = {
  restart?: ReturnType<typeof scheduleRestart>;
  restartRequired: boolean;
  /** Why a restart is needed (only when restartRequired). */
  restartReason?: string;
  /** "hot": the running plugin was swapped in place; "listed": it isn't running. */
  reloaded?: "hot" | "listed";
  reloadMs?: number;
};

/**
 * Persist a commit/rollback: write config (undo the disk change if that
 * fails), then swap the running plugin in place — no gateway restart. When
 * the new code fails to load, the old files AND the old config go back and
 * the old version keeps running (auto-rollback); the caller gets an error.
 * Only plugins that can't be swapped in place (channels, model providers,
 * the memory slot) need a restart — reported, never forced.
 */
async function persist(
  respond: Respond,
  result: Pick<CommitResult, "config" | "undo"> & { id: string; version?: string },
  reason: string,
  previous: InfinibotConfig,
  onStage?: (stage: UpdateStage) => void,
): Promise<PersistOutcome | undefined> {
  const wasLoaded = isLoaded(result.id);
  let written: InfinibotConfig | undefined;
  const pluginsBlock = (cfg: InfinibotConfig, from: InfinibotConfig): InfinibotConfig => ({
    ...cfg,
    plugins: {
      ...cfg.plugins,
      installs: from.plugins?.installs,
      entries: from.plugins?.entries,
    },
  });
  try {
    // Apply only the plugins block the installer produced onto the CURRENT
    // file (another write may have landed since the review started).
    written = await writeConfig(respond, (cfg) => pluginsBlock(cfg, result.config));
  } catch (err) {
    result.undo();
    fail(respond, err);
    return undefined;
  }
  if (!written) {
    result.undo();
    return undefined;
  }
  // The cached "update available" for this plugin is stale now.
  const state = readUpdateState();
  const cachedUpdate = state.plugins[result.id];
  if (state.plugins[result.id] || state.pendingRestart?.[result.id]) {
    delete state.plugins[result.id];
    if (state.pendingRestart) delete state.pendingRestart[result.id];
    writeUpdateState(state);
  }
  if (!wasLoaded) {
    refreshPluginRecordFromDisk(result.id, written);
    return { restartRequired: false, reloaded: "listed" };
  }
  onStage?.("reloading");
  const hot = await hotReloadPlugin(result.id, written);
  if (hot.mode === "hot") {
    return { restartRequired: false, reloaded: "hot", reloadMs: hot.tookMs };
  }
  if (hot.mode === "restart") {
    // Files and config are in place; the running copy is the old one until
    // the owner restarts (one prompt on the Plugins page — never forced).
    const next = readUpdateState();
    next.pendingRestart = { ...next.pendingRestart, [result.id]: result.version ?? "new" };
    writeUpdateState(next);
    appendPluginLog(result.id, "info", `installed; ${hot.reason}`);
    return { restartRequired: true, restartReason: hot.reason };
  }
  // The new code failed to load: put the previous files and config back.
  onStage?.("rolling-back");
  // The update is still out there (Retry stays one click away), with why it failed.
  if (cachedUpdate) {
    const again = readUpdateState();
    again.plugins[result.id] = { ...cachedUpdate, lastFailure: hot.error };
    writeUpdateState(again);
  }
  try {
    result.undo();
  } catch (err) {
    appendPluginLog(result.id, "error", `rollback of files failed: ${String(err)}`);
  }
  try {
    await writeConfigFile(pluginsBlock((await readConfigFileSnapshot()).config, previous));
  } catch (err) {
    appendPluginLog(result.id, "error", `rollback of config failed: ${String(err)}`);
  }
  appendPluginLog(result.id, "warn", `update rolled back automatically: ${hot.error}`);
  respond(
    false,
    undefined,
    errorShape(
      ErrorCodes.INVALID_REQUEST,
      `The new version didn't start, so InfiniBot put the previous version back. It is running as before. (${hot.error})`,
      { details: { code: "load_failed", action: "retry", rolledBack: true, detail: hot.error } },
    ),
  );
  return undefined;
}

/**
 * What turning a plugin on did about its version (plugins.setEnabled).
 *   installed  a newer registry version was downloaded, sha256-verified and
 *              installed over the older copy that ships with InfiniBot
 *   current    the copy on disk is already the newest (or not registry-managed)
 *   offline    the registry couldn't be reached: the copy on disk is used
 *   kept       a newer version exists but can't be installed now (paid without
 *              an unlock, needs a newer InfiniBot, publisher mismatch...)
 *   review     the newer version asks for new permissions: the owner reviews it
 */
export type EnableLatestOutcome =
  | { kind: "current"; version?: string }
  | {
      kind: "installed";
      from?: string;
      version: string;
      sha256: string;
      commit: CommitResult;
      config: InfinibotConfig;
    }
  | { kind: "offline" | "kept"; version?: string; latestVersion?: string; note: string }
  | {
      kind: "review";
      version?: string;
      latestVersion: string;
      review: ReturnType<typeof reviewPayload>;
    };

const ENABLE_REGISTRY_TIMEOUT_MS = 12_000;

/**
 * Before a plugin is turned on: make sure the copy that will load is the
 * newest compatible one in the registry. Bundled copies lag the registry
 * between InfiniBot releases (desktop installers, cloud images), and turning
 * one on used to load that older copy as-is.
 */
export async function resolveLatestForEnable(
  id: string,
  config: InfinibotConfig,
  opts: {
    broadcast?: Broadcast;
    ctx?: Partial<UpdateContext>;
    refs?: InstalledPluginRef[];
  } = {},
): Promise<EnableLatestOutcome> {
  const ref = (opts.refs ?? installedPluginRefs()).find((r) => r.id === id);
  if (!ref || !isRegistryManaged(ref, config)) return { kind: "current", version: ref?.version };
  const ctx: UpdateContext = { config, ...opts.ctx };
  const registryUrl = registryUrlForPlugin(ref, ctx);
  const disk = ref.version;
  const offline = (detail: string): EnableLatestOutcome => ({
    kind: "offline",
    version: disk,
    note: `Turned on the ${ref.origin === "bundled" ? "bundled" : "installed"} ${disk ?? "copy"} — the plugin registry couldn't be reached (${detail}), so InfiniBot couldn't check for a newer version. Update from the Plugins page when you're online.`,
  });
  let entry;
  try {
    const client = createRegistryClient({
      registryUrl,
      fetchImpl: ctx.fetchImpl,
      timeoutMs: ENABLE_REGISTRY_TIMEOUT_MS,
    });
    entry = (await client.index()).plugins.find((e) => e.id === id);
  } catch (err) {
    return offline(err instanceof Error ? err.message : String(err));
  }
  if (!entry || entry.distribution === "external") return { kind: "current", version: disk };
  if (disk && isValidSemver(disk) && isValidSemver(entry.version)) {
    if (compareSemver(entry.version, disk) <= 0) return { kind: "current", version: disk };
  }
  const refusal = updateTrustRefusal(ref, entry);
  if (refusal) {
    return {
      kind: "kept",
      version: disk,
      latestVersion: entry.version,
      note: `Kept ${disk}: ${refusal}.`,
    };
  }
  const progress = progressFor(opts.broadcast, id, entry.version);
  progress.stage("downloading", {
    received: 0,
    total: entry.sizeBytes ?? null,
    pct: 0,
    enabling: true,
  });
  try {
    const { inspection, pkg } = await prepareRegistryInstall(
      { id, registryUrl, onProgress: progress.bytes },
      ctx,
    );
    progress.stage("verifying", { sha256: inspection.sha256 });
    if (inspection.action === "already-installed" || inspection.action === "reinstall") {
      progress.stage("done", { reloaded: null, restartRequired: false });
      return { kind: "current", version: disk };
    }
    if (inspection.action === "downgrade") {
      progress.stage("done", { reloaded: null, restartRequired: false });
      return { kind: "current", version: disk };
    }
    if (inspection.newPermissions.length || inspection.needsOverrideConfirmation) {
      progress.stage("needs-review");
      return {
        kind: "review",
        version: disk,
        latestVersion: pkg.version.version,
        review: reviewPayload(remember(inspection)),
      };
    }
    progress.stage("installing");
    const commit = await commitPluginPackage(inspection, {
      config,
      acceptedPermissions: [],
      ...(ctx.paths ? { paths: ctx.paths } : {}),
    });
    progress.stage("done", { reloaded: null, restartRequired: false });
    return {
      kind: "installed",
      from: disk,
      version: commit.version,
      sha256: inspection.sha256,
      commit,
      config: commit.config,
    };
  } catch (err) {
    const details = packageErrorDetails(err);
    progress.stage("failed", { code: details.code ?? null });
    const why = err instanceof Error ? err.message : String(err);
    if (details.code === "network" && details.offline) return offline(why);
    if (err instanceof PaymentRequiredError) {
      return {
        kind: "kept",
        version: disk,
        latestVersion: entry.version,
        note: `Turned on ${disk ?? "the copy you have"}. ${entry.version} is out, but this install can't download it yet (paid plugin: link your KinglyVault plan, then Update).`,
      };
    }
    return {
      kind: "kept",
      version: disk,
      latestVersion: entry.version,
      note: `Turned on ${disk ?? "the copy you have"}; ${entry.version} couldn't be installed: ${why}`,
    };
  }
}

let marketCache: { url: string; at: number; payload: unknown } | null = null;

export const pluginPackageHandlers: GatewayRequestHandlers = {
  "plugins.install.begin": ({ params, respond }) => {
    expire();
    const p = params as { fileName?: unknown; sizeBytes?: unknown };
    const size = typeof p.sizeBytes === "number" ? p.sizeBytes : NaN;
    if (!Number.isInteger(size) || size <= 0)
      return bad(respond, "expected { fileName, sizeBytes }");
    if (size > PACKAGE_LIMITS.maxZipBytes) {
      return bad(
        respond,
        `the file is ${size} bytes; packages are limited to ${PACKAGE_LIMITS.maxZipBytes}`,
        {
          code: "too-large",
        },
      );
    }
    if (uploads.size >= MAX_SESSIONS)
      return bad(respond, "too many uploads in progress; try again shortly");
    const paths = resolvePackagePaths();
    sweepStaleStaging(paths);
    fs.mkdirSync(paths.uploadsDir, { recursive: true, mode: 0o700 });
    const id = token();
    const file = path.join(paths.uploadsDir, `${id}.part`);
    fs.writeFileSync(file, Buffer.alloc(0), { mode: 0o600 });
    const fileName =
      typeof p.fileName === "string" ? path.basename(p.fileName).slice(0, 200) : "plugin.zip";
    uploads.set(id, { id, file, fileName, size, received: 0, next: 0, at: Date.now() });
    respond(true, {
      uploadId: id,
      chunkBytes: UPLOAD_CHUNK_BYTES,
      maxBytes: PACKAGE_LIMITS.maxZipBytes,
    });
  },

  "plugins.install.chunk": ({ params, respond }) => {
    const p = params as { uploadId?: unknown; index?: unknown; data?: unknown };
    const upload = typeof p.uploadId === "string" ? uploads.get(p.uploadId) : undefined;
    if (!upload) return bad(respond, "unknown or expired upload");
    if (p.index !== upload.next) return bad(respond, `expected chunk ${upload.next}`);
    if (typeof p.data !== "string")
      return bad(respond, "expected { uploadId, index, data: base64 }");
    const chunk = Buffer.from(p.data, "base64");
    if (chunk.length === 0 || chunk.length > UPLOAD_CHUNK_BYTES * 2)
      return bad(respond, "bad chunk size");
    if (upload.received + chunk.length > upload.size) {
      fs.rmSync(upload.file, { force: true });
      uploads.delete(upload.id);
      return bad(respond, "upload is larger than declared", { code: "too-large" });
    }
    fs.appendFileSync(upload.file, chunk);
    upload.received += chunk.length;
    upload.next += 1;
    upload.at = Date.now();
    respond(true, { received: upload.received, complete: upload.received === upload.size });
  },

  "plugins.install.inspect": async ({ params, respond }) => {
    const p = params as {
      uploadId?: unknown;
      url?: unknown;
      sha256?: unknown;
      registry?: { id?: unknown; version?: unknown; token?: unknown };
    };
    const snapshot = await readConfigFileSnapshot();
    if (!snapshot.valid)
      return bad(respond, "config file is invalid; fix it before installing plugins");
    const config = snapshot.config;
    const expectedSha256 = typeof p.sha256 === "string" && p.sha256.trim() ? p.sha256 : undefined;
    try {
      if (p.registry && typeof p.registry.id === "string") {
        const entitlement =
          typeof p.registry.token === "string" ? p.registry.token.trim() : undefined;
        const { inspection } = await prepareRegistryInstall(
          {
            id: p.registry.id.trim(),
            version: typeof p.registry.version === "string" ? p.registry.version : undefined,
            token: entitlement || undefined,
          },
          { config },
        );
        return respond(true, reviewPayload(remember(inspection)));
      }
      if (typeof p.url === "string") {
        let url = p.url.trim();
        // A GitHub repo / branch / release link → the package it stands for.
        const gh = await resolveGithubPackageUrl(url);
        if (gh.kind === "refused") return bad(respond, gh.reason, { code: "layout" });
        if (gh.kind === "resolved") url = gh.url;
        if (!isAllowedPackageUrl(url))
          return bad(respond, "the URL must be https (http only for localhost)");
        // Policy first: a tenant must not make the gateway fetch arbitrary URLs.
        if (isFleetTenantMachine()) {
          return bad(
            respond,
            "In InfiniBot Cloud, plugins are installed from the marketplace only.",
            {
              code: "policy",
            },
          );
        }
        const dl = await fetchPackage(url);
        const inspection = await inspectPluginPackage({
          buffer: dl.buffer,
          source: { kind: "url", url: dl.url },
          config,
          expectedSha256,
        });
        return respond(true, reviewPayload(remember(inspection)));
      }
      const upload = typeof p.uploadId === "string" ? uploads.get(p.uploadId) : undefined;
      if (!upload) return bad(respond, "expected { uploadId } | { url } | { registry: { id } }");
      if (upload.received !== upload.size) return bad(respond, "the upload is not complete");
      const buffer = fs.readFileSync(upload.file);
      fs.rmSync(upload.file, { force: true });
      uploads.delete(upload.id);
      const inspection = await inspectPluginPackage({
        buffer,
        source: { kind: "zip", fileName: upload.fileName },
        config,
        expectedSha256,
      });
      respond(true, reviewPayload(remember(inspection)));
    } catch (err) {
      fail(respond, err);
    }
  },

  "plugins.install.commit": async ({ params, respond }) => {
    expire();
    const p = params as {
      reviewId?: unknown;
      acceptedPermissions?: unknown;
      overrideBundled?: unknown;
      allowDowngrade?: unknown;
      allowReinstall?: unknown;
    };
    const review = typeof p.reviewId === "string" ? reviews.get(p.reviewId) : undefined;
    if (!review) return bad(respond, "this review expired; start the install again");
    const accepted = Array.isArray(p.acceptedPermissions)
      ? p.acceptedPermissions.filter((k): k is string => typeof k === "string")
      : [];
    const snapshot = await readConfigFileSnapshot();
    if (!snapshot.valid)
      return bad(respond, "config file is invalid; fix it before installing plugins");
    let commit: CommitResult;
    try {
      commit = await commitPluginPackage(review.inspection, {
        config: snapshot.config,
        acceptedPermissions: accepted,
        overrideBundled: p.overrideBundled === true,
        allowDowngrade: p.allowDowngrade === true,
        allowReinstall: p.allowReinstall === true,
      });
    } catch (err) {
      return fail(respond, err);
    }
    reviews.delete(review.id);
    const done = await persist(
      respond,
      commit,
      `plugins.install ${commit.id}@${commit.version}`,
      snapshot.config,
    );
    if (!done) return;
    appendPluginLog(
      commit.id,
      "info",
      `${commit.action} ${commit.previousVersion ? `${commit.previousVersion} → ` : ""}${commit.version} (${commit.record.source}, sha256 ${commit.record.sha256?.slice(0, 12)}…)`,
    );
    respond(true, {
      ok: true,
      id: commit.id,
      version: commit.version,
      previousVersion: commit.previousVersion ?? null,
      action: commit.action,
      sha256: commit.record.sha256,
      rollbackAvailable: Boolean(commit.record.previous),
      ...done,
    });
  },

  "plugins.install.cancel": ({ params, respond }) => {
    const p = params as { reviewId?: unknown; uploadId?: unknown };
    if (typeof p.reviewId === "string") reviews.delete(p.reviewId);
    const upload = typeof p.uploadId === "string" ? uploads.get(p.uploadId) : undefined;
    if (upload) {
      fs.rmSync(upload.file, { force: true });
      uploads.delete(upload.id);
    }
    respond(true, { ok: true });
  },

  "plugins.updates.status": ({ respond }) => {
    respond(true, readUpdateState());
  },

  "plugins.updates.check": async ({ params, respond, context }) => {
    const force = (params as { force?: unknown }).force === true;
    const cached = readUpdateState();
    if (
      !force &&
      cached.checkedAt &&
      Date.now() - Date.parse(cached.checkedAt) < UPDATE_CACHE_FRESH_MS
    ) {
      return respond(true, { ...cached, cached: true });
    }
    const snapshot = await readConfigFileSnapshot();
    try {
      const state = await checkPluginUpdates(installedPluginRefs(), { config: snapshot.config });
      emit(context?.broadcast as Broadcast, UPDATES_CHANGED_EVENT, {
        available: Object.values(state.plugins).filter((x) => x.updateAvailable).length,
      });
      respond(true, { ...state, cached: false });
    } catch (err) {
      fail(respond, err);
    }
  },

  "plugins.updates.setAuto": async ({ params, respond }) => {
    const p = params as { id?: unknown; auto?: unknown };
    const id = typeof p.id === "string" ? p.id.trim() : "";
    // auto: true / false, or null = follow "Keep all plugins up to date".
    if (!id || (typeof p.auto !== "boolean" && p.auto !== null))
      return bad(respond, "expected { id, auto: boolean | null }");
    if (!installedPluginRefs().some((r) => r.id === id))
      return bad(respond, `unknown plugin "${id}"`);
    const auto = p.auto as boolean | null;
    const written = await writeConfig(respond, (cfg) => setAutoUpdateInConfig(cfg, id, auto));
    if (!written) return;
    appendPluginLog(
      id,
      "info",
      `auto-update ${auto === null ? "follows Keep all plugins up to date" : `turned ${auto ? "on" : "off"}`}`,
    );
    respond(true, { ok: true, id, auto });
  },

  /** "Keep all plugins up to date": free plugins update themselves (paid ones ask first). */
  "plugins.updates.setAutoAll": async ({ params, respond }) => {
    const p = params as { enabled?: unknown };
    if (typeof p.enabled !== "boolean") return bad(respond, "expected { enabled: boolean }");
    const enabled = p.enabled;
    const written = await writeConfig(respond, (cfg) => ({
      ...cfg,
      plugins: {
        ...cfg.plugins,
        updates: { ...cfg.plugins?.updates, autoAll: enabled },
      },
    }));
    if (!written) return;
    respond(true, { ok: true, autoAll: enabled });
  },

  /**
   * Update one plugin to `version` (default: the newest this host can run).
   * When the new version asks for permissions the owner has not seen, nothing
   * is installed: the reply carries a review to confirm via install.commit.
   */
  "plugins.update": async ({ params, respond, context }) => {
    const broadcast = context?.broadcast as Broadcast;
    const p = params as { id?: unknown; version?: unknown; token?: unknown };
    const id = typeof p.id === "string" ? p.id.trim() : "";
    if (!id) return bad(respond, "expected { id }");
    const ref = installedPluginRefs().find((r) => r.id === id);
    if (!ref) return bad(respond, `unknown plugin "${id}"`);
    const snapshot = await readConfigFileSnapshot();
    if (!snapshot.valid)
      return bad(respond, "config file is invalid; fix it before updating plugins");
    const cached = readUpdateState().plugins[id];
    const entitlement = typeof p.token === "string" && p.token.trim() ? p.token.trim() : undefined;
    const target = typeof p.version === "string" ? p.version : cached?.latestVersion;
    const progress = progressFor(broadcast, id, target);
    progress.stage("downloading", { received: 0, total: cached?.sizeBytes ?? null, pct: 0 });
    try {
      const { inspection } = await prepareRegistryInstall(
        {
          id,
          version: target,
          token: entitlement,
          registryUrl: cached?.registryUrl,
          onProgress: progress.bytes,
        },
        { config: snapshot.config },
      );
      // prepareRegistryInstall verified the sha256 the registry published + the manifest.
      progress.stage("verifying", { sha256: inspection.sha256 });
      const rebuild =
        inspection.action === "reinstall" &&
        cached?.rebuild === true &&
        cached.sha256?.toLowerCase() === inspection.sha256;
      if (
        (inspection.action === "reinstall" && !rebuild) ||
        inspection.action === "already-installed"
      ) {
        return respond(true, {
          ok: true,
          status: "up-to-date",
          id,
          version: inspection.manifest.version,
        });
      }
      if (inspection.action === "downgrade") {
        return bad(
          respond,
          `${id} ${inspection.currentVersion} is newer than the registry's ${inspection.manifest.version}`,
        );
      }
      if (inspection.newPermissions.length || inspection.needsOverrideConfirmation) {
        progress.stage("needs-review");
        return respond(true, {
          ok: true,
          status: "needs-review",
          review: reviewPayload(remember(inspection)),
        });
      }
      progress.stage("installing");
      const commit = await commitPluginPackage(inspection, {
        config: snapshot.config,
        acceptedPermissions: [],
        allowReinstall: rebuild,
      });
      const done = await persist(
        respond,
        commit,
        `plugins.update ${id}@${commit.version}`,
        snapshot.config,
        (stage) => progress.stage(stage),
      );
      emit(broadcast, UPDATES_CHANGED_EVENT, { id });
      if (!done) {
        progress.stage("failed", { rolledBack: true });
        return;
      }
      progress.stage("done", {
        reloaded: done.reloaded ?? null,
        restartRequired: done.restartRequired,
      });
      appendPluginLog(id, "info", `updated ${commit.previousVersion ?? "?"} → ${commit.version}`);
      respond(true, {
        ok: true,
        status: "updated",
        id,
        version: commit.version,
        previousVersion: commit.previousVersion ?? null,
        rollbackAvailable: Boolean(commit.record.previous),
        ...done,
      });
    } catch (err) {
      progress.stage("failed", { code: packageErrorDetails(err).code ?? null });
      fail(respond, err);
    }
  },

  "plugins.rollback": async ({ params, respond, context }) => {
    const id =
      typeof (params as { id?: unknown }).id === "string"
        ? String((params as { id: string }).id).trim()
        : "";
    if (!id) return bad(respond, "expected { id }");
    const snapshot = await readConfigFileSnapshot();
    if (!snapshot.valid) return bad(respond, "config file is invalid; fix it before rolling back");
    try {
      const result = rollbackPluginPackage({ id, config: snapshot.config });
      const done = await persist(
        respond,
        result,
        `plugins.rollback ${id}@${result.version}`,
        snapshot.config,
      );
      emit(context?.broadcast as Broadcast, UPDATES_CHANGED_EVENT, { id });
      if (!done) return;
      appendPluginLog(id, "warn", `rolled back ${result.from} → ${result.version}`);
      respond(true, {
        ok: true,
        id,
        version: result.version,
        from: result.from,
        restored: result.restored,
        ...done,
      });
    } catch (err) {
      fail(respond, err);
    }
  },

  "plugins.marketplace.list": async ({ params, respond }) => {
    const snapshot = await readConfigFileSnapshot();
    const config = snapshot.config;
    let registryUrl: string;
    try {
      registryUrl = marketplaceRegistryUrl({ config });
    } catch (err) {
      return fail(respond, err);
    }
    const refresh = (params as { refresh?: unknown }).refresh === true;
    const annotate = (index: {
      generatedAt: string;
      plugins: import("../../plugins/packages/registry-client.js").RegistryEntry[];
    }) => {
      const refs = new Map(installedPluginRefs().map((r) => [r.id, r]));
      const installs = config.plugins?.installs ?? {};
      return {
        registryUrl,
        generatedAt: index.generatedAt,
        hostVersion: VERSION,
        plugins: index.plugins.map((e) => {
          const ref = refs.get(e.id);
          const cloud = isFleetTenantMachine() ? cloudPluginDecision(e.id, "global") : null;
          const policyRefusal = tenantInstallRefusal(e.id, {
            kind: "registry",
            registryUrl,
            firstParty: e.firstParty,
          });
          // A paid first-party plugin this install is entitled to (plan / purchase /
          // owner grant): no Buy on its marketplace card.
          const access = e.firstParty ? pluginAccessDecision(e.id) : null;
          return {
            ...e,
            priceLabel: formatPrice(e.pricing),
            entitled: Boolean(access && access.requires.purchase && access.loadable),
            entitledSource: access?.loadable ? (access.source ?? null) : null,
            installed: ref
              ? {
                  version: ref.version ?? null,
                  origin: ref.origin,
                  package: Boolean(installs[e.id]),
                  // A seller-delivered listing has nothing to update from.
                  updateAvailable:
                    e.distribution !== "external" && isNewerVersion(e.version, ref.version),
                }
              : null,
            compatible: hostSatisfiesMin(VERSION, e.minHostVersion),
            cloud,
            blocked: policyRefusal,
          };
        }),
      };
    };
    if (
      !refresh &&
      marketCache &&
      marketCache.url === registryUrl &&
      Date.now() - marketCache.at < MARKET_CACHE_MS
    ) {
      return respond(true, annotate(marketCache.payload as Parameters<typeof annotate>[0]));
    }
    try {
      const index = await createRegistryClient({ registryUrl }).index();
      marketCache = { url: registryUrl, at: Date.now(), payload: index };
      respond(true, annotate(index));
    } catch (err) {
      fail(respond, err);
    }
  },

  "plugins.marketplace.get": async ({ params, respond }) => {
    const id =
      typeof (params as { id?: unknown }).id === "string"
        ? String((params as { id: string }).id).trim()
        : "";
    if (!id) return bad(respond, "expected { id }");
    const snapshot = await readConfigFileSnapshot();
    try {
      const registryUrl = marketplaceRegistryUrl({ config: snapshot.config });
      const detail = await createRegistryClient({ registryUrl }).plugin(id);
      respond(true, {
        registryUrl,
        hostVersion: VERSION,
        plugin: { ...detail, priceLabel: formatPrice(detail.pricing) },
      });
    } catch (err) {
      fail(respond, err);
    }
  },
};

/** Test hook. */
export function resetPluginPackageSessionsForTests(): void {
  uploads.clear();
  reviews.clear();
  marketCache = null;
}
