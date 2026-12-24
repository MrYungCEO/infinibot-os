/**
 * Coder offload to satellites (2026-12-06).
 *
 * Decides whether a coder run (claude_coder / codex_coder / opencode_coder /
 * gemini) runs on THIS gateway or is handed to the federation work scheduler,
 * which runs it on a paired satellite in its own git worktree and pushes the
 * result to `fed/<task>/<device>` on the repo's remote.
 *
 * Placement:
 *   node: "<name|id>"  → pinned to that device (error if it can't take it)
 *   node: "auto"       → best healthy capable satellite, else local
 *   node: "local"      → never offload
 *   (none)             → setting `mode`:
 *        off              never offload (default before this feature)
 *        when-busy        offload only while this machine is busy (load / RAM /
 *                         running coders over thresholds)  ← default
 *        prefer-satellite offload whenever a capable satellite is healthy
 *
 * Only "eligible" runs leave the machine: detach mode, a supported backend, a
 * git workdir whose HEAD is already on the remote (satellites clone from it),
 * and — for automatic placement — a clean tree (uncommitted edits would be
 * silently left behind). Anything else stays local with the reason recorded.
 *
 * Settings live in <stateDir>/federation/offload.json (no config-schema
 * change, no gateway restart to flip): RPC federation.offload.get/set, CLI
 * `infinibot federation offload`, and the mesh Devices dock.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { readJson, writeJsonAtomic } from "./capability-registry.js";

export type OffloadMode = "off" | "when-busy" | "prefer-satellite";

export interface OffloadSettings {
  mode: OffloadMode;
  /** when-busy: 1-min load average per core at/above this counts as busy. */
  busyLoadPerCore: number;
  /** when-busy: MemAvailable below this (MB) counts as busy. */
  busyMinFreeMemMB: number;
  /** when-busy: this many local coder runs already active counts as busy. */
  busyLocalCoders: number;
  /** Let satellite Claude/Codex run tools (build/test) without prompts. */
  autoApprove: boolean;
}

export const DEFAULT_OFFLOAD: OffloadSettings = {
  mode: "when-busy",
  busyLoadPerCore: 0.75,
  busyMinFreeMemMB: 4096,
  busyLocalCoders: 4,
  autoApprove: true,
};

const MODES: OffloadMode[] = ["off", "when-busy", "prefer-satellite"];

function settingsFile(): string {
  return path.join(resolveStateDir(), "federation", "offload.json");
}

export function readOffloadSettings(): OffloadSettings {
  const raw = readJson<Partial<OffloadSettings>>(settingsFile(), {});
  return normalizeSettings({ ...DEFAULT_OFFLOAD, ...raw });
}

function normalizeSettings(s: Partial<OffloadSettings>): OffloadSettings {
  const num = (v: unknown, d: number, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
  return {
    mode: MODES.includes(s.mode as OffloadMode) ? (s.mode as OffloadMode) : DEFAULT_OFFLOAD.mode,
    busyLoadPerCore: num(s.busyLoadPerCore, DEFAULT_OFFLOAD.busyLoadPerCore, 0.05, 8),
    busyMinFreeMemMB: num(s.busyMinFreeMemMB, DEFAULT_OFFLOAD.busyMinFreeMemMB, 0, 1_048_576),
    busyLocalCoders: Math.round(num(s.busyLocalCoders, DEFAULT_OFFLOAD.busyLocalCoders, 1, 64)),
    autoApprove: typeof s.autoApprove === "boolean" ? s.autoApprove : DEFAULT_OFFLOAD.autoApprove,
  };
}

export function writeOffloadSettings(patch: Partial<OffloadSettings>): OffloadSettings {
  if (patch.mode !== undefined && !MODES.includes(patch.mode))
    throw new Error(`mode must be one of ${MODES.join(", ")}`);
  const next = normalizeSettings({ ...readOffloadSettings(), ...patch });
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  writeJsonAtomic(settingsFile(), next);
  return next;
}

export interface LocalLoad {
  loadPerCore: number;
  freeMemMB: number;
  activeCoders: number;
  busy: boolean;
  reasons: string[];
}

function memAvailableMB(): number {
  try {
    const m = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync("/proc/meminfo", "utf8"));
    if (m) return Math.round(Number(m[1]) / 1024);
  } catch {
    /* not linux */
  }
  return Math.round(os.freemem() / 1048576);
}

export function localLoad(s: OffloadSettings, activeCoders: number): LocalLoad {
  const cores = Math.max(1, os.cpus().length);
  const loadPerCore = Math.round((os.loadavg()[0] / cores) * 100) / 100;
  const freeMemMB = memAvailableMB();
  const reasons: string[] = [];
  if (loadPerCore >= s.busyLoadPerCore)
    reasons.push(`load ${loadPerCore}/core ≥ ${s.busyLoadPerCore}`);
  if (freeMemMB < s.busyMinFreeMemMB)
    reasons.push(`free RAM ${freeMemMB} MB < ${s.busyMinFreeMemMB} MB`);
  if (activeCoders >= s.busyLocalCoders)
    reasons.push(`${activeCoders} coders running ≥ ${s.busyLocalCoders}`);
  return { loadPerCore, freeMemMB, activeCoders, busy: reasons.length > 0, reasons };
}

export type CoderRunBackend = "claude" | "codex" | "opencode" | "gemini";

/** Tool backend id → federation coder backend (grok has no satellite runner). */
export function fedBackend(id: string | undefined): CoderRunBackend | null {
  switch (id) {
    case "claude-code":
    case "claude":
      return "claude";
    case "codex":
      return "codex";
    case "opencode":
      return "opencode";
    case "gemini":
      return "gemini";
    default:
      return null;
  }
}

function git(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 15_000, maxBuffer: 4 << 20 }, (err, stdout) => {
      const code = err
        ? typeof (err as { code?: unknown }).code === "number"
          ? (err as { code: number }).code
          : 1
        : 0;
      resolve({ code, out: String(stdout ?? "").trim() });
    });
  });
}

export interface RepoInfo {
  ok: boolean;
  reason?: string;
  remoteUrl?: string;
  remoteName?: string;
  baseSha?: string;
  branch?: string;
  dirty?: boolean;
}

/** Remote URLs a satellite can't use: local paths and file:// (other machine). */
function isNetworkRemote(url: string): boolean {
  return /^(https?:\/\/|ssh:\/\/|git@|[\w.-]+@[\w.-]+:)/.test(url);
}

export async function inspectRepo(workdir: string, allowLocalRemote = false): Promise<RepoInfo> {
  const top = await git(["rev-parse", "--show-toplevel"], workdir);
  if (top.code !== 0) return { ok: false, reason: "workdir is not a git repository" };
  const sha = await git(["rev-parse", "HEAD"], workdir);
  if (sha.code !== 0 || !/^[0-9a-f]{40}$/.test(sha.out))
    return { ok: false, reason: "repository has no commits" };
  const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], workdir)).out;
  // Remote: the current branch's upstream remote, else origin.
  let remoteName = "origin";
  if (branch && branch !== "HEAD") {
    const up = await git(["config", `branch.${branch}.remote`], workdir);
    if (up.code === 0 && up.out && up.out !== ".") remoteName = up.out;
  }
  const url = await git(["remote", "get-url", remoteName], workdir);
  if (url.code !== 0 || !url.out) return { ok: false, reason: `no "${remoteName}" remote` };
  if (!allowLocalRemote && !isNetworkRemote(url.out))
    return {
      ok: false,
      reason: `remote "${remoteName}" is a local path, other devices can't reach it`,
    };
  const contains = await git(
    ["branch", "-r", "--contains", sha.out, "--format=%(refname:short)"],
    workdir,
  );
  const onRemote = contains.out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(`${remoteName}/`));
  if (!onRemote.length)
    return {
      ok: false,
      reason: `HEAD ${sha.out.slice(0, 9)} is not pushed to ${remoteName} (satellites clone from the remote)`,
    };
  const st = await git(["status", "--porcelain", "--untracked-files=no"], workdir);
  return {
    ok: true,
    remoteUrl: url.out,
    remoteName,
    baseSha: sha.out,
    branch: branch && branch !== "HEAD" ? branch : onRemote[0].slice(remoteName.length + 1),
    dirty: st.out.length > 0,
  };
}

/** After a satellite finishes: make its branch visible in the local repo (fetch only). */
export async function fetchResultBranch(
  workdir: string,
  remoteName: string,
  branch: string,
): Promise<{ ok: boolean; ref?: string; sha?: string; error?: string }> {
  if (!/^fed\/[\w.\-/]+$/.test(branch)) return { ok: false, error: "unexpected branch name" };
  const ref = `refs/remotes/${remoteName}/${branch}`;
  const r = await git(["fetch", "--quiet", remoteName, `+refs/heads/${branch}:${ref}`], workdir);
  if (r.code !== 0) return { ok: false, error: `git fetch failed (${r.code})` };
  const sha = await git(["rev-parse", ref], workdir);
  return { ok: true, ref: `${remoteName}/${branch}`, sha: sha.out };
}
