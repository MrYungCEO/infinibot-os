/**
 * Infinibot MCP adapter — builds a Model Context Protocol Server whose tool
 * list is auto-derived from the moltbot agent tool registry, exposed over the
 * gateway via `agent.tools.list` / `agent.tools.invoke`.
 *
 * Every call is proxied back to the gateway which handles policy filtering
 * and emits "agent" broadcast events so the activity panel + activity-map
 * see MCP-originated tool calls.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "crypto";

import {
  toProviderSafeInputSchema,
  validateArgsAgainstOriginal,
} from "../agents/schema/anthropic-tool-schema.js";
import { CALL_ID_META, CALL_REPLAY_META } from "./bridge-supervisor.js";
import { toolListSignature } from "./tool-cache.js";

/** InfiniBot's own MCP server name: never re-imported as an "external" MCP. */
export const SELF_MCP_NAME = "infinibot";

/** Lets one tool call survive a dropped connection without running twice. */
export type CallReplay = {
  /** Same id on every attempt; the gateway runs each id once. */
  callId: string;
  /** An earlier attempt may already have reached the gateway. */
  replay: boolean;
  /** Running the call again is harmless (it only reads or waits). */
  safe: boolean;
};

export interface GatewayCall {
  (
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; replay?: CallReplay },
  ): Promise<unknown>;
}

const READ_WORDS =
  /(^|[._-])(list|get|search|status|read|find|state|history|show|query|wait|events|view|describe|info|check|lookup)([._-]|$)/i;
const WRITE_WORDS =
  /(^|[._-])(send|create|add|update|edit|delete|remove|write|set|post|publish|spawn|run|start|stop|reply|approve|request|generate|upload|move|install|reset|invoke|message|do)([._-]|$)/i;

/** True when repeating this call can't change anything (by its action, else its name). */
export function isReplaySafeCall(tool: string, args: Record<string, unknown>): boolean {
  const verb = typeof args.action === "string" && args.action.trim() ? args.action : tool;
  return READ_WORDS.test(verb) && !WRITE_WORDS.test(verb);
}

/**
 * Wait for a tool with no timeout of its own. The gateway can be busy for more
 * than a minute (12 days of logs: 139 calls cut off at the old 60 s, most of
 * them quick ones such as subagents_list), and giving up early made the agent
 * repeat calls that had in fact gone through.
 */
export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 180_000;

/**
 * Tools that legitimately block (subagents_wait, long-polling
 * subagents_events, visual_verify) need a longer gateway-call timeout than
 * the default 60s, sized from their own timeout argument.
 */
export function toolCallTimeoutMs(tool: string, args: Record<string, unknown>): number | undefined {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  if (tool === "subagents_wait") return (Math.min(600, num(args.timeoutSec) ?? 50) + 30) * 1000;
  if (tool === "subagents_events") return (Math.min(300, num(args.waitSec) ?? 0) + 30) * 1000;
  if (tool === "visual_verify") return 11 * 60 * 1000;
  // Operator approvals block up to waitSec (≤600); report_checkpoint on a gated
  // run blocks until the operator decides (bounded by the approval expiry).
  if (tool === "channel_access") return (Math.min(600, num(args.waitSec) ?? 120) + 30) * 1000;
  if (tool === "request_approval" || tool === "wait_approval") {
    return (Math.min(600, num(args.waitSec) ?? 300) + 30) * 1000;
  }
  // Agent → user input blocks up to waitSec (≤300).
  if (tool === "ask_user" || tool === "request_secret" || tool === "wait_user_input") {
    return (Math.min(300, num(args.waitSec) ?? 240) + 30) * 1000;
  }
  // Schedule proposals block up to waitSec (≤300) for the person's confirm.
  if (tool === "schedule_propose" || tool === "wait_schedule_proposal") {
    return (Math.min(300, num(args.waitSec) ?? 240) + 40) * 1000;
  }
  // Setup offer cards block up to waitSec (≤300) while the person sets it up.
  if (tool === "offer_setup" || tool === "browser_connect" || tool === "wait_setup_offer") {
    return (Math.min(300, num(args.waitSec) ?? 240) + 40) * 1000;
  }
  // guide_status long-polls until the walkthrough step completes (≤300 s).
  if (tool === "guide_status") return (Math.min(300, num(args.wait) ?? 0) + 30) * 1000;
  if (tool === "report_checkpoint") return 35 * 60 * 1000;
  if (
    tool === "claude_coder" ||
    tool === "codex_coder" ||
    tool === "opencode_coder" ||
    tool === "grok_coder"
  ) {
    return args.mode === "sync" ? ((num(args.timeoutMinutes) ?? 15) * 60 + 120) * 1000 : undefined;
  }
  return undefined;
}

export interface StaticToolHandler {
  (
    args: Record<string, unknown>,
    ctx?: { replay?: CallReplay },
  ): Promise<{
    content: Array<{ type: "text"; text: string }>;
    isError?: boolean;
  }>;
}

export interface StaticTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: StaticToolHandler;
}

export interface AdapterOptions {
  callGateway: GatewayCall;
  /** Default session key used for tool invocations. */
  defaultSessionKey?: string;
  /** Friendly label for the activity feed (e.g. "Claude Code · host · pid 1234").
   *  Forwarded with each invoke so the gateway can auto-register a SessionEntry
   *  the first time it sees this MCP client. */
  defaultSessionLabel?: string;
  /** Stable run id that groups all tool calls from this MCP session. */
  runId?: string;
  /** Emitted as `source` in activity events so UI can differentiate MCP origin. */
  source?: string;
  /** Logger for diagnostic output. */
  log?: (level: "info" | "warn" | "error", msg: string, meta?: unknown) => void;
  /**
   * Extra tools to register alongside the agent registry (e.g. claude-bridge
   * progress/message/request-input). These are listed + called locally; they
   * do NOT go through agent.tools.invoke.
   */
  staticTools?: StaticTool[];
  /**
   * Server metadata for the MCP handshake. Defaults to infinibot/1.0.0.
   */
  serverInfo?: { name: string; version: string };
  /** MCP `instructions` sent in the initialize result (orchestrator role). */
  instructions?: string;
  /**
   * Also surface tools of external MCP servers running under the gateway
   * (`mcp.tools.list`) as flat `<mcp>_<tool>` tools proxied through
   * `mcp.tools.invoke`. Without this, a client only sees the agent registry
   * plus the generic `mcp` tool.
   */
  includeExternalMcpTools?: boolean;
  /** Tool metadata to serve until the first live fetch (the disk cache). */
  seed?: { agentTools: RemoteTool[]; externalTools: ExternalToolMeta[] };
  /** Return without awaiting the first fetch (stdio fast start). */
  deferInitialLoad?: boolean;
  /** Called after every successful live fetch (e.g. to write the cache). */
  onToolsLoaded?: (data: {
    agentTools: RemoteTool[];
    externalTools: ExternalToolMeta[];
    changed: boolean;
  }) => void;
  /** tools/list serves the current list and refreshes in the background at most this often. Default 30 s. */
  listRefreshIntervalMs?: number;
  /** With nothing loaded yet, tools/list waits this long for the first fetch. Default 8 s. */
  firstListWaitMs?: number;
  /** tools/call for a not-yet-loaded tool waits this long for the fetch. Default 20 s. */
  unknownToolWaitMs?: number;
  /** A tool must be missing from the live list this long before it is dropped. Default 30 s. */
  missingToolConfirmMs?: number;
}

export interface ExternalToolMeta {
  mcp: string;
  tool: string;
  description?: string;
  inputSchema?: unknown;
}

interface RemoteTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

interface ListToolsResponse {
  tools: RemoteTool[];
  sessionKey?: string;
}

interface InvokeToolResponse {
  ok?: boolean;
  toolCallId?: string;
  runId?: string;
  result?: unknown;
}

type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/**
 * Text plus any images an agent tool returned (a phone screenshot, a camera
 * snap), so an MCP client can see the picture instead of a MEDIA: path.
 */
export function coerceToolContent(value: unknown): McpContent[] {
  const text = coerceTextContent(value);
  if (
    !value ||
    typeof value !== "object" ||
    !Array.isArray((value as { content?: unknown[] }).content)
  ) {
    return text;
  }
  const images = (value as { content: Array<Record<string, unknown>> }).content
    .filter(
      (c) =>
        c &&
        c.type === "image" &&
        typeof c.data === "string" &&
        c.data.length > 0 &&
        typeof c.mimeType === "string",
    )
    .map((c) => ({
      type: "image" as const,
      data: c.data as string,
      mimeType: c.mimeType as string,
    }));
  return images.length ? [...text, ...images] : text;
}

function coerceTextContent(value: unknown): Array<{ type: "text"; text: string }> {
  if (value === undefined || value === null) {
    return [{ type: "text", text: "" }];
  }
  if (typeof value === "string") {
    return [{ type: "text", text: value }];
  }
  // Agent tool results shape: { content: [{ type, text|...}], details }
  if (
    value &&
    typeof value === "object" &&
    Array.isArray((value as { content?: unknown[] }).content)
  ) {
    const content = (value as { content: Array<{ type?: string; text?: string }> }).content;
    const texts = content
      .filter((c) => c && (c.type === "text" || typeof c.text === "string"))
      .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)));
    if (texts.length > 0) return [{ type: "text", text: texts.join("\n") }];
  }
  try {
    return [{ type: "text", text: JSON.stringify(value, null, 2) }];
  } catch {
    return [{ type: "text", text: String(value) }];
  }
}

function sanitizeToolName(name: string): string {
  // Claude Code enforces /^[a-zA-Z0-9_-]+$/ for MCP tool names.
  const cleaned = name.replace(/[^a-zA-Z0-9_-]/g, "_");
  return cleaned.length ? cleaned : "tool";
}

/**
 * Every schema leaving this server goes through the provider-safe normalizer:
 * Anthropic rejects top-level oneOf/anyOf/allOf ("tools.N.custom.input_schema:
 * input_schema does not support oneOf, allOf, or anyOf at the top level") and
 * a non-"object" top-level type. See agents/schema/anthropic-tool-schema.ts.
 */
export function sanitizeInputSchema(schema: unknown): Record<string, unknown> {
  return toProviderSafeInputSchema(schema).schema;
}

/**
 * Drop external tools that are really InfiniBot's own tools coming back
 * around: the gateway's MCP client used to spawn this very server (the
 * `infinibot` entry in ~/.claude/mcp.json), so `mcp.tools.list` returned
 * `infinibot_<tool>`, which the next server re-exported as
 * `infinibot_infinibot_<tool>`, and so on (2 000+ tools). Pure.
 */
export function dropSelfExternalTools<T extends { mcp: string; tool: string }>(
  list: T[],
  selfName = SELF_MCP_NAME,
): T[] {
  const prefix = `${selfName}_`;
  return list.filter((t) => t.mcp !== selfName && !t.tool.startsWith(prefix));
}

export interface InfinibotAdapterHandle {
  /** The underlying MCP server instance — connect a transport to it. */
  server: Server;
  /** Force a fresh fetch of tool metadata from the gateway. */
  refresh: () => Promise<void>;
  /** Number of agent-registry tools currently registered. */
  readonly toolCount: number;
  /** Number of external-MCP tools currently registered. */
  readonly externalToolCount: number;
  /** True once a live fetch from the gateway has succeeded. */
  readonly loaded: boolean;
  /** Resolves when the first live fetch settles (never rejects). */
  readonly firstLoad: Promise<void>;
  /** Stop background refresh timers. */
  close: () => void;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

export async function createInfinibotAdapter(
  opts: AdapterOptions,
): Promise<InfinibotAdapterHandle> {
  const handle = createInfinibotAdapterDeferred(opts);
  if (!opts.deferInitialLoad) {
    // Classic behaviour (HTTP sidecar / in-process): the first fetch must
    // succeed before the server is handed back.
    await handle.refresh();
  }
  return handle;
}

/**
 * Same as {@link createInfinibotAdapter} but returns at once: tool metadata
 * comes from `opts.seed` (the disk cache) until the first live fetch lands,
 * which starts immediately in the background.
 */
export function createInfinibotAdapterDeferred(opts: AdapterOptions): InfinibotAdapterHandle {
  const log = opts.log ?? (() => {});
  const runId = opts.runId ?? randomUUID();
  const source = opts.source ?? "mcp";
  const listRefreshMs = opts.listRefreshIntervalMs ?? 30_000;
  const listWaitMs = opts.firstListWaitMs ?? 8_000;
  const callWaitMs = opts.unknownToolWaitMs ?? 20_000;
  const confirmMs = opts.missingToolConfirmMs ?? 30_000;

  const server = new Server(opts.serverInfo ?? { name: "infinibot", version: "1.0.0" }, {
    capabilities: {
      tools: { listChanged: true },
      // Completion pushes: MCP logging messages for any client, plus the
      // Claude Code channel capability (`claude --channels`), see
      // docs/principles/VERIFIED-COMPLETION.md.
      logging: {},
      experimental: { "claude/channel": {} },
    },
    ...(opts.instructions ? { instructions: opts.instructions } : {}),
  });

  let tools: RemoteTool[] = opts.seed?.agentTools ? [...opts.seed.agentTools] : [];
  const selfName = opts.serverInfo?.name ?? SELF_MCP_NAME;
  let externals: ExternalToolMeta[] = opts.seed?.externalTools
    ? dropSelfExternalTools(opts.seed.externalTools, selfName)
    : [];
  const staticTools = opts.staticTools ?? [];
  const staticByName = new Map<string, StaticTool>(staticTools.map((t) => [t.name, t]));
  let externalByName = new Map<string, StaticTool>();
  let externalStatics: StaticTool[] = [];
  const rebuildExternals = () => {
    externalStatics = externals.map((m) => externalToStatic(m, opts.callGateway));
    externalByName = new Map(externalStatics.map((t) => [t.name, t]));
  };
  rebuildExternals();

  let loaded = false;
  let lastRefreshAt = 0;
  let inflight: Promise<void> | null = null;
  let closed = false;
  let retryTimer: NodeJS.Timeout | null = null;
  let retryDelayMs = 2_000;
  let signature = toolListSignature(tools, externals);
  /** When tools first went missing from the live list (see `keepMissing`). */
  let missingSince = 0;
  let stillMissing = false;
  let resolveFirst!: () => void;
  const firstLoad = new Promise<void>((r) => (resolveFirst = r));

  async function fetchExternal(): Promise<ExternalToolMeta[] | null> {
    if (!opts.includeExternalMcpTools) return [];
    try {
      const list = (await opts.callGateway("mcp.tools.list", {
        sessionKey: opts.defaultSessionKey,
      })) as {
        tools?: Array<{ mcp?: string; name?: string; description?: string; inputSchema?: unknown }>;
      };
      const raw = Array.isArray(list?.tools) ? list.tools : [];
      return dropSelfExternalTools(
        raw
          .filter((t) => typeof t?.mcp === "string" && typeof t?.name === "string")
          .map((t) => ({
            mcp: t.mcp!,
            tool: t.name!,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        selfName,
      );
    } catch (err) {
      // Gateway might not have any external MCPs running — that's fine; keep
      // whatever we had (cache or a previous fetch).
      log(
        "info",
        `[infinibot-adapter] external MCP discovery skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * A gateway that has just started answers before its plugins and external
   * MCPs are up, so its first lists are short. Taking such a list at face value
   * made tools vanish from a running CLI. Tools that go missing are therefore
   * kept until they have been missing for `confirmMs`.
   */
  function keepMissing<T>(prev: T[], next: T[], key: (t: T) => string, now: number): T[] {
    const have = new Set(next.map(key));
    const missing = prev.filter((t) => !have.has(key(t)));
    if (!missing.length) return next;
    stillMissing = true;
    if (!missingSince) missingSince = now;
    return now - missingSince >= confirmMs ? next : [...next, ...missing];
  }

  async function fetchTools(): Promise<void> {
    // Agent registry + external MCP discovery in parallel (they used to run
    // back to back).
    const [res, ext] = await Promise.all([
      opts.callGateway("agent.tools.list", {
        sessionKey: opts.defaultSessionKey,
        sessionLabel: opts.defaultSessionLabel,
        runId,
        source,
      }) as Promise<ListToolsResponse>,
      fetchExternal(),
    ]);
    const live = Array.isArray(res?.tools) ? res.tools : [];
    const now = Date.now();
    stillMissing = false;
    tools = keepMissing(tools, live, (t) => t.name, now);
    if (ext) {
      externals = keepMissing(externals, ext, (t) => `${t.mcp}/${t.tool}`, now);
      rebuildExternals();
    }
    if (!stillMissing || now - missingSince >= confirmMs) missingSince = 0;
    else scheduleRefresh(confirmMs);
    loaded = true;
    lastRefreshAt = Date.now();
    log(
      "info",
      `[infinibot-adapter] fetched ${tools.length} tools from gateway (+${externals.length} external, +${staticTools.length} static)`,
      { first: tools.slice(0, 5).map((t) => t.name) },
    );
    const next = toolListSignature(tools, externals);
    const changed = next !== signature;
    signature = next;
    try {
      opts.onToolsLoaded?.({ agentTools: tools, externalTools: externals, changed });
    } catch {
      /* cache write failures are non-fatal */
    }
    if (changed && server.transport) {
      log("info", "[infinibot-adapter] tool list changed — notifying client");
      void server.sendToolListChanged().catch(() => {});
    }
  }

  function scheduleRefresh(ms: number): void {
    if (closed || retryTimer || !opts.deferInitialLoad) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void refresh().catch(() => {});
    }, ms);
    retryTimer.unref?.();
  }

  function refresh(): Promise<void> {
    if (closed) return Promise.resolve();
    inflight ??= fetchTools()
      .then(
        () => {
          retryDelayMs = 2_000;
        },
        (err) => {
          lastRefreshAt = Date.now();
          // Keep retrying in the background (deferred mode), so a gateway that
          // is late, or was restarting, still yields a full list.
          scheduleRefresh(retryDelayMs);
          retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
          throw err;
        },
      )
      .finally(() => {
        inflight = null;
        resolveFirst();
      });
    return inflight;
  }

  function buildList() {
    const agent = tools.map((t) => ({
      name: sanitizeToolName(t.name),
      description: t.description ?? t.name,
      inputSchema: sanitizeInputSchema(t.inputSchema),
    }));
    const statics = [...staticTools, ...externalStatics].map((t) => ({
      name: sanitizeToolName(t.name),
      description: t.description,
      inputSchema: sanitizeInputSchema(t.inputSchema),
    }));
    // Static tools win on name collisions — they're bridge-specific.
    const seen = new Set<string>();
    const out: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> =
      [];
    for (const t of [...statics, ...agent]) {
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      out.push(t);
    }
    return out;
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (!loaded && tools.length === 0) {
      // First run, no cache: wait (bounded) for the first fetch. The
      // transport is already up, so `initialize` was answered long ago.
      await withTimeout(inflight ?? refresh(), listWaitMs);
    } else if (!inflight && Date.now() - lastRefreshAt > listRefreshMs) {
      // Serve what we have; refresh in the background. A changed list is
      // announced with notifications/tools/list_changed.
      void refresh().catch((err) => {
        log(
          "warn",
          `[infinibot-adapter] tool refresh failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
    return { tools: buildList() };
  });

  const findStatic = (requested: string) =>
    staticByName.get(requested) ||
    staticTools.find((t) => sanitizeToolName(t.name) === requested) ||
    externalByName.get(requested) ||
    externalStatics.find((t) => sanitizeToolName(t.name) === requested);
  const findAgent = (requested: string) =>
    tools.find((t) => t.name === requested) ||
    tools.find((t) => sanitizeToolName(t.name) === requested);

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const requested = req.params.name;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    const meta = (req.params._meta ?? {}) as Record<string, unknown>;
    const callId = meta[CALL_ID_META];
    const replay: CallReplay = {
      callId: typeof callId === "string" && callId ? callId : randomUUID(),
      replay: meta[CALL_REPLAY_META] === true,
      safe: isReplaySafeCall(requested, args),
    };

    let staticMatch = findStatic(requested);
    let match = staticMatch ? undefined : findAgent(requested);
    if (!staticMatch && !match && !loaded) {
      // Called before the live list arrived (no cache, or the tool is new
      // since the cache was written): wait for the in-flight fetch.
      await withTimeout(inflight ?? refresh(), callWaitMs);
      staticMatch = findStatic(requested);
      match = staticMatch ? undefined : findAgent(requested);
    }

    // Static (bridge-specific / external MCP) tool handling wins first.
    if (staticMatch) {
      const invalidStatic = validateArgsAgainstOriginal(staticMatch.inputSchema, args);
      if (invalidStatic) {
        return { content: [{ type: "text", text: invalidStatic }], isError: true };
      }
      try {
        return await staticMatch.handler(args, { replay });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log("warn", `[infinibot-adapter] static tool ${staticMatch.name} failed: ${msg}`);
        return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
      }
    }

    if (!match) {
      return {
        content: [
          {
            type: "text",
            text: loaded
              ? `Unknown tool: ${requested}`
              : `Tool ${requested} is not loaded yet: InfiniBot is still connecting to its gateway. Retry in a few seconds.`,
          },
        ],
        isError: true,
      };
    }
    // Schemas with a top-level union were flattened for the client; hold the
    // args to the original union so behaviour matches the real schema.
    const invalid = validateArgsAgainstOriginal(match.inputSchema, args);
    if (invalid) {
      return { content: [{ type: "text", text: invalid }], isError: true };
    }
    try {
      const res = (await opts.callGateway(
        "agent.tools.invoke",
        {
          tool: match.name,
          args,
          sessionKey: opts.defaultSessionKey,
          sessionLabel: opts.defaultSessionLabel,
          runId,
          source,
        },
        { timeoutMs: toolCallTimeoutMs(match.name, args) ?? DEFAULT_TOOL_CALL_TIMEOUT_MS, replay },
      )) as InvokeToolResponse;
      return {
        content: coerceToolContent(res?.result),
        isError: false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log("warn", `[infinibot-adapter] tool ${match.name} failed: ${msg}`);
      return {
        content: [{ type: "text", text: `Error: ${msg}` }],
        isError: true,
      };
    }
  });

  if (opts.deferInitialLoad) {
    void refresh().catch((err) => {
      log(
        "warn",
        `[infinibot-adapter] first tool fetch failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  return {
    server,
    refresh,
    get toolCount() {
      return tools.length;
    },
    get externalToolCount() {
      return externals.length;
    },
    get loaded() {
      return loaded;
    },
    firstLoad,
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    },
  };
}

/** Flat `<mcp>_<tool>` wrapper that proxies to `mcp.tools.invoke`. */
function externalToStatic(meta: ExternalToolMeta, callGateway: GatewayCall): StaticTool {
  const { mcp, tool } = meta;
  const desc = meta.description?.trim() || `${tool} (via ${mcp} MCP)`;
  const inputSchema = (
    meta.inputSchema && typeof meta.inputSchema === "object"
      ? meta.inputSchema
      : { type: "object", properties: {} }
  ) as Record<string, unknown>;
  return {
    name: `${mcp}_${tool}`,
    description: `[${mcp}] ${desc}`,
    inputSchema,
    handler: async (args: Record<string, unknown>, ctx?: { replay?: CallReplay }) => {
      try {
        const result = (await callGateway(
          "mcp.tools.invoke",
          { mcp, tool, args },
          { timeoutMs: DEFAULT_TOOL_CALL_TIMEOUT_MS, replay: ctx?.replay },
        )) as { content?: Array<{ type?: string; text?: string }> } | unknown;
        const content =
          result &&
          typeof result === "object" &&
          Array.isArray((result as { content?: unknown[] }).content)
            ? (result as { content: Array<{ type?: string; text?: string }> }).content.map((c) => ({
                type: "text" as const,
                text: typeof c.text === "string" ? c.text : JSON.stringify(c),
              }))
            : [{ type: "text" as const, text: JSON.stringify(result, null, 2) }];
        return { content };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text" as const, text: `Error invoking ${mcp}.${tool}: ${msg}` }],
          isError: true,
        };
      }
    },
  };
}
