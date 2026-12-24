/**
 * The InfiniBot MCP bridge: speaks MCP on stdin/stdout and forwards every tool
 * call to the gateway over its WebSocket.
 *
 * CLIs don't run this directly. They run `mcp-stdio.js`, whose supervisor
 * (mcp/bridge-supervisor.ts) starts this file as a child, restarts it when it
 * dies, and listens for its health over the Node IPC channel. It still works
 * standalone (`node dist/cli/mcp-bridge.js`), and `--check` only proves that
 * every module loads (run by scripts/verify-build.mjs).
 *
 * Configuration comes from env vars that our claude-code-register writes
 * into the `~/.claude.json` entry:
 *   MOLTBOT_GATEWAY_URL     — ws://host:port of the running gateway
 *   MOLTBOT_GATEWAY_TOKEN   — bearer token (optional, for token-mode gateways)
 *   MOLTBOT_GATEWAY_PASSWORD — shared password (optional, for password-mode gateways)
 *   MOLTBOT_DEFAULT_SESSION_KEY — session key for attributed activity (optional)
 *   MOLTBOT_MCP_VERBOSE     — "1" to enable diagnostic logging to stderr
 * With neither TOKEN nor PASSWORD set (entries written by Setup › AI apps),
 * the credential is read from the InfiniBot config (INFINIBOT_STATE_DIR).
 */

import os from "node:os";
import { randomBytes } from "node:crypto";

import { ensureStateDirEnv } from "../config/paths.js";
import { runMcpServer } from "../mcp/server.js";
import type { BridgeIpcMessage } from "../mcp/bridge-supervisor.js";
import { installStdioLifeline } from "../mcp/stdio-lifeline.js";

type Credential = { token?: string; password?: string };

/** The gateway credential from the InfiniBot config (never from an app's MCP entry). */
async function readConfigCredential(): Promise<Credential> {
  // stdout is the MCP channel: keep any config-loader chatter on stderr.
  const saved = { log: console.log, info: console.info, debug: console.debug };
  console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a);
  try {
    const [{ loadConfig }, { resolveGatewayAuth }] = await Promise.all([
      import("../config/io.js"),
      import("../gateway/auth.js"),
    ]);
    const auth = resolveGatewayAuth({ authConfig: loadConfig().gateway?.auth });
    if (auth.mode === "password") return { password: auth.password?.trim() || undefined };
    return { token: auth.token?.trim() || undefined };
  } catch (err) {
    process.stderr.write(
      `[infinibot-mcp] could not read the gateway credential from the InfiniBot config: ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
    return {};
  } finally {
    Object.assign(console, saved);
  }
}

/** Tell the supervisor how we are doing (no-op when run standalone). */
function report(msg: BridgeIpcMessage): void {
  if (!process.send || !process.connected) return;
  try {
    process.send(msg, undefined, undefined, () => undefined);
  } catch {
    /* supervisor is gone; the lifeline ends us */
  }
}

async function main(): Promise<void> {
  // Split-brain guard: normally this process inherits INFINIBOT_STATE_DIR from
  // its parent (gateway → detached coder agent → here). When launched
  // standalone with a stripped env, pin it to the canonical state dir so any
  // in-process store resolves the SAME directory as the gateway rather than a
  // repo-local `<cwd>/state`. No-op when the var is already set/inherited.
  ensureStateDirEnv();

  const url = process.env.MOLTBOT_GATEWAY_URL?.trim() || "ws://127.0.0.1:18789";
  let token = process.env.MOLTBOT_GATEWAY_TOKEN?.trim() || undefined;
  let password = process.env.MOLTBOT_GATEWAY_PASSWORD?.trim() || undefined;
  // Entries written by Setup › AI apps carry no secret: read the credential
  // from the InfiniBot config so it never lands in another app's config file.
  if (!token && !password) {
    ({ token, password } = await readConfigCredential());
  }
  const verbose = (process.env.MOLTBOT_MCP_VERBOSE ?? "").toLowerCase() === "1";

  // Each Claude CLI / MCP client gets its own sessionKey so it shows up as a
  // distinct row in the activity feed. If the parent (e.g. terminal.create)
  // injected MOLTBOT_DEFAULT_SESSION_KEY we use that; otherwise we mint a
  // hostname/pid-tagged key that survives for the lifetime of this MCP
  // process. INFINIBOT_SESSION_KEY is the fallback name used by terminal-
  // spawned PTYs, so we honor that too.
  const explicitKey =
    process.env.MOLTBOT_DEFAULT_SESSION_KEY?.trim() ||
    process.env.INFINIBOT_SESSION_KEY?.trim() ||
    undefined;
  const host = (os.hostname() || "host").replace(/[^a-z0-9-]/gi, "").slice(0, 16) || "host";
  const tag = randomBytes(3).toString("hex");
  const sessionKey = explicitKey || `agent:main:mcp-${host}-${process.pid}-${tag}`;

  // Friendly label for the activity feed. Pulled from env so callers can
  // override (e.g. terminal.create can pass a CLI-specific label).
  const sessionLabel =
    process.env.MOLTBOT_SESSION_LABEL?.trim() || `Claude Code · ${host} · pid ${process.pid}`;

  // Exit as soon as the client is gone (stdin EOF, EPIPE, parent died):
  // otherwise the gateway WebSocket keeps this process alive as an orphan.
  // Installed before the server starts so an early stdin EOF is not missed;
  // stop() becomes available once runMcpServer resolves.
  let stopServer: (() => Promise<void>) | null = null;
  installStdioLifeline({
    stop: async () => {
      await stopServer?.();
    },
    onExit: (reason) => {
      if (verbose) process.stderr.write(`[infinibot-mcp] client gone (${reason}); exiting\n`);
    },
  });

  try {
    const handle = await runMcpServer({
      gatewayUrl: url,
      gatewayToken: token,
      gatewayPassword: password,
      defaultSessionKey: sessionKey,
      defaultSessionLabel: sessionLabel,
      verbose,
      rejectUnauthorized: false,
      // A changed gateway password must not strand a running CLI.
      refreshCredential: readConfigCredential,
      onStatus: (state, error) => report({ type: "status", state, ...(error ? { error } : {}) }),
      onDispatched: (callId) => report({ type: "dispatched", callId }),
    });
    stopServer = () => handle.stop();
  } catch (err) {
    // Write the error to stderr so Claude Code's MCP logs show something
    // actionable instead of silently dropping the server.
    process.stderr.write(
      `[infinibot-mcp] failed to start: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}

// `--check`: every static import above already ran, which is what can break.
if (process.argv.includes("--check")) process.exit(0);
else void main();
