import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebSocket } from "ws";
import { randomUUID, timingSafeEqual } from "crypto";
import { createServer, type Server as HttpServer } from "http";
import { URL } from "url";

import {
  loadOrCreateDeviceIdentity,
  publicKeyRawBase64UrlFromPem,
  signDevicePayload,
} from "../infra/device-identity.js";
import {
  clearDeviceAuthToken,
  loadDeviceAuthToken,
  storeDeviceAuthToken,
} from "../infra/device-auth-store.js";
import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES } from "../utils/message-channel.js";
import { buildDeviceAuthPayload } from "../gateway/device-auth.js";
import {
  createInfinibotAdapter,
  createInfinibotAdapterDeferred,
  type CallReplay,
  type ExternalToolMeta,
  type InfinibotAdapterHandle,
} from "./infinibot-adapter.js";
import { readToolCache, safeGatewayUrl, writeToolCache } from "./tool-cache.js";
import { MCP_ORCHESTRATOR_LINES } from "../agents/mcp-orchestrator-prompt.js";

/**
 * Relay a gateway `verification.completion` event to the connected MCP
 * client as (1) an MCP logging notification (any client that enabled
 * logging) and (2) a Claude Code channel notification (`claude --channels`).
 * Only events for runs THIS session spawned are relayed.
 */
export function formatCompletionPush(payload: Record<string, unknown>): {
  content: string;
  meta: Record<string, string>;
} {
  const state = String(payload.state ?? "");
  const verdict = String(payload.verdict ?? state.toUpperCase());
  const label = String(payload.label ?? payload.runId ?? "sub-agent");
  const reasons = Array.isArray(payload.reasons) ? (payload.reasons as unknown[]).map(String) : [];
  const summary = String(payload.summary ?? "");
  const verified = state === "verified" || state === "accepted";
  const lines = [
    `Sub-agent "${label}" finished: ${verdict} (${state}).`,
    summary ? `Summary (agent's own words): ${summary}` : "",
    !verified && reasons.length ? `Not verified because: ${reasons.slice(0, 4).join("; ")}` : "",
    verified
      ? "Verified against evidence — you may relay it as done."
      : "Do not relay its claims as facts. Call subagents_wait / subagents_events for details.",
    `runId: ${String(payload.runId ?? "")}`,
  ].filter(Boolean);
  return {
    content: lines.join("\n"),
    meta: {
      run_id: String(payload.runId ?? ""),
      state,
      verdict,
    },
  };
}

// InfiniBot Protocol Constants
const PROTOCOL_VERSION = 3;

const KEEPALIVE_PING_MS = 20_000;
/** Generous: a busy gateway can stall for over a minute without being gone. */
const KEEPALIVE_DEAD_MS = 100_000;

export interface McpServerHandle {
  stop(): Promise<void>;
  readonly running: boolean;
  readonly port: number;
  readonly startedAt: number;
  readonly toolCount: number;
}

// Global singleton so gateway handlers can control the MCP server
let currentHandle: McpServerHandle | null = null;
let lastOptions: Parameters<typeof runMcpServer>[0] | null = null;

export function getMcpServerHandle(): McpServerHandle | null {
  return currentHandle;
}

export function getLastMcpOptions() {
  return lastOptions;
}

/** Strip credentials from a connect frame before it goes anywhere near a log. */
export function redactConnectFrame<T>(frame: T): T {
  const clone = JSON.parse(JSON.stringify(frame ?? null)) as {
    params?: { auth?: Record<string, unknown>; device?: Record<string, unknown> };
  } | null;
  const auth = clone?.params?.auth;
  if (auth && typeof auth === "object") {
    for (const key of Object.keys(auth)) {
      if (auth[key] !== undefined && auth[key] !== null && auth[key] !== "")
        auth[key] = "[redacted]";
    }
  }
  if (clone?.params?.device && typeof clone.params.device === "object") {
    if ("signature" in clone.params.device) clone.params.device.signature = "[redacted]";
  }
  return clone as T;
}

function httpBridgeAuthorized(req: import("http").IncomingMessage, secrets: string[]): boolean {
  const configured = secrets.filter(Boolean);
  if (configured.length === 0) return true;
  const raw = String(req.headers.authorization ?? "").trim();
  const bearer = raw.toLowerCase().startsWith("bearer ") ? raw.slice(7).trim() : "";
  if (!bearer) return false;
  const given = Buffer.from(bearer);
  return configured.some((secret) => {
    const want = Buffer.from(secret);
    return want.length === given.length && timingSafeEqual(want, given);
  });
}

/** The gateway socket went away while a call was in flight. */
class GatewayClosedError extends Error {}

/** Error code of a replayed call the gateway has no record of (tool-call-replay.ts). */
const REPLAY_UNKNOWN = "REPLAY_UNKNOWN";

export async function runMcpServer(options: {
  gatewayUrl?: string; // e.g. ws://127.0.0.1:18789
  gatewayToken?: string;
  gatewayPassword?: string;
  defaultSessionKey?: string;
  /** Friendly label for the activity feed. Forwarded with each tool call so
   *  the gateway can auto-register a SessionEntry the first time it sees us. */
  defaultSessionLabel?: string;
  verbose?: boolean;
  httpPort?: number; // If set, runs an HTTP bridge on this port
  /** Bind address for the HTTP bridge (default 127.0.0.1). */
  httpHost?: string;
  rejectUnauthorized?: boolean; // Set to false to allow self-signed certs
  /** Override the MCP "source" tag that flows into activity events. */
  source?: string;
  /** Re-read the gateway credential after the gateway refused ours. */
  refreshCredential?: () => Promise<{ token?: string; password?: string }>;
  /** Gateway link health (stdio bridge → supervisor). */
  onStatus?: (state: "connected" | "reconnecting" | "down", error?: string) => void;
  /** A tool call was put on the gateway socket. */
  onDispatched?: (callId: string) => void;
}): Promise<McpServerHandle> {
  lastOptions = options;
  const url = options.gatewayUrl || "ws://127.0.0.1:18789";
  let token = options.gatewayToken || "";
  let password = options.gatewayPassword || "";
  const source = options.source ?? "mcp";
  const role = "operator";
  const scopes = ["operator.admin"];
  const clientId = GATEWAY_CLIENT_NAMES.MCP;
  const clientMode = GATEWAY_CLIENT_MODES.BACKEND;
  const deviceIdentity = loadOrCreateDeviceIdentity();

  // Raw WS frame dumps are opt-in on top of verbose: they carry session
  // content, and the connect frame carries the gateway credential.
  const traceFrames =
    Boolean(options.verbose) &&
    ["1", "true", "yes"].includes((process.env.INFINIBOT_MCP_TRACE_FRAMES ?? "").toLowerCase());
  const logInfo = (msg: string, meta?: unknown) => {
    if (options.verbose) console.error(`[mcp] ${msg}`, meta ?? "");
  };
  const logError = (msg: string, meta?: unknown) => console.error(`[mcp] ${msg}`, meta ?? "");

  logInfo(`Connecting to ${url}`);

  let ws: WebSocket | null = null;
  const requestMap = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>();
  let isConnected = false;
  let stopped = false;
  let connectPromise: Promise<void> | null = null;
  let connectNonce: string | null = null;
  let sendQueuedConnect: (() => void) | null = null;
  // Set once the MCP Server exists; relays completion events to the client.
  let completionPush: ((payload: Record<string, unknown>) => void) | null = null;
  // Set once the adapter exists; re-fetches tools after a gateway reconnect.
  let refreshTools: (() => void) | null = null;
  let everConnected = false;
  let lastConnectError: string | null = null;
  /** Cuts the current reconnect pause short (a tool call is waiting). */
  let wakeReconnect: (() => void) | null = null;
  // Stdio bridges reconnect for as long as their CLI lives; the HTTP sidecar
  // keeps the bounded start it always had.
  const persistent = !options.httpPort;

  const rejectPendingRequests = (err: Error) => {
    for (const [id, pending] of requestMap) {
      requestMap.delete(id);
      pending.reject(err);
    }
  };

  const buildConnectFrame = (id: string) => {
    const storedToken = loadDeviceAuthToken({ deviceId: deviceIdentity.deviceId, role })?.token;
    const authToken = storedToken ?? (token || undefined);
    const signedAtMs = Date.now();
    const nonce = connectNonce ?? undefined;
    const payload = buildDeviceAuthPayload({
      deviceId: deviceIdentity.deviceId,
      clientId,
      clientMode,
      role,
      scopes,
      signedAtMs,
      token: authToken ?? null,
      nonce,
    });
    return {
      type: "req",
      id,
      method: "connect",
      params: {
        minProtocol: PROTOCOL_VERSION,
        maxProtocol: PROTOCOL_VERSION,
        client: {
          id: clientId,
          version: "1.0.0",
          platform: "node",
          mode: clientMode,
        },
        caps: [],
        auth:
          authToken || password ? { token: authToken, password: password || undefined } : undefined,
        role,
        scopes,
        device: {
          id: deviceIdentity.deviceId,
          publicKey: publicKeyRawBase64UrlFromPem(deviceIdentity.publicKeyPem),
          signature: signDevicePayload(deviceIdentity.privateKeyPem, payload),
          signedAt: signedAtMs,
          nonce,
        },
      },
    };
  };

  const connectToGateway = async () => {
    let attempts = 0;
    const maxAttempts = persistent ? Number.POSITIVE_INFINITY : 10;

    while (attempts < maxAttempts) {
      attempts++;
      if (stopped) throw new Error("MCP server stopped");
      try {
        logInfo(`Connection attempt ${attempts}/${maxAttempts}`);

        if (ws && ws.readyState !== WebSocket.CLOSED) {
          ws.terminate();
        }

        const socket = new WebSocket(url, {
          rejectUnauthorized: options.rejectUnauthorized,
        });
        ws = socket;

        socket.on("message", (data) => {
          if (ws !== socket) return;
          const text = data.toString();
          if (traceFrames) console.error(`[mcp] IN: ${text.slice(0, 200)}`);
          try {
            const msg = JSON.parse(text);
            if (msg.type === "event" && msg.event === "verification.completion") {
              const payload = (msg.payload ?? {}) as Record<string, unknown>;
              const ev = (payload.event ?? {}) as { type?: string };
              if (
                ev.type === "run.terminal" &&
                (!options.defaultSessionKey ||
                  payload.requesterSessionKey === options.defaultSessionKey)
              ) {
                completionPush?.(payload);
              }
              return;
            }
            if (msg.type === "event" && msg.event === "connect.challenge") {
              const nonce =
                msg.payload && typeof msg.payload.nonce === "string" ? msg.payload.nonce : null;
              if (nonce) {
                connectNonce = nonce;
                sendQueuedConnect?.();
              }
              return;
            }
            if (
              msg.type === "hello-ok" ||
              (msg.type === "res" && msg.payload?.type === "hello-ok")
            ) {
              isConnected = true;
              logInfo("Handshake successful");
            }
            if (msg.type === "res" && msg.id) {
              const pending = requestMap.get(msg.id);
              if (pending) {
                requestMap.delete(msg.id);
                if (msg.ok) pending.resolve(msg.payload);
                else
                  pending.reject(
                    Object.assign(new Error(msg.error?.message || "Request failed"), {
                      code: msg.error?.code,
                      authRejected: msg.error?.details?.kind === "auth",
                    }),
                  );
              }
            }
          } catch (err) {
            logInfo("WS message parse error", err);
          }
        });

        socket.on("error", (err) => {
          logInfo(`WS socket error: ${err.message}`);
        });

        socket.on("close", (code, reason) => {
          if (ws !== socket) return;
          logInfo(`WS closed: ${code} ${reason}`);
          isConnected = false;
          ws = null;
          rejectPendingRequests(new GatewayClosedError(`Gateway connection closed (${code})`));
          // Come back by ourselves. This used to wait for the next tool call,
          // so a CLI that only listened stayed cut off after a gateway restart.
          if (everConnected && persistent && !stopped) {
            options.onStatus?.("reconnecting", `gateway connection closed (${code})`);
            void ensureGatewayConnected().catch(() => undefined);
          }
        });

        // A half-open socket (sleep, network change) never emits "close".
        let lastSeenAt = Date.now();
        const seen = () => {
          lastSeenAt = Date.now();
        };
        socket.on("message", seen);
        socket.on("pong", seen);
        const keepalive = setInterval(() => {
          if (Date.now() - lastSeenAt > KEEPALIVE_DEAD_MS) socket.terminate();
          else if (socket.readyState === WebSocket.OPEN) socket.ping();
        }, KEEPALIVE_PING_MS);
        keepalive.unref?.();
        socket.once("close", () => clearInterval(keepalive));

        await new Promise<void>((resolve, reject) => {
          const handshakeTimeout = 8000;
          let connectId: string | undefined;
          let settled = false;
          const settle = (err?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            clearInterval(checkInterval);
            if (connectTimer) clearTimeout(connectTimer);
            if (sendQueuedConnect === sendConnect) sendQueuedConnect = null;
            if (connectId) requestMap.delete(connectId);
            if (err) reject(err);
            else resolve();
          };
          const timeout = setTimeout(
            () => settle(new Error(`Handshake timeout after ${handshakeTimeout}ms`)),
            handshakeTimeout,
          );

          let connectTimer: NodeJS.Timeout | null = null;
          const sendConnect = () => {
            if (connectId) return;
            if (connectTimer) {
              clearTimeout(connectTimer);
              connectTimer = null;
            }
            connectId = randomUUID();
            requestMap.set(connectId, {
              resolve: (helloOk) => {
                const authInfo =
                  helloOk && typeof helloOk === "object"
                    ? (
                        helloOk as {
                          auth?: { deviceToken?: string; role?: string; scopes?: string[] };
                        }
                      ).auth
                    : undefined;
                if (authInfo?.deviceToken) {
                  storeDeviceAuthToken({
                    deviceId: deviceIdentity.deviceId,
                    role: authInfo.role ?? role,
                    token: authInfo.deviceToken,
                    scopes: authInfo.scopes ?? [],
                  });
                }
                isConnected = true;
                settle();
              },
              reject: (err) => {
                // A rejected device token must not be offered again as long as
                // there is a shared credential to connect with instead.
                if (token || password) {
                  clearDeviceAuthToken({ deviceId: deviceIdentity.deviceId, role });
                }
                settle(err);
              },
            });
            const payload = buildConnectFrame(connectId);
            if (traceFrames)
              console.error(`[mcp] OUT: ${JSON.stringify(redactConnectFrame(payload))}`);
            socket.send(JSON.stringify(payload));
          };
          sendQueuedConnect = sendConnect;

          socket.once("open", () => {
            connectTimer = setTimeout(sendConnect, 750);
          });

          const checkInterval = setInterval(() => {
            if (isConnected) {
              settle();
            }
          }, 100);

          socket.once("error", (err) => {
            settle(err);
          });
        });

        // After a gateway restart the tool set may differ: refresh (the
        // adapter announces a change with tools/list_changed).
        if (everConnected) refreshTools?.();
        everConnected = true;
        lastConnectError = null;
        options.onStatus?.("connected");
        return; // Success
      } catch (err) {
        if (ws) {
          ws.terminate();
          ws = null;
        }
        isConnected = false;
        if (stopped || attempts >= maxAttempts) throw err;
        lastConnectError = err instanceof Error ? err.message : String(err);
        logInfo(`Connection failed, retrying: ${err}`);
        if (attempts === 5) {
          logError(`gateway not reachable yet at ${safeGatewayUrl(url)}: ${lastConnectError}`);
        }
        options.onStatus?.(attempts >= 5 ? "down" : "reconnecting", lastConnectError);
        // The credential may have been changed while this CLI was running.
        if ((err as { authRejected?: boolean })?.authRejected && options.refreshCredential) {
          const next = await options.refreshCredential().catch(() => null);
          if (next?.token || next?.password) {
            token = next.token ?? "";
            password = next.password ?? "";
          }
        }
        const pause = persistent ? Math.min(15_000, 300 * 1.8 ** Math.min(attempts, 10)) : 2_000;
        await new Promise<void>((r) => {
          const timer = setTimeout(r, pause * (0.8 + Math.random() * 0.4));
          wakeReconnect = () => {
            clearTimeout(timer);
            r();
          };
        });
        wakeReconnect = null;
      }
    }
  };

  const ensureGatewayConnected = async () => {
    if (stopped) throw new Error("MCP server stopped");
    if (isConnected && ws?.readyState === WebSocket.OPEN) return;
    connectPromise ??= connectToGateway().finally(() => {
      connectPromise = null;
    });
    await connectPromise;
  };

  // Stdio mode answers the MCP `initialize` handshake at once: the gateway
  // WS handshake, external-MCP discovery and the (slow) agent.tools.list run
  // in the background, and tools/list is served from the disk cache until
  // the live list lands. HTTP sidecar mode keeps the old blocking start.
  const stdioMode = !options.httpPort;
  const cacheEnabled =
    stdioMode &&
    !["0", "false", "off"].includes((process.env.INFINIBOT_MCP_TOOL_CACHE ?? "").toLowerCase());
  const connectWaitMs = Math.max(
    1_000,
    // Long enough to sit out a gateway restart.
    Number(process.env.INFINIBOT_MCP_CONNECT_WAIT_MS) || 90_000,
  );

  if (!stdioMode) await ensureGatewayConnected();
  else {
    void ensureGatewayConnected().catch((err) => {
      logError(
        `gateway not reachable yet at ${safeGatewayUrl(url)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  // Calls made before the WS is up wait for it, bounded, with a clear error.
  const awaitGateway = async () => {
    if (isConnected && ws?.readyState === WebSocket.OPEN) return;
    wakeReconnect?.();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        ensureGatewayConnected(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `InfiniBot gateway at ${safeGatewayUrl(url)} is not reachable yet (still connecting after ${Math.round(connectWaitMs / 1000)} s${lastConnectError ? `: ${lastConnectError}` : ""}). Is the gateway running? Retry shortly.`,
                ),
              ),
            connectWaitMs,
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  // JSON-RPC helper used by the infinibot adapter to reach the gateway.
  const callGateway = async (
    method: string,
    params: unknown = {},
    callOpts?: { timeoutMs?: number; replay?: CallReplay },
  ): Promise<unknown> => {
    const replay = callOpts?.replay;
    if (!replay) return await sendOnce(method, params, callOpts?.timeoutMs);
    // A tool call outlives the connection it was sent on: it is sent again
    // under the same id, and the gateway answers a known id with the result of
    // the run it already started.
    let mayHaveRun = replay.replay;
    for (;;) {
      try {
        return await sendOnce(
          method,
          {
            ...(params as Record<string, unknown>),
            callId: replay.callId,
            ...(mayHaveRun ? { replay: true } : {}),
          },
          callOpts?.timeoutMs,
          () => {
            options.onDispatched?.(replay.callId);
          },
        );
      } catch (err) {
        if (err instanceof GatewayClosedError && !stopped) {
          mayHaveRun = true;
          continue;
        }
        if ((err as { code?: string })?.code !== REPLAY_UNKNOWN) throw err;
        // The gateway restarted in between and doesn't know the call.
        if (!replay.safe) {
          throw new Error(
            "The InfiniBot gateway restarted while this call was running, so it may or may not have gone through. Check the result before trying again.",
          );
        }
        mayHaveRun = false;
      }
    }
  };

  const sendOnce = async (
    method: string,
    params: unknown,
    timeoutMs?: number,
    onSent?: () => void,
  ): Promise<unknown> => {
    await awaitGateway();
    const socket = ws as WebSocket | null;
    if (!isConnected || !socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Not connected to gateway");
    }
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timeout = setTimeout(() => {
        if (requestMap.has(id)) {
          requestMap.delete(id);
          reject(new Error(`Timeout calling method: ${method}`));
        }
      }, timeoutMs ?? 60_000);
      requestMap.set(id, {
        resolve: (value) => {
          clearTimeout(timeout);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timeout);
          reject(err);
        },
      });
      try {
        socket.send(JSON.stringify({ type: "req", id, method, params }));
        onSent?.();
      } catch (err) {
        requestMap.delete(id);
        clearTimeout(timeout);
        isConnected = false;
        reject(err);
      }
    });
  };

  const cached = cacheEnabled ? readToolCache(url, options.defaultSessionKey) : null;
  if (cacheEnabled) {
    logInfo(
      cached
        ? `serving ${cached.agentTools.length} cached tools (+${cached.externalTools.length} external) until the live list loads`
        : "no tool cache yet — first tools/list waits for the gateway",
    );
  }

  // Build the MCP server by auto-deriving tools from the gateway's registry.
  // External MCP servers under the gateway (excalidraw, notion…) are
  // surfaced as flat <mcp>_<tool> tools so Claude picks them directly.
  const adapterOptions = {
    callGateway,
    defaultSessionKey: options.defaultSessionKey,
    defaultSessionLabel: options.defaultSessionLabel,
    source,
    includeExternalMcpTools: true,
    instructions: MCP_ORCHESTRATOR_LINES.join("\n"),
    log: (level: "info" | "warn" | "error", msg: string, meta?: unknown) => {
      if (level === "error") logError(msg, meta);
      else logInfo(msg, meta);
    },
    ...(cacheEnabled
      ? {
          seed: cached ?? undefined,
          onToolsLoaded: (data: {
            agentTools: Array<{ name: string; description?: string; inputSchema?: unknown }>;
            externalTools: ExternalToolMeta[];
            changed: boolean;
          }) => {
            if (data.changed || !cached) {
              writeToolCache(url, options.defaultSessionKey, data);
            }
          },
        }
      : {}),
  };
  const adapter: InfinibotAdapterHandle = stdioMode
    ? createInfinibotAdapterDeferred({ ...adapterOptions, deferInitialLoad: true })
    : await createInfinibotAdapter(adapterOptions);
  refreshTools = () => void adapter.refresh().catch(() => {});
  const server = adapter.server;
  completionPush = (payload) => {
    const { content, meta } = formatCompletionPush(payload);
    const verified = meta.state === "verified" || meta.state === "accepted";
    void server
      .sendLoggingMessage({
        level: verified ? "info" : "warning",
        logger: "infinibot.completion",
        data: { ...payload, message: content },
      })
      .catch(() => {});
    void server
      .notification({ method: "notifications/claude/channel", params: { content, meta } })
      .catch(() => {});
  };
  if (!stdioMode) {
    logInfo(
      `Registered ${adapter.toolCount} tools from agent registry (+ ${adapter.externalToolCount} external MCP tools)`,
    );
  }

  // Optional HTTP bridge — thin REST wrapper over the same gateway calls, kept
  // for backwards compatibility with callers that scraped /mcp/* endpoints.
  let httpServer: HttpServer | null = null;
  const httpPort = options.httpPort || 0;

  if (options.httpPort) {
    // Loopback-only, no CORS, and the gateway credential as a Bearer token:
    // /mcp/invoke runs any agent tool, so it gets the same bar as the gateway.
    httpServer = createServer(async (req, res) => {
      if (req.headers.origin || !httpBridgeAuthorized(req, [token, password])) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const reqUrl = new URL(req.url || "/", `http://localhost:${options.httpPort}`);
      const pathname = reqUrl.pathname;
      try {
        if (pathname === "/mcp/tools" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify(
              (await callGateway("agent.tools.list", {
                sessionKey: options.defaultSessionKey,
              })) ?? { tools: [] },
            ),
          );
          return;
        }
        if (pathname === "/mcp/invoke" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) body += chunk;
          const data = body ? JSON.parse(body) : {};
          const result = await callGateway("agent.tools.invoke", {
            tool: data.tool,
            args: data.args ?? {},
            action: data.action,
            sessionKey: data.sessionKey ?? options.defaultSessionKey,
            source,
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(result));
          return;
        }
        // Back-compat paths kept so any downstream scrape still works.
        if (pathname === "/mcp/projects" && req.method === "GET") {
          const projects = await callGateway("kanban.projects.list", {});
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(projects));
          return;
        }
        if (pathname === "/mcp/tasks" && req.method === "GET") {
          const projectId = reqUrl.searchParams.get("projectId") || undefined;
          const status = reqUrl.searchParams.get("status") || undefined;
          const assignee = reqUrl.searchParams.get("assigned_to") || undefined;
          const tasks = (await callGateway("kanban.tasks.list", { projectId })) as any[];
          let filtered = tasks ?? [];
          if (status) filtered = filtered.filter((t: any) => t.status === status);
          if (assignee) filtered = filtered.filter((t: any) => (t.assignee || "") === assignee);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(filtered));
          return;
        }
        res.writeHead(404);
        res.end("Not Found");
      } catch (err: any) {
        logError(`[mcp-http] ${err?.message ?? err}`);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err?.message ?? String(err) }));
      }
    });

    httpServer.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        logError(
          `Port ${options.httpPort} already in use — skipping HTTP bridge (will retry on next restart)`,
        );
      } else {
        logError(`HTTP bridge error: ${err.message}`);
      }
    });
    httpServer.listen(options.httpPort, options.httpHost ?? "127.0.0.1", () => {
      logError(`HTTP bridge running on port ${options.httpPort}`);
    });
  }

  // Connect stdio transport unless running HTTP-only (sidecar mode).
  if (!options.httpPort) {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    logInfo("MCP server running on stdio");
  }

  const startedAt = Date.now();
  let _running = true;

  const handle: McpServerHandle = {
    get running() {
      return _running;
    },
    get port() {
      return httpPort;
    },
    get startedAt() {
      return startedAt;
    },
    get toolCount() {
      return adapter.toolCount;
    },
    async stop() {
      _running = false;
      stopped = true;
      wakeReconnect?.();
      adapter.close();
      connectPromise = null;
      rejectPendingRequests(new Error("MCP server stopped"));
      if (httpServer) {
        await new Promise<void>((resolve) => {
          httpServer!.close(() => resolve());
        });
        httpServer = null;
      }
      if (ws) {
        ws.terminate();
        ws = null;
      }
      isConnected = false;
      if (currentHandle === handle) {
        currentHandle = null;
      }
    },
  };

  currentHandle = handle;
  return handle;
}
