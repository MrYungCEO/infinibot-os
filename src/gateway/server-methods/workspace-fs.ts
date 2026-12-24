/**
 * Workspace file explorer RPCs (`workspace.fs.*`).
 *
 * Every method takes an optional `peerId`. No peerId (or this node's id) runs on
 * this host; any other id is proxied to that satellite through the federation hub
 * (`gateway.proxy.invoke`), which dispatches the same method on the satellite's own
 * gateway — so the listing, path guard and git-init all run ON the device that owns
 * the folder. Only folder names are returned, never file contents.
 */
import os from "node:os";
import { loadConfig } from "../../config/io.js";
import { getFederationHub } from "../../federation/index.js";
import {
  createWorkspaceFolder,
  getWorkspacesRoot,
  listComputer,
  listDirectory,
  listPlaces,
  setWorkspacesRoot,
} from "../../workspace/fs-browse.js";
import { WorkspaceFsError } from "../../workspace/fs-guard.js";
import { invokeRemoteHandler, isLocalPeer } from "./federation-files.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";

type Params = Record<string, unknown>;

function fail(respond: RespondFn, err: unknown) {
  if (err instanceof WorkspaceFsError) {
    respond(false, undefined, { code: `WORKSPACE_FS_${err.code}`, message: err.message });
    return;
  }
  respond(false, undefined, {
    code: "WORKSPACE_FS_ERROR",
    message: err instanceof Error ? err.message : String(err),
  });
}

/** Run `method` on the peer, or locally via `local` when no/this peer. */
async function route(
  method: string,
  params: Params,
  respond: RespondFn,
  local: (p: Params) => unknown,
) {
  const peerId = typeof params.peerId === "string" ? params.peerId.trim() : "";
  if (!peerId || isLocalPeer(peerId)) {
    try {
      respond(true, local(params));
    } catch (err) {
      fail(respond, err);
    }
    return;
  }
  const { peerId: _drop, ...rest } = params;
  const res = await invokeRemoteHandler(peerId, method, rest);
  if (res.ok) {
    respond(true, res.payload);
    return;
  }
  const msg = res.error?.message ?? "remote invoke failed";
  const stale = /unknown method|no handler|not found/i.test(msg);
  respond(false, undefined, {
    code: stale ? "WORKSPACE_FS_REMOTE_OUTDATED" : (res.error?.code ?? "WORKSPACE_FS_REMOTE_ERROR"),
    message: stale ? "This device needs an InfiniBot update to be browsable here." : msg,
  });
}

export type FsDevice = {
  id: string;
  name: string;
  hostname: string | null;
  platform: string | null;
  online: boolean;
  isLocal: boolean;
  lastSeenAt: number | null;
};

function localId(): string {
  try {
    return loadConfig().federation?.nodeId ?? "local";
  } catch {
    return "local";
  }
}

export async function listFsDevices(): Promise<FsDevice[]> {
  const cfg = (() => {
    try {
      return loadConfig();
    } catch {
      return undefined;
    }
  })();
  const devices: FsDevice[] = [
    {
      id: localId(),
      name: cfg?.federation?.nodeName ?? os.hostname(),
      hostname: os.hostname(),
      platform: process.platform,
      online: true,
      isLocal: true,
      lastSeenAt: Date.now(),
    },
  ];
  const hub = getFederationHub();
  if (!hub) return devices;
  const { readPairedDevices } = await import("../../federation/paired-devices.js");
  const online = new Map<
    string,
    { lastHeartbeat?: number; state?: string; manifest?: { name?: string } }
  >();
  for (const n of (
    hub as unknown as {
      getConnectedNodes?: () => Array<{
        id: string;
        lastHeartbeat?: number;
        state?: string;
        manifest?: { name?: string };
      }>;
    }
  ).getConnectedNodes?.() ?? []) {
    online.set(n.id, n);
  }
  const seen = new Set<string>();
  // Newest pairing per device name wins so re-paired satellites don't list twice.
  const paired = [...readPairedDevices()].sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
  for (const d of paired) {
    if (d.revokedAt) continue;
    const id = d.nodeId || d.satelliteId;
    const key = `${d.hostname || d.name || id}|${d.platform ?? ""}`.toLowerCase();
    const live = online.get(id) ?? online.get(d.satelliteId);
    if (seen.has(key) && !live) continue;
    seen.add(key);
    devices.push({
      id,
      name: d.name || d.hostname || id,
      hostname: d.hostname ?? null,
      platform: d.platform ?? null,
      online: Boolean(live) && (live?.state ? live.state === "registered" : true),
      isLocal: false,
      lastSeenAt: live?.lastHeartbeat ?? d.lastSeenAt ?? null,
    });
  }
  // A device may be online without a paired record (legacy join): include it.
  for (const [id, n] of online) {
    if (devices.some((d) => d.id === id)) continue;
    devices.push({
      id,
      name: n.manifest?.name ?? id,
      hostname: null,
      platform: null,
      online: n.state ? n.state === "registered" : true,
      isLocal: false,
      lastSeenAt: n.lastHeartbeat ?? null,
    });
  }
  return devices;
}

export const workspaceFsHandlers: GatewayRequestHandlers = {
  "workspace.fs.devices": async ({ respond }) => {
    try {
      respond(true, { devices: await listFsDevices() });
    } catch (err) {
      fail(respond, err);
    }
  },
  "workspace.fs.places": async ({ params, respond }) =>
    route("workspace.fs.places", params as Params, respond, () => ({
      places: listPlaces(),
      workspacesRoot: getWorkspacesRoot(),
      platform: process.platform,
      home: os.homedir(),
    })),
  "workspace.fs.list": async ({ params, respond }) =>
    route("workspace.fs.list", params as Params, respond, (p) => {
      const showHidden = p.showHidden === true;
      const includeFiles = p.includeFiles === true;
      const query = typeof p.query === "string" ? p.query : undefined;
      if (p.path === "" || p.path === undefined || p.path === null) {
        return listDirectory(os.homedir(), { showHidden, includeFiles, query });
      }
      if (p.path === "::computer") return listComputer();
      return listDirectory(p.path, { showHidden, includeFiles, query });
    }),
  "workspace.fs.create": async ({ params, respond }) =>
    route("workspace.fs.create", params as Params, respond, (p) =>
      createWorkspaceFolder({
        name: p.name,
        templateId: typeof p.templateId === "string" ? p.templateId : null,
        onCollision: p.onCollision === "error" ? "error" : "suffix",
      }),
    ),
  "workspace.fs.settings.get": async ({ params, respond }) =>
    route("workspace.fs.settings.get", params as Params, respond, () => ({
      workspacesRoot: getWorkspacesRoot(),
    })),
  "workspace.fs.settings.set": async ({ params, respond }) =>
    route("workspace.fs.settings.set", params as Params, respond, (p) =>
      setWorkspacesRoot(p.workspacesRoot),
    ),
};
