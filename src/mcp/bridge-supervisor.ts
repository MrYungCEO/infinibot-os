/**
 * Supervisor for the stdio MCP bridge.
 *
 * A CLI (Claude Code, Codex, …) spawns its MCP servers once. If that process
 * dies, or never starts, the CLI has no InfiniBot tools for the rest of the
 * run and offers no way back. So the process the CLI talks to is this one: a
 * tiny JSON-RPC line proxy that stays up while the CLI lives and runs the real
 * bridge (`mcp-bridge.js`) as a child.
 *
 *   - child crashes / can't start (bad build, dist being rebuilt, OOM kill):
 *     restarted with backoff, the MCP handshake is replayed, calls still in
 *     flight are re-sent with the same call id (the gateway runs each id once),
 *     and the client gets notifications/tools/list_changed
 *   - child slow to come up: `initialize` is answered here, so the CLI never
 *     gives the server up; tools/list serves the last list we saw
 *   - "Reset MCP": the gateway changes `resetNonce` in the session file; we
 *     notice within a second and restart the child with the file's new settings
 *   - health is written to a status file the gateway reads
 *
 * Node built-ins only (plus the import-free stdio-lifeline): this file is also
 * copied into the state dir, where it must run without node_modules.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { installStdioLifeline } from "./stdio-lifeline.js";

/** Env var pointing at the per-chat session file (see BridgeSessionFile). */
export const BRIDGE_SESSION_FILE_ENV = "INFINIBOT_MCP_SESSION_FILE";
/** Env var overriding where health is written (default: status.json beside the session file). */
export const BRIDGE_STATUS_FILE_ENV = "INFINIBOT_MCP_STATUS_FILE";

/** `_meta` keys the supervisor adds to tools/call (read by infinibot-adapter). */
export const CALL_ID_META = "infinibot/callId";
export const CALL_REPLAY_META = "infinibot/replay";

/** Durable per-chat bridge settings, re-read on every (re)start of the child. */
export type BridgeSessionFile = {
  version: 1;
  sessionKey?: string;
  /** Absolute path of mcp-bridge.js. */
  bridgeEntry?: string;
  /** Extra env for the child (gateway URL, credential, session key…). */
  env?: Record<string, string>;
  /** Changing this restarts a live bridge. */
  resetNonce?: string;
};

export type BridgeState = "starting" | "connected" | "reconnecting" | "down" | "stopped";

export type BridgeStatusFile = {
  state: BridgeState;
  supervisorPid: number;
  bridgePid: number | null;
  tools: number | null;
  /** Times the bridge had to be started again in this run. */
  restarts: number;
  lastError: string | null;
  /** The resetNonce the running bridge was started with. */
  resetNonce: string | null;
  updatedAt: number;
};

/** Bridge → supervisor messages (Node IPC channel). */
export type BridgeIpcMessage =
  | { type: "status"; state: "connected" | "reconnecting" | "down"; error?: string }
  | { type: "dispatched"; callId: string };

type JsonRpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
};

type Pending = {
  msg: JsonRpc;
  method: string;
  callId?: string;
  /** Written to the current child. */
  sent: boolean;
  /** The bridge put it on the gateway socket, so it may have run. */
  dispatched: boolean;
  timer?: NodeJS.Timeout;
};

type Writable = { write(chunk: string): unknown };
type Readable = {
  setEncoding?(enc: string): unknown;
  on(event: string, listener: (...args: never[]) => void): unknown;
};

export type BridgeSupervisorOptions = {
  defaultBridgeEntry: string;
  env?: NodeJS.ProcessEnv;
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Writable;
  /** Test seams. */
  spawnBridge?: (entry: string, env: NodeJS.ProcessEnv) => ChildProcess;
  lifeline?: boolean;
  /** Answer `initialize` ourselves when the bridge takes longer than this. */
  initFallbackMs?: number;
  /** How long a tool call may wait for a bridge that is down. */
  downCallWaitMs?: number;
  resetPollMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
};

export type BridgeSupervisor = {
  /** Restart the bridge now (what a reset does). */
  restart: () => void;
  stop: () => Promise<void>;
  readonly status: BridgeStatusFile;
};

const TOOLS_CHANGED = '{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}';

function readJson<T>(file: string | undefined): T | null {
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* health is best effort */
  }
}

/** The line of a crash dump that names the problem. */
export function pickCrashReason(stderr: string): string | null {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const named = lines.filter((l) => /^(\w*Error|\[infinibot-mcp\]|\[mcp\])\b.*:/.test(l));
  return (named.at(-1) ?? lines.at(-1))?.slice(0, 300) ?? null;
}

export function runBridgeSupervisor(opts: BridgeSupervisorOptions): BridgeSupervisor {
  const env = opts.env ?? process.env;
  const stdin = opts.stdin ?? (process.stdin as unknown as Readable);
  const stdout = opts.stdout ?? process.stdout;
  const stderr = opts.stderr ?? process.stderr;
  const initFallbackMs = opts.initFallbackMs ?? 2_500;
  const downCallWaitMs = opts.downCallWaitMs ?? 90_000;
  const minBackoffMs = opts.minBackoffMs ?? 250;
  const maxBackoffMs = opts.maxBackoffMs ?? 5_000;
  const sessionFile = env[BRIDGE_SESSION_FILE_ENV]?.trim() || undefined;
  const statusFile =
    env[BRIDGE_STATUS_FILE_ENV]?.trim() ||
    (sessionFile ? path.join(path.dirname(sessionFile), "status.json") : undefined);
  // Last tools/list result, so a bridge that can't start yet still shows tools.
  const toolsFile = sessionFile ? path.join(path.dirname(sessionFile), "tools.json") : undefined;

  let child: ChildProcess | null = null;
  let childReady = false; // handshake done: client lines may go straight through
  let stopped = false;
  let failures = 0;
  let spawnTimer: NodeJS.Timeout | null = null;
  let initialize: JsonRpc | null = null;
  let initializedSeen = false;
  /** The client has an answer to `initialize` (from the bridge or from us). */
  let clientInitialized = false;
  let handshakeId: string | null = null;
  let lastToolsJson: string | null = null;
  let stderrTail = "";
  const pending = new Map<string | number, Pending>();
  const queuedNotifications: JsonRpc[] = [];

  let resetNonce = readJson<BridgeSessionFile>(sessionFile)?.resetNonce ?? null;
  const status: BridgeStatusFile = {
    state: "starting",
    supervisorPid: process.pid,
    bridgePid: null,
    tools: null,
    restarts: 0,
    lastError: null,
    resetNonce,
    updatedAt: Date.now(),
  };
  const setStatus = (patch: Partial<BridgeStatusFile>) => {
    Object.assign(status, patch, { updatedAt: Date.now() });
    if (statusFile) writeJsonAtomic(statusFile, status);
  };
  setStatus({});

  const toClient = (line: string) => {
    if (!stopped) stdout.write(`${line}\n`);
  };
  const reply = (id: string | number, body: { result?: unknown; error?: unknown }) =>
    toClient(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
  const toChild = (msg: JsonRpc) => {
    const pipe = child?.stdin;
    if (pipe && !pipe.destroyed) pipe.write(`${JSON.stringify(msg)}\n`);
  };

  const finish = (id: string | number) => {
    const p = pending.get(id);
    if (p?.timer) clearTimeout(p.timer);
    pending.delete(id);
  };

  const unavailableText = () =>
    `InfiniBot tools are not available right now${status.lastError ? ` (${status.lastError})` : ""}. They are being restarted automatically; try again in a minute, or use "Reset MCP" in this chat.`;

  /** Answer what we can without a bridge, so the client never gives up on us. */
  const answerWithoutBridge = (id: string | number, p: Pending) => {
    if (p.method === "initialize") {
      const version = p.msg.params?.protocolVersion;
      reply(id, {
        result: {
          protocolVersion: typeof version === "string" ? version : "2025-06-18",
          capabilities: { tools: { listChanged: true }, logging: {} },
          serverInfo: { name: "infinibot", version: "1.0.0" },
        },
      });
      clientInitialized = true;
    } else if (p.method === "tools/list") {
      reply(id, { result: readJson<object>(toolsFile) ?? { tools: [] } });
    } else if (p.method === "ping") {
      reply(id, { result: {} });
    } else if (p.method === "tools/call") {
      reply(id, {
        result: { content: [{ type: "text", text: unavailableText() }], isError: true },
      });
    } else {
      reply(id, { error: { code: -32603, message: unavailableText() } });
    }
    finish(id);
  };

  /** While there is no ready bridge, bound how long each request may wait. */
  const armWait = (id: string | number, p: Pending) => {
    if (p.timer) return;
    const ms = p.method === "tools/call" ? downCallWaitMs : initFallbackMs;
    p.timer = setTimeout(() => {
      p.timer = undefined;
      if (!childReady && pending.has(id)) answerWithoutBridge(id, p);
    }, ms);
  };

  const sendPending = (p: Pending) => {
    if (p.timer) clearTimeout(p.timer);
    p.timer = undefined;
    const msg =
      p.callId && p.msg.params
        ? {
            ...p.msg,
            params: {
              ...p.msg.params,
              _meta: {
                ...(p.msg.params._meta as object | undefined),
                [CALL_ID_META]: p.callId,
                ...(p.dispatched ? { [CALL_REPLAY_META]: true } : {}),
              },
            },
          }
        : p.msg;
    p.sent = true;
    toChild(msg);
  };

  /** The bridge finished its handshake: hand it everything that was waiting. */
  const onChildReady = () => {
    childReady = true;
    const recovered = status.restarts > 0 || clientInitialized;
    for (const msg of queuedNotifications.splice(0)) toChild(msg);
    for (const [, p] of pending) if (!p.sent) sendPending(p);
    if (recovered && initializedSeen) toClient(TOOLS_CHANGED);
  };

  const startHandshake = () => {
    if (!child || childReady || !initialize || handshakeId) return;
    // Our own id: the client's `initialize` is answered from this result once,
    // and later bridges get the same handshake without the client noticing.
    handshakeId = `infinibot-supervisor-${randomUUID()}`;
    toChild({ ...initialize, id: handshakeId });
  };

  const onChildLine = (line: string) => {
    let msg: JsonRpc;
    try {
      msg = JSON.parse(line) as JsonRpc;
    } catch {
      return; // stray output must not reach the MCP channel
    }
    if (msg.id !== undefined && msg.id !== null && msg.method === undefined) {
      if (msg.id === handshakeId) {
        const initId = initialize?.id;
        if (initId !== undefined && initId !== null && pending.has(initId)) {
          toClient(JSON.stringify({ ...msg, id: initId }));
          finish(initId);
          if (!msg.error) clientInitialized = true;
          toChild({ jsonrpc: "2.0", method: "notifications/initialized" });
          childReady = true;
          for (const [, p] of pending) if (!p.sent) sendPending(p);
          return;
        }
        toChild({ jsonrpc: "2.0", method: "notifications/initialized" });
        onChildReady();
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return; // already answered
      finish(msg.id);
      const tools = (msg.result as { tools?: unknown[] } | undefined)?.tools;
      if (p.method === "tools/list" && Array.isArray(tools) && tools.length) {
        if (status.tools !== tools.length) setStatus({ tools: tools.length });
        const json = JSON.stringify(msg.result);
        if (toolsFile && json !== lastToolsJson) {
          lastToolsJson = json;
          writeJsonAtomic(toolsFile, msg.result);
        }
      }
    }
    toClient(line);
  };

  const onBridgeMessage = (raw: unknown) => {
    const m = raw as BridgeIpcMessage | null;
    if (m?.type === "dispatched") {
      for (const [, p] of pending) if (p.callId === m.callId) p.dispatched = true;
      return;
    }
    if (m?.type !== "status") return;
    if (m.state === "connected") failures = 0;
    const lastError = m.state === "connected" ? null : (m.error ?? status.lastError);
    if (m.state !== status.state || lastError !== status.lastError)
      setStatus({ state: m.state, lastError });
  };

  const spawnBridge =
    opts.spawnBridge ??
    ((entry: string, childEnv: NodeJS.ProcessEnv) =>
      spawn(process.execPath, [...process.execArgv, entry], {
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        windowsHide: true,
      }));

  const startChild = () => {
    if (stopped || child) return;
    spawnTimer = null;
    const session = readJson<BridgeSessionFile>(sessionFile);
    if (session) resetNonce = session.resetNonce ?? null;
    const fallback = opts.defaultBridgeEntry;
    const entry =
      session?.bridgeEntry && (fs.existsSync(session.bridgeEntry) || !fs.existsSync(fallback))
        ? session.bridgeEntry
        : fallback;
    stderrTail = "";
    handshakeId = null;
    childReady = false;
    let proc: ChildProcess;
    try {
      proc = spawnBridge(entry, { ...env, ...session?.env });
    } catch (err) {
      onChildGone(null, err instanceof Error ? err.message : String(err));
      return;
    }
    child = proc;
    setStatus({ bridgePid: proc.pid ?? null, resetNonce });
    let buf = "";
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line && child === proc) onChildLine(line);
        nl = buf.indexOf("\n");
      }
    });
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      stderr.write(chunk);
    });
    proc.stdin?.on("error", () => undefined); // EPIPE: the exit handler restarts it
    proc.on("message", (m) => {
      if (child === proc) onBridgeMessage(m);
    });
    proc.on("error", (err) => onChildGone(proc, err.message));
    proc.on("exit", (code, signal) =>
      onChildGone(
        proc,
        pickCrashReason(stderrTail) ??
          `the tools bridge stopped (${signal ?? `exit code ${code}`})`,
      ),
    );
    startHandshake();
  };

  const onChildGone = (proc: ChildProcess | null, reason: string | null) => {
    if (proc && child !== proc) return;
    child = null;
    childReady = false;
    handshakeId = null;
    if (stopped) return;
    failures += 1;
    for (const [id, p] of pending) {
      p.sent = false;
      armWait(id, p);
    }
    setStatus({
      state: failures >= 3 ? "down" : "reconnecting",
      bridgePid: null,
      restarts: status.restarts + 1,
      ...(reason ? { lastError: reason } : {}),
    });
    const delay = Math.min(maxBackoffMs, minBackoffMs * 2 ** Math.min(failures - 1, 10));
    if (spawnTimer) clearTimeout(spawnTimer);
    spawnTimer = setTimeout(startChild, delay);
  };

  const restart = () => {
    const proc = child;
    failures = 0;
    onChildGone(proc, null);
    failures = 0;
    if (proc) {
      proc.kill("SIGTERM");
      const hard = setTimeout(() => proc.kill("SIGKILL"), 2_000);
      hard.unref?.();
      proc.once("exit", () => clearTimeout(hard));
    }
    if (spawnTimer) clearTimeout(spawnTimer);
    startChild();
  };

  const onClientLine = (line: string) => {
    let msg: JsonRpc;
    try {
      msg = JSON.parse(line) as JsonRpc;
    } catch {
      return;
    }
    const isRequest = msg.method !== undefined && msg.id !== undefined && msg.id !== null;
    if (isRequest) {
      const id = msg.id as string | number;
      const p: Pending = {
        msg,
        method: msg.method!,
        sent: false,
        dispatched: false,
        ...(msg.method === "tools/call" ? { callId: randomUUID() } : {}),
      };
      pending.set(id, p);
      if (msg.method === "initialize") {
        initialize = msg;
        p.sent = true; // travels as the handshake, never as a plain request
        armWait(id, p);
        startHandshake();
      } else if (childReady) sendPending(p);
      else armWait(id, p);
      return;
    }
    if (msg.method === "notifications/initialized") {
      initializedSeen = true;
      return; // the bridge got its own from us
    }
    if (msg.method === "notifications/cancelled") {
      const id = msg.params?.requestId as string | number | undefined;
      if (id !== undefined && !childReady) {
        finish(id);
        return;
      }
    }
    if (childReady) toChild(msg);
    else if (msg.method) queuedNotifications.push(msg);
  };

  let inBuf = "";
  stdin.setEncoding?.("utf8");
  stdin.on("data", ((chunk: string | Buffer) => {
    inBuf += String(chunk);
    let nl = inBuf.indexOf("\n");
    while (nl >= 0) {
      const line = inBuf.slice(0, nl).trim();
      inBuf = inBuf.slice(nl + 1);
      if (line) onClientLine(line);
      nl = inBuf.indexOf("\n");
    }
  }) as (...args: never[]) => void);

  // Reset MCP: a new nonce in the session file restarts the bridge in place.
  let lastMtime = 0;
  const poll = sessionFile
    ? setInterval(() => {
        try {
          const mtime = fs.statSync(sessionFile).mtimeMs;
          if (mtime === lastMtime) return;
          lastMtime = mtime;
        } catch {
          return;
        }
        const nonce = readJson<BridgeSessionFile>(sessionFile)?.resetNonce ?? null;
        if (nonce && nonce !== resetNonce) restart();
      }, opts.resetPollMs ?? 1_000)
    : null;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (poll) clearInterval(poll);
    if (spawnTimer) clearTimeout(spawnTimer);
    for (const [, p] of pending) if (p.timer) clearTimeout(p.timer);
    const proc = child;
    child = null;
    // A healthy bridge that ends with its CLI stays "connected" on record:
    // between turns the dot shows how the last run went.
    setStatus({ bridgePid: null, ...(status.state === "starting" ? { state: "stopped" } : {}) });
    if (!proc) return;
    proc.stdin?.end();
    await new Promise<void>((resolve) => {
      const hard = setTimeout(() => {
        proc.kill("SIGKILL");
        resolve();
      }, 1_500);
      proc.once("exit", () => {
        clearTimeout(hard);
        resolve();
      });
      proc.kill("SIGTERM");
    });
  };

  if (opts.lifeline !== false) {
    installStdioLifeline({ stop });
    process.on("SIGTERM", () => void stop().finally(() => process.exit(0)));
    process.on("SIGINT", () => void stop().finally(() => process.exit(0)));
  }

  startChild();
  return {
    restart,
    stop,
    get status() {
      return status;
    },
  };
}
