import { afterEach, describe, expect, it } from "vitest";

import { ORCHESTRATION_TOOLS } from "../agents/orchestration-access.js";
import type { InfinibotConfig } from "../config/config.js";
import { filterToolsByPolicy, resolveEffectiveToolPolicy } from "../agents/pi-tools.policy.js";
import { resolveToolProfilePolicy } from "../agents/tool-policy.js";
import { buildAgentSystemPrompt, buildPluginDelegationSection } from "../agents/system-prompt.js";
import type { AnyAgentTool } from "../agents/pi-tools.types.js";
import {
  listPluginChatGrants,
  resolvePluginChatGrantsForAgent,
  resolvePluginSpecialistHints,
} from "./chat-grants.js";
import type { PluginRegistry } from "./registry.js";

const createEmptyPluginRegistry = () =>
  ({ tools: [], plugins: [], mediaProviders: [] }) as unknown as PluginRegistry;
import { setActivePluginRegistry } from "./runtime.js";

const IT = ["infinitrade_market", "infinitrade_panel", "infinitrade_copier"];

function registry(
  over: Partial<{ chatAgents: boolean; optionalOrder: boolean; pluginId: string }> = {},
) {
  const reg = createEmptyPluginRegistry() as PluginRegistry;
  const pluginId = over.pluginId ?? "infinitrade";
  const push = (names: string[], opts: { optional?: boolean; chatAgents?: boolean }) =>
    reg.tools.push({
      pluginId,
      factory: () => null,
      names,
      optional: opts.optional === true,
      ...(opts.chatAgents ? { chatAgents: true } : {}),
      source: "test",
    });
  push(["infinitrade_market"], { chatAgents: over.chatAgents ?? true });
  push(["infinitrade_panel"], { chatAgents: over.chatAgents ?? true });
  push(["infinitrade_copier"], { chatAgents: over.chatAgents ?? true });
  push(["infinitrade_order"], { optional: true, chatAgents: true });
  reg.plugins.push({ id: pluginId, name: "Infinitrade" } as PluginRegistry["plugins"][number]);
  return reg;
}

function cfg(list: unknown[], tools: Record<string, unknown> = {}): InfinibotConfig {
  return { agents: { list }, tools } as unknown as InfinibotConfig;
}

const fakeTool = (name: string) => ({ name }) as unknown as AnyAgentTool;
const ALL_TOOLS = [
  "read",
  "exec",
  "sessions_spawn",
  "memory_search",
  "web_search",
  ...IT,
  "infinitrade_order",
].map(fakeTool);

/** Same stage order as pi-tools.ts: profile (+alsoAllow), then the agent's own allowlist. */
function toolsFor(config: InfinibotConfig, agentId: string): string[] {
  const p = resolveEffectiveToolPolicy({ config, sessionKey: `agent:${agentId}:main` });
  let tools = ALL_TOOLS;
  const profile = resolveToolProfilePolicy(p.profile);
  if (profile) {
    const allow =
      profile.allow && p.profileAlsoAllow
        ? [...profile.allow, ...p.profileAlsoAllow]
        : profile.allow;
    tools = filterToolsByPolicy(tools, { ...profile, allow });
  }
  if (p.agentPolicy) tools = filterToolsByPolicy(tools, p.agentPolicy);
  // Orchestration tools are granted to every agent (orchestration-access.test.ts).
  return tools.map((t) => t.name).filter((n) => !ORCHESTRATION_TOOLS.includes(n));
}

afterEach(() => setActivePluginRegistry(createEmptyPluginRegistry() as PluginRegistry));

describe("plugin tools reach the user's primary chat agents", () => {
  it("lists only flagged, non-optional tools (order placement is never auto-granted)", () => {
    expect(listPluginChatGrants(registry())).toEqual([{ pluginId: "infinitrade", names: IT }]);
  });

  it("first-party fallback: an installed Infinitrade build without the flag still grants", () => {
    expect(listPluginChatGrants(registry({ chatAgents: false }))[0]?.names).toEqual(IT);
    // …but an unknown third-party plugin without the flag grants nothing.
    expect(listPluginChatGrants(registry({ chatAgents: false, pluginId: "other" }))).toEqual([]);
  });

  it("an agent with an explicit allowlist that predates the plugin gets the tools", () => {
    setActivePluginRegistry(registry());
    const config = cfg([
      { id: "main", tools: { allow: ["read", "sessions_spawn", "memory_search"] } },
    ]);
    const got = toolsFor(config, "main");
    expect(got).toEqual(expect.arrayContaining(IT));
    expect(got).not.toContain("infinitrade_order");
    expect(got).not.toContain("exec"); // the rest of the allowlist is untouched
  });

  it("coding-profile agents (Telegram DMs route to coder) get them through alsoAllow", () => {
    setActivePluginRegistry(registry());
    const config = cfg(
      [{ id: "coder", tools: { profile: "coding", deny: ["canvas", "gateway"] } }],
      {
        alsoAllow: ["sessions_spawn"],
      },
    );
    const got = toolsFor(config, "coder");
    expect(got).toEqual(expect.arrayContaining([...IT, "read", "exec"]));
  });

  it("no plugin installed / disabled → nothing is granted", () => {
    setActivePluginRegistry(createEmptyPluginRegistry() as PluginRegistry);
    const config = cfg([{ id: "main", tools: { allow: ["read"] } }]);
    expect(toolsFor(config, "main")).toEqual(["read"]);
  });

  it.each([
    ["the tool name", ["infinitrade_copier"], ["infinitrade_market", "infinitrade_panel"]],
    ["the plugin id", ["infinitrade"], []],
    ["group:plugins", ["group:plugins"], []],
  ])("an explicit deny of %s is respected", (_label, deny, expected) => {
    setActivePluginRegistry(registry());
    const config = cfg([{ id: "main", tools: { allow: ["read"], deny } }]);
    expect(toolsFor(config, "main").filter((t) => t.startsWith("infinitrade"))).toEqual(expected);
  });

  it("a global deny is respected too", () => {
    setActivePluginRegistry(registry());
    const config = cfg([{ id: "main", tools: { allow: ["read"] } }], {
      deny: ["infinitrade_copier"],
    });
    expect(
      resolvePluginChatGrantsForAgent({
        agent: { id: "main", tools: { allow: ["read"] } },
        globalDeny: ["infinitrade_copier"],
      }),
    ).toEqual(["infinitrade_market", "infinitrade_panel"]);
    expect(toolsFor(config, "main")).not.toContain("infinitrade_copier");
  });

  it("read-only agents and other plugins' specialists are left alone", () => {
    setActivePluginRegistry(registry());
    const config = cfg([
      { id: "qa", tools: { allow: ["read"], deny: ["write", "edit"] } },
      { id: "scriptwriter", _plugin: "content-studio", tools: { allow: ["read"] } },
      { id: "infinitrade-analyst", _plugin: "infinitrade", tools: { allow: ["read", ...IT] } },
    ]);
    expect(toolsFor(config, "qa")).toEqual(["read"]);
    expect(toolsFor(config, "scriptwriter")).toEqual(["read"]);
    expect(toolsFor(config, "infinitrade-analyst")).toEqual(["read", ...IT]);
  });
});

describe("fallback: delegate instead of refusing", () => {
  const agents = [
    { id: "main", tools: { allow: ["read"] } },
    { id: "infinitrade-analyst", _plugin: "infinitrade", tools: { allow: IT } },
  ];

  it("names the plugin's specialist agent for the tools this agent lacks", () => {
    const hints = resolvePluginSpecialistHints({ agents, registry: registry() });
    expect(hints).toEqual([
      {
        pluginId: "infinitrade",
        pluginName: "Infinitrade",
        tools: IT,
        agentId: "infinitrade-analyst",
      },
    ]);
    const text = buildPluginDelegationSection({
      toolNames: ["read"],
      hints,
      agentId: "acme-ceo",
    }).join("\n");
    expect(text).toContain('sessions_spawn({ agentId: "infinitrade-analyst"');
    expect(text).toContain("infinitrade_copier");
    expect(text).toMatch(/never tell the user they don't have access/i);
  });

  it("says nothing when the agent already has the tools (or is the specialist)", () => {
    const hints = resolvePluginSpecialistHints({ agents, registry: registry() });
    expect(buildPluginDelegationSection({ toolNames: IT, hints, agentId: "main" })).toEqual([]);
    expect(
      buildPluginDelegationSection({ toolNames: [], hints, agentId: "infinitrade-analyst" }),
    ).toEqual([]);
  });

  it("is in the prompt for agents with their own systemPrompt (main, managers) too", () => {
    const hints = resolvePluginSpecialistHints({ agents, registry: registry() });
    const prompt = buildAgentSystemPrompt({
      workspaceDir: "/tmp",
      toolNames: ["read"],
      customSystemPrompt: "You are the Acme CEO.",
      pluginSpecialists: hints,
      runtimeInfo: { agentId: "acme-ceo" },
    });
    expect(prompt).toContain("You are the Acme CEO.");
    expect(prompt).toContain('agentId: "infinitrade-analyst"');
  });

  it("the default prompt never tells agents to blame the user's access", () => {
    const prompt = buildAgentSystemPrompt({
      workspaceDir: "/tmp",
      toolNames: ["read"],
      pluginSpecialists: [],
    });
    expect(prompt).toContain("never that the user lacks access or permission");
    expect(prompt).not.toContain("say so plainly in one sentence");
  });
});
