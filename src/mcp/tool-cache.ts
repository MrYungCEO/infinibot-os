/**
 * Disk cache of the last tool list an InfiniBot MCP server loaded from the
 * gateway (agent-registry tools + external-MCP tool metadata).
 *
 * The stdio MCP server serves `tools/list` from this cache the moment it
 * starts, then refreshes from the gateway in the background and sends
 * `notifications/tools/list_changed` when the live list differs. Clients
 * with a short MCP start budget (Grok Build waits ~2 s) therefore see the
 * full tool set instead of nothing.
 *
 * Only tool METADATA lives here (names, descriptions, input schemas). No
 * gateway URL credentials, tokens or passwords are ever written: the key is a
 * hash, and the gateway URL is stored with any userinfo/query stripped.
 * Calls are still policed by the gateway (`agent.tools.invoke`), so a stale
 * cache can at worst advertise a tool the gateway then refuses.
 */

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import { isSubagentSessionKey } from "../sessions/session-key-utils.js";

export const TOOL_CACHE_VERSION = 1;

export interface CachedAgentTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface CachedExternalTool {
  /** External MCP server name (e.g. "excalidraw"). */
  mcp: string;
  /** Tool name on that server. */
  tool: string;
  description?: string;
  inputSchema?: unknown;
}

export interface ToolCacheEntry {
  version: number;
  /** Gateway URL with credentials / query stripped (informational only). */
  gateway: string;
  /** Policy-relevant shape of the session key (never the unique tail). */
  scope: string;
  savedAt: number;
  agentTools: CachedAgentTool[];
  externalTools: CachedExternalTool[];
}

/** Gateway URL without userinfo, query or fragment. */
export function safeGatewayUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return (
      String(url)
        .replace(/\/\/[^@/]*@/, "//")
        .split(/[?#]/)[0] ?? ""
    );
  }
}

/**
 * The parts of a session key that change which tools the gateway returns:
 * the agent id (per-agent policy), whether it is a sub-agent (sub-agent
 * policy), and — for group/channel sessions — the whole key (group policy).
 * Per-process unique tails (`mcp-host-pid-tag`) are dropped so every MCP
 * process for the same agent shares one cache file.
 */
export function toolCacheScope(sessionKey: string | undefined): string {
  const raw = (sessionKey ?? "").trim().toLowerCase();
  if (!raw || raw === "main") return "main";
  if (/:(group|channel|thread|dm):/.test(`:${raw}:`)) return raw;
  const parts = raw.split(":");
  const agentId = parts[0] === "agent" && parts[1] ? parts[1] : "main";
  return `agent:${agentId}${isSubagentSessionKey(raw) ? ":subagent" : ""}`;
}

export function toolCacheKey(gatewayUrl: string, sessionKey: string | undefined): string {
  return createHash("sha256")
    .update(`${safeGatewayUrl(gatewayUrl)}|${toolCacheScope(sessionKey)}`)
    .digest("hex")
    .slice(0, 24);
}

export function resolveToolCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveStateDir(env), "cache", "mcp-tools");
}

export function toolCachePath(
  gatewayUrl: string,
  sessionKey: string | undefined,
  dir: string = resolveToolCacheDir(),
): string {
  return path.join(dir, `${toolCacheKey(gatewayUrl, sessionKey)}.json`);
}

const SECRET_KEY_RE = /^(token|password|secret|api[-_]?key|authorization|bearer|auth)$/i;

/** Defensive: drop any credential-shaped string-valued keys from metadata. */
function scrub(value: unknown, depth = 0): unknown {
  if (depth > 40) return undefined;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    // Schema property NAMES like "token" are fine (they describe an input);
    // a credential-shaped key holding a plain string VALUE is not metadata.
    if (SECRET_KEY_RE.test(k) && typeof v === "string") continue;
    out[k] = scrub(v, depth + 1);
  }
  return out;
}

function cleanAgentTools(list: unknown): CachedAgentTool[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((t): t is CachedAgentTool => !!t && typeof (t as CachedAgentTool).name === "string")
    .map((t) => ({
      name: t.name,
      ...(typeof t.description === "string" ? { description: t.description } : {}),
      ...(t.inputSchema !== undefined ? { inputSchema: scrub(t.inputSchema) } : {}),
    }));
}

function cleanExternalTools(list: unknown): CachedExternalTool[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (t): t is CachedExternalTool =>
        !!t &&
        typeof (t as CachedExternalTool).mcp === "string" &&
        typeof (t as CachedExternalTool).tool === "string",
    )
    .map((t) => ({
      mcp: t.mcp,
      tool: t.tool,
      ...(typeof t.description === "string" ? { description: t.description } : {}),
      ...(t.inputSchema !== undefined ? { inputSchema: scrub(t.inputSchema) } : {}),
    }));
}

/** Stable fingerprint of a tool list — used to decide on list_changed. */
export function toolListSignature(
  agentTools: CachedAgentTool[],
  externalTools: CachedExternalTool[],
): string {
  return createHash("sha256")
    .update(JSON.stringify([cleanAgentTools(agentTools), cleanExternalTools(externalTools)]))
    .digest("hex");
}

export function readToolCache(
  gatewayUrl: string,
  sessionKey: string | undefined,
  opts: { dir?: string; maxAgeMs?: number } = {},
): ToolCacheEntry | null {
  try {
    const file = toolCachePath(gatewayUrl, sessionKey, opts.dir);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ToolCacheEntry>;
    if (parsed?.version !== TOOL_CACHE_VERSION) return null;
    if (parsed.scope !== toolCacheScope(sessionKey)) return null;
    if (parsed.gateway !== safeGatewayUrl(gatewayUrl)) return null;
    const savedAt = typeof parsed.savedAt === "number" ? parsed.savedAt : 0;
    const maxAgeMs = opts.maxAgeMs ?? 14 * 24 * 60 * 60 * 1000;
    if (Date.now() - savedAt > maxAgeMs) return null;
    const agentTools = cleanAgentTools(parsed.agentTools);
    if (agentTools.length === 0) return null;
    return {
      version: TOOL_CACHE_VERSION,
      gateway: parsed.gateway,
      scope: parsed.scope,
      savedAt,
      agentTools,
      externalTools: cleanExternalTools(parsed.externalTools),
    };
  } catch {
    return null;
  }
}

/** Atomic (tmp + rename), owner-only (0600) write. Never throws. */
export function writeToolCache(
  gatewayUrl: string,
  sessionKey: string | undefined,
  data: { agentTools: CachedAgentTool[]; externalTools: CachedExternalTool[] },
  opts: { dir?: string } = {},
): boolean {
  const agentTools = cleanAgentTools(data.agentTools);
  // An empty agent list is a failed/partial load, not something to replay.
  if (agentTools.length === 0) return false;
  const file = toolCachePath(gatewayUrl, sessionKey, opts.dir);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const entry: ToolCacheEntry = {
      version: TOOL_CACHE_VERSION,
      gateway: safeGatewayUrl(gatewayUrl),
      scope: toolCacheScope(sessionKey),
      savedAt: Date.now(),
      agentTools,
      externalTools: cleanExternalTools(data.externalTools),
    };
    fs.writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    return false;
  }
}
