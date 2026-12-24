/**
 * Client for the UI Forge Library API (read-only, localhost). The browser never
 * talks to it: the gateway does, so the panel works the same on this machine,
 * over Tailscale and on the phone.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { forgeRoot } from "../forge/ui-forge.js";

export class LibraryOfflineError extends Error {
  readonly code = "LIBRARY_OFFLINE";
}

export function libraryBase(): string {
  return (process.env.UI_FORGE_LIBRARY_URL?.trim() || "http://127.0.0.1:18811").replace(/\/+$/, "");
}

async function fetchLibrary(pathname: string, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(libraryBase() + pathname, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if ((err as Error).name === "TimeoutError")
      throw new Error("The library took too long to answer. Try again.");
    throw new LibraryOfflineError("The design library is not running.");
  }
}

export async function libraryGet<T>(
  pathname: string,
  query: Record<string, string | number | undefined> = {},
  timeoutMs = 20_000,
): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const res = await fetchLibrary(`${pathname}${qs.size ? `?${qs}` : ""}`, timeoutMs);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || body.error) throw new Error(body.error ?? `Library answered ${res.status}`);
  return body;
}

const PREVIEW_RE = /^\/v1\/previews\/(components|kit|packs|media)\/[\w@./-]+\.(?:webp|png|jpe?g)$/i;

export function isPreviewPath(p: string): boolean {
  return PREVIEW_RE.test(p) && !p.split("/").includes("..");
}

export async function libraryPreview(p: string): Promise<{ body: Buffer; type: string } | null> {
  if (!isPreviewPath(p)) return null;
  const res = await fetchLibrary(p, 15_000);
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.startsWith("image/")) return null;
  return { body: Buffer.from(await res.arrayBuffer()), type };
}

export async function libraryOnline(): Promise<boolean> {
  try {
    const res = await fetchLibrary("/v1", 2_500);
    const body = (await res.json()) as { apiVersion?: string };
    return res.ok && String(body.apiVersion ?? "").startsWith("ui-forge-library/");
  } catch {
    return false;
  }
}

export function libraryInstalled(): boolean {
  return fs.existsSync(path.join(forgeRoot(), "bin", "ui-forge.mjs"));
}

/** UI Forge needs Node 22; the gateway itself may run on an older one. */
export function node22(): string {
  if (Number(process.versions.node.split(".")[0]) >= 22) return process.execPath;
  const dir = path.join(os.homedir(), ".nvm", "versions", "node");
  try {
    const v = fs
      .readdirSync(dir)
      .filter((n) => /^v(2[2-9]|[3-9]\d)\./.test(n))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .find((n) => fs.existsSync(path.join(dir, n, "bin", "node")));
    if (v) return path.join(dir, v, "bin", "node");
  } catch {
    /* no nvm on this host */
  }
  return process.execPath;
}

let starting: Promise<void> | null = null;

/** Start the service and wait until it answers. Only for the default local address. */
export async function startLibrary(): Promise<void> {
  if (await libraryOnline()) return;
  if (!libraryInstalled()) throw new Error("UI Forge is not installed on this machine.");
  const url = new URL(libraryBase());
  if (!["127.0.0.1", "localhost"].includes(url.hostname))
    throw new Error("The library runs on another machine. Start it there.");
  starting ??= (async () => {
    const dir = path.join(resolveStateDir(), "workspace-library");
    fs.mkdirSync(dir, { recursive: true });
    const log = fs.openSync(path.join(dir, "service.log"), "a");
    const node = node22();
    const child = spawn(node, ["bin/ui-forge.mjs", "library-serve", "--port", url.port || "80"], {
      cwd: forgeRoot(),
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        PATH: `${path.dirname(node)}${path.delimiter}${process.env.PATH ?? ""}`,
      },
    });
    let failed: string | null = null;
    child.once("error", (e) => (failed = e.message));
    child.once("exit", (code) => (failed ??= `it stopped right away (code ${code})`));
    child.unref();
    fs.closeSync(log);
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (await libraryOnline()) return;
      if (failed) throw new Error(`The library could not start: ${failed}`);
    }
    throw new Error("The library did not answer within 15 seconds.");
  })().finally(() => {
    starting = null;
  });
  return starting;
}
