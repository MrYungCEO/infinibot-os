/**
 * The InfiniBot tools (MCP) connection of one CLI chat thread.
 *
 * CLI chat turns used to get InfiniBot's tools only if the CLI's own global
 * config happened to list them. That entry is shared by every gateway on the
 * machine (a side gateway pointed ~/.claude.json at its own temporary build,
 * which was later deleted), Codex had a months-old copy, and Gemini and Grok
 * had none. Now each thread has its own durable folder:
 *
 *   <stateDir>/cli-mcp/runtime/                the supervisor, copied out of
 *                                              dist so a rebuild can't remove it
 *   <stateDir>/cli-mcp/sessions/<hash>/
 *     bridge.json    gateway URL + credential + session key (0600), re-read by
 *                    the supervisor on every bridge start
 *     status.json    health, written by the supervisor
 *     tools.json     last tool list
 *     mcp.json / settings.json   what Claude Code / Gemini are pointed at
 *
 * What the CLI is given is only "run the supervisor with this bridge.json", so
 * no credential shows up in a command line.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildInfinibotStdioEntry, prepareCliMcp } from "../../agents/cli-runner/mcp.js";
import type { CliMcpInjection } from "../../agents/cli-runner/mcp.js";
import { loadConfig } from "../../config/config.js";
import { resolveStateDir } from "../../config/paths.js";
import type { CliStreamDialect } from "../../config/types.js";
import {
  BRIDGE_SESSION_FILE_ENV,
  BRIDGE_STATUS_FILE_ENV,
  type BridgeSessionFile,
  type BridgeStatusFile,
} from "../../mcp/bridge-supervisor.js";
import { toolCachePath } from "../../mcp/tool-cache.js";
import { cliThreadStarted } from "./active-threads.js";
import type { CliChatBackend } from "./runner.js";

export type ChatMcpState = "connected" | "reconnecting" | "down" | "unknown";

/** What every client shows for a thread's InfiniBot tools. */
export type ChatMcpStatus = {
  state: ChatMcpState;
  /** Tools the CLI was offered, when known. */
  tools: number | null;
  /** Plain sentence for a tooltip / message. */
  detail: string;
  /** A bridge of this thread is running right now (a turn is in progress). */
  live: boolean;
  checkedAt: number | null;
  resetAt: number | null;
};

const DIALECT: Record<CliChatBackend, CliStreamDialect> = {
  "claude-code": "claude-stream-json",
  codex: "codex-jsonl",
  opencode: "opencode-json",
  gemini: "gemini-stream-json",
  grok: "grok-streaming-json",
};

/** A turn whose CLI hasn't started the tools server by now isn't going to. */
const START_GRACE_MS = 25_000;
const PROBE_TIMEOUT_MS = 20_000;

function rootDir(): string {
  return path.join(resolveStateDir(), "cli-mcp");
}

export function chatMcpDir(sessionKey: string): string {
  const hash = createHash("sha256").update(sessionKey).digest("hex").slice(0, 24);
  return path.join(rootDir(), "sessions", hash);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeAtomic(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Files the supervisor needs; all of them import only Node built-ins. */
const RUNTIME_FILES = ["mcp/bridge-supervisor.js", "mcp/stdio-lifeline.js", "cli/mcp-stdio.js"];

/**
 * Copy the supervisor into the state dir and return the copy's entry. Falls
 * back to `distEntry` when there is nothing compiled to copy (running from
 * source) or the state dir can't be written.
 */
export function ensureDurableSupervisor(distEntry: string): string {
  const dist = path.resolve(path.dirname(distEntry), "..");
  const dir = path.join(rootDir(), "runtime");
  const entry = path.join(dir, "cli", "mcp-stdio.js");
  try {
    for (const rel of RUNTIME_FILES) {
      const body = fs.readFileSync(path.join(dist, rel), "utf8");
      const dest = path.join(dir, rel);
      if (!fs.existsSync(dest) || fs.readFileSync(dest, "utf8") !== body) writeAtomic(dest, body);
    }
    const pkg = path.join(dir, "package.json");
    if (!fs.existsSync(pkg)) writeAtomic(pkg, '{"type":"module"}\n');
    return entry;
  } catch {
    // dist is being rebuilt right now: an earlier copy still works.
    return RUNTIME_FILES.every((rel) => fs.existsSync(path.join(dir, rel))) ? entry : distEntry;
  }
}

/** This build's entries; from source (tsx) the .ts files. */
function buildEntries(distEntry: string): { supervisor: string; bridge: string; argv: string[] } {
  const here = fileURLToPath(import.meta.url);
  if (here.endsWith(".ts")) {
    const cli = path.resolve(path.dirname(here), "../../cli");
    return {
      supervisor: path.join(cli, "mcp-stdio.ts"),
      bridge: path.join(cli, "mcp-bridge.ts"),
      argv: process.execArgv,
    };
  }
  return {
    supervisor: ensureDurableSupervisor(distEntry),
    bridge: path.join(path.dirname(distEntry), "mcp-bridge.js"),
    argv: [],
  };
}

type Entry = { command: string; args: string[]; env: Record<string, string> };

/** (Re)write the thread's bridge.json and return the MCP entry its CLI runs. */
export function writeChatMcpSession(
  sessionKey: string,
  opts: { reset?: boolean } = {},
): { dir: string; entry: Entry } {
  const dir = chatMcpDir(sessionKey);
  const file = path.join(dir, "bridge.json");
  const base = buildInfinibotStdioEntry(loadConfig(), sessionKey);
  const { supervisor, bridge, argv } = buildEntries(base.args[0]!);
  const prev = readJson<BridgeSessionFile>(file);
  const session: BridgeSessionFile = {
    version: 1,
    sessionKey,
    bridgeEntry: bridge,
    // Codex hands MCP servers a bare env, so the state dir is spelled out.
    env: { ...base.env, INFINIBOT_STATE_DIR: resolveStateDir() },
    resetNonce: opts.reset ? `${Date.now()}-${randomUUID().slice(0, 8)}` : prev?.resetNonce,
  };
  const body = JSON.stringify(session);
  if (JSON.stringify(prev) !== body) writeAtomic(file, body);
  const { NODE_OPTIONS, ELECTRON_RUN_AS_NODE } = base.env;
  return {
    dir,
    entry: {
      command: base.command,
      args: [...argv, supervisor],
      env: {
        [BRIDGE_SESSION_FILE_ENV]: file,
        ...(NODE_OPTIONS ? { NODE_OPTIONS } : {}),
        ...(ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE } : {}),
      },
    },
  };
}

/** MCP args/env for one turn of `backend` in this thread. */
export async function prepareChatMcp(
  sessionKey: string,
  backend: CliChatBackend,
): Promise<CliMcpInjection | null> {
  const { dir, entry } = writeChatMcpSession(sessionKey);
  // The supervisor overwrites this the moment the CLI starts it.
  const before = readJson<BridgeStatusFile>(path.join(dir, "status.json"));
  writeAtomic(
    path.join(dir, "status.json"),
    JSON.stringify({
      state: "starting",
      supervisorPid: 0,
      bridgePid: null,
      tools: before?.tools ?? null,
      restarts: 0,
      lastError: null,
      resetNonce: null,
      updatedAt: Date.now(),
    } satisfies BridgeStatusFile),
  );
  const injection = await prepareCliMcp({
    dialect: DIALECT[backend],
    cfg: undefined,
    sessionKey,
    entry,
    configDir: dir,
    // The thread keeps the user's other MCP servers; ours wins by name.
    strict: false,
  });
  if (!injection) return null;
  const ended = cliThreadStarted(sessionKey);
  return {
    ...injection,
    cleanup: async () => {
      ended();
      await injection.cleanup();
    },
  };
}

/** "ReferenceError: x" and friends mean nothing to a person; keep it short. */
function reason(lastError: string | null): string {
  return lastError ? `: ${lastError.replace(/\s+/g, " ").slice(0, 160)}` : "";
}

function resetTime(nonce: string | null | undefined): number | null {
  const at = Number(nonce?.split("-")[0]);
  return Number.isFinite(at) && at > 0 ? at : null;
}

function isAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/** Read the thread's health. `turnActive`: a CLI turn of it is running now. */
export function readChatMcpStatus(
  sessionKey: string,
  turnActive: boolean,
  now = Date.now(),
): ChatMcpStatus {
  const dir = chatMcpDir(sessionKey);
  const s = readJson<BridgeStatusFile>(path.join(dir, "status.json"));
  const resetAt = resetTime(readJson<BridgeSessionFile>(path.join(dir, "bridge.json"))?.resetNonce);
  const of = (state: ChatMcpState, detail: string, live = false): ChatMcpStatus => ({
    state,
    tools: s?.tools ?? null,
    detail,
    live,
    checkedAt: s?.updatedAt ?? null,
    resetAt,
  });
  if (!s) return of("unknown", "InfiniBot tools have not been used in this chat yet.");
  const live = turnActive && isAlive(s.supervisorPid);
  const count = s.tools ? `${s.tools} InfiniBot tools` : "InfiniBot tools";
  switch (s.state) {
    case "connected":
      return of("connected", `${count} connected.`, live);
    case "down":
      return of("down", `InfiniBot tools are not working${reason(s.lastError)}`, live);
    case "reconnecting":
      return live
        ? of("reconnecting", `Reconnecting InfiniBot tools${reason(s.lastError)}`, true)
        : of("down", `InfiniBot tools were cut off in the last reply${reason(s.lastError)}`);
    default:
      if (turnActive && now - s.updatedAt < START_GRACE_MS)
        return of("reconnecting", "Starting InfiniBot tools…", live);
      // The turn ended (or runs on) without the tools server ever connecting.
      return s.supervisorPid === 0 && !turnActive
        ? of("unknown", "The last reply didn't use InfiniBot tools.")
        : of("down", `The CLI didn't get InfiniBot tools${reason(s.lastError)}`, live);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Start the thread's real bridge the way its CLI would and see whether tools
 * arrive; the result becomes the thread's status.
 */
export async function probeChatMcp(sessionKey: string): Promise<ChatMcpStatus> {
  const { dir, entry } = writeChatMcpSession(sessionKey);
  const probeStatus = path.join(dir, `probe-${randomUUID().slice(0, 8)}.json`);
  const child = spawn(entry.command, entry.args, {
    env: { ...process.env, ...entry.env, [BRIDGE_STATUS_FILE_ENV]: probeStatus },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const send = (msg: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  let spawnError: string | null = null;
  child.on("error", (err) => (spawnError = err.message));
  child.stdin.on("error", () => undefined);
  child.stdout.resume();
  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "infinibot-reset", version: "1" },
    },
  });
  send({ method: "notifications/initialized" });
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let seen: BridgeStatusFile | null = null;
  let listedAt = 0;
  let id = 1;
  while (Date.now() < deadline && !spawnError) {
    await sleep(150);
    seen = readJson<BridgeStatusFile>(probeStatus);
    if (seen?.state === "connected" && seen.tools) break;
    if (seen?.state === "down") break;
    if (seen?.state === "connected" && Date.now() - listedAt > 2_000) {
      listedAt = Date.now();
      id += 1;
      send({ id, method: "tools/list" });
    }
  }
  child.stdin.end();
  child.kill("SIGTERM");
  const ok = seen?.state === "connected" && Boolean(seen.tools);
  const result: BridgeStatusFile = {
    state: ok ? "connected" : "down",
    supervisorPid: 0,
    bridgePid: null,
    tools: seen?.tools ?? null,
    restarts: 0,
    lastError: ok ? null : (spawnError ?? seen?.lastError ?? "no answer from the tools bridge"),
    resetNonce: null,
    updatedAt: Date.now(),
  };
  writeAtomic(path.join(dir, "status.json"), JSON.stringify(result));
  const drop = () => fs.rmSync(probeStatus, { force: true });
  child.once("exit", drop);
  setTimeout(drop, 3_000).unref?.();
  return readChatMcpStatus(sessionKey, false);
}

/**
 * Reset the thread's MCP connection: fresh settings, cached tool lists gone.
 * With a turn running, its bridge is restarted in place (the CLI keeps going);
 * otherwise the new settings are proven with a probe, and the next message
 * starts with them. The CLI conversation itself is never touched.
 */
export async function resetChatMcp(
  sessionKey: string,
  turnActive: () => boolean,
): Promise<ChatMcpStatus> {
  const { dir } = writeChatMcpSession(sessionKey, { reset: true });
  const session = readJson<BridgeSessionFile>(path.join(dir, "bridge.json"));
  fs.rmSync(path.join(dir, "tools.json"), { force: true });
  const url = session?.env?.MOLTBOT_GATEWAY_URL;
  if (url) fs.rmSync(toolCachePath(url, sessionKey), { force: true });

  const statusFile = path.join(dir, "status.json");
  if (turnActive() && isAlive(readJson<BridgeStatusFile>(statusFile)?.supervisorPid ?? 0)) {
    const deadline = Date.now() + PROBE_TIMEOUT_MS;
    while (Date.now() < deadline && turnActive()) {
      await sleep(150);
      const s = readJson<BridgeStatusFile>(statusFile);
      if (
        s?.resetNonce === session?.resetNonce &&
        (s?.state === "connected" || s?.state === "down")
      )
        break;
    }
    if (turnActive()) return readChatMcpStatus(sessionKey, true);
  }
  return await probeChatMcp(sessionKey);
}
