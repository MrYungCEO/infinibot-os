/**
 * Plugin tools for the user's primary chat agents.
 *
 * A plugin marks its owner-facing tools with `registerTool(tool, { chatAgents: true })`.
 * While that plugin is installed, enabled and the contribution is on, the
 * user's primary chat agents get those tools by default, even when their
 * `tools.allow` list (or `coding` / `messaging` profile) was written before the
 * plugin existed. Without this, an agent like `main` answers "edit my
 * Infinitrade settings" with a refusal, because its allowlist never named
 * `infinitrade_copier`.
 *
 * The grant is computed at policy-resolution time, so it needs no config
 * rewrite: existing configs, new installs, cloud tenants and desktop all get it
 * the moment the plugin loads, and uninstalling the plugin takes it away again.
 *
 * Never granted:
 * - optional tools (`{ optional: true }`), e.g. order placement: opt-in by name only;
 * - to an agent that denies the tool, its plugin id, `group:plugins` or `*`;
 * - to a plugin's own specialist agents from a DIFFERENT plugin (`_plugin`);
 * - to read-only agents (they deny `write` / `edit` / `group:fs`);
 * - through tight profiles (`minimal`, `doc-agent`).
 *
 * The plugin's own safety gates are untouched: e.g. a risk-raising copier
 * change still comes back `pending_approval` no matter which agent asks.
 */
import { expandToolGroups, normalizeToolName } from "../agents/tool-policy.js";
import { cloudSelfHostOnlyTool } from "../open-core/hosted-compat/fleet-plugins.js";
import { isPluginToolActive } from "./host-state.js";
import { getActivePluginRegistry } from "./runtime.js";
import type { PluginRegistry } from "./registry.js";

export type PluginChatGrant = { pluginId: string; names: string[] };

type AgentLike = {
  id?: string;
  _plugin?: string;
  tools?: { profile?: string; allow?: string[]; deny?: string[] };
};

type PolicyLike = { allow?: string[]; deny?: string[] };

/**
 * First-party plugins whose already-installed versions predate the
 * `chatAgents` flag (desktop and cloud users can sit on an older plugin build
 * after a host update). Same rules as the flag; optional tools never listed.
 */
const FIRST_PARTY_CHAT_AGENT_TOOLS: Record<string, readonly string[]> = {
  infinitrade: ["infinitrade_market", "infinitrade_panel", "infinitrade_copier"],
};

const READ_ONLY_DENY = new Set(["write", "edit", "apply_patch"]);
const GRANT_PROFILES = new Set(["coding", "messaging", "full"]);

/** Owner-facing plugin tools currently active, grouped by plugin. */
export function listPluginChatGrants(
  registry: Pick<PluginRegistry, "tools"> | null = getActivePluginRegistry(),
): PluginChatGrant[] {
  if (!registry?.tools?.length) return [];
  const byPlugin = new Map<string, Set<string>>();
  for (const entry of registry.tools) {
    if (entry.optional) continue;
    const firstParty = FIRST_PARTY_CHAT_AGENT_TOOLS[entry.pluginId] ?? [];
    for (const raw of entry.names ?? []) {
      const name = normalizeToolName(raw);
      if (!entry.chatAgents && !firstParty.includes(name)) continue;
      if (!name || !isPluginToolActive(entry.pluginId, raw)) continue;
      if (cloudSelfHostOnlyTool(entry.pluginId, raw)) continue; // withheld on InfiniBot Cloud
      const set = byPlugin.get(entry.pluginId) ?? new Set<string>();
      set.add(name);
      byPlugin.set(entry.pluginId, set);
    }
  }
  return Array.from(byPlugin, ([pluginId, names]) => ({ pluginId, names: Array.from(names) }));
}

function deniedSet(deny: Array<string | undefined> | undefined): Set<string> {
  const list = (deny ?? []).filter((v): v is string => typeof v === "string");
  const out = new Set(list.map(normalizeToolName));
  for (const name of expandToolGroups(list)) out.add(normalizeToolName(name));
  return out;
}

/** True when this agent is one of the user's primary chat agents for this plugin. */
export function isPrimaryChatAgentFor(agent: AgentLike | undefined, pluginId: string): boolean {
  if (!agent) return true; // no per-agent entry: a default chat agent
  const owner = typeof agent._plugin === "string" ? agent._plugin.trim() : "";
  if (owner && owner.toLowerCase() !== pluginId.toLowerCase()) return false;
  const deny = deniedSet(agent.tools?.deny);
  for (const t of READ_ONLY_DENY) if (deny.has(t)) return false;
  return true;
}

/** The plugin tool names this agent should get on top of its own lists. */
export function resolvePluginChatGrantsForAgent(params: {
  agent?: AgentLike;
  globalDeny?: string[];
  grants?: PluginChatGrant[];
}): string[] {
  const grants = params.grants ?? listPluginChatGrants();
  if (grants.length === 0) return [];
  const deny = deniedSet([...(params.agent?.tools?.deny ?? []), ...(params.globalDeny ?? [])]);
  if (deny.has("*") || deny.has("group:plugins")) return [];
  const out: string[] = [];
  for (const grant of grants) {
    if (deny.has(normalizeToolName(grant.pluginId))) continue;
    if (!isPrimaryChatAgentFor(params.agent, grant.pluginId)) continue;
    for (const name of grant.names) if (!deny.has(name)) out.push(name);
  }
  return Array.from(new Set(out));
}

function addMissing(list: string[], names: string[]): string[] {
  const have = new Set(expandToolGroups(list).map(normalizeToolName));
  if (have.has("*")) return list;
  const add = names.filter((n) => !have.has(n));
  return add.length ? [...list, ...add] : list;
}

/**
 * Adds the granted plugin tools to the stages that would otherwise filter
 * them out: the agent's own allowlist and the profile stage (via alsoAllow).
 * Stages without an allowlist already pass every plugin tool.
 */
export function withPluginChatGrants(params: {
  agentPolicy: PolicyLike | undefined;
  profile?: string;
  profileAlsoAllow?: string[];
  names: string[];
  /** Profiles whose allowlist stage gets the names too (default: coding/messaging/full). */
  profiles?: ReadonlySet<string>;
}): { agentPolicy: PolicyLike | undefined; profileAlsoAllow: string[] | undefined } {
  const { names } = params;
  if (names.length === 0) {
    return { agentPolicy: params.agentPolicy, profileAlsoAllow: params.profileAlsoAllow };
  }
  let agentPolicy = params.agentPolicy;
  if (agentPolicy?.allow && agentPolicy.allow.length > 0) {
    const allow = addMissing(agentPolicy.allow, names);
    if (allow !== agentPolicy.allow) agentPolicy = { ...agentPolicy, allow };
  }
  let profileAlsoAllow = params.profileAlsoAllow;
  if (params.profile && (params.profiles ?? GRANT_PROFILES).has(params.profile)) {
    profileAlsoAllow = addMissing(profileAlsoAllow ?? [], names);
  }
  return { agentPolicy, profileAlsoAllow };
}

export type PluginSpecialistHint = {
  pluginId: string;
  pluginName: string;
  tools: string[];
  /** The plugin's own specialist agent (agents.list[]._plugin), when one exists. */
  agentId?: string;
};

/**
 * Where a chat agent should hand a plugin task when it does not have that
 * plugin's tools: the plugin's specialist agent. Reads the active plugin
 * registry and the given agents list; empty when no plugin grants tools.
 */
export function resolvePluginSpecialistHints(params: {
  agents?: AgentLike[];
  registry?: Pick<PluginRegistry, "tools" | "plugins"> | null;
}): PluginSpecialistHint[] {
  const registry = params.registry === undefined ? getActivePluginRegistry() : params.registry;
  const grants = listPluginChatGrants(registry);
  if (grants.length === 0) return [];
  const agents = params.agents ?? [];
  return grants.map((grant) => {
    const owned = agents.filter(
      (a) =>
        typeof a?._plugin === "string" && a._plugin.toLowerCase() === grant.pluginId.toLowerCase(),
    );
    const withTool = owned.find((a) =>
      (a.tools?.allow ?? []).some((t) => grant.names.includes(normalizeToolName(t))),
    );
    const plugin = registry?.plugins?.find((p) => p.id === grant.pluginId);
    return {
      pluginId: grant.pluginId,
      pluginName: (plugin?.name || grant.pluginId).trim(),
      tools: grant.names,
      agentId: (withTool ?? owned[0])?.id,
    };
  });
}
