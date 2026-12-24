/**
 * Federation sync monitor (master side).
 *
 * Data parity model: the master is the source of truth. A satellite's desktop
 * window shows the master's control UI live through a loopback proxy
 * (electron/master-proxy.js + satellite-ui-auth.ts), so chats, documents,
 * reports, notes, kanban and settings are the master's own data, with no
 * copy to drift. The replica sync (src/federation/replica) keeps the
 * satellite's offline copy of config/plugin stores up to date.
 *
 * This module answers "is every device in sync right now?" per device:
 *   - link: connected / offline, last heartbeat and its lag
 *   - synthetic check: a real master→satellite RPC round trip (`health`
 *     through gateway.proxy.invoke) every 2 minutes, with timing and error
 *   - replica: last exchange time + last error for that satellite
 *   - live view: when the satellite's window last opened the master UI
 * and alerts the owner on Telegram once when a paired, previously healthy
 * device fails for 5+ minutes, and once when it recovers (reliability rule:
 * every failure is visible and alerted, never silent).
 */
import fs from "node:fs";
import path from "node:path";
import { resolveSharedDir } from "../config/paths.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { readPairedDevices } from "./paired-devices.js";

const log = createSubsystemLogger("federation/sync-monitor");

export const SYNTHETIC_INTERVAL_MS = 2 * 60_000;
export const ALERT_AFTER_MS = 5 * 60_000;

export interface DeviceSyncState {
  satelliteId?: string;
  nodeId?: string;
  name: string;
  hostname?: string;
  platform?: string;
  state: "online" | "offline";
  connectedAt?: number | null;
  lastHeartbeatAt?: number | null;
  heartbeatLagMs?: number | null;
  lastSeenAt?: number | null;
  synthetic?: {
    at: number;
    ok: boolean;
    rttMs?: number;
    error?: string;
  } | null;
  replica?: {
    lastSyncAt: number;
    ok: boolean;
    error?: string;
    deviceId?: string;
    accepted?: number;
    sent?: number;
  } | null;
  liveView?: { lastOpenedAt: number; count: number } | null;
  failingSince?: number | null;
  alertedAt?: number | null;
  health: "ok" | "degraded" | "failing" | "offline";
  problems: string[];
}

interface PersistedState {
  synthetic: Record<string, DeviceSyncState["synthetic"]>;
  replica: Record<string, NonNullable<DeviceSyncState["replica"]>>;
  liveView: Record<string, { lastOpenedAt: number; count: number }>;
  failingSince: Record<string, number>;
  alertedAt: Record<string, number>;
  wasHealthy: Record<string, boolean>;
}

function emptyState(): PersistedState {
  return {
    synthetic: {},
    replica: {},
    liveView: {},
    failingSince: {},
    alertedAt: {},
    wasHealthy: {},
  };
}

function stateFile(): string {
  return path.join(resolveSharedDir(), "federation", "sync-monitor.json");
}

let mem: PersistedState | null = null;
function load(): PersistedState {
  if (mem) return mem;
  try {
    mem = { ...emptyState(), ...JSON.parse(fs.readFileSync(stateFile(), "utf-8")) };
  } catch {
    mem = emptyState();
  }
  return mem!;
}
let saveTimer: NodeJS.Timeout | null = null;
function save(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const file = stateFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(load()), "utf-8");
      fs.renameSync(`${file}.tmp`, file);
    } catch {
      /* best effort */
    }
  }, 500);
  saveTimer.unref?.();
}

/** Called by the replica exchange endpoint after every exchange. */
export function recordReplicaExchange(
  satelliteId: string,
  info: { ok: boolean; error?: string; deviceId?: string; accepted?: number; sent?: number },
): void {
  const s = load();
  s.replica[satelliteId] = { lastSyncAt: Date.now(), ...info };
  save();
}

/** Called by the WS handshake when a satellite window opens the master UI. */
export function recordSatelliteLiveView(satelliteId: string): void {
  const s = load();
  const prev = s.liveView[satelliteId];
  s.liveView[satelliteId] = { lastOpenedAt: Date.now(), count: (prev?.count ?? 0) + 1 };
  save();
}

export function _resetSyncMonitorForTests(): void {
  mem = emptyState();
}

// ── Status ──────────────────────────────────────────────────────────────────

export interface HubView {
  getConnectedNodes(): Array<{
    id: string;
    manifest: { name?: string; satelliteId?: string; capabilities?: unknown };
    connectedAt: number;
    lastHeartbeat: number;
    state: string;
  }>;
}

function satelliteIdOf(node: { manifest: Record<string, unknown> }): string | undefined {
  const m = node.manifest as Record<string, unknown>;
  const v = m.satelliteId ?? (m.auth as Record<string, unknown> | undefined)?.satelliteId;
  return typeof v === "string" ? v : undefined;
}

/** Pure: combine live hub nodes, paired records and recorded checks. */
export function buildDeviceStates(
  hub: HubView | null,
  paired: Array<{
    satelliteId: string;
    nodeId?: string;
    name?: string;
    hostname?: string;
    platform?: string;
    lastSeenAt?: number;
    revokedAt?: number | null;
  }>,
  s: PersistedState,
  now = Date.now(),
): DeviceSyncState[] {
  const out: DeviceSyncState[] = [];
  const nodes = hub?.getConnectedNodes() ?? [];
  const seenNodes = new Set<string>();
  // Newest pairing per node wins (a re-pair leaves the old record behind).
  const active = paired
    .filter((p) => !p.revokedAt)
    .sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
  const seenNames = new Set<string>();
  for (const p of active) {
    const node =
      nodes.find((n) => n.id === p.nodeId) ??
      nodes.find((n) => satelliteIdOf(n as never) === p.satelliteId);
    const key = (p.hostname || p.name || p.satelliteId).toLowerCase();
    // Skip stale duplicates of the same machine that are offline.
    if (!node && seenNames.has(key)) continue;
    seenNames.add(key);
    if (node) seenNodes.add(node.id);
    out.push(
      finish(
        {
          satelliteId: p.satelliteId,
          nodeId: node?.id ?? p.nodeId,
          name: node?.manifest.name || p.name || p.hostname || p.satelliteId,
          hostname: p.hostname,
          platform: p.platform,
          state: node && node.state === "registered" ? "online" : "offline",
          connectedAt: node?.connectedAt ?? null,
          lastHeartbeatAt: node?.lastHeartbeat ?? null,
          heartbeatLagMs: node?.lastHeartbeat ? now - node.lastHeartbeat : null,
          lastSeenAt: node?.lastHeartbeat ?? p.lastSeenAt ?? null,
          synthetic: s.synthetic[node?.id ?? p.nodeId ?? ""] ?? null,
          replica: s.replica[p.satelliteId] ?? null,
          liveView: s.liveView[p.satelliteId] ?? null,
          failingSince: s.failingSince[p.satelliteId] ?? null,
          alertedAt: s.alertedAt[p.satelliteId] ?? null,
          health: "ok",
          problems: [],
        },
        now,
      ),
    );
  }
  // Connected nodes without a pairing record (legacy invite tokens).
  for (const n of nodes) {
    if (seenNodes.has(n.id)) continue;
    out.push(
      finish(
        {
          nodeId: n.id,
          name: n.manifest.name || n.id,
          state: n.state === "registered" ? "online" : "offline",
          connectedAt: n.connectedAt,
          lastHeartbeatAt: n.lastHeartbeat,
          heartbeatLagMs: now - n.lastHeartbeat,
          lastSeenAt: n.lastHeartbeat,
          synthetic: s.synthetic[n.id] ?? null,
          replica: null,
          liveView: null,
          health: "ok",
          problems: [],
        },
        now,
      ),
    );
  }
  return out;
}

function finish(d: DeviceSyncState, now: number): DeviceSyncState {
  const problems: string[] = [];
  if (d.state === "offline") {
    problems.push(
      d.lastSeenAt
        ? `Offline since ${new Date(d.lastSeenAt).toISOString()}`
        : "Never connected since pairing",
    );
  } else {
    if ((d.heartbeatLagMs ?? 0) > 90_000)
      problems.push(`No heartbeat for ${Math.round((d.heartbeatLagMs ?? 0) / 1000)} s`);
    if (d.synthetic && !d.synthetic.ok)
      problems.push(`Round-trip check failed: ${d.synthetic.error ?? "unknown error"}`);
    if (d.synthetic && now - d.synthetic.at > 3 * SYNTHETIC_INTERVAL_MS)
      problems.push("Round-trip check is stale");
    if (d.replica && !d.replica.ok)
      problems.push(`Offline-copy sync failed: ${d.replica.error ?? "unknown error"}`);
  }
  d.problems = problems;
  d.health =
    d.state === "offline"
      ? "offline"
      : problems.length === 0
        ? "ok"
        : d.synthetic && !d.synthetic.ok
          ? "failing"
          : "degraded";
  return d;
}

export async function getSyncStatus(): Promise<{
  role: "master" | "satellite" | "standalone";
  devices: DeviceSyncState[];
  model: string;
  checkedAt: number;
}> {
  const { getFederationHub } = await import("./hub.js");
  const hub = getFederationHub() as unknown as HubView | null;
  if (!hub) {
    return { role: "standalone", devices: [], model: MODEL_TEXT, checkedAt: Date.now() };
  }
  const devices = buildDeviceStates(hub, readPairedDevices() as never, load());
  return { role: "master", devices, model: MODEL_TEXT, checkedAt: Date.now() };
}

export const MODEL_TEXT =
  "Master is the source of truth. A satellite's window shows the master's data live (same as its Tailscale link); its own gateway keeps an offline copy and runs the agents you send to it.";

// ── Synthetic check + alerts ────────────────────────────────────────────────

type InvokeFn = (
  nodeId: string,
  command: string,
  params: unknown,
  timeoutMs?: number,
) => Promise<{ success: boolean; reply?: string; error?: string }>;

export async function runSyntheticChecks(
  deps: {
    hub?: (HubView & { invokeOnNode: InvokeFn }) | null;
    alert?: (text: string) => Promise<unknown>;
    now?: () => number;
  } = {},
): Promise<DeviceSyncState[]> {
  const now = deps.now ?? Date.now;
  let hub = deps.hub;
  if (hub === undefined) {
    const { getFederationHub } = await import("./hub.js");
    hub = getFederationHub() as unknown as (HubView & { invokeOnNode: InvokeFn }) | null;
  }
  if (!hub) return [];
  const s = load();
  for (const n of hub.getConnectedNodes()) {
    if (n.state !== "registered") continue;
    const t0 = now();
    try {
      const r = await hub.invokeOnNode(
        n.id,
        "gateway.proxy.invoke",
        { method: "health", params: {} },
        20_000,
      );
      s.synthetic[n.id] = r.success
        ? { at: now(), ok: true, rttMs: now() - t0 }
        : { at: now(), ok: false, rttMs: now() - t0, error: r.error ?? "no reply" };
    } catch (err) {
      s.synthetic[n.id] = {
        at: now(),
        ok: false,
        rttMs: now() - t0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  const devices = buildDeviceStates(hub, readPairedDevices() as never, s, now());
  await evaluateAlerts(devices, s, deps.alert ?? defaultAlert, now());
  save();
  return devices;
}

/** Alert once after ALERT_AFTER_MS of failure, once on recovery. */
export async function evaluateAlerts(
  devices: DeviceSyncState[],
  s: PersistedState,
  alert: (text: string) => Promise<unknown>,
  now: number,
): Promise<void> {
  for (const d of devices) {
    const key = d.satelliteId ?? d.nodeId ?? d.name;
    const bad = d.health === "failing" || d.health === "offline";
    if (!bad) {
      if (s.alertedAt[key]) {
        delete s.alertedAt[key];
        await alert(
          `✅ Federation: ${d.name} is back in sync (round trip ${d.synthetic?.rttMs ?? "?"} ms).`,
        ).catch(() => {});
      }
      delete s.failingSince[key];
      s.wasHealthy[key] = true;
      d.failingSince = null;
      continue;
    }
    // Only alert for devices that were healthy at some point under this monitor.
    if (!s.wasHealthy[key]) continue;
    const since = (s.failingSince[key] ??= now);
    d.failingSince = since;
    if (!s.alertedAt[key] && now - since >= ALERT_AFTER_MS) {
      s.alertedAt[key] = now;
      d.alertedAt = now;
      log.warn(`sync failure alert: ${d.name}: ${d.problems.join("; ")}`);
      await alert(
        `⚠️ Federation sync failing: ${d.name} (${d.hostname ?? d.nodeId ?? ""})\n` +
          `${d.problems.join("\n") || d.health}\n` +
          `Since ${new Date(since).toISOString()}. Check Fleet › Devices on the master; ` +
          `on that PC open InfiniBot (tray › Satellite status) or reopen the app.`,
      ).catch(() => {});
    }
  }
}

async function defaultAlert(text: string): Promise<unknown> {
  const { sendTelegramText } = await import("../reports/sinks/telegram.js");
  return sendTelegramText(text);
}

let timer: NodeJS.Timeout | null = null;
export function startSyncMonitor(): void {
  if (timer || process.env.INFINIBOT_FED_SYNC_MONITOR === "0") return;
  const tick = () =>
    void runSyntheticChecks().catch((err) =>
      log.warn(`synthetic check failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  timer = setInterval(tick, SYNTHETIC_INTERVAL_MS);
  timer.unref?.();
  setTimeout(tick, 20_000).unref?.();
}

export function stopSyncMonitor(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
