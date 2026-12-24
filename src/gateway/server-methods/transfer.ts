/**
 * Backup & Transfer RPCs (Settings › Backup & Transfer). Admin-scope only:
 * none of these are in READ_METHODS/WRITE_METHODS, so operator.admin is required.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveSharedDir } from "../../config/paths.js";
import { COMPONENTS, PRESETS } from "../../transfer/components.js";
import {
  cleanModes,
  createPairing,
  formatProbeFailure,
  loadPairings,
  probeCode,
  publicPairing,
  releaseChannels,
  revokePairing,
  sendToInstance,
  updatePairing,
} from "../../transfer/direct.js";
import { exportBundle } from "../../transfer/export.js";
import {
  importBundle,
  isComplete,
  readKeptPluginData,
  rollbackJournal,
  useIncomingPluginData,
  type ImportReport,
} from "../../transfer/import.js";
import { createJob, getJob, listJobs, progressInto, runJob } from "../../transfer/jobs.js";
import { repairVaultsFromImport } from "../../transfer/keyed-vault.js";
import { checklistOk, moveChecklist } from "../../transfer/move-checklist.js";
import {
  loadSchedule,
  publicSchedule,
  runScheduledBackup,
  saveSchedule,
  sealPassphrase,
} from "../../transfer/schedule.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

export function transferStateDir(): string {
  return resolveSharedDir();
}
export function transferExportsDir(): string {
  return path.join(transferStateDir(), "transfer", "exports");
}
export function transferUploadsDir(): string {
  return path.join(transferStateDir(), "transfer", "uploads");
}

function bad(respond: Parameters<GatewayRequestHandlers[string]>[0]["respond"], msg: string) {
  respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, msg));
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function safeName(v: unknown): string | null {
  const s = str(v);
  return s && /^[\w.-]+\.(ibbundle|zip)$/.test(s) ? s : null;
}

/** Strip the per-file list (can be 100k entries) from what the UI receives. */
function summarizeManifest(m: Awaited<ReturnType<typeof exportBundle>>["manifest"]) {
  const { files: _files, ...rest } = m;
  return rest;
}

function summarizeReport(r: ImportReport) {
  const checklist = moveChecklist(r);
  return { ...r, complete: isComplete(r), checklist, checklistOk: checklistOk(checklist) };
}

let restartHook: ((reason: string) => void) | null = null;
/** server.impl wires the in-process restart so imported stores reload. */
export function setTransferRestartHook(fn: (reason: string) => void) {
  restartHook = fn;
}
export function requestRestartAfterImport(report: ImportReport) {
  if (report.ok && !report.dryRun) restartHook?.(`instance transfer ${report.importId}`);
}

const handlers: GatewayRequestHandlers = {
  "transfer.components": ({ respond }) => {
    respond(true, { components: COMPONENTS, presets: PRESETS });
  },

  /** Dry-run export: the completeness/inventory report, no file written. */
  "transfer.inventory": async ({ params, respond }) => {
    try {
      const { resolveBundledPluginsDir } = await import("../../plugins/bundled-dir.js");
      const res = await exportBundle({
        stateDir: transferStateDir(),
        homeDir: os.homedir(),
        dryRun: true,
        components: (params as { components?: string[] }).components,
        passphrase: str((params as { passphrase?: unknown }).passphrase)
          ? "dry-run-placeholder"
          : undefined,
        bundledPluginsDir: resolveBundledPluginsDir() ?? null,
        infinibotVersion: await (await import("../../infra/backup.js")).readInfinibotVersion(),
      });
      respond(true, summarizeManifest(res.manifest));
    } catch (e) {
      respond(false, undefined, errorShape(ErrorCodes.INTERNAL_ERROR, String(e)));
    }
  },

  "transfer.export": async ({ params, respond }) => {
    const p = params as { components?: string[]; passphrase?: string };
    if (
      p.passphrase !== undefined &&
      (typeof p.passphrase !== "string" || p.passphrase.length < 8)
    ) {
      return bad(respond, "passphrase must be at least 8 characters");
    }
    const job = createJob("export", "export");
    const dir = transferExportsDir();
    const name = `infinibot-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.ibbundle`;
    void runJob(job, async () => {
      const { resolveBundledPluginsDir } = await import("../../plugins/bundled-dir.js");
      const res = await exportBundle({
        stateDir: transferStateDir(),
        homeDir: os.homedir(),
        outPath: path.join(dir, name),
        components: p.components,
        passphrase: p.passphrase,
        bundledPluginsDir: resolveBundledPluginsDir(),
        infinibotVersion: await (await import("../../infra/backup.js")).readInfinibotVersion(),
        onProgress: progressInto(job),
      });
      // Keep the 3 newest exports.
      const all = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".ibbundle"))
        .sort();
      for (const old of all.slice(0, Math.max(0, all.length - 3))) {
        fs.rmSync(path.join(dir, old), { force: true });
        fs.rmSync(path.join(dir, `${old}.manifest.json`), { force: true });
      }
      return {
        file: name,
        bytes: res.bytes,
        download: `/backup/transfer/download/${name}`,
        manifest: summarizeManifest(res.manifest),
      };
    }).catch(() => undefined);
    respond(true, { jobId: job.id });
  },

  /** Dry-run report for an uploaded bundle (file = name from /backup/transfer/upload). */
  "transfer.import.inspect": async ({ params, respond }) => {
    const p = params as {
      file?: string;
      passphrase?: string;
      modes?: Record<string, never>;
      channels?: Record<string, never>;
      components?: string[];
      defaultMode?: never;
    };
    const name = safeName(p.file);
    if (!name) return bad(respond, "file required");
    const file = path.join(transferUploadsDir(), name);
    if (!fs.existsSync(file)) return bad(respond, "upload not found");
    const job = createJob("import", `inspect ${name}`);
    void runJob(job, async () =>
      summarizeReport(
        await importBundle({
          bundlePath: file,
          stateDir: transferStateDir(),
          homeDir: os.homedir(),
          passphrase: str(p.passphrase),
          dryRun: true,
          modes: p.modes,
          channels: p.channels,
          components: p.components,
          defaultMode: p.defaultMode,
          allowRunning: true,
          onProgress: progressInto(job),
        }),
      ),
    ).catch(() => undefined);
    respond(true, { jobId: job.id });
  },

  "transfer.import.apply": async ({ params, respond }) => {
    const p = params as {
      file?: string;
      passphrase?: string;
      modes?: Record<string, never>;
      channels?: Record<string, never>;
      components?: string[];
      defaultMode?: never;
    };
    const name = safeName(p.file);
    if (!name) return bad(respond, "file required");
    const file = path.join(transferUploadsDir(), name);
    if (!fs.existsSync(file)) return bad(respond, "upload not found");
    const job = createJob("import", `import ${name}`);
    void runJob(job, async () => {
      const report = await importBundle({
        bundlePath: file,
        stateDir: transferStateDir(),
        homeDir: os.homedir(),
        passphrase: str(p.passphrase),
        modes: p.modes,
        channels: p.channels,
        components: p.components,
        defaultMode: p.defaultMode,
        allowRunning: true,
        onProgress: progressInto(job),
      });
      if (report.ok) {
        fs.rmSync(file, { force: true });
        requestRestartAfterImport(report);
      }
      return summarizeReport(report);
    }).catch(() => undefined);
    respond(true, { jobId: job.id });
  },

  "transfer.rollback": async ({ params, respond }) => {
    const id = str((params as { importId?: unknown }).importId);
    if (!id || !/^imp-[\w-]+$/.test(id)) return bad(respond, "importId required");
    const dir = path.join(transferStateDir(), "transfer", "rollback", id);
    if (!fs.existsSync(path.join(dir, "journal.jsonl")))
      return bad(respond, "no rollback journal for that import");
    if (fs.existsSync(path.join(dir, "ROLLED_BACK"))) return bad(respond, "already rolled back");
    const res = await rollbackJournal(dir);
    restartHook?.(`instance transfer rollback ${id}`);
    respond(true, res);
  },

  /** Plugin data an import kept/merged from this instance (incoming copies saved). */
  "transfer.import.kept": async ({ params, respond }) => {
    const id = str((params as { importId?: unknown }).importId);
    if (!id || !/^imp-[\w-]+$/.test(id)) return bad(respond, "importId required");
    respond(true, {
      importId: id,
      keptPluginData: await readKeptPluginData(transferStateDir(), id),
    });
  },

  /** "Use the incoming version": put an import's set-aside plugin files in place (replace). */
  "transfer.import.useIncoming": async ({ params, respond }) => {
    const p = params as { importId?: unknown; pluginId?: unknown; files?: unknown };
    const id = str(p.importId);
    if (!id || !/^imp-[\w-]+$/.test(id)) return bad(respond, "importId required");
    const files = Array.isArray(p.files)
      ? p.files.filter((f): f is string => typeof f === "string")
      : undefined;
    try {
      const res = await useIncomingPluginData({
        stateDir: transferStateDir(),
        importId: id,
        pluginId: str(p.pluginId),
        files,
      });
      if (res.ok) restartHook?.(`instance transfer: use incoming plugin data (${res.importId})`);
      respond(true, res);
    } catch (e) {
      bad(respond, e instanceof Error ? e.message : String(e));
    }
  },

  "transfer.imports.list": ({ respond }) => {
    const dir = path.join(transferStateDir(), "transfer", "rollback");
    const out: unknown[] = [];
    try {
      for (const id of fs.readdirSync(dir).sort().reverse().slice(0, 20)) {
        let rep: Partial<ImportReport> | null = null;
        try {
          rep = JSON.parse(
            fs.readFileSync(path.join(dir, id, "report.json"), "utf8"),
          ) as ImportReport;
        } catch {
          // no report
        }
        out.push({
          importId: id,
          ok: rep?.ok ?? null,
          rolledBack: fs.existsSync(path.join(dir, id, "ROLLED_BACK")) || rep?.rolledBack === true,
          error: rep?.error ?? null,
          source: rep?.source ?? null,
          keptPluginData: rep?.keptPluginData ?? null,
          kind: (rep as { kind?: string } | null)?.kind ?? "import",
        });
      }
    } catch {
      // none yet
    }
    respond(true, { imports: out });
  },

  /**
   * Make a receive code. The gateway works out where ANOTHER machine can reach
   * it (Tailscale IP/name from the network interfaces + LocalAPI, LAN) and
   * opens the dedicated inbox listener there (works with a loopback-only
   * gateway). `urls` = the browser's origins (kept only if not loopback),
   * `manual` = addresses the user typed. Loopback goes only into the
   * same-machine list of the code.
   */
  "transfer.pair.create": async ({ params, respond }) => {
    const p = params as {
      urls?: unknown;
      manual?: unknown;
      lan?: unknown;
      port?: unknown;
      purpose?: unknown;
      ttlMinutes?: unknown;
      label?: unknown;
      keep?: unknown;
      modes?: unknown;
      defaultMode?: unknown;
      relay?: unknown;
      serve?: unknown;
      autoFirewall?: unknown;
    };
    const strs = (v: unknown) =>
      Array.isArray(v)
        ? v.filter((u): u is string => typeof u === "string" && u.trim() !== "")
        : [];
    const browser = strs(p.urls).filter((u) => /^https?:\/\//.test(u));
    const manual = strs(p.manual);
    try {
      const { resolvePairingAddresses } = await import("../transfer-reach.js");
      const { resolveGatewayPort } = await import("../../config/paths.js");
      const purpose = p.purpose === "backup" ? "backup" : "import";
      const addrs = await resolvePairingAddresses({
        browserOrigins: browser,
        manual,
        lan: typeof p.lan === "boolean" ? p.lan : undefined,
        port: typeof p.port === "number" && p.port > 0 && p.port < 65536 ? p.port : undefined,
        gatewayPort: resolveGatewayPort(),
        // Backups go to an always-on box: no relay mailbox for those.
        relay: purpose === "import" && p.relay !== false,
        serve: p.serve !== false,
        autoFirewall: p.autoFirewall !== false,
      });
      const { pairing, code } = createPairing({
        stateDir: transferStateDir(),
        urls: [...addrs.remote.map((c) => c.url), ...addrs.local.map((c) => c.url)],
        purpose,
        relay: addrs.relay ?? null,
        ttlMinutes:
          typeof p.ttlMinutes === "number"
            ? Math.min(Math.max(5, p.ttlMinutes), 60 * 24 * 366)
            : undefined,
        label: str(p.label),
        keep: typeof p.keep === "number" ? Math.min(Math.max(1, p.keep), 60) : undefined,
        modes: cleanModes(p.modes),
        defaultMode: cleanModes({ d: p.defaultMode })?.d,
      });
      if (pairing.relay) {
        const { startRelayReceiver } = await import("../transfer-connect.js");
        const { getInboxListenerManager } = await import("../transfer-reach.js");
        const gwPort = resolveGatewayPort();
        startRelayReceiver({
          stateDir: transferStateDir(),
          pairing,
          localBase: () => getInboxListenerManager().loopbackBase() ?? `http://127.0.0.1:${gwPort}`,
          log: (m) => console.warn(`[transfer] ${m}`),
        });
      }
      respond(true, {
        code,
        pairing: publicPairing(pairing),
        e2e: Boolean(pairing.secretKey),
        relay: pairing.relay ? { base: pairing.relay.base } : null,
        serve: addrs.serve ?? null,
        addresses: addrs.remote,
        localAddresses: addrs.local,
        warnings: addrs.warnings,
        listener: addrs.listener,
        tailscale: addrs.tailscale
          ? {
              ipv4: addrs.tailscale.ipv4,
              ipv6: addrs.tailscale.ipv6,
              dnsName: addrs.tailscale.dnsName,
              source: addrs.tailscale.source,
            }
          : null,
        firewall: addrs.firewall,
      });
    } catch (e) {
      respond(false, undefined, errorShape(ErrorCodes.INTERNAL_ERROR, String(e)));
    }
  },

  /** "Test connection": probe every address in a code (no upload). */
  "transfer.probe": async ({ params, respond }) => {
    const code = str((params as { code?: unknown }).code);
    if (!code) return bad(respond, "code required");
    try {
      const s = await probeCode({ code, stateDir: transferStateDir() });
      respond(true, {
        ok: s.ok,
        picked: s.picked,
        results: s.results,
        advice: s.advice,
        message: s.ok ? `Connected to ${s.picked?.url}` : formatProbeFailure(s),
      });
    } catch (e) {
      respond(true, {
        ok: false,
        picked: null,
        results: [],
        advice: [e instanceof Error ? e.message : String(e)],
        message: e instanceof Error ? e.message : String(e),
      });
    }
  },

  /** Windows: add the inbound firewall rule for the inbox port (UAC prompt). */
  "transfer.firewall.allow": async ({ respond }) => {
    const { getInboxListenerManager } = await import("../transfer-reach.js");
    const { repairWindowsFirewall } = await import("../transfer-connect.js");
    const port = getInboxListenerManager().current()?.port;
    if (!port) return bad(respond, "no transfer port is open — make a code first");
    if (process.platform !== "win32")
      return respond(true, { started: false, message: "only needed on Windows" });
    // One UAC prompt; the result shows up in transfer.connect.status.
    void repairWindowsFirewall(port).catch(() => undefined);
    respond(true, { started: true, message: "Windows will ask for permission — click Yes." });
  },

  /** Receiver: live "how can the other PC reach me" for a code (firewall / secure link / relay). */
  "transfer.connect.status": async ({ params, respond }) => {
    const id = str((params as { id?: unknown }).id);
    const { getInboxListenerManager } = await import("../transfer-reach.js");
    const c = await import("../transfer-connect.js");
    const pairing = id ? loadPairings(transferStateDir()).find((x) => x.id === id) : undefined;
    const h = getInboxListenerManager().current();
    respond(true, {
      pairing: pairing ? publicPairing(pairing) : null,
      listener: h ? { port: h.port, hosts: h.hosts, failed: h.failed } : null,
      firewall: c.firewallState(),
      serve: c.tailscaleServeState(),
      relay: id ? c.relayStatus(id) : null,
    });
  },

  /** "Fix logins": put the moved key + sealed files of an import in place (consistent set). */
  "transfer.vault.repair": async ({ params, respond }) => {
    const id = str((params as { importId?: unknown }).importId);
    if (!id || !/^imp-[\w-]+$/.test(id)) return bad(respond, "importId required");
    try {
      const res = await repairVaultsFromImport(transferStateDir(), id);
      if (res.ok) restartHook?.(`instance transfer: logins repaired (${id})`);
      respond(true, res);
    } catch (e) {
      bad(respond, e instanceof Error ? e.message : String(e));
    }
  },

  "transfer.pair.list": ({ respond }) => {
    respond(true, { pairings: loadPairings(transferStateDir()).map(publicPairing) });
  },

  "transfer.pair.get": ({ params, respond }) => {
    const id = str((params as { id?: unknown }).id);
    const p = loadPairings(transferStateDir()).find((x) => x.id === id);
    if (!p) return bad(respond, "unknown pairing");
    respond(true, {
      pairing: { ...publicPairing(p), report: p.report ? summarizeReport(p.report) : null },
    });
  },

  /** Change this side's per-component modes for a waiting code (they win over the sender's). */
  "transfer.pair.update": ({ params, respond }) => {
    const p = params as { id?: unknown; modes?: unknown; defaultMode?: unknown };
    const id = str(p.id);
    if (!id || !loadPairings(transferStateDir()).some((x) => x.id === id))
      return bad(respond, "unknown pairing");
    const next = updatePairing(transferStateDir(), id, {
      modes: cleanModes(p.modes),
      defaultMode: cleanModes({ d: p.defaultMode })?.d,
    });
    respond(true, { pairing: next ? publicPairing(next) : null });
  },

  "transfer.pair.revoke": ({ params, respond }) => {
    const id = str((params as { id?: unknown }).id);
    if (!id) return bad(respond, "id required");
    respond(true, { revoked: revokePairing(transferStateDir(), id) });
    void import("../transfer-connect.js")
      .then((m) => m.stopRelayReceiver(id))
      .catch(() => undefined);
    void import("../transfer-reach.js")
      .then((m) => m.getInboxListenerManager().closeIfIdle())
      .catch(() => undefined);
  },

  /** Send this instance to another one (pairing code from the receiving side). */
  "transfer.send": ({ params, respond }) => {
    const p = params as {
      code?: string;
      components?: string[];
      passphrase?: string;
      dryRun?: boolean;
      modes?: Record<string, never>;
      channels?: Record<string, never>;
      defaultMode?: never;
      /** "move" (default for the wizard) pauses Infinitrade here once the other PC applies it. */
      intent?: "move" | "copy";
      stopInfinitrade?: boolean;
      targetLabel?: string;
    };
    if (!str(p.code)) return bad(respond, "code required");
    const job = createJob(
      "send",
      p.intent === "move" ? "move to another PC" : "send to another instance",
    );
    const stopOld = p.intent === "move" && p.stopInfinitrade !== false && p.dryRun !== true;
    let handoff: unknown = null;
    void runJob(job, async () => {
      const { stopInfinitradeHere, resumeInfinitradeHere } =
        await import("../../transfer/handoff.js");
      const res = await sendToInstance({
        onConnected: (c) => {
          job.via = c.via;
          job.viaLabel = c.label;
        },
        beforeCommit: stopOld
          ? async () => {
              job.phase = "pausing Infinitrade here";
              handoff = await stopInfinitradeHere(
                transferStateDir(),
                str(p.targetLabel) ?? "your other PC",
              );
            }
          : undefined,
        onCommitFailed: stopOld
          ? async () => {
              if (handoff)
                handoff = {
                  ...(handoff as object),
                  undone: await resumeInfinitradeHere(transferStateDir()),
                };
            }
          : undefined,
        code: p.code as string,
        stateDir: transferStateDir(),
        homeDir: os.homedir(),
        components: p.components,
        passphrase: str(p.passphrase),
        dryRun: p.dryRun === true,
        modes: p.modes,
        defaultMode: p.defaultMode,
        channels: p.channels,
        onProgress: (e) => {
          job.phase = e.phase;
          job.done = e.done;
          job.total = e.total;
        },
      });
      if (res.channelsReleased.length)
        restartHook?.(`channels moved: ${res.channelsReleased.join(", ")}`);
      return { ...res, handoff, report: res.report ? summarizeReport(res.report) : null };
    }).catch(() => undefined);
    respond(true, { jobId: job.id });
  },

  "transfer.channels.release": async ({ params, respond }) => {
    const ids = (params as { ids?: unknown }).ids;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string"))
      return bad(respond, "ids required");
    const done = await releaseChannels(transferStateDir(), ids as string[]);
    if (done.length) restartHook?.(`channels released: ${done.join(", ")}`);
    respond(true, { released: done });
  },

  "transfer.jobs.list": ({ respond }) => {
    respond(true, { jobs: listJobs().map(({ result: _r, ...j }) => j) });
  },

  "transfer.jobs.get": ({ params, respond }) => {
    const job = getJob(String((params as { id?: unknown }).id ?? ""));
    if (!job) return bad(respond, "unknown job");
    respond(true, { job });
  },

  "transfer.schedule.get": ({ respond }) => {
    respond(true, { schedule: publicSchedule(loadSchedule(transferStateDir())) });
  },

  "transfer.schedule.set": ({ params, respond }) => {
    const p = params as {
      enabled?: unknown;
      everyHours?: unknown;
      dir?: unknown;
      keep?: unknown;
      components?: unknown;
      passphrase?: unknown;
      clearPassphrase?: unknown;
      remoteCode?: unknown;
    };
    const sd = transferStateDir();
    const s = loadSchedule(sd);
    if (typeof p.enabled === "boolean") s.enabled = p.enabled;
    if (typeof p.everyHours === "number")
      s.everyHours = Math.min(Math.max(1, Math.round(p.everyHours)), 24 * 30);
    if (typeof p.keep === "number") s.keep = Math.min(Math.max(1, Math.round(p.keep)), 100);
    if (str(p.dir)) s.dir = path.resolve(str(p.dir) as string);
    if (Array.isArray(p.components) || typeof p.components === "string")
      s.components = p.components as string[];
    if (typeof p.passphrase === "string") {
      if (p.passphrase.length < 8) return bad(respond, "passphrase must be at least 8 characters");
      s.passphraseEnc = sealPassphrase(sd, p.passphrase);
    }
    if (p.clearPassphrase === true) s.passphraseEnc = null;
    if (typeof p.remoteCode === "string") s.remoteCode = p.remoteCode.trim() || null;
    saveSchedule(sd, s);
    respond(true, { schedule: publicSchedule(s) });
  },

  "transfer.schedule.run": ({ respond }) => {
    const job = createJob("backup", "backup now");
    void runJob(job, async () =>
      runScheduledBackup(transferStateDir(), { homeDir: os.homedir() }),
    ).catch(() => undefined);
    respond(true, { jobId: job.id });
  },
};

export const TRANSFER_METHODS = Object.keys(handlers);
export const transferHandlers = handlers;
