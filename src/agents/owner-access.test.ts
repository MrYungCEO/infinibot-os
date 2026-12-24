import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  _resetApprovalRegistry,
  getApprovalRequest,
  resolveApprovalRequest,
} from "../autonomy/approval-registry.js";
import type { InfinibotConfig } from "../config/config.js";
import { applyOwnerAccessDefault, seedStandardAgents } from "./standard-roster.js";
import {
  applyOwnerGates,
  checkOwnerGate,
  isOwnerAccessSession,
  isSharedSessionKey,
  ownerGateReason,
  resetOwnerGatesForTests,
} from "./owner-access.js";
import { filterToolsByPolicy, resolveEffectiveToolPolicy } from "./pi-tools.policy.js";
import type { AnyAgentTool } from "./pi-tools.types.js";
import { buildAgentSystemPrompt } from "./system-prompt.js";
import { InfinibotSchema } from "../config/zod-schema.js";

beforeEach(() => {
  _resetApprovalRegistry();
  resetOwnerGatesForTests();
});
afterEach(() => _resetApprovalRegistry());

const fake = (name: string) =>
  ({
    name,
    execute: async () => ({ content: [{ type: "text", text: `ran ${name}` }] }),
  }) as unknown as AnyAgentTool;
// "brand_new_plugin_tool" stands for a plugin installed after the allowlist was written.
const ALL = [
  "read",
  "exec",
  "gateway",
  "cron",
  "kanban",
  "infinitrade_copier",
  "brand_new_plugin_tool",
].map(fake);

function cfg(list: unknown[]): InfinibotConfig {
  return { agents: { list } } as unknown as InfinibotConfig;
}
function toolsFor(config: InfinibotConfig, sessionKey: string): string[] {
  const p = resolveEffectiveToolPolicy({ config, sessionKey });
  return (p.agentPolicy ? filterToolsByPolicy(ALL, p.agentPolicy) : ALL).map((t) => t.name);
}

const approveAsOwner = (id: string) =>
  resolveApprovalRequest(id, {
    action: "approve",
    by: "@owner",
    via: "ui",
    actor: { kind: "rpc", clientMode: "ui" },
  });

describe("owner full access (tools.profile: owner)", () => {
  const owner = cfg([
    { id: "main", tools: { profile: "owner", allow: ["read", "kanban"], deny: ["exec"] } },
  ]);

  it("every registered tool, incl. a plugin installed later; the agent's deny still wins", () => {
    const got = toolsFor(owner, "agent:main:main");
    expect(got).toEqual([
      "read",
      "gateway",
      "cron",
      "kanban",
      "infinitrade_copier",
      "brand_new_plugin_tool",
    ]);
    expect(
      resolveEffectiveToolPolicy({ config: owner, sessionKey: "agent:main:main" }).ownerAccess,
    ).toBe(true);
  });

  it("voice / web chat / owner DM / sub-agent sessions count as the owner's own", () => {
    for (const key of [
      "agent:main:contact",
      "agent:main:voice",
      "agent:main:telegram:dm:123456789",
      "agent:main:subagent:abc",
    ]) {
      expect(isOwnerAccessSession("owner", key), key).toBe(true);
    }
  });

  it("group chats and public channels fall back to the old allowlist", () => {
    for (const key of ["agent:main:discord:channel:123", "agent:main:telegram:group:-100987"]) {
      expect(isSharedSessionKey(key), key).toBe(true);
      expect(toolsFor(owner, key)).toEqual(["read", "kanban"]);
      expect(resolveEffectiveToolPolicy({ config: owner, sessionKey: key }).ownerAccess).toBe(
        false,
      );
    }
  });

  it("specialist agents keep their restricted policies", () => {
    const c = cfg([
      { id: "coder", tools: { profile: "coding" } },
      { id: "qa", tools: { allow: ["read"], deny: ["write", "edit"] } },
    ]);
    expect(
      resolveEffectiveToolPolicy({ config: c, sessionKey: "agent:coder:main" }).ownerAccess,
    ).toBe(false);
    expect(toolsFor(c, "agent:qa:main")).toEqual(["read"]);
  });

  it("the config schema accepts the owner profile and the migration marker", () => {
    const res = InfinibotSchema.safeParse({
      agents: {
        list: [
          { id: "main", tools: { profile: "owner", allow: ["read"] }, _ownerAccess: "2026-11-12" },
        ],
      },
    });
    expect(res.success, JSON.stringify(res.error?.issues)).toBe(true);
  });
});

describe("risky actions → approval, never a refusal", () => {
  it.each([
    ["gateway", { action: "restart" }],
    ["gateway", { action: "config.patch", raw: "{}" }],
    ["cron", { action: "remove", jobId: "x" }],
    ["kanban", { action: "delete_task", taskId: "t1" }],
    ["message", { action: "send", targets: ["a", "b", "c", "d", "e", "f"] }],
  ])("%s %j needs the owner's OK", (tool, args) => {
    expect(ownerGateReason(tool, args)).toBeTruthy();
  });

  it.each([
    ["gateway", { action: "config.get" }],
    ["cron", { action: "list" }],
    ["kanban", { action: "update_task", taskId: "t1", status: "done" }],
    // The copier runs its own approval card (risk-up, typed LIVE phrase).
    ["infinitrade_copier", { action: "sources_remove", sourceId: "s1" }],
    ["infinitrade_copier", { action: "settings_set", patch: { maxOpenTrades: 9 } }],
  ])("%s %j runs straight away", (tool, args) => {
    expect(ownerGateReason(tool, args)).toBeNull();
  });

  it("held → approved → the identical call runs once; then it asks again", async () => {
    const [gateway] = applyOwnerGates([fake("gateway")], {
      sessionKey: "agent:main:main",
      agentId: "main",
    });
    const parse = async () => {
      const r = (await gateway!.execute("t", { action: "restart" } as never)) as {
        content: Array<{ text: string }>;
      };
      const text = r.content[0]!.text;
      return text.startsWith("{") ? (JSON.parse(text) as Record<string, any>) : text;
    };
    const first = (await parse()) as Record<string, any>;
    expect(first.status).toBe("approval_required");
    expect(first.instruction).toMatch(/not a refusal/i);
    expect(getApprovalRequest(first.approvalId)?.status).toBe("pending");
    expect(((await parse()) as Record<string, any>).status).toBe("pending");

    expect(approveAsOwner(first.approvalId).ok).toBe(true);
    expect(await parse()).toBe("ran gateway");
    expect(((await parse()) as Record<string, any>).status).toBe("approval_required");
  });

  it("a declined request is reported, not run", () => {
    const first = checkOwnerGate({
      toolName: "cron",
      args: { action: "remove", jobId: "j" },
      agentId: "main",
    })!;
    resolveApprovalRequest(first.approvalId, {
      action: "deny",
      via: "ui",
      actor: { kind: "rpc", clientMode: "ui" },
    });
    const again = checkOwnerGate({
      toolName: "cron",
      args: { action: "remove", jobId: "j" },
      agentId: "main",
    })!;
    expect(again.status).toBe("denied");
  });

  it("an approval covers only the exact call it was asked for", () => {
    const a = checkOwnerGate({
      toolName: "cron",
      args: { action: "remove", jobId: "a" },
      agentId: "main",
    })!;
    approveAsOwner(a.approvalId);
    expect(
      checkOwnerGate({ toolName: "cron", args: { action: "remove", jobId: "b" }, agentId: "main" })
        ?.status,
    ).toBe("approval_required");
    expect(
      checkOwnerGate({ toolName: "cron", args: { action: "remove", jobId: "a" }, agentId: "main" }),
    ).toBeNull();
  });
});

describe("default for new installs + migration for existing configs", () => {
  it("a fresh install's main agent gets owner access", () => {
    const c = seedStandardAgents({} as InfinibotConfig);
    const main = (c.agents?.list ?? []).find((a) => a.id === "main") as Record<string, any>;
    expect(main.tools.profile).toBe("owner");
    expect(main._ownerAccess).toBe("2026-11-12");
    const coder = (c.agents?.list ?? []).find((a) => a.id === "coder") as Record<string, any>;
    expect(coder?.tools?.profile).not.toBe("owner");
  });

  it("an existing main with a hand-kept allowlist is migrated once and keeps the list as fallback", () => {
    const list = [{ id: "main", systemPrompt: "custom", tools: { allow: ["read"] } }];
    const out = applyOwnerAccessDefault(list);
    expect(out[0]).toMatchObject({
      tools: { profile: "owner", allow: ["read"] },
      _ownerAccess: "2026-11-12",
    });
  });

  it("the owner's choice to switch it off is kept (runs once)", () => {
    const list = [{ id: "main", tools: { allow: ["read"] }, _ownerAccess: "2026-11-12" }];
    expect(applyOwnerAccessDefault(list)).toBe(list);
  });

  it("a primary agent with its own profile is left alone (marker only)", () => {
    const out = applyOwnerAccessDefault([{ id: "main", tools: { profile: "coding" } }]);
    expect(out[0]).toMatchObject({ tools: { profile: "coding" }, _ownerAccess: "2026-11-12" });
  });
});

describe("prompt", () => {
  it("owner agents are told they have access and how approvals work (custom prompt too)", () => {
    const p = buildAgentSystemPrompt({
      workspaceDir: "/tmp",
      customSystemPrompt: "You are Acme CEO.",
      ownerAccess: true,
      pluginSpecialists: [],
    });
    expect(p).toContain("FULL access to InfiniBot");
    expect(p).toContain("approval_required");
    expect(p).toContain("offer_setup");
  });
  it("non-owner agents get no owner section", () => {
    const p = buildAgentSystemPrompt({
      workspaceDir: "/tmp",
      customSystemPrompt: "You are QA.",
      pluginSpecialists: [],
    });
    expect(p).not.toContain("FULL access");
  });
});
