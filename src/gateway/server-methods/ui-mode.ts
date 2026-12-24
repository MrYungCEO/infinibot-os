/**
 * Simple / Advanced UI mode — a per-user, server-side preference so the
 * choice follows the user across browsers and devices (the UI keeps a
 * localStorage copy only as a cache for the first paint).
 *
 * Defaults (decided once, on the first `ui.mode.get`, then persisted):
 *   - every user starts in Simple, new or existing;
 *   - a mode the user chose themselves (`ui.mode.set`, source "user") is kept;
 *   - a legacy auto-assigned Advanced (source "default-existing") is migrated
 *     to Simple once.
 *
 * Stored next to the nav-sidebar state (state/ui/[users/<scope>/]ui-mode.json),
 * deliberately NOT in infinibot.json: a config write restarts the gateway.
 */

import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveSessionTranscriptsDir } from "../../config/sessions/paths.js";
import {
  getStatePath as navSidebarPath,
  legacyStatePath as legacyNavSidebarPath,
  userScope,
} from "./nav-sidebar.js";
import type { GatewayClient, GatewayRequestHandlers } from "./types.js";
import { resolveStateDir } from "../../config/paths.js";

export type UiMode = "simple" | "advanced";

export interface UiModeRecord {
  mode: UiMode;
  /** How the mode was set: the user's own choice or a first-run default. */
  source: "user" | "default-new" | "default-existing";
  updatedAt: number;
}

export function isUiMode(value: unknown): value is UiMode {
  return value === "simple" || value === "advanced";
}

function stateDir(): string {
  return resolveStateDir();
}

export function uiModePath(client: GatewayClient | null): string {
  const scope = userScope(client);
  return scope
    ? resolve(stateDir(), "ui", "users", scope, "ui-mode.json")
    : resolve(stateDir(), "ui", "ui-mode.json");
}

const HISTORY_SCAN_FILES = 400;
const HISTORY_SCAN_BYTES = 256 * 1024;

/**
 * True when any live transcript holds a message the user typed. A fresh
 * gateway writes its own (assistant-only) sessions at startup — the MCP
 * orchestrator note — so "a transcript exists" alone would count every new
 * install as existing. Bounded: at most HISTORY_SCAN_FILES files, the first
 * HISTORY_SCAN_BYTES of each, stopping at the first hit.
 */
async function hasChatHistory(): Promise<boolean> {
  try {
    const dir = resolveSessionTranscriptsDir();
    if (!existsSync(dir)) return false;
    const files = (await readdir(dir))
      .filter((name) => name.endsWith(".jsonl"))
      .slice(0, HISTORY_SCAN_FILES);
    for (const name of files) {
      let fh: Awaited<ReturnType<typeof open>> | null = null;
      try {
        fh = await open(resolve(dir, name), "r");
        const buf = Buffer.alloc(HISTORY_SCAN_BYTES);
        const { bytesRead } = await fh.read(buf, 0, HISTORY_SCAN_BYTES, 0);
        if (/"role"\s*:\s*"user"/.test(buf.toString("utf-8", 0, bytesRead))) return true;
      } catch {
        /* unreadable transcript: skip */
      } finally {
        await fh?.close().catch(() => undefined);
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * True when this user already has a configured setup the Advanced menu
 * belongs to. Exported for tests.
 */
export async function isExistingUser(client: GatewayClient | null): Promise<boolean> {
  if (existsSync(navSidebarPath(client)) || existsSync(legacyNavSidebarPath())) return true;
  return hasChatHistory();
}

async function readRecord(path: string): Promise<UiModeRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf-8")) as Partial<UiModeRecord>;
    if (!isUiMode(parsed?.mode)) return null;
    return {
      mode: parsed.mode,
      source:
        parsed.source === "default-new" || parsed.source === "default-existing"
          ? parsed.source
          : "user",
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

let writeChain: Promise<void> = Promise.resolve();

async function writeRecord(path: string, record: UiModeRecord): Promise<void> {
  const run = writeChain.then(async () => {
    await mkdir(resolve(path, ".."), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(record, null, 2), "utf-8");
    await rename(tmp, path);
  });
  writeChain = run.catch(() => undefined);
  await run;
}

/** Load the stored mode, deciding (and persisting) the first-run default once. */
export async function resolveUiMode(client: GatewayClient | null): Promise<UiModeRecord> {
  const path = uiModePath(client);
  const stored = await readRecord(path);
  // Simple is the default for everyone (owner, 2026-12-11). Only a mode the
  // user picked themselves sticks; an old auto-assigned Advanced
  // ("default-existing") is moved to Simple once.
  if (stored && stored.source !== "default-existing") return stored;
  // Written as "default-new" so the migration runs only once.
  const record: UiModeRecord = { mode: "simple", source: "default-new", updatedAt: Date.now() };
  try {
    await writeRecord(path, record);
  } catch (e) {
    console.error("[ui-mode] Failed to persist default:", e);
  }
  return record;
}

export const uiModeHandlers: GatewayRequestHandlers = {
  "ui.mode.get": async ({ respond, client }) => {
    try {
      respond(true, await resolveUiMode(client));
    } catch (e) {
      respond(false, undefined, { code: "-1", message: String(e) });
    }
  },

  "ui.mode.set": async ({ params, respond, client }) => {
    const mode = (params as { mode?: unknown } | undefined)?.mode;
    if (!isUiMode(mode)) {
      respond(false, undefined, { code: "-1", message: 'mode must be "simple" or "advanced"' });
      return;
    }
    const record: UiModeRecord = { mode, source: "user", updatedAt: Date.now() };
    try {
      await writeRecord(uiModePath(client), record);
      respond(true, record);
    } catch (e) {
      respond(false, undefined, { code: "-1", message: String(e) });
    }
  },
};
