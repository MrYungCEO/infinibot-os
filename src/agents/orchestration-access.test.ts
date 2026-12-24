import { describe, expect, it, vi, beforeEach } from "vitest";

import type { InfinibotConfig } from "../config/config.js";
import { InfinibotSchema } from "../config/zod-schema.js";
import {
  migrateOrchestrationDefaults,
  ORCHESTRATION_MIGRATION,
  ORCHESTRATION_TOOLS,
  resolveAllowedSpawnTargets,
  resolveOrchestrationGrant,
} from "./orchestration-access.js";
import {
  filterToolsByPolicy,
  resolveEffectiveToolPolicy,
  resolveSubagentToolPolicy,
} from "./pi-tools.policy.js";
import type { AnyAgentTool } from "./pi-tools.types.js";

type Run = {
  runId: string;
  childSessionKey: string;
  requesterSessionKey: string;
  startedAt?: number;
  endedAt?: number;
};
const runs: Run[] = [];
vi.mock("./subagent-registry.js", () => ({
  getSubagentRunBySessionKey: (k: string) => runs.find((r) => r.childSessionKey === k),
  listSubagentRunsForRequester: (k: string) => runs.filter((r) => r.requesterSessionKey === k),
  isSubagentRunActive: (r: Run) => r.startedAt != null && r.endedAt == null,
}));
const { checkSpawnLimits, resolveSpawnDepth } = await import("./spawn-limits.js");

const fake = (name: string) => ({ name, execute: async () => ({}) }) as unknown as AnyAgentTool;
const ALL = ["read", "kanban", "web_search", "infinitrade_market", ...ORCHESTRATION_TOOLS].map(
  fake,
);

/** What the agent can actually call: every allowlist stage the runtime applies. */
function effective(cfg: InfinibotConfig, sessionKey: string): string[] {
  const p = resolveEffectiveToolPolicy({ config: cfg, sessionKey });
  let tools = ALL;
  if (p.agentPolicy) tools = filterToolsByPolicy(tools, p.agentPolicy);
  if (p.globalPolicy) tools = filterToolsByPolicy(tools, p.globalPolicy);
  return tools.map((t) => t.name);
}

// A plugin roster agent (shape of extensions/infinitrade/agents/roster.json seeds)
// whose hand-kept allowlist predates the coder tools.
const analyst = {
  id: "infinitrade-analyst",
  name: "Infinitrade Analyst",
  _plugin: "infinitrade",
  _seedVersion: "infinitrade:infinitrade-roster-6",
  tools: { allow: ["infinitrade_market", "kanban", "sessions_spawn"] },
};

describe("default orchestration grant", () => {
  it("gives a plugin roster agent every orchestration tool on top of its allowlist", () => {
    const cfg = { agents: { list: [analyst] } } as unknown as InfinibotConfig;
    const got = effective(cfg, "agent:infinitrade-analyst:main");
    for (const t of ORCHESTRATION_TOOLS) expect(got).toContain(t);
    expect(got).toContain("infinitrade_market");
    expect(got).not.toContain("read"); // the rest of the allowlist still applies
  });

  it("covers future agents with no config entry and agents with a coding/messaging profile", () => {
    const cfg = {
      agents: { list: [{ id: "scout", tools: { profile: "messaging" } }] },
    } as unknown as InfinibotConfig;
    const p = resolveEffectiveToolPolicy({
      config: cfg,
      sessionKey: "agent:scout:main",
    });
    expect(p.profileAlsoAllow).toEqual(expect.arrayContaining(["claude_coder", "sessions_spawn"]));
    const fresh = resolveOrchestrationGrant({
      agent: undefined,
      sessionKey: "agent:new:main",
    });
    expect(fresh.names).toEqual([...ORCHESTRATION_TOOLS]);
  });

  it("respects an explicit deny (whole group or single tools)", () => {
    const whole = {
      agents: {
        list: [
          {
            ...analyst,
            tools: { ...analyst.tools, deny: ["group:orchestration"] },
          },
        ],
      },
    } as unknown as InfinibotConfig;
    const got = effective(whole, "agent:infinitrade-analyst:main");
    expect(got).not.toContain("claude_coder");
    expect(got).not.toContain("sessions_spawn"); // denied even though it was allowlisted
    const single = {
      agents: {
        list: [{ ...analyst, tools: { ...analyst.tools, deny: ["codex_coder"] } }],
      },
    } as unknown as InfinibotConfig;
    const got2 = effective(single, "agent:infinitrade-analyst:main");
    expect(got2).toContain("claude_coder");
    expect(got2).not.toContain("codex_coder");
    const off = {
      agents: {
        list: [
          {
            ...analyst,
            tools: { ...analyst.tools, orchestration: { enabled: false } },
          },
        ],
      },
    } as unknown as InfinibotConfig;
    expect(effective(off, "agent:infinitrade-analyst:main")).not.toContain("claude_coder");
  });

  it("stays off in shared rooms (Discord server, customer group chat) unless enabled", () => {
    const cfg = {
      agents: { list: [{ ...analyst }] },
    } as unknown as InfinibotConfig;
    const room = "agent:infinitrade-analyst:discord:channel:123";
    expect(effective(cfg, room)).not.toContain("claude_coder");
    expect(resolveOrchestrationGrant({ agent: analyst, sessionKey: room }).reason).toBe(
      "shared-room",
    );
    const enabled = {
      agents: {
        list: [
          {
            ...analyst,
            tools: { ...analyst.tools, orchestration: { sharedRooms: true } },
          },
        ],
      },
    } as unknown as InfinibotConfig;
    expect(effective(enabled, room)).toContain("claude_coder");
    expect(
      resolveOrchestrationGrant({
        agent: analyst,
        sessionKey: "agent:x:telegram:group:-100",
      }).names,
    ).toEqual([]);
  });

  it("a migrated allowlist (group:orchestration recorded) still stays off in shared rooms", () => {
    const migrated = migrateOrchestrationDefaults({
      agents: { list: [{ ...analyst, tools: { allow: ["kanban", "subagents_wait"] } }] },
    } as unknown as InfinibotConfig);
    expect(migrated.agents?.list?.[0]?.tools?.allow).toContain("group:orchestration");
    const room = effective(migrated, "agent:infinitrade-analyst:discord:channel:123");
    expect(room).not.toContain("claude_coder");
    expect(room).not.toContain("sessions_spawn");
    expect(room).toContain("subagents_wait"); // named one by one: kept
    expect(effective(migrated, "agent:infinitrade-analyst:main")).toContain("claude_coder");
  });

  it("is not given through the tight minimal / doc-agent profiles", () => {
    expect(
      resolveOrchestrationGrant({
        agent: { id: "d", tools: { profile: "doc-agent" } },
      }).names,
    ).toEqual([]);
  });

  it("lets sub-agents spawn (limits guard depth instead of a blanket deny)", () => {
    const deny = resolveSubagentToolPolicy({} as InfinibotConfig).deny ?? [];
    expect(deny).not.toContain("sessions_spawn");
    expect(deny).not.toContain("agents_list");
    expect(deny).toContain("gateway");
  });

  it("spawn targets default to any agent; an explicit list is kept", () => {
    expect(resolveAllowedSpawnTargets(undefined)).toEqual(["*"]);
    expect(resolveAllowedSpawnTargets(["cmo"])).toEqual(["cmo"]);
    expect(resolveAllowedSpawnTargets([])).toEqual([]);
  });
});

describe("spawn limits", () => {
  beforeEach(() => {
    runs.length = 0;
  });

  it("measures depth through the registry and refuses past maxDepth (default 3)", () => {
    runs.push(
      {
        runId: "1",
        childSessionKey: "agent:a:subagent:1",
        requesterSessionKey: "agent:main:main",
      },
      {
        runId: "2",
        childSessionKey: "agent:b:subagent:2",
        requesterSessionKey: "agent:a:subagent:1",
      },
      {
        runId: "3",
        childSessionKey: "agent:c:subagent:3",
        requesterSessionKey: "agent:b:subagent:2",
      },
    );
    expect(resolveSpawnDepth("agent:main:main")).toBe(0);
    expect(resolveSpawnDepth("agent:c:subagent:3")).toBe(3);
    expect(checkSpawnLimits({ requesterSessionKey: "agent:main:main" })).toBeNull();
    expect(checkSpawnLimits({ requesterSessionKey: "agent:b:subagent:2" })).toBeNull(); // child = 3
    const refused = checkSpawnLimits({
      requesterSessionKey: "agent:c:subagent:3",
    });
    expect(refused?.limit).toBe("depth");
    expect(refused?.status).toBe("forbidden");
    const cfg = {
      agents: { defaults: { subagents: { maxDepth: 4 } } },
    } as InfinibotConfig;
    expect(checkSpawnLimits({ cfg, requesterSessionKey: "agent:c:subagent:3" })).toBeNull();
  });

  it("survives a cycle in the lineage", () => {
    runs.push(
      {
        runId: "x",
        childSessionKey: "agent:a:subagent:x",
        requesterSessionKey: "agent:b:subagent:y",
      },
      {
        runId: "y",
        childSessionKey: "agent:b:subagent:y",
        requesterSessionKey: "agent:a:subagent:x",
      },
    );
    expect(resolveSpawnDepth("agent:a:subagent:x")).toBe(2);
  });

  it("caps concurrent runs per session (fan-out), finished runs don't count", () => {
    const parent = "agent:main:main";
    for (let i = 0; i < 12; i++) {
      runs.push({
        runId: `r${i}`,
        childSessionKey: `agent:x:subagent:${i}`,
        requesterSessionKey: parent,
        startedAt: 1,
      });
    }
    expect(checkSpawnLimits({ requesterSessionKey: parent })?.limit).toBe("fan-out");
    runs[0]!.endedAt = 2;
    expect(checkSpawnLimits({ requesterSessionKey: parent })).toBeNull();
    const cfg = {
      agents: { list: [{ id: "main", subagents: { maxChildren: 3 } }] },
    } as unknown as InfinibotConfig;
    expect(
      checkSpawnLimits({
        cfg,
        requesterSessionKey: parent,
        requesterAgentId: "main",
      })?.maxChildren,
    ).toBe(3);
  });
});

describe("migrateOrchestrationDefaults", () => {
  const cfg = () =>
    ({
      agents: {
        list: [
          analyst,
          { id: "coder", tools: { profile: "coding" } },
          {
            id: "quiet",
            tools: { allow: ["kanban"], deny: ["group:orchestration"] },
          },
          {
            id: "cmo",
            tools: { allow: ["kanban"] },
            subagents: { allowAgents: ["scriptwriter"] },
          },
        ],
      },
    }) as unknown as InfinibotConfig;

  it("records the group once per agent, opens spawn targets, and is idempotent", () => {
    const once = migrateOrchestrationDefaults(cfg());
    const byId = Object.fromEntries((once.agents?.list ?? []).map((a) => [a.id, a]));
    expect(byId["infinitrade-analyst"]?.tools?.allow).toContain("group:orchestration");
    expect(byId.coder?.tools?.allow).toBeUndefined(); // no allowlist: nothing to add
    expect(byId.quiet?.tools?.allow).toEqual(["kanban"]); // denied: left alone
    expect(byId.cmo?.subagents?.allowAgents).toEqual(["*", "scriptwriter"]);
    for (const a of once.agents?.list ?? []) expect(a._orchestration).toBe(ORCHESTRATION_MIGRATION);
    const twice = migrateOrchestrationDefaults(once);
    expect(twice).toBe(once); // unchanged object: nothing to write
    // The owner removed it afterwards: the marker keeps their choice.
    const removed = structuredClone(once);
    removed.agents!.list![0]!.tools!.allow = ["kanban"];
    expect(migrateOrchestrationDefaults(removed)).toBe(removed);
  });

  it("writes a config that still validates", () => {
    const out = migrateOrchestrationDefaults(cfg());
    const parsed = InfinibotSchema.safeParse(out);
    expect(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3))).toBe(true);
  });
});
