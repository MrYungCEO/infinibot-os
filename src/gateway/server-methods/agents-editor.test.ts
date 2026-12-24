import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// In-memory config file.
let mem: Record<string, unknown> = {};
let writes = 0;
vi.mock("../../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => structuredClone(mem),
    readConfigFileSnapshot: async () => ({ exists: true, valid: true, raw: JSON.stringify(mem) }),
    writeConfigFile: async (cfg: Record<string, unknown>) => {
      writes++;
      mem = structuredClone(cfg);
    },
  };
});

// The effective-tool preview runs the real policy resolver over a fake tool set.
const FAKE_TOOLS = [
  "read",
  "exec",
  "kanban",
  "web_search",
  "infinitrade_market",
  "claude_coder",
  "codex_coder",
  "sessions_spawn",
  "agents_list",
  "subagents_wait",
];
vi.mock("./agent-tools.js", async () => {
  const { resolveEffectiveToolPolicy, filterToolsByPolicy } =
    await import("../../agents/pi-tools.policy.js");
  const { resolveToolProfilePolicy } = await import("../../agents/tool-policy.js");
  return {
    resolveAgentToolsForSession: ({
      sessionKeyRaw,
      config,
    }: {
      sessionKeyRaw: string;
      config: never;
    }) => {
      const p = resolveEffectiveToolPolicy({ config, sessionKey: sessionKeyRaw });
      let tools = FAKE_TOOLS.map((name) => ({ name }));
      const prof = resolveToolProfilePolicy(p.profile);
      if (prof) {
        tools = filterToolsByPolicy(tools as never, {
          ...prof,
          allow: prof.allow ? [...prof.allow, ...(p.profileAlsoAllow ?? [])] : undefined,
        }) as never;
      }
      if (p.agentPolicy) tools = filterToolsByPolicy(tools as never, p.agentPolicy) as never;
      return { sessionKey: sessionKeyRaw, tools };
    },
  };
});
vi.mock("../../agents/infinibot-tools.js", () => ({
  createInfiniBotTools: () => FAKE_TOOLS.map((name) => ({ name, description: `${name} tool` })),
}));
vi.mock("../../agents/coder-install/readiness.js", () => ({
  coderReadiness: (backend: string) =>
    backend === "claude-code"
      ? { backend, usable: true, installed: true, auth: "cli-login" }
      : {
          backend,
          usable: false,
          installed: false,
          auth: "none",
          reason: `${backend} isn't installed`,
        },
}));

const mod = await import("./agents-editor.js");
const H = mod._agentsEditorHandlersForTests;

const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-editor-"));
afterAll(() => fs.rmSync(auditDir, { recursive: true, force: true }));

async function call(method: string, params: unknown) {
  let out: { ok: boolean; res: any; err: any } = { ok: false, res: undefined, err: undefined };
  await (H as any)[method]({
    params,
    respond: (ok: boolean, res: unknown, err: unknown) => {
      out = { ok, res, err };
    },
    context: {},
  });
  return out;
}

beforeEach(() => {
  fs.rmSync(path.join(auditDir, "audit.jsonl"), { force: true });
  mod._setAgentsAuditDirForTests(auditDir);
  writes = 0;
  mem = {
    agents: {
      list: [
        { id: "main", default: true, name: "Infini", tools: { profile: "owner" } },
        {
          id: "infinitrade-analyst",
          name: "Infinitrade Analyst",
          _plugin: "infinitrade",
          _seedVersion: "infinitrade:infinitrade-roster-6",
          tools: { allow: ["infinitrade_market", "kanban"] },
        },
      ],
    },
    bindings: [{ agentId: "other", match: { channel: "telegram" } }],
  };
});

describe("agents.editor", () => {
  it("get returns the raw entry, hash and the effective tools incl. orchestration", async () => {
    const r = await call("agents.editor.get", { id: "infinitrade-analyst" });
    expect(r.ok).toBe(true);
    expect(r.res.agent.id).toBe("infinitrade-analyst");
    expect(r.res.preview.tools).toEqual(
      expect.arrayContaining(["claude_coder", "sessions_spawn", "kanban"]),
    );
    expect(r.res.preview.tools).not.toContain("exec");
    expect(r.res.preview.shared.tools).not.toContain("claude_coder"); // shared room
    expect(r.res.preview.spawnTargets).toEqual(["main", "infinitrade-analyst"]);
    expect(r.res.seedManaged).toBe(true);
  });

  it("validate previews a draft without writing, and reports field errors", async () => {
    const ok = await call("agents.editor.validate", {
      id: "infinitrade-analyst",
      patch: { tools: { allow: ["kanban"], deny: ["claude_coder"] } },
    });
    expect(ok.res.ok).toBe(true);
    expect(ok.res.preview.tools).not.toContain("claude_coder");
    expect(ok.res.preview.tools).toContain("codex_coder");
    const bad = await call("agents.editor.validate", {
      id: "infinitrade-analyst",
      patch: { name: "", model: "opus", identity: { color: "red" } },
    });
    expect(bad.res.ok).toBe(false);
    const paths = bad.res.errors.map((e: { path: string }) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["name", "model", "identity.color"]));
    expect(writes).toBe(0);
  });

  it("save writes the patch, marks a seed agent customised, binds channels, logs + undoes", async () => {
    const before = await call("agents.editor.get", { id: "infinitrade-analyst" });
    const saved = await call("agents.editor.save", {
      id: "infinitrade-analyst",
      expectedHash: before.res.hash,
      patch: {
        model: { primary: "anthropic/claude-opus-5-5", fallbacks: ["openai/gpt-5.6"] },
        identity: { avatar: "data:image/png;base64,AAAA", color: "#d4af37", icon: "chart" },
        tools: { allow: ["kanban", "read"] },
        department: "Trading",
      },
      bindings: [{ match: { channel: "telegram", accountId: "default" } }],
    });
    expect(saved.ok, JSON.stringify(saved.err)).toBe(true);
    expect(saved.res.hotReloaded).toBe(true);
    expect(saved.res.preview.tools).toEqual(expect.arrayContaining(["read", "claude_coder"]));
    const a = (mem.agents as any).list[1];
    expect(a.model.primary).toBe("anthropic/claude-opus-5-5");
    expect(a._seedVersion).toBeUndefined(); // customised: roster refresh leaves it alone
    expect(a._plugin).toBe("infinitrade");
    expect((mem.bindings as any[]).filter((b) => b.agentId === "infinitrade-analyst")).toHaveLength(
      1,
    );
    expect((mem.bindings as any[]).some((b) => b.agentId === "other")).toBe(true);

    // Stale hash is refused.
    const stale = await call("agents.editor.save", {
      id: "infinitrade-analyst",
      expectedHash: before.res.hash,
      patch: { name: "X" },
    });
    expect(stale.ok).toBe(false);

    const hist = await call("agents.editor.history", { id: "infinitrade-analyst" });
    expect(hist.res.entries[0].fields).toEqual(
      expect.arrayContaining(["model", "tools", "identity"]),
    );

    const undo = await call("agents.editor.undo", { id: "infinitrade-analyst" });
    expect(undo.ok).toBe(true);
    const restored = (mem.agents as any).list.find((x: any) => x.id === "infinitrade-analyst");
    expect(restored.tools.allow).toEqual(["infinitrade_market", "kanban"]);
    expect(restored._seedVersion).toBe("infinitrade:infinitrade-roster-6");
    expect((mem.bindings as any[]).some((b) => b.agentId === "infinitrade-analyst")).toBe(false);
  });

  it("ignores fields the editor doesn't own", async () => {
    await call("agents.editor.save", {
      id: "main",
      patch: { _plugin: "x", id: "hacked", name: "Infini 2" },
    });
    const m = (mem.agents as any).list[0];
    expect(m.id).toBe("main");
    expect(m._plugin).toBeUndefined();
    expect(m.name).toBe("Infini 2");
  });

  it("creates from a template, duplicates, archives, exports, imports and deletes", async () => {
    const c = await call("agents.editor.create", { id: "scout2", template: "researcher" });
    expect(c.ok, JSON.stringify(c.err)).toBe(true);
    expect(c.res.agent.tools.allow).toContain("group:orchestration");
    const dup = await call("agents.editor.create", {
      id: "analyst-b",
      from: "infinitrade-analyst",
    });
    expect(dup.res.agent.name).toBe("Infinitrade Analyst copy");
    expect(dup.res.agent._seedVersion).toBeUndefined();
    expect((await call("agents.editor.create", { id: "scout2" })).ok).toBe(false); // exists
    expect((await call("agents.editor.create", { id: "Bad Id!" })).ok).toBe(false);

    await call("agents.editor.save", { id: "scout2", patch: { archived: true } });
    expect((mem.agents as any).list.find((a: any) => a.id === "scout2").archived).toBe(true);

    const exp = await call("agents.editor.export", { ids: ["scout2"] });
    expect(exp.res.format).toBe("infinibot.agents/v1");
    const doc = {
      agents: [
        { ...exp.res.agents[0], id: "scout3" },
        { id: "main", name: "nope" },
      ],
    };
    const imp = await call("agents.editor.import", { doc });
    expect(imp.res.results.find((r: any) => r.id === "scout3").ok).toBe(true);
    expect(imp.res.results.find((r: any) => r.id === "main").ok).toBe(false); // skipped
    expect((mem.agents as any).list.find((a: any) => a.id === "main").name).toBe("Infini");

    expect((await call("agents.editor.delete", { id: "main" })).ok).toBe(false); // default agent
    expect((await call("agents.editor.delete", { id: "scout3" })).ok).toBe(true);
    expect((mem.agents as any).list.some((a: any) => a.id === "scout3")).toBe(false);
  });

  it("bulk applies a tool group / deny / brain to many agents", async () => {
    await call("agents.editor.create", { id: "w1", template: "writer" });
    const r = await call("agents.editor.bulk", {
      ids: ["infinitrade-analyst", "w1"],
      op: {
        addTools: ["web_search"],
        denyTools: ["codex_coder"],
        model: "anthropic/claude-sonnet-5-5",
      },
    });
    expect(r.res.ok).toBe(true);
    for (const id of ["infinitrade-analyst", "w1"]) {
      const a = (mem.agents as any).list.find((x: any) => x.id === id);
      expect(a.tools.allow).toContain("web_search");
      expect(a.tools.deny).toContain("codex_coder");
      expect(a.model.primary).toBe("anthropic/claude-sonnet-5-5");
    }
  });

  it("catalog lists tools by category, presets, templates and CLI readiness with a Connect hint", async () => {
    const r = await call("agents.editor.catalog", {});
    expect(r.res.groups["group:orchestration"]).toContain("claude_coder");
    expect(r.res.tools.find((t: any) => t.name === "claude_coder").category).toBe("orchestration");
    expect(Object.keys(r.res.presets)).toEqual(
      expect.arrayContaining(["owner", "standard", "read-only"]),
    );
    expect(r.res.templates.length).toBeGreaterThan(3);
    const codex = r.res.cliCoders.find((c: any) => c.backend === "codex");
    expect(codex.ready).toBe(false);
    expect(codex.connect).toContain('offer_setup {kind:"connection", id:"coders"}');
    expect(r.res.cliCoders.find((c: any) => c.backend === "claude-code").ready).toBe(true);
  });
});
