/**
 * Find (and version-check) the solidcraft-cli binary. Never throws: returns an
 * honest "missing" with the places it looked so the UI and agent tool can say
 * exactly what is wrong.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPO = "tangency-labs/solidcraft";
const EXE = process.platform === "win32" ? "solidcraft-cli.exe" : "solidcraft-cli";

/** Per-user install root (no admin rights needed). */
export function installRoot(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "solidcraft");
  }
  return path.join(os.homedir(), ".local", "share", "solidcraft");
}

export interface Located {
  found: boolean;
  path: string | null;
  version: string | null;
  source: "config" | "plugin-install" | "user-bin" | "PATH" | null;
  searched: string[];
  error: string | null;
}

function isExecutable(p: string): boolean {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Candidates in priority order. */
export function candidatePaths(configured: string, env: NodeJS.ProcessEnv = process.env): Array<{ p: string; source: Located["source"] }> {
  const out: Array<{ p: string; source: Located["source"] }> = [];
  if (configured) out.push({ p: configured, source: "config" });
  if (env.SOLIDCRAFT_CLI) out.push({ p: env.SOLIDCRAFT_CLI, source: "config" });
  const root = installRoot();
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(root, "current.json"), "utf8")) as { binary?: string };
    if (cur.binary) out.push({ p: cur.binary, source: "plugin-install" });
  } catch {
    /* no plugin install yet */
  }
  out.push({ p: path.join(root, "current", EXE), source: "plugin-install" });
  if (process.platform !== "win32") out.push({ p: path.join(os.homedir(), ".local", "bin", EXE), source: "user-bin" });
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (dir) out.push({ p: path.join(dir, EXE), source: "PATH" });
  }
  return out;
}

export function versionOf(bin: string, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, ["--version"], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${bin} --version failed: ${(stderr || err.message).toString().trim().slice(0, 300)}`));
      const m = /(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/.exec(String(stdout));
      if (!m) return reject(new Error(`${bin} --version printed no version: ${String(stdout).trim().slice(0, 120)}`));
      resolve(m[1]);
    });
  });
}

export async function locateSolidcraft(configured: string, env: NodeJS.ProcessEnv = process.env): Promise<Located> {
  const searched: string[] = [];
  let lastError: string | null = null;
  for (const c of candidatePaths(configured, env)) {
    if (searched.includes(c.p)) continue;
    searched.push(c.p);
    if (!isExecutable(c.p)) {
      if (c.source === "config") lastError = `configured binary not found or not executable: ${c.p}`;
      continue;
    }
    try {
      const version = await versionOf(c.p);
      return { found: true, path: c.p, version, source: c.source, searched, error: null };
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  return {
    found: false,
    path: null,
    version: null,
    source: null,
    searched,
    error: lastError ?? "SolidCraft is not installed (solidcraft-cli not found). Install it from the 3D CAD page or with the solidcraft tool action \"install\".",
  };
}

/** Compare dotted versions (pre-release suffixes ignored). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[-+]/)[0].split(".").map((x) => Number(x) || 0);
  const pb = b.split(/[-+]/)[0].split(".").map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** Oldest release this plugin was tested against (GLB export, --require-allow-path). */
export const MIN_VERSION = "0.55.0";
