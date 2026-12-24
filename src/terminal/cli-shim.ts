/**
 * Put the `infinibot` command on PATH for every terminal / shell the gateway
 * opens (desktop app, local install, Cloud tenant). Without it, help text and
 * agents that say "run `infinibot …`" failed with `command not found`.
 *
 * If `infinibot` already resolves on PATH nothing changes. Otherwise a tiny
 * shim in <stateDir>/bin runs the SAME build the gateway is running
 * (process.execPath + the gateway's entry script) and that dir is prepended.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";

let cachedDir: string | null | undefined;

function onPath(name: string, envPath: string | undefined): boolean {
  const exts = process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of String(envPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        fs.accessSync(path.join(dir, name + ext), fs.constants.X_OK);
        return true;
      } catch {
        // keep looking
      }
    }
  }
  return false;
}

/** Entry script of the running gateway (dist/entry.js, or the desktop bundle). */
function resolveEntryScript(): string | null {
  const candidate = process.argv[1];
  if (candidate && fs.existsSync(candidate)) return path.resolve(candidate);
  return null;
}

export function buildCliShim(params: {
  execPath: string;
  entry: string;
  electron: boolean;
  platform: NodeJS.Platform;
}): { file: string; body: string } {
  if (params.platform === "win32") {
    return {
      file: "infinibot.cmd",
      body: [
        "@echo off",
        params.electron ? "set ELECTRON_RUN_AS_NODE=1" : "",
        `"${params.execPath}" "${params.entry}" %*`,
        "",
      ]
        .filter((l, i, a) => l !== "" || i === a.length - 1)
        .join("\r\n"),
    };
  }
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return {
    file: "infinibot",
    body: [
      "#!/bin/sh",
      "# InfiniBot CLI shim (written by the gateway; runs the build the gateway runs).",
      params.electron ? "ELECTRON_RUN_AS_NODE=1 export ELECTRON_RUN_AS_NODE" : "",
      `exec ${q(params.execPath)} ${q(params.entry)} "$@"`,
      "",
    ].join("\n"),
  };
}

/** Directory holding the shim, or null when `infinibot` is already on PATH / can't be written. */
export function ensureInfinibotCliShimDir(
  envPath: string | undefined = process.env.PATH,
): string | null {
  if (cachedDir !== undefined) return cachedDir;
  cachedDir = null;
  // Under a test runner argv[1] is the runner, not InfiniBot: never shim it.
  if (process.env.VITEST && !process.env.INFINIBOT_CLI_SHIM_TEST) return cachedDir;
  try {
    if (onPath("infinibot", envPath)) return cachedDir;
    const entry = resolveEntryScript();
    if (!entry) return cachedDir;
    const dir = path.join(resolveStateDir(process.env, os.homedir), "bin");
    fs.mkdirSync(dir, { recursive: true });
    const shim = buildCliShim({
      execPath: process.execPath,
      entry,
      electron: Boolean(process.versions.electron),
      platform: process.platform,
    });
    const file = path.join(dir, shim.file);
    let current = "";
    try {
      current = fs.readFileSync(file, "utf8");
    } catch {
      // first write
    }
    if (current !== shim.body) fs.writeFileSync(file, shim.body, { mode: 0o755 });
    cachedDir = dir;
  } catch {
    cachedDir = null;
  }
  return cachedDir;
}

/** Return env with the shim dir prepended to PATH (no-op when not needed). */
export function withInfinibotCliOnPath(env: Record<string, string>): Record<string, string> {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const dir = ensureInfinibotCliShimDir(env[key]);
  if (!dir) return env;
  const parts = String(env[key] ?? "").split(path.delimiter);
  if (parts.includes(dir)) return env;
  return { ...env, [key]: [dir, ...parts.filter(Boolean)].join(path.delimiter) };
}

/** Test hook. */
export function resetInfinibotCliShimCache(): void {
  cachedDir = undefined;
}
