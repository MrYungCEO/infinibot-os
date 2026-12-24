/**
 * MCP server names offered in an agent's "MCP server allow-list".
 *
 * Sources, merged and de-duplicated:
 *   - `mcp.internal.list`: servers added on the MCP page / Setup › AI apps
 *     (config `mcpServers`). This was missing, so on InfiniBot Cloud and on
 *     most installs the per-agent list said "No MCP servers configured".
 *   - `federation.resources.mcp`: ~/.claude / Cline / mcp-servers.json files
 *     plus servers shared by federation nodes.
 *   - names an agent already allows, so a pinned server never vanishes from
 *     the editor when its source is offline.
 * Either RPC may be missing on an older gateway; the other still answers.
 */
type Request = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/**
 * An agent's allowed MCP servers from its config entry. The config schema's
 * field is `enabledMCPs: string[]` (AgentEntrySchema is strict); `mcp.allow`
 * is what this editor used to write, which config validation rejected, so it
 * is only read for compatibility.
 */
export function agentAllowedMcps(entry: unknown): string[] {
  const a = (entry ?? {}) as { enabledMCPs?: unknown; mcp?: unknown };
  const legacy = a.mcp;
  const legacyAllow =
    legacy && typeof legacy === "object" && !Array.isArray(legacy)
      ? (legacy as { allow?: unknown }).allow
      : undefined;
  const raw: unknown[] = Array.isArray(a.enabledMCPs)
    ? a.enabledMCPs
    : Array.isArray(legacy)
      ? legacy
      : Array.isArray(legacyAllow)
        ? legacyAllow
        : [];
  return raw.filter((n): n is string => typeof n === "string" && n.trim().length > 0);
}

/** The agent entry with its MCP allow-list set (empty = every server allowed). */
export function withAgentMcps<T extends Record<string, unknown>>(entry: T, mcps: readonly string[]): T {
  const { mcp: _legacy, enabledMCPs: _old, ...rest } = entry as T & { mcp?: unknown; enabledMCPs?: unknown };
  return (mcps.length > 0 ? { ...rest, enabledMCPs: [...mcps] } : rest) as T;
}

function names(res: unknown): string[] {
  const servers = (res as { servers?: unknown } | null | undefined)?.servers;
  if (!Array.isArray(servers)) return [];
  return servers
    .map((s) => {
      const o = s as { name?: unknown; id?: unknown } | null;
      return typeof o?.name === "string" ? o.name : typeof o?.id === "string" ? o.id : "";
    })
    .map((n) => n.trim())
    .filter(Boolean);
}

export async function collectAvailableMcpNames(
  request: Request,
  alreadyAllowed: readonly string[] = [],
): Promise<string[]> {
  const [internal, federated] = await Promise.allSettled([
    request("mcp.internal.list", {}),
    request("federation.resources.mcp", {}),
  ]);
  const all = [
    ...(internal.status === "fulfilled" ? names(internal.value) : []),
    ...(federated.status === "fulfilled" ? names(federated.value) : []),
    ...alreadyAllowed.map((n) => n.trim()).filter(Boolean),
  ];
  return [...new Set(all)].sort((a, b) => a.localeCompare(b));
}
