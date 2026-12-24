/**
 * Cross-device storage + repos, and per-device sync status.
 *
 *   federation.sync.status / federation.sync.check   — per-device sync health
 *   federation.files.write|mkdir|delete|rename        — edit another device's files
 *   federation.files.roots.add|remove                 — grant/revoke a folder (consent)
 *   federation.repos.list                             — git repos inside a device's roots
 *   federation.git.status|log|diff|branches|add|commit|pull|fetch|push
 *   federation.files.audit                            — who touched what, where
 *
 * Consent: a device only exposes its files root (<state>/files) plus the
 * folders its owner added as roots (files.roots.*). No full-disk access by
 * default: every files.* call is already path-scoped by safePath on the
 * device that owns the files, and git calls here must target a repo inside
 * one of those roots. Granting a new root only works from the device itself:
 * either locally, or from that satellite's own window (its loopback proxy
 * carries its signed credential, so the master knows the request comes from
 * the machine that owns the folder).
 *
 * Audit: every cross-device storage call lands in
 * <state>/federation/storage-audit.jsonl on the gateway that routed it.
 */
import fs from "node:fs";
import path from "node:path";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";
import { resolveSharedDir } from "../../config/paths.js";
import { readPairedDevices } from "../../federation/paired-devices.js";
import { getSyncStatus, runSyntheticChecks } from "../../federation/sync-monitor.js";
import { invokeLocalHandler, invokeRemoteHandler, isLocalPeer } from "./federation-files.js";
import { filesHandlers } from "./files.js";
import { gitHandlers } from "./git.js";

// ── Audit ───────────────────────────────────────────────────────────────────

export interface StorageAuditEntry {
  ts: number;
  peerId: string;
  method: string;
  path?: string;
  ok: boolean;
  error?: string;
  actor: string;
  fromSatellite?: string;
  bytes?: number;
}

export function storageAuditPath(): string {
  return path.join(resolveSharedDir(), "federation", "storage-audit.jsonl");
}

export function appendStorageAudit(entry: StorageAuditEntry, file = storageAuditPath()): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf-8");
    // Keep the file bounded (~2 MB): trim to the newest half when it grows.
    const st = fs.statSync(file);
    if (st.size > 2 * 1024 * 1024) {
      const lines = fs.readFileSync(file, "utf-8").trim().split("\n");
      fs.writeFileSync(file, `${lines.slice(-Math.floor(lines.length / 2)).join("\n")}\n`);
    }
  } catch {
    /* audit is best effort; never fail the call */
  }
}

export function readStorageAudit(limit = 100, file = storageAuditPath()): StorageAuditEntry[] {
  try {
    const lines = fs.readFileSync(file, "utf-8").trim().split("\n").filter(Boolean);
    return lines
      .slice(-Math.max(1, Math.min(limit, 1000)))
      .map((l) => {
        try {
          return JSON.parse(l) as StorageAuditEntry;
        } catch {
          return null;
        }
      })
      .filter((e): e is StorageAuditEntry => Boolean(e))
      .reverse();
  } catch {
    return [];
  }
}

function actorOf(opts: GatewayRequestHandlerOptions): string {
  const c = opts.client?.connect?.client as
    | { displayName?: string; id?: string; mode?: string }
    | undefined;
  const who = c?.displayName || c?.id || "unknown client";
  const sat = opts.client?.federationSatelliteId;
  return sat ? `${who} (satellite window ${sat})` : who;
}

// ── Routing helpers ─────────────────────────────────────────────────────────

type Result = { ok: boolean; payload?: unknown; error?: { code?: string; message: string } };

async function routeCall(
  opts: GatewayRequestHandlerOptions,
  peerId: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Result> {
  if (isLocalPeer(peerId)) {
    const handlers: GatewayRequestHandlers = method.startsWith("git.")
      ? gitHandlers
      : method === "fedstorage.repos"
        ? fedstorageLocalHandlers
        : filesHandlers;
    return invokeLocalHandler(opts, method, params, handlers);
  }
  return invokeRemoteHandler(peerId, method, params);
}

function requirePeer(opts: GatewayRequestHandlerOptions): string | null {
  const peerId = typeof opts.params.peerId === "string" ? opts.params.peerId.trim() : "";
  if (!peerId) {
    opts.respond(false, undefined, { code: "MISSING_PEER_ID", message: "peerId is required" });
    return null;
  }
  return peerId;
}

function normalizeAbs(p: string): string {
  return path.posix.normalize(p.replace(/\\/g, "/")).replace(/\/+$/, "").toLowerCase();
}

/** Is `target` inside one of the device's allowed roots (or its files root)? */
export function isInsideRoots(target: string, roots: Array<{ path: string }>, filesRoot?: string) {
  const t = normalizeAbs(target);
  const all = [...roots.map((r) => r.path), ...(filesRoot ? [filesRoot] : [])];
  return all.some((r) => {
    const n = normalizeAbs(r);
    return t === n || t.startsWith(`${n}/`);
  });
}

async function rootsOf(
  opts: GatewayRequestHandlerOptions,
  peerId: string,
): Promise<{ roots: Array<{ id?: string; path: string; name?: string }>; filesRoot?: string }> {
  const r = await routeCall(opts, peerId, "files.roots.list", {});
  if (!r.ok) throw new Error(r.error?.message ?? "could not read the device's allowed folders");
  const p = (r.payload ?? {}) as {
    roots?: Array<{ id?: string; path: string; name?: string }>;
    mainRoot?: { path?: string } | string;
  };
  const main = typeof p.mainRoot === "string" ? p.mainRoot : p.mainRoot?.path;
  return { roots: p.roots ?? [], filesRoot: main };
}

/** May this connection grant/revoke folders on `peerId`? Only from that device itself. */
export function canGrantOnPeer(
  peerId: string,
  client: GatewayRequestHandlerOptions["client"],
  paired = readPairedDevices(),
): boolean {
  if (isLocalPeer(peerId)) return !client?.federationSatelliteId;
  const sat = client?.federationSatelliteId;
  if (!sat) return false;
  return paired.some((p) => !p.revokedAt && p.satelliteId === sat && p.nodeId === peerId);
}

// ── Local helper RPC (runs on the device that owns the files) ───────────────

/** Find git repos under the allowed roots (depth ≤ 3), never outside them. */
export function discoverRepos(
  roots: Array<{ path: string; name?: string }>,
  maxDepth = 3,
  maxRepos = 200,
): Array<{ path: string; name: string; root: string }> {
  const out: Array<{ path: string; name: string; root: string }> = [];
  const SKIP = new Set(["node_modules", ".git", "dist", "build", ".cache", "venv", ".venv"]);
  const walk = (dir: string, depth: number, root: string) => {
    if (out.length >= maxRepos) return;
    if (fs.existsSync(path.join(dir, ".git"))) {
      out.push({ path: dir, name: path.basename(dir), root });
      return;
    }
    if (depth >= maxDepth) return;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith(".")) continue;
      walk(path.join(dir, e.name), depth + 1, root);
    }
  };
  for (const r of roots) walk(r.path, 0, r.path);
  return out;
}

export const fedstorageLocalHandlers: GatewayRequestHandlers = {
  "fedstorage.repos": async (opts) => {
    const r = await invokeLocalHandler(opts, "files.roots.list", {}, filesHandlers);
    const payload = (r.payload ?? {}) as {
      roots?: Array<{ path: string; name?: string }>;
      mainRoot?: { path?: string; name?: string } | string;
    };
    const roots = (payload.roots ?? []).filter((x) => typeof x?.path === "string");
    // The device's own InfiniBot files folder is always browsable, so repos
    // inside it count too (the default when nothing else is shared).
    const mainPath =
      typeof payload.mainRoot === "string" ? payload.mainRoot : payload.mainRoot?.path;
    const scan = mainPath ? [{ path: mainPath, name: "InfiniBot files" }, ...roots] : roots;
    opts.respond(true, { repos: discoverRepos(scan), roots });
  },
};

// ── Federation handlers ─────────────────────────────────────────────────────

function fileOp(
  localMethod: string,
  map: (p: Record<string, unknown>) => Record<string, unknown>,
  pathOf: (p: Record<string, unknown>) => string | undefined,
) {
  return async (opts: GatewayRequestHandlerOptions) => {
    const peerId = requirePeer(opts);
    if (!peerId) return;
    const inner = map(opts.params);
    const res = await routeCall(opts, peerId, localMethod, inner);
    appendStorageAudit({
      ts: Date.now(),
      peerId,
      method: localMethod,
      path: pathOf(opts.params),
      ok: res.ok,
      error: res.ok ? undefined : res.error?.message,
      actor: actorOf(opts),
      fromSatellite: opts.client?.federationSatelliteId,
      bytes: typeof inner.content === "string" ? inner.content.length : undefined,
    });
    if (res.ok) opts.respond(true, res.payload);
    else
      opts.respond(false, undefined, {
        code: `FEDERATION_${localMethod.replace(/\W/g, "_").toUpperCase()}_ERROR`,
        message: res.error?.message ?? "failed",
      });
  };
}

const GIT_READ = ["status", "log", "diff", "branches"] as const;
const GIT_WRITE = ["add", "commit", "pull", "fetch", "push"] as const;

function gitOp(op: string) {
  return async (opts: GatewayRequestHandlerOptions) => {
    const peerId = requirePeer(opts);
    if (!peerId) return;
    const cwd = typeof opts.params.cwd === "string" ? opts.params.cwd : "";
    let error: string | undefined;
    let res: Result | null = null;
    if (!cwd) error = "cwd (the repo folder) is required";
    else if (unsafeGitArg(opts.params)) error = unsafeGitArg(opts.params) ?? undefined;
    else {
      try {
        const { roots, filesRoot } = await rootsOf(opts, peerId);
        if (!isInsideRoots(cwd, roots, filesRoot)) {
          error =
            "That repo is not inside a folder this device shares. Add the folder on that device first (Files › Shared folders).";
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    if (!error) {
      const { peerId: _p, ...rest } = opts.params;
      res = await routeCall(opts, peerId, `git.${op}`, rest);
      if (!res.ok) error = res.error?.message ?? "git failed";
    }
    appendStorageAudit({
      ts: Date.now(),
      peerId,
      method: `git.${op}`,
      path: cwd || undefined,
      ok: !error,
      error,
      actor: actorOf(opts),
      fromSatellite: opts.client?.federationSatelliteId,
    });
    if (error) opts.respond(false, undefined, { code: "FEDERATION_GIT_ERROR", message: error });
    else opts.respond(true, res?.payload);
  };
}

/**
 * The local git.* handlers build a shell command string, so arguments that
 * reach the command line must be plain names (cwd is passed as the process
 * cwd, never on the command line).
 */
export function unsafeGitArg(params: Record<string, unknown>): string | null {
  const SAFE = /^[\w./@+~:-]*$/;
  for (const [k, v] of Object.entries(params)) {
    if (k === "cwd" || k === "peerId") continue;
    if (k === "message") {
      if (typeof v === "string" && /[`$\\]/.test(v))
        return "commit message can't contain ` $ or \\";
      continue;
    }
    const vals = Array.isArray(v) ? v : [v];
    for (const x of vals) {
      if (typeof x === "string" && !SAFE.test(x)) return `unsupported characters in ${k}`;
    }
  }
  return null;
}

const gitFederationHandlers: GatewayRequestHandlers = Object.fromEntries(
  [...GIT_READ, ...GIT_WRITE].map((op) => [`federation.git.${op}`, gitOp(op)]),
);

function grantOp(localMethod: "files.roots.add" | "files.roots.remove") {
  return async (opts: GatewayRequestHandlerOptions) => {
    const peerId = requirePeer(opts);
    if (!peerId) return;
    const allowed = canGrantOnPeer(peerId, opts.client);
    const { peerId: _p, ...rest } = opts.params;
    const res: Result = allowed
      ? await routeCall(opts, peerId, localMethod, rest)
      : {
          ok: false,
          error: {
            message:
              "Folder access can only be granted on the device that owns the folder. Open InfiniBot on that computer and share the folder there.",
          },
        };
    appendStorageAudit({
      ts: Date.now(),
      peerId,
      method: localMethod,
      path: typeof rest.path === "string" ? rest.path : String(rest.rootId ?? rest.id ?? ""),
      ok: res.ok,
      error: res.ok ? undefined : res.error?.message,
      actor: actorOf(opts),
      fromSatellite: opts.client?.federationSatelliteId,
    });
    if (res.ok) opts.respond(true, res.payload);
    else
      opts.respond(false, undefined, {
        code: allowed ? "FEDERATION_ROOTS_ERROR" : "CONSENT_REQUIRED",
        message: res.error?.message ?? "failed",
      });
  };
}

async function reposList(opts: GatewayRequestHandlerOptions) {
  const peerId = requirePeer(opts);
  if (!peerId) return;
  let res = await routeCall(opts, peerId, "fedstorage.repos", {});
  if (!res.ok && !isLocalPeer(peerId)) {
    // Older satellite builds have no fedstorage.repos: scan the roots one
    // level deep through files.list instead (still scoped to the roots).
    try {
      const { roots, filesRoot } = await rootsOf(opts, peerId);
      const repos: Array<{ path: string; name: string; root: string }> = [];
      type Item = { name: string; path?: string; isDirectory?: boolean };
      const itemsOf = (payload: unknown): Item[] =>
        ((payload as { items?: Item[] })?.items ?? []).filter(
          (e) => e && typeof e.name === "string",
        );
      const isAbs = (p: string) => /^([A-Za-z]:|\/)/.test(p);
      const sepOf = (p: string) => (/^[A-Za-z]:/.test(p) || p.includes("\\") ? "\\" : "/");
      let budget = 120; // files.list calls, so a huge tree can't stall the scan
      // listPath: what files.list accepts (absolute for shared roots, relative
      // for the main files folder); absPath: the folder's absolute path (git cwd).
      const walk = async (
        listPath: string,
        absPath: string,
        name: string,
        root: string,
        depth: number,
      ) => {
        if (budget-- <= 0) return;
        const items = itemsOf(
          (await routeCall(opts, peerId, "files.list", { path: listPath })).payload,
        );
        if (items.some((e) => e.name === ".git")) {
          repos.push({ path: absPath, name, root });
          return;
        }
        if (depth >= 2) return;
        for (const e of items.slice(0, 60)) {
          if (!e.isDirectory || e.name.startsWith(".") || e.name === "node_modules") continue;
          const nextList =
            e.path && (isAbs(e.path) || !isAbs(listPath))
              ? e.path
              : `${listPath.replace(/[\\/]+$/, "")}/${e.name}`;
          const nextAbs = `${absPath.replace(/[\\/]+$/, "")}${sepOf(absPath)}${e.name}`;
          await walk(nextList, nextAbs, e.name, root, depth + 1);
        }
      };
      if (filesRoot) await walk("", filesRoot, "InfiniBot files", filesRoot, 0);
      for (const root of roots) {
        await walk(root.path, root.path, root.name ?? path.basename(root.path), root.path, 0);
      }
      res = { ok: true, payload: { repos, roots, fallback: true } };
    } catch (err) {
      res = { ok: false, error: { message: err instanceof Error ? err.message : String(err) } };
    }
  }
  if (res.ok) opts.respond(true, res.payload);
  else
    opts.respond(false, undefined, {
      code: "FEDERATION_REPOS_ERROR",
      message: res.error?.message ?? "failed",
    });
}

export const federationStorageHandlers: GatewayRequestHandlers = {
  ...fedstorageLocalHandlers,
  "federation.sync.status": async ({ respond }) => {
    try {
      respond(true, await getSyncStatus());
    } catch (err) {
      respond(false, undefined, { code: "SYNC_STATUS_ERROR", message: String(err) });
    }
  },
  "federation.sync.check": async ({ respond }) => {
    try {
      await runSyntheticChecks();
      respond(true, await getSyncStatus());
    } catch (err) {
      respond(false, undefined, { code: "SYNC_CHECK_ERROR", message: String(err) });
    }
  },
  "federation.files.write": fileOp(
    "files.write",
    (p) => ({ path: p.path, content: p.content, encoding: p.encoding }),
    (p) => String(p.path ?? ""),
  ),
  "federation.files.mkdir": fileOp(
    "files.mkdir",
    (p) => ({ path: p.path }),
    (p) => String(p.path ?? ""),
  ),
  "federation.files.delete": fileOp(
    "files.delete",
    (p) => ({ path: p.path }),
    (p) => String(p.path ?? ""),
  ),
  "federation.files.rename": fileOp(
    "files.rename",
    (p) => ({ oldPath: p.oldPath ?? p.path, newPath: p.newPath }),
    (p) => `${String(p.oldPath ?? p.path ?? "")} → ${String(p.newPath ?? "")}`,
  ),
  "federation.files.roots.add": grantOp("files.roots.add"),
  "federation.files.roots.remove": grantOp("files.roots.remove"),
  "federation.repos.list": reposList,
  "federation.files.audit": async ({ params, respond }) => {
    const limit = typeof params.limit === "number" ? params.limit : 100;
    respond(true, { entries: readStorageAudit(limit), file: storageAuditPath() });
  },
  ...gitFederationHandlers,
};

export const FEDERATION_STORAGE_READ_METHODS = [
  "federation.sync.status",
  "federation.repos.list",
  "federation.files.audit",
  "fedstorage.repos",
  ...GIT_READ.map((op) => `federation.git.${op}`),
];

export const FEDERATION_STORAGE_WRITE_METHODS = [
  "federation.sync.check",
  "federation.files.write",
  "federation.files.mkdir",
  "federation.files.delete",
  "federation.files.rename",
  "federation.files.roots.add",
  "federation.files.roots.remove",
  ...GIT_WRITE.map((op) => `federation.git.${op}`),
];
