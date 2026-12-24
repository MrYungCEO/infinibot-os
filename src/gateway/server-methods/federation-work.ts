/**
 * Federation multi-device work RPCs (2026-12-06).
 *
 * Capabilities:  federation.capabilities.probe / .registry
 * Pairing:       federation.pair.create / .list / .revoke   (+ HTTP /federation-pair/<code>)
 * Health:        federation.doctor
 * Master queue:  federation.work.submit / list / get / explain / cancel / retry / merge
 * Device runner: federation.work.run / status / cancel / detail
 *
 * Everything starts lazily on first use so a gateway that never touches
 * multi-device work behaves exactly as before.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../../config/config.js";
import { resolveStateDir } from "../../config/paths.js";
import { probeCapabilities, type CapabilityReport } from "../../federation/capability-probe.js";
import { CapabilityRegistry, type RegistryView } from "../../federation/capability-registry.js";
import {
  fedBackend,
  fetchResultBranch,
  inspectRepo,
  localLoad,
  readOffloadSettings,
  writeOffloadSettings,
  type OffloadMode,
  type OffloadSettings,
} from "../../federation/coder-offload.js";
import { mergeBack, strandedCommits, runGit } from "../../federation/fed-git.js";
import { getFederationHub } from "../../federation/hub.js";
import { forwardGatewayCallToNode } from "../../federation/hub-forward.js";
import { getPairingCodeStore, formatCode } from "../../federation/pairing-code.js";
import { getFederationSatellite } from "../../federation/satellite.js";
import { WorkRunner } from "../../federation/work-runner.js";
import {
  rankNodes,
  WorkScheduler,
  type JobStatus,
  type RunPayload,
  type SchedNode,
  type WorkSpec,
  type WorkTask,
} from "../../federation/work-scheduler.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";

type Broadcast = GatewayRequestHandlerOptions["context"]["broadcast"];

const LOCAL = "local";
const PROBE_REFRESH_MS = 5 * 60_000;
const TICK_MS = 3000;

interface State {
  registry: CapabilityRegistry;
  runner: WorkRunner;
  scheduler: WorkScheduler;
  timer?: NodeJS.Timeout;
  broadcast?: Broadcast;
  probing: Map<string, number>;
  inflight: Map<string, Promise<void>>;
}

let state: State | null = null;

function fedDir(): string {
  return path.join(resolveStateDir(), "federation");
}

export function localDeviceName(): string {
  try {
    const cfg = loadConfig() as { federation?: { nodeName?: string } };
    return cfg.federation?.nodeName || os.hostname();
  } catch {
    return os.hostname();
  }
}

function maxConcurrentLocal(): number {
  try {
    const cfg = loadConfig() as {
      federation?: { work?: { maxConcurrent?: number; allowMaster?: boolean } };
    };
    return cfg.federation?.work?.maxConcurrent ?? 2;
  } catch {
    return 2;
  }
}

function emit(event: string, payload: unknown): void {
  try {
    state?.broadcast?.(event, payload, { dropIfSlow: true });
  } catch {
    /* ignore */
  }
}

function connectedNodes(): {
  id: string;
  name: string;
  online: boolean;
  version?: string;
  lastHeartbeat?: number;
}[] {
  const hub = getFederationHub();
  if (!hub) return [];
  try {
    return hub.getConnectedNodes().map((n) => ({
      id: n.id,
      name: n.manifest?.name ?? n.id,
      online: n.state === "registered",
      version: (n.manifest?.capabilities as { version?: string } | undefined)?.version,
      lastHeartbeat: n.lastHeartbeat,
    }));
  } catch {
    return [];
  }
}

/** Registry rows are keyed by node id, but satellite ids change per boot — fall back to name. */
function registryFor(reg: CapabilityRegistry, id: string, name: string): RegistryView | undefined {
  return reg.get(id) ?? reg.list().find((r) => r.nodeName === name && r.nodeId !== LOCAL);
}

export function listSchedNodes(): SchedNode[] {
  const s = ensureState();
  const out: SchedNode[] = [];
  const local = s.registry.get(LOCAL);
  out.push({
    nodeId: LOCAL,
    nodeName: localDeviceName(),
    online: true,
    report: local?.report,
    reportStale: local?.stale,
    maxConcurrent: maxConcurrentLocal(),
  });
  const seen = new Set<string>();
  for (const n of connectedNodes()) {
    const row = registryFor(s.registry, n.id, n.name);
    seen.add(n.name);
    out.push({
      nodeId: n.id,
      nodeName: n.name,
      online: n.online,
      report: row?.report,
      reportStale: row?.stale,
    });
  }
  return out;
}

async function refreshProbes(force = false): Promise<void> {
  const s = ensureState();
  const now = Date.now();
  const due = (id: string, name: string) => {
    const row = id === LOCAL ? s.registry.get(LOCAL) : registryFor(s.registry, id, name);
    const last = s.probing.get(id) ?? 0;
    return (
      (force ||
        !row ||
        now - row.receivedAt > PROBE_REFRESH_MS ||
        (row.nodeId !== id && id !== LOCAL)) &&
      // Never two probes of one node at once; a forced refresh skips the 30 s debounce.
      (force || now - last > 30_000)
    );
  };
  const jobs: Promise<void>[] = [];
  // One probe per node at a time: a caller that needs fresh data (force) joins
  // the probe already running instead of returning stale rows.
  const track = (id: string, p: Promise<void>) => {
    const t = p.finally(() => s.inflight.delete(id));
    s.inflight.set(id, t);
    jobs.push(t);
  };
  const join = (id: string): boolean => {
    const cur = s.inflight.get(id);
    if (cur) jobs.push(cur);
    return !!cur;
  };
  if (!join(LOCAL) && due(LOCAL, localDeviceName())) {
    s.probing.set(LOCAL, now);
    track(
      LOCAL,
      probeCapabilities({ diskPath: resolveStateDir() }).then((r) => {
        s.registry.upsert(LOCAL, localDeviceName(), r);
        emit("federation.capabilities.updated", { nodeId: LOCAL });
      }),
    );
  }
  for (const n of connectedNodes()) {
    if (!n.online || join(n.id) || !due(n.id, n.name)) continue;
    s.probing.set(n.id, now);
    track(
      n.id,
      forwardGatewayCallToNode<{ report: CapabilityReport }>(
        n.id,
        "federation.capabilities.probe",
        {},
        45_000,
      ).then((res) => {
        if (res.success && res.payload?.report) {
          // Drop any older row for the same device under a previous boot id.
          for (const old of s.registry.list())
            if (old.nodeName === n.name && old.nodeId !== n.id && old.nodeId !== LOCAL)
              s.registry.remove(old.nodeId);
          s.registry.upsert(n.id, n.name, res.payload.report);
          emit("federation.capabilities.updated", { nodeId: n.id });
        } else {
          s.registry.markError(n.id, res.error ?? "probe failed");
        }
      }),
    );
  }
  await Promise.allSettled(jobs);
}

function repoKey(url: string): string {
  return createHash("sha1").update(url).digest("hex").slice(0, 12);
}

async function ensureMasterClone(remoteUrl: string): Promise<string> {
  const dir = path.join(fedDir(), "merge", repoKey(remoteUrl));
  if (!fs.existsSync(path.join(dir, "HEAD")) && !fs.existsSync(path.join(dir, ".git"))) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const r = await runGit(
      ["clone", "--quiet", "--no-checkout", remoteUrl, dir],
      path.dirname(dir),
    );
    if (r.code !== 0) throw new Error(`clone for merge failed: ${r.stderr.trim()}`);
  }
  return dir;
}

async function mergeTask(
  t: WorkTask,
  opts: { push?: boolean; into?: string } = {},
): Promise<WorkTask["merge"]> {
  const remoteUrl = t.spec.repo.remoteUrl;
  if (!remoteUrl)
    return {
      state: "error",
      error: "merge-back over bundles is not wired yet (shared remote required)",
      at: Date.now(),
    };
  if (!t.finalBranch)
    return { state: "error", error: "task has no finished branch", at: Date.now() };
  const dir = await ensureMasterClone(remoteUrl);
  await runGit(
    ["fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"],
    dir,
  );
  // Include stranded work from earlier attempts (commits a lost device made
  // after its last checkpoint and pushed when it came back).
  const branches = [t.finalBranch];
  for (const a of t.attempts) {
    if (a.branch === t.finalBranch || branches.includes(a.branch)) continue;
    const stranded = await strandedCommits({
      repoDir: dir,
      branchRef: `refs/remotes/origin/${a.branch}`,
      resumedRef: `refs/remotes/origin/${t.finalBranch}`,
    });
    if (stranded.length) branches.push(a.branch);
  }
  const res = await mergeBack({
    repoDir: dir,
    useRemote: true,
    targetBranch: opts.into ?? t.spec.targetBranch,
    branches,
    push: opts.push ?? true,
    scratchDir: path.join(fedDir(), "merge-scratch"),
    message: `Merge federation task ${t.id}: ${t.spec.title}`,
  });
  if (res.ok) return { state: "merged", sha: res.mergedSha, at: Date.now() };
  if (res.conflicts.length)
    return { state: "conflict", conflicts: res.conflicts, error: res.error, at: Date.now() };
  return { state: "error", error: res.error, at: Date.now() };
}

function ensureState(): State {
  if (state) return state;
  const dir = fedDir();
  const registry = new CapabilityRegistry(path.join(dir, "capability-registry.json"));
  const runner = new WorkRunner({ stateDir: resolveStateDir(), deviceName: localDeviceName() });
  const scheduler = new WorkScheduler({
    now: Date.now,
    listNodes: () => listSchedNodes(),
    dispatch: async (nodeId, payload) => {
      if (nodeId === LOCAL) return runner.run(payload);
      const res = await forwardGatewayCallToNode<{ ok: boolean; error?: string }>(
        nodeId,
        "federation.work.run",
        payload,
        180_000,
      );
      if (!res.success) return { ok: false, error: res.error ?? res.code };
      return res.payload ?? { ok: false, error: "empty reply" };
    },
    poll: async (nodeId, taskIds) => {
      if (nodeId === LOCAL) return { ok: true, jobs: runner.status() };
      const res = await forwardGatewayCallToNode<{ jobs: JobStatus[] }>(
        nodeId,
        "federation.work.status",
        { taskIds: [] },
        15_000,
      );
      if (!res.success || !res.payload) return { ok: false, error: res.error ?? res.code };
      void taskIds;
      return { ok: true, jobs: res.payload.jobs };
    },
    cancel: async (nodeId, taskId, attempt) => {
      if (nodeId === LOCAL) {
        await runner.cancel(taskId, attempt);
        return;
      }
      await forwardGatewayCallToNode(nodeId, "federation.work.cancel", { taskId, attempt }, 15_000);
    },
    merge: (t) => mergeTask(t),
    onEvent: (e) => {
      emit("federation.work", e);
      if (e.type === "work.done") void syncResultBack(e.taskId);
    },
    persistFile: path.join(dir, "work", "scheduler.json"),
  });
  state = { registry, runner, scheduler, probing: new Map(), inflight: new Map() };
  return state;
}

/** Coder offload: fetch the finished branch into the workdir it came from (fetch only, never checkout). */
async function syncResultBack(taskId: string): Promise<void> {
  const s = state;
  const t = s?.scheduler.get(taskId);
  const o = t?.spec.origin;
  if (!s || !t || !o?.workdir || !t.finalBranch) return;
  let res: { ok: boolean; ref?: string; sha?: string; error?: string };
  try {
    res = await fetchResultBranch(o.workdir, o.remoteName ?? "origin", t.finalBranch);
  } catch (err) {
    res = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  s.scheduler.update(taskId, (x) => {
    x.sync = { ...res, at: Date.now() };
  });
  emit("federation.work", { type: res.ok ? "work.synced" : "work.sync-failed", taskId, ...res });
}

export interface CoderPlacementInput {
  task: string;
  backend: string | undefined;
  workdir: string;
  /** "auto" | "local" | node name/id; undefined → the offload setting decides. */
  node?: string;
  label?: string;
  model?: string;
  requesterSessionKey?: string;
  activeLocalCoders: number;
  /** test rigs only: accept a local-path remote. */
  allowLocalRemote?: boolean;
}

export type CoderPlacement =
  | { placed: false; reason: string; explicit: boolean }
  | {
      placed: true;
      task: WorkTask;
      nodeId: string;
      nodeName: string;
      reason: string;
      branchPrefix: string;
    };

/**
 * Decide local vs satellite for a coder run, and submit it to the scheduler
 * when it goes remote. Never throws: an explicit node that can't take the run
 * comes back {placed:false, explicit:true} so the caller can refuse; an
 * automatic placement that doesn't qualify just runs locally.
 */
export async function placeCoderRun(input: CoderPlacementInput): Promise<CoderPlacement> {
  const wanted = input.node?.trim();
  const explicitNode = wanted && wanted !== "auto" && wanted !== "local" ? wanted : undefined;
  const explicit = Boolean(wanted && wanted !== "local");
  const no = (reason: string): CoderPlacement => ({ placed: false, reason, explicit });
  if (wanted === "local") return no("node=local");
  let settings: OffloadSettings;
  try {
    settings = readOffloadSettings();
  } catch {
    return no("offload settings unreadable");
  }
  if (!explicit && settings.mode === "off") return no("offload mode off");
  if (getFederationSatellite()) return no("this gateway is a satellite");
  const cfg = loadConfig() as { federation?: { enabled?: boolean; mode?: string } };
  if (!cfg.federation?.enabled || cfg.federation.mode !== "master")
    return no("federation master mode is not enabled");
  const backend = fedBackend(input.backend);
  if (!backend) return no(`backend ${input.backend ?? "?"} has no satellite runner`);
  if (!explicit && settings.mode === "when-busy") {
    const load = localLoad(settings, input.activeLocalCoders);
    if (!load.busy) return no("this machine is not busy");
  }
  const sched = listSchedNodes().filter((n) => n.nodeId !== LOCAL);
  if (!sched.length) return no("no satellites connected");
  const repo = await inspectRepo(input.workdir, input.allowLocalRemote);
  if (!repo.ok) return no(repo.reason ?? "repo not eligible");
  if (repo.dirty && !explicitNode)
    return no("workdir has uncommitted changes (a satellite would not see them)");
  const s = startLoop();
  const probeSpec: WorkSpec = {
    title: "placement",
    repo: { remoteUrl: repo.remoteUrl },
    baseSha: repo.baseSha!,
    targetBranch: repo.branch ?? "main",
    requires: [],
    minFreeDiskGB: 5,
    run: { kind: "coder", backend, prompt: "" },
    pinNode: explicitNode,
  };
  const ranks = rankNodes(probeSpec, sched, s.scheduler.runningCounts());
  const best = ranks.find((r) => r.eligible);
  if (!best) {
    const why = ranks.map((r) => `${r.nodeName}: ${r.reasons.join("; ")}`).join(" | ");
    return no(
      explicitNode
        ? `node ${explicitNode} can't take it (${why || "not connected"})`
        : `no capable satellite (${why})`,
    );
  }
  const reason = explicitNode
    ? `pinned to ${best.nodeName}`
    : settings.mode === "when-busy"
      ? `this machine is busy (${localLoad(settings, input.activeLocalCoders).reasons.join(", ")}); ${best.nodeName} is the best capable satellite`
      : `prefer-satellite: ${best.nodeName} is the best capable satellite`;
  const id = `fedw-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    const task = s.scheduler.submit(
      {
        ...probeSpec,
        title: (input.label || input.task).replace(/\s+/g, " ").slice(0, 80),
        // Pin the attempt to the chosen node; failover may still move it if that node dies.
        pinNode: explicitNode ?? undefined,
        prefer: undefined,
        excludeNodes: [LOCAL],
        // Satellite offline or every attempt failed → one last attempt here
        // (same task id: no duplicate run; the result branch still comes back).
        fallbackNode: LOCAL,
        run: {
          kind: "coder",
          backend,
          prompt: input.task,
          autoApprove: settings.autoApprove,
          ...(input.model ? { model: input.model } : {}),
        },
        checkpointEverySec: 30,
        maxAttempts: 3,
        autoMerge: false,
        origin: {
          via: "coder-tool",
          workdir: input.workdir,
          remoteName: repo.remoteName,
          requesterSessionKey: input.requesterSessionKey,
          label: input.label,
          placement: explicitNode ? "pinned" : (wanted ?? settings.mode),
        },
      },
      id,
    );
    void s.scheduler.tick();
    return {
      placed: true,
      task,
      nodeId: best.nodeId,
      nodeName: best.nodeName,
      reason,
      branchPrefix: `fed/${task.id}/`,
    };
  } catch (err) {
    return no(`submit failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * sessions_spawn placement: best healthy satellite for an agent session.
 * Same policy as coder runs (offload mode + busy check), no git needed.
 */
export async function pickSatelliteForAgent(input: {
  requires: string[];
  explicitAuto: boolean;
}): Promise<{ nodeId?: string; nodeName?: string; reason: string }> {
  const settings = readOffloadSettings();
  if (!input.explicitAuto && settings.mode === "off") return { reason: "offload mode off" };
  if (getFederationSatellite()) return { reason: "this gateway is a satellite" };
  if (!input.explicitAuto && settings.mode === "when-busy") {
    const load = localLoad(settings, await countActiveLocalCoders());
    if (!load.busy) return { reason: "this machine is not busy" };
  }
  const sched = listSchedNodes().filter((n) => n.nodeId !== LOCAL);
  if (!sched.length) return { reason: "no satellites connected" };
  const s = startLoop();
  const ranks = rankNodes(
    {
      title: "agent placement",
      repo: {},
      baseSha: "",
      targetBranch: "",
      requires: input.requires,
      run: { kind: "command", cmd: "" },
    },
    sched,
    s.scheduler.runningCounts(),
    2,
    [],
    false, // agent sessions need the satellite's own InfiniBot, not git
  );
  const best = ranks.filter((r) => r.eligible).sort((a, b) => b.score - a.score)[0];
  if (!best)
    return {
      reason: `no capable satellite (${ranks.map((r) => `${r.nodeName}: ${r.reasons.join("; ")}`).join(" | ")})`,
    };
  return {
    nodeId: best.nodeId,
    nodeName: best.nodeName,
    reason: input.explicitAuto
      ? `node=auto: ${best.nodeName} is the best healthy satellite`
      : `${settings.mode}: ${best.nodeName} is the best healthy satellite`,
  };
}

/** subagents_wait support: federation task ids look like fedw-… */
export function getFederationWorkTask(id: string): WorkTask | undefined {
  return ensureState().scheduler.get(id);
}

export function offloadStatus(activeLocalCoders = 0): {
  settings: OffloadSettings;
  load: ReturnType<typeof localLoad>;
  satellites: { nodeId: string; nodeName: string; online: boolean; coders: string[] }[];
} {
  const settings = readOffloadSettings();
  let satellites: { nodeId: string; nodeName: string; online: boolean; coders: string[] }[] = [];
  try {
    satellites = listSchedNodes()
      .filter((n) => n.nodeId !== LOCAL)
      .map((n) => ({
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        online: n.online,
        coders: (n.report?.ready ?? []).filter((r) => r.startsWith("coder.")),
      }));
  } catch {
    /* no hub */
  }
  return { settings, load: localLoad(settings, activeLocalCoders), satellites };
}

function startLoop(broadcast?: Broadcast): State {
  const s = ensureState();
  if (broadcast) s.broadcast = broadcast;
  if (!s.timer && !getFederationSatellite()) {
    s.timer = setInterval(() => {
      void s.scheduler.tick().catch(() => undefined);
      void refreshProbes().catch(() => undefined);
    }, TICK_MS);
    s.timer.unref?.();
  }
  return s;
}

/**
 * Called at gateway start. Device side: if this device has job records, build
 * the runner now so interrupted jobs are flushed (commit + push) right away,
 * not when the master next asks. Master side: resume the scheduler loop if
 * the persisted queue still has live work. No files → no effect.
 */
export function resumeFederationWorkIfPending(): void {
  try {
    if (fs.existsSync(path.join(fedDir(), "work", "jobs.json"))) ensureState();
  } catch {
    /* ignore */
  }
  try {
    const file = path.join(fedDir(), "work", "scheduler.json");
    if (!fs.existsSync(file)) return;
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as { tasks?: WorkTask[] };
    if ((data.tasks ?? []).some((t) => ["queued", "dispatching", "running"].includes(t.state)))
      startLoop();
  } catch {
    /* ignore */
  }
}

export function stopFederationWork(): void {
  if (state?.timer) clearInterval(state.timer);
  state?.runner.stopAll();
  state = null;
}

export async function countActiveLocalCoders(): Promise<number> {
  try {
    const { listActiveSubagentRuns } = await import("../../agents/subagent-registry.js");
    return listActiveSubagentRuns().filter((r) => Boolean(r.coderBackend)).length;
  } catch {
    return 0;
  }
}

function fail(opts: GatewayRequestHandlerOptions, code: string, message: string): void {
  opts.respond(false, undefined, { code, message });
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function gatewayHttpUrls(port: number): { type: string; url: string }[] {
  const urls: { type: string; url: string }[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    // Container/VM bridges are never reachable from another device.
    if (/^(docker|br-|veth|virbr|vmnet|cni|flannel|podman|lxc|vEthernet)/i.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      urls.push({
        type: a.address.startsWith("100.") ? "tailscale" : "lan",
        url: `http://${a.address}:${port}`,
      });
    }
  }
  return urls.sort((a, b) => (a.type === "tailscale" ? -1 : 1) - (b.type === "tailscale" ? -1 : 1));
}

function semverParts(v?: string): number[] {
  return (v ?? "")
    .split(/[.+-]/)
    .slice(0, 3)
    .map((p) => Number(p) || 0);
}

function execOk(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) =>
    execFile(cmd, args, { timeout: 5000 }, (err, out) => resolve(err ? null : String(out).trim())),
  );
}

export const federationWorkHandlers: GatewayRequestHandlers = {
  // ── capabilities ──────────────────────────────────────────────────────────
  "federation.capabilities.probe": async (opts) => {
    const nodeId = str(opts.params.nodeId);
    const s = ensureState();
    if (nodeId && nodeId !== LOCAL && getFederationHub()) {
      const res = await forwardGatewayCallToNode<{ report: CapabilityReport }>(
        nodeId,
        "federation.capabilities.probe",
        {},
        45_000,
      );
      if (!res.success || !res.payload)
        return fail(opts, res.code ?? "PROBE_FAILED", res.error ?? "probe failed");
      const name = connectedNodes().find((n) => n.id === nodeId)?.name ?? nodeId;
      s.registry.upsert(nodeId, name, res.payload.report);
      emit("federation.capabilities.updated", { nodeId });
      return opts.respond(true, { nodeId, report: res.payload.report });
    }
    const report = await probeCapabilities({ diskPath: resolveStateDir() });
    s.registry.upsert(LOCAL, localDeviceName(), report);
    opts.respond(true, { nodeId: LOCAL, report });
  },

  "federation.capabilities.registry": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    if (opts.params.refresh === true) await refreshProbes(true);
    else void refreshProbes();
    const connected = new Map(connectedNodes().map((n) => [n.name, n]));
    const running = s.scheduler.runningCounts();
    const tasks = s.scheduler.list();
    const rows = s.registry.list().map((r) => {
      const live = r.nodeId === LOCAL ? { id: LOCAL, online: true } : connected.get(r.nodeName);
      const nodeId = live?.id ?? r.nodeId;
      return {
        ...r,
        nodeId,
        online: !!live?.online,
        isLocal: r.nodeId === LOCAL,
        runningTasks: running.get(nodeId) ?? 0,
        tasks: tasks
          .filter(
            (t) =>
              t.attempts.at(-1)?.nodeId === nodeId && ["dispatching", "running"].includes(t.state),
          )
          .map((t) => ({ id: t.id, title: t.spec.title, state: t.state })),
      };
    });
    // Connected nodes we have not probed yet are listed too (honest "unknown").
    for (const n of connected.values()) {
      if (!rows.some((r) => r.nodeId === n.id || r.nodeName === n.name)) {
        rows.push({
          nodeId: n.id,
          nodeName: n.name,
          online: n.online,
          isLocal: false,
          report: null as unknown as CapabilityReport,
          receivedAt: 0,
          ageMs: 0,
          stale: true,
          runningTasks: running.get(n.id) ?? 0,
          tasks: [],
        });
      }
    }
    opts.respond(true, { rows, generatedAt: Date.now() });
  },

  // ── pairing ───────────────────────────────────────────────────────────────
  "federation.pair.create": async (opts) => {
    if (getFederationSatellite())
      return fail(opts, "NOT_MASTER", "pairing codes are minted on the master");
    const label = str(opts.params.label) ?? "new device";
    const ttlMin = Math.min(60, Math.max(2, Number(opts.params.ttlMin) || 10));
    const cfg = loadConfig() as { gateway?: { port?: number; bind?: string } };
    const port = cfg.gateway?.port ?? 18789;
    const urls = gatewayHttpUrls(port);
    const masterUrl =
      str(opts.params.masterUrl) ?? urls[0]?.url.replace(/^http/, "ws") + "/federation";
    const { mintInvite } = await import("../../cli/gateway-cli/federation-invite.js");
    let minted;
    try {
      // The satellite token keeps the normal 30-day life (it is reused on every
      // reconnect); only the pairing CODE is short-lived and single-use.
      minted = mintInvite({ label: localDeviceName(), masterUrl, satelliteName: label });
    } catch (err) {
      return fail(opts, "MINT_FAILED", err instanceof Error ? err.message : String(err));
    }
    const entry = getPairingCodeStore().create(minted.encoded, label, ttlMin * 60_000);
    const code = formatCode(entry.code);
    const primary = urls[0]?.url ?? `http://<master-ip>:${port}`;
    const join = (u: string) => `infinibot federation join --code ${code} --master ${u}`;
    opts.respond(true, {
      code,
      label,
      expiresAt: entry.expiresAt,
      masterUrls: urls,
      bind: cfg.gateway?.bind ?? "loopback",
      reachable: (cfg.gateway?.bind ?? "loopback") !== "loopback",
      commands: {
        installAndJoin: `npm i -g infinibot@latest && ${join(primary)}`,
        join: join(primary),
        perUrl: urls.map((u) => ({ type: u.type, command: join(u.url) })),
      },
      // QR carries the join COMMAND (scanning must not redeem the single-use code).
      qrText: join(primary),
    });
  },

  "federation.pair.list": async (opts) => {
    opts.respond(true, {
      codes: getPairingCodeStore()
        .list()
        .map((e) => ({
          code: formatCode(e.code),
          label: e.label,
          expiresAt: e.expiresAt,
          redeemedAt: e.redeemedAt ?? null,
        })),
    });
  },

  "federation.pair.revoke": async (opts) => {
    const code = str(opts.params.code);
    if (!code) return fail(opts, "INVALID_PARAMS", "code required");
    opts.respond(true, { revoked: getPairingCodeStore().revoke(code) });
  },

  // ── doctor ────────────────────────────────────────────────────────────────
  "federation.doctor": async (opts) => {
    const checks: { id: string; status: "ok" | "warn" | "fail"; detail: string; fix?: string }[] =
      [];
    const cfg = loadConfig() as {
      gateway?: { bind?: string; port?: number };
      federation?: { mode?: string; enabled?: boolean };
    };
    const hub = getFederationHub();
    const sat = getFederationSatellite();
    const role = hub ? "master" : sat ? "satellite" : "standalone";
    checks.push({
      id: "role",
      status: role === "standalone" ? "warn" : "ok",
      detail: `role ${role} (config mode ${cfg.federation?.mode ?? "unset"})`,
      fix:
        role === "standalone"
          ? "Master: set federation.mode=master. Device: run `infinibot federation join --code …`"
          : undefined,
    });
    if (role === "master") {
      const bind = cfg.gateway?.bind ?? "loopback";
      checks.push({
        id: "master.bind",
        status: bind === "loopback" ? "fail" : "ok",
        detail: `gateway.bind=${bind}`,
        fix:
          bind === "loopback"
            ? "Set gateway.bind to tailnet or lan so devices can reach the master"
            : undefined,
      });
    }
    if (sat) {
      const st = sat.getStatus();
      const up = st.state === "connected";
      const hbAge = st.lastHeartbeatAck ? Date.now() - st.lastHeartbeatAck : null;
      checks.push({
        id: "satellite.link",
        status: up ? "ok" : "fail",
        detail: up
          ? `connected to ${st.masterUrl}${st.latencyMs != null ? ` (${st.latencyMs} ms)` : ""}${hbAge != null ? `, heartbeat ack ${Math.round(hbAge / 1000)}s ago` : ""}`
          : `${st.state}${st.lastError ? `: ${st.lastError.message}` : ""} (reconnect attempts ${st.reconnectAttempts})`,
        fix: up
          ? undefined
          : "Check the master is up and reachable (tailscale ping <master>), then `infinibot federation doctor` again",
      });
      const masterVersion = sat.getLastKnownMasterVersion();
      if (masterVersion) {
        const { getLocalVersionInfo } = await import("../../infra/version-info.js");
        const mine = (await getLocalVersionInfo()).version;
        const [a, b] = [semverParts(mine), semverParts(masterVersion)];
        const skew = a[0] !== b[0] || a[1] !== b[1] ? "major" : a[2] !== b[2] ? "patch" : "none";
        checks.push({
          id: "satellite.version",
          status: skew === "major" ? "fail" : skew === "none" ? "ok" : "warn",
          detail: `this device ${mine} vs master ${masterVersion}`,
          fix:
            skew === "none"
              ? undefined
              : `Update this device: \`npm i -g infinibot@${masterVersion}\``,
        });
      }
    }
    const report = await probeCapabilities({ diskPath: resolveStateDir() });
    const s = ensureState();
    s.registry.upsert(LOCAL, localDeviceName(), report);
    const disk = report.entries.find((e) => e.id === "system.disk");
    checks.push({
      id: "disk",
      status: disk?.status === "ready" ? "ok" : "fail",
      detail: disk?.detail ?? "?",
      fix: disk?.setup?.steps[0],
    });
    const git = report.entries.find((e) => e.id === "system.git");
    checks.push({
      id: "git",
      status: git?.status === "ready" ? "ok" : "fail",
      detail: git?.version ? `git ${git.version}` : "git missing",
      fix: git?.setup?.steps.join("; "),
    });
    const ts = report.entries.find((e) => e.id === "network.tailscale");
    checks.push({
      id: "tailscale",
      status: ts?.status === "ready" ? "ok" : "warn",
      detail: ts?.detail ?? ts?.status ?? "?",
      fix:
        ts?.status === "ready"
          ? undefined
          : "Install Tailscale to connect across networks (LAN still works)",
    });
    const missing = report.entries.filter((e) => e.status !== "ready" && e.setup);
    checks.push({
      id: "capabilities",
      status: "ok",
      detail: `${report.ready.length} ready, ${missing.length} need setup: ${missing.map((m) => m.id).join(", ") || "none"}`,
    });
    if (hub) {
      const { getLocalVersionInfo } = await import("../../infra/version-info.js");
      const mine = (await getLocalVersionInfo()).version;
      for (const n of connectedNodes()) {
        const [a, b] = [semverParts(mine), semverParts(n.version)];
        const skew = !n.version
          ? "unknown"
          : a[0] !== b[0] || a[1] !== b[1]
            ? "major"
            : a[2] !== b[2]
              ? "patch"
              : "none";
        checks.push({
          id: `node.${n.name}.version`,
          status: skew === "major" ? "fail" : skew === "none" ? "ok" : "warn",
          detail: `${n.name}: ${n.version ?? "unknown"} vs master ${mine}`,
          fix:
            skew === "none"
              ? undefined
              : `Update the device: federation.fleet.update or \`npm i -g infinibot@${mine}\``,
        });
        const age = n.lastHeartbeat ? Date.now() - n.lastHeartbeat : null;
        checks.push({
          id: `node.${n.name}.heartbeat`,
          status: age != null && age < 90_000 ? "ok" : "warn",
          detail:
            age == null ? "no heartbeat yet" : `last heartbeat ${Math.round(age / 1000)}s ago`,
        });
        const row = registryFor(s.registry, n.id, n.name);
        if (row) {
          const clockSkew = Math.abs(row.receivedAt - row.report.probedAt);
          if (clockSkew > 120_000)
            checks.push({
              id: `node.${n.name}.clock`,
              status: "warn",
              detail: `clock differs by ~${Math.round(clockSkew / 1000)}s`,
              fix: "Enable NTP time sync on the device",
            });
        }
      }
    }
    const gitVersion = await execOk("git", ["--version"]);
    void gitVersion;
    opts.respond(true, {
      role,
      device: localDeviceName(),
      ok: !checks.some((c) => c.status === "fail"),
      checks,
      report,
    });
  },

  // ── coder offload setting ────────────────────────────────────────────────
  /**
   * Orchestrator view of every machine: real load (CPU/RAM/disk/GPU), the
   * CLIs/capabilities it has ready, running federation work, and which device
   * `node:"auto"` would pick for a backend right now (with reasons). Pass
   * `refresh:true` to re-probe stale devices first.
   */
  "federation.fleet.load": async (opts) => {
    const p = opts.params as { backend?: string; requires?: string[]; refresh?: boolean };
    try {
      if (p.refresh) await refreshProbes(true).catch(() => undefined);
      const s = startLoop();
      const nodes = listSchedNodes();
      const running = s.scheduler.runningCounts();
      const backend = fedBackend(p.backend ?? "claude") ?? "claude";
      const requires = Array.isArray(p.requires) ? p.requires.map(String) : [];
      const spec: WorkSpec = {
        title: "fleet view",
        repo: {},
        baseSha: "",
        targetBranch: "",
        requires,
        minFreeDiskGB: 5,
        run: { kind: "coder", backend, prompt: "" },
      };
      const ranks = rankNodes(spec, nodes, running);
      const activeLocal = await countActiveLocalCoders();
      const offload = offloadStatus(activeLocal);
      const devices = nodes.map((n) => {
        const r = n.report;
        const rank = ranks.find((x) => x.nodeId === n.nodeId);
        return {
          nodeId: n.nodeId,
          name: n.nodeName,
          isMaster: n.nodeId === LOCAL,
          online: n.online,
          platform: r?.platform,
          cpu: r ? { cores: r.cpu.cores, loadPct: r.cpu.loadPct, model: r.cpu.model } : null,
          memory: r
            ? { totalMB: r.memory.totalMB, freeMB: r.memory.freeMB, usedPct: r.memory.usedPct }
            : null,
          disk: r?.disk ? { freeGB: r.disk.freeGB, usedPct: r.disk.usedPct } : null,
          gpus: (r?.gpus ?? []).map((g) => ({
            name: g.name,
            vramFreeMB: g.vramFreeMB,
            vramMB: g.vramMB,
          })),
          ready: r?.ready ?? [],
          coders: (r?.ready ?? []).filter((x) => x.startsWith("coder.")).map((x) => x.slice(6)),
          runningFederationWork: running.get(n.nodeId) ?? 0,
          reportStale: Boolean(n.reportStale),
          score: rank?.score ?? null,
          eligibleFor: backend,
          eligible: rank?.eligible ?? false,
          reasons: rank?.reasons ?? [],
        };
      });
      const best = ranks
        .filter((r) => r.eligible && r.nodeId !== LOCAL)
        .sort((a, b) => b.score - a.score)[0];
      opts.respond(true, {
        devices,
        offload: {
          mode: offload.settings.mode,
          masterBusy: offload.load.busy,
          masterLoad: offload.load,
        },
        autoPick: {
          backend,
          nodeId:
            offload.settings.mode === "off" ||
            (offload.settings.mode === "when-busy" && !offload.load.busy)
              ? LOCAL
              : (best?.nodeId ?? LOCAL),
          nodeName:
            offload.settings.mode === "off" ||
            (offload.settings.mode === "when-busy" && !offload.load.busy)
              ? localDeviceName()
              : (best?.nodeName ?? localDeviceName()),
          reason:
            offload.settings.mode === "off"
              ? "offload is off: everything runs on the master"
              : offload.settings.mode === "when-busy" && !offload.load.busy
                ? "master is not busy, so auto keeps work here"
                : best
                  ? `${best.nodeName} has the best score (${best.score}) of the capable satellites`
                  : "no capable satellite: runs on the master",
        },
        howToDelegate:
          'claude_coder/codex_coder/opencode_coder: node:"auto" | "local" | "<device name>" (needs mode:"detach"); sessions_spawn: node:"<device>". A satellite run that fails every attempt, or waits 2 min with no device, falls back to the master once (same fedw- id).',
      });
    } catch (err) {
      fail(opts, "FLEET_LOAD_FAILED", err instanceof Error ? err.message : String(err));
    }
  },

  "federation.offload.get": async (opts) => {
    opts.respond(true, offloadStatus(await countActiveLocalCoders()));
  },

  "federation.offload.set": async (opts) => {
    const p = opts.params as Partial<OffloadSettings>;
    const patch: Partial<OffloadSettings> = {};
    if (p.mode !== undefined) patch.mode = String(p.mode) as OffloadMode;
    for (const k of ["busyLoadPerCore", "busyMinFreeMemMB", "busyLocalCoders"] as const)
      if (typeof p[k] === "number") patch[k] = p[k];
    if (typeof p.autoApprove === "boolean") patch.autoApprove = p.autoApprove;
    try {
      writeOffloadSettings(patch);
    } catch (err) {
      return fail(opts, "INVALID_PARAMS", err instanceof Error ? err.message : String(err));
    }
    const out = offloadStatus(await countActiveLocalCoders());
    emit("federation.offload", out.settings);
    opts.respond(true, out);
  },

  // ── master queue ─────────────────────────────────────────────────────────
  "federation.work.submit": async (opts) => {
    if (getFederationSatellite()) return fail(opts, "NOT_MASTER", "submit work on the master");
    const s = startLoop(opts.context?.broadcast);
    const p = opts.params as Partial<WorkSpec> & { id?: string; remoteUrl?: string };
    const run = p.run as WorkSpec["run"] | undefined;
    if (!run || (run.kind !== "command" && run.kind !== "coder"))
      return fail(
        opts,
        "INVALID_PARAMS",
        "run {kind:'command',cmd,args} or {kind:'coder',backend,prompt} required",
      );
    try {
      const task = s.scheduler.submit(
        {
          title: str(p.title) ?? "federation task",
          repo: { remoteUrl: str(p.repo?.remoteUrl) ?? str(p.remoteUrl) },
          baseSha: str(p.baseSha) ?? "",
          targetBranch: str(p.targetBranch) ?? "main",
          requires: Array.isArray(p.requires) ? p.requires.map(String) : [],
          prefer: Array.isArray(p.prefer) ? p.prefer.map(String) : undefined,
          minFreeDiskGB: typeof p.minFreeDiskGB === "number" ? p.minFreeDiskGB : 5,
          minFreeMemMB: typeof p.minFreeMemMB === "number" ? p.minFreeMemMB : undefined,
          run,
          checkpointEverySec: typeof p.checkpointEverySec === "number" ? p.checkpointEverySec : 20,
          maxAttempts: typeof p.maxAttempts === "number" ? p.maxAttempts : 3,
          pinNode: str(p.pinNode),
          excludeNodes: Array.isArray(p.excludeNodes) ? p.excludeNodes.map(String) : undefined,
          autoMerge: p.autoMerge === true,
        },
        str(p.id),
      );
      void s.scheduler.tick();
      opts.respond(true, { task });
    } catch (err) {
      fail(opts, "INVALID_PARAMS", err instanceof Error ? err.message : String(err));
    }
  },

  "federation.work.list": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    opts.respond(true, {
      tasks: s.scheduler.list(),
      running: Object.fromEntries(s.scheduler.runningCounts()),
    });
  },

  "federation.work.get": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    const id = str(opts.params.id);
    const t = id ? s.scheduler.get(id) : undefined;
    if (!t) return fail(opts, "NOT_FOUND", `task ${id} not found`);
    opts.respond(true, { task: t });
  },

  "federation.work.explain": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    const id = str(opts.params.id);
    if (!id || !s.scheduler.get(id)) return fail(opts, "NOT_FOUND", `task ${id} not found`);
    opts.respond(true, { ranks: s.scheduler.explain(id) });
  },

  "federation.work.retry": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    const t = s.scheduler.retry(str(opts.params.id) ?? "");
    if (!t) return fail(opts, "NOT_FOUND", "task not found");
    opts.respond(true, { task: t });
  },

  "federation.work.merge": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    const id = str(opts.params.id) ?? "";
    const t = s.scheduler.get(id);
    if (!t) return fail(opts, "NOT_FOUND", "task not found");
    if (t.state !== "done")
      return fail(opts, "NOT_DONE", `task is ${t.state}; only finished tasks merge`);
    t.merge = await mergeTask(t, { push: opts.params.push !== false, into: str(opts.params.into) });
    t.updatedAt = Date.now();
    emit("federation.work", { type: `work.merge.${t.merge?.state}`, taskId: t.id, merge: t.merge });
    opts.respond(true, { task: t, merge: t.merge });
  },

  // master-side cancel; device-side cancel is federation.work.cancel with {attempt}
  "federation.work.abort": async (opts) => {
    const s = startLoop(opts.context?.broadcast);
    const t = await s.scheduler.cancel(str(opts.params.id) ?? "");
    if (!t) return fail(opts, "NOT_FOUND", "task not found");
    opts.respond(true, { task: t });
  },

  // ── device runner ────────────────────────────────────────────────────────
  "federation.work.run": async (opts) => {
    const s = ensureState();
    const p = opts.params as unknown as RunPayload;
    if (!p?.taskId || !p.baseSha || !p.run)
      return fail(opts, "INVALID_PARAMS", "taskId, baseSha, run required");
    const res = await s.runner.run(p);
    opts.respond(true, res);
  },

  "federation.work.status": async (opts) => {
    const s = ensureState();
    await s.runner.ready;
    const ids = Array.isArray(opts.params.taskIds)
      ? (opts.params.taskIds as unknown[]).map(String)
      : undefined;
    opts.respond(true, { device: localDeviceName(), jobs: s.runner.status(ids) });
  },

  "federation.work.detail": async (opts) => {
    const s = ensureState();
    await s.runner.ready;
    const j = s.runner.detail(str(opts.params.taskId) ?? "");
    if (!j) return fail(opts, "NOT_FOUND", "job not found");
    opts.respond(true, { job: j });
  },

  "federation.work.cancel": async (opts) => {
    const s = ensureState();
    const ok = await s.runner.cancel(
      str(opts.params.taskId) ?? "",
      typeof opts.params.attempt === "number" ? opts.params.attempt : undefined,
    );
    opts.respond(true, { cancelled: ok });
  },
};
