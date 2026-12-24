import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  _resetApprovalRegistry,
  getApprovalRequest,
  resolveApprovalRequest,
} from "../../autonomy/approval-registry.js";
import { transferHandlers } from "../../gateway/server-methods/transfer.js";
import { agentSecretRef, setAgentSecret } from "../agent-secret-store.js";
import { SELF_GATED_TOOLS } from "../owner-access.js";
import { buildAgentSystemPrompt } from "../system-prompt.js";
import { TOOL_GROUPS } from "../tool-policy.js";
import {
  adviseOnReport,
  createInstanceTransferTool,
  InstanceTransferSchema,
  resetInstanceTransferApprovalsForTests,
  resolveComponents,
  TRANSFER_ACTIONS,
  type TransferGatewayCall,
} from "./instance-transfer-tool.js";

const PASS = "zebra-quantum-orchard-1115";
const SESSION = "agent:main:main";

type Call = { method: string; params: Record<string, unknown> };

let tmp: string;
const savedEnv = { state: process.env.INFINIBOT_STATE_DIR, home: process.env.HOME };

function useInstance(dir: string, home: string) {
  process.env.INFINIBOT_STATE_DIR = dir;
  process.env.HOME = home;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ib-xfer-tool-"));
  _resetApprovalRegistry();
  resetInstanceTransferApprovalsForTests();
});
afterEach(() => {
  _resetApprovalRegistry();
  if (savedEnv.state === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = savedEnv.state;
  if (savedEnv.home === undefined) delete process.env.HOME;
  else process.env.HOME = savedEnv.home;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const approve = (id: string) =>
  resolveApprovalRequest(id, {
    action: "approve",
    by: "@owner",
    via: "ui",
    actor: { kind: "rpc", clientMode: "ui" },
  });
const deny = (id: string) =>
  resolveApprovalRequest(id, {
    action: "deny",
    by: "@owner",
    via: "ui",
    actor: { kind: "rpc", clientMode: "ui" },
  });

function textOf(res: unknown): string {
  return ((res as { content: { text: string }[] }).content ?? []).map((c) => c.text).join("\n");
}
function detailsOf(res: unknown): Record<string, unknown> {
  return (res as { details: Record<string, unknown> }).details;
}

/** A fake gateway: records calls; jobs finish immediately with canned results. */
function fakeGateway(over: Partial<Record<string, (p: Record<string, unknown>) => unknown>> = {}) {
  const calls: Call[] = [];
  const jobs = new Map<string, Record<string, unknown>>();
  let n = 0;
  const startJob = (kind: string, result: unknown) => {
    const id = `${kind}-${++n}`;
    jobs.set(id, { id, kind, status: "done", phase: "done", result });
    return { jobId: id };
  };
  const manifest = {
    components: [
      { id: "config", label: "Settings", class: "must", included: true, files: 1, bytes: 900 },
      { id: "notes", label: "Notes", class: "must", included: true, files: 3, bytes: 4096 },
    ],
    totals: { files: 4, bytes: 4996 },
    secrets: { encrypted: true, files: 2, configSecrets: 3 },
    channels: [{ id: "telegram", enabled: true, hasToken: true }],
    plugins: [],
    infinitrade: { present: true, routes: 2, strategies: 1, armedOnSource: 1 },
    skipped: { machine: { logs: { files: 10, bytes: 1_000_000 } } },
    uncovered: [],
    warnings: [],
  };
  const report = (dryRun: boolean) => ({
    importId: "imp-test-1",
    ok: true,
    complete: true,
    dryRun,
    source: { infinibotVersion: "2026.11.19", platform: "linux", instanceKind: "local" },
    checks: [{ id: "integrity", label: "Integrity", status: "ok", detail: "" }],
    components: [{ id: "notes", label: "Notes", mode: "merge", expected: 3, status: "ok" }],
    channels: [{ id: "telegram", mode: "copy", enabledOnTarget: false, note: "" }],
    plugins: [],
    infinitrade: { present: true, disarmedFlags: 1, armedOnTarget: 0 },
  });
  const handlers: Record<string, (p: Record<string, unknown>) => unknown> = {
    "transfer.inventory": () => manifest,
    "transfer.export": () =>
      startJob("export", {
        file: "infinibot-x.ibbundle",
        bytes: 1234,
        download: "/backup/transfer/download/infinibot-x.ibbundle",
        manifest,
      }),
    "transfer.import.inspect": () => startJob("import", report(true)),
    "transfer.import.apply": () => startJob("import", report(false)),
    "transfer.send": () =>
      startJob("send", { target: "x", bytes: 1, report: report(false), channelsReleased: [] }),
    "transfer.probe": () => ({
      ok: true,
      picked: { url: "http://100.64.0.2:18799" },
      results: [],
      advice: [],
      message: "Connected",
    }),
    "transfer.pair.create": () => ({
      code: "IBX-CODE-123",
      pairing: { id: "pair-1", expiresAt: "2026-11-15T23:00:00Z" },
      addresses: [{ url: "http://100.64.0.2:18799" }],
      localAddresses: [{ url: "http://127.0.0.1:18799" }],
      warnings: [],
    }),
    "transfer.imports.list": () => ({
      imports: [{ importId: "imp-test-1", ok: true, rolledBack: false, source: {} }],
    }),
    "transfer.rollback": () => ({ restored: 3, removed: 1 }),
    "transfer.jobs.get": (p) => ({ job: jobs.get(String(p.id)) }),
    ...over,
  };
  const call: TransferGatewayCall = async (method, params) => {
    calls.push({ method, params });
    const h = handlers[method];
    if (!h) throw new Error(`unexpected ${method}`);
    return h(params);
  };
  return { call, calls, jobs };
}

function tool(gw: ReturnType<typeof fakeGateway>, sessionKey = SESSION) {
  return createInstanceTransferTool(
    { agentSessionKey: sessionKey, agentId: "main" },
    {
      call: gw.call,
      pollMs: 1,
      stateDir: () => path.join(tmp, "state"),
      baseUrl: () => "http://gw",
    },
  );
}

describe("instance_transfer schema", () => {
  it("is a flat object with every action and no passphrase field", () => {
    const schema = InstanceTransferSchema as unknown as {
      type: string;
      properties: Record<string, { enum?: string[] }>;
      anyOf?: unknown;
      oneOf?: unknown;
    };
    expect(schema.type).toBe("object");
    expect(schema.anyOf).toBeUndefined();
    expect(schema.oneOf).toBeUndefined();
    expect(schema.properties.action.enum).toEqual([...TRANSFER_ACTIONS]);
    expect(TRANSFER_ACTIONS).toEqual([
      "inventory",
      "export",
      "import_inspect",
      "import_apply",
      "receive",
      "send",
      "status",
      "undo",
      "use_incoming",
      "fix_logins",
      "guide",
    ]);
    expect(schema.properties.passphrase).toBeUndefined();
    expect(schema.properties.passphraseRef).toBeDefined();
  });

  it("is in the orchestration group (every direct chat agent), self-gated, and in the prompt", () => {
    expect(TOOL_GROUPS["group:orchestration"]).toContain("instance_transfer");
    expect(SELF_GATED_TOOLS.has("instance_transfer")).toBe(true);
    const prompt = buildAgentSystemPrompt({
      workspaceDir: "/tmp/ws",
      toolNames: ["instance_transfer", "request_secret"],
    } as Parameters<typeof buildAgentSystemPrompt>[0]);
    expect(prompt).toContain("instance_transfer");
    expect(prompt).toMatch(/move, transfer, migrate/);
    expect(prompt).toContain("request_secret");
  });

  it("resolves presets + exclude", () => {
    expect(resolveComponents({})).toContain("plugin-data");
    expect(resolveComponents({ exclude: ["plugin-data"] })).not.toContain("plugin-data");
    expect(resolveComponents({ preset: "settings-only" })).toEqual([
      "config",
      "plugins",
      "mcp",
      "skills",
      "secrets",
    ]);
    expect(() => resolveComponents({ components: ["nope"] })).toThrow(/unknown component/);
  });
});

describe("instance_transfer safety", () => {
  it("refuses in shared rooms (groups / public channels) for every action", async () => {
    const gw = fakeGateway();
    const t = tool(gw, "agent:main:discord:channel:123");
    for (const action of TRANSFER_ACTIONS) {
      const d = detailsOf(await t.execute("c", { action }));
      expect(d.status).toBe("unavailable_here");
    }
    expect(gw.calls).toEqual([]);
  });

  it("import_apply needs an approval; one approval runs exactly one identical call", async () => {
    const gw = fakeGateway();
    const state = path.join(tmp, "state");
    fs.mkdirSync(path.join(state, "transfer", "uploads"), { recursive: true });
    fs.writeFileSync(path.join(state, "transfer", "uploads", "b.ibbundle"), "x");
    const t = tool(gw);
    const args = { action: "import_apply", file: "b.ibbundle", channels: { telegram: "copy" } };

    const first = detailsOf(await t.execute("c1", args));
    expect(first.status).toBe("approval_required");
    expect(String(first.plan)).toMatch(/Notes/);
    expect(String(first.plan)).toMatch(/DISARMED/);
    expect(String(first.plan)).toMatch(/undo/i);
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.import.apply");
    const rec = getApprovalRequest(String(first.approvalId));
    expect(rec?.risk).toBe("critical");
    expect(rec?.details).toMatch(/COPY: arrives turned OFF/);

    // Still pending → no apply, and no second dry run either.
    const inspectsBefore = gw.calls.filter((c) => c.method === "transfer.import.inspect").length;
    expect(detailsOf(await t.execute("c2", args)).status).toBe("pending");
    expect(gw.calls.filter((c) => c.method === "transfer.import.inspect").length).toBe(
      inspectsBefore,
    );

    approve(String(first.approvalId));
    const ran = detailsOf(await t.execute("c3", { ...args, approvalId: first.approvalId }));
    expect(ran.status).toBe("ok");
    expect(ran.importId).toBe("imp-test-1");
    expect(gw.calls.filter((c) => c.method === "transfer.import.apply")).toHaveLength(1);

    // The approval was one-shot: the same call again asks again.
    const again = detailsOf(await t.execute("c4", { ...args, approvalId: first.approvalId }));
    expect(again.status).toBe("approval_required");
    expect(gw.calls.filter((c) => c.method === "transfer.import.apply")).toHaveLength(1);
  });

  it("an approval for different arguments does not unlock the call", async () => {
    const gw = fakeGateway();
    const state = path.join(tmp, "state");
    fs.mkdirSync(path.join(state, "transfer", "uploads"), { recursive: true });
    fs.writeFileSync(path.join(state, "transfer", "uploads", "b.ibbundle"), "x");
    const t = tool(gw);
    const first = detailsOf(await t.execute("c1", { action: "import_apply", file: "b.ibbundle" }));
    approve(String(first.approvalId));
    const other = detailsOf(
      await t.execute("c2", {
        action: "import_apply",
        file: "b.ibbundle",
        modes: { config: "replace" },
        approvalId: first.approvalId,
      }),
    );
    expect(other.status).toBe("approval_required");
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.import.apply");
  });

  it("send needs an approval (plan shows channels + size); denied = not sent", async () => {
    const gw = fakeGateway();
    const t = tool(gw);
    const args = { action: "send", code: "IBX-CODE-123", channels: { telegram: "move" } };
    const first = detailsOf(await t.execute("c1", args));
    expect(first.status).toBe("approval_required");
    expect(String(first.plan)).toMatch(/telegram: MOVE/);
    expect(String(first.plan)).toMatch(/100\.64\.0\.2/);
    deny(String(first.approvalId));
    const declined = detailsOf(await t.execute("c2", args));
    expect(declined.status).toBe("denied");
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.send");

    const second = detailsOf(await t.execute("c3", args));
    expect(second.status).toBe("approval_required");
    approve(String(second.approvalId));
    const sent = detailsOf(await t.execute("c4", args));
    expect(sent.status).toBe("ok");
    expect(gw.calls.filter((c) => c.method === "transfer.send")).toHaveLength(1);
    expect(gw.calls.find((c) => c.method === "transfer.send")?.params.channels).toEqual({
      telegram: "move",
    });
  });

  it("send to an unreachable code returns the probe advice and asks nothing", async () => {
    const gw = fakeGateway({
      "transfer.probe": () => ({
        ok: false,
        results: [],
        advice: ["Turn on Tailscale on both machines"],
        message: "can't reach",
      }),
    });
    const d = detailsOf(await tool(gw).execute("c", { action: "send", code: "IBX" }));
    expect(d.status).toBe("unreachable");
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.send");
  });

  it("undo needs an approval", async () => {
    const gw = fakeGateway();
    const t = tool(gw);
    const first = detailsOf(await t.execute("c1", { action: "undo", importId: "imp-test-1" }));
    expect(first.status).toBe("approval_required");
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.rollback");
    approve(String(first.approvalId));
    const done = detailsOf(await t.execute("c2", { action: "undo", importId: "imp-test-1" }));
    expect(done.status).toBe("ok");
    expect(gw.calls.filter((c) => c.method === "transfer.rollback")).toHaveLength(1);
  });

  it("use_incoming needs an approval and re-applies the kept plugin data; receive passes its modes", async () => {
    const gw = fakeGateway({
      "transfer.import.kept": () => ({
        keptPluginData: [
          {
            pluginId: "infinitrade",
            files: [
              { rel: "plugin-data/infinitrade/copier/settings.json", how: "kept", reason: "x" },
            ],
          },
        ],
      }),
      "transfer.import.useIncoming": () => ({
        ok: true,
        importId: "imp-use-1",
        applied: [{ pluginId: "infinitrade", rel: "plugin-data/infinitrade/copier/settings.json" }],
      }),
    });
    const t = tool(gw);
    const args = { action: "use_incoming", importId: "imp-test-1", pluginId: "infinitrade" };
    const first = detailsOf(await t.execute("c1", args));
    expect(first.status).toBe("approval_required");
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.import.useIncoming");
    approve(String(first.approvalId));
    const done = detailsOf(await t.execute("c2", args));
    expect(done.status).toBe("ok");
    const call = gw.calls.find((c) => c.method === "transfer.import.useIncoming");
    expect(call?.params).toMatchObject({ importId: "imp-test-1", pluginId: "infinitrade" });
    await t.execute("c3", { action: "receive", modes: { "plugin-data": "replace" } });
    expect(gw.calls.find((c) => c.method === "transfer.pair.create")?.params).toMatchObject({
      modes: { "plugin-data": "replace" },
    });
  });

  it("inventory / export / inspect / receive run without an approval", async () => {
    const gw = fakeGateway();
    const t = tool(gw);
    expect(detailsOf(await t.execute("c", { action: "inventory" })).status).toBe("ok");
    expect(detailsOf(await t.execute("c", { action: "export", dryRun: true })).nothingWritten).toBe(
      true,
    );
    const rx = detailsOf(await t.execute("c", { action: "receive" }));
    expect(rx.code).toBe("IBX-CODE-123");
    expect(rx.addresses).toEqual(["http://100.64.0.2:18799"]);
    expect((rx.testConnection as { ok: boolean }).ok).toBe(true);
    expect(gw.calls.map((c) => c.method)).not.toContain("transfer.export");
  });

  it("receive: probing its own code counts the self answers as reachable", async () => {
    const gw = fakeGateway({
      "transfer.probe": () => ({
        ok: false,
        picked: null,
        results: [
          {
            url: "http://100.64.0.2:18799",
            scope: "remote",
            outcome: "self",
            detail: "this instance",
          },
          { url: "http://127.0.0.1:18789", scope: "local", outcome: "self", detail: "" },
        ],
        advice: ["made on this InfiniBot"],
        message: "This code was made on this InfiniBot",
      }),
    });
    const rx = detailsOf(await tool(gw).execute("c", { action: "receive" }));
    const tc = rx.testConnection as { ok: boolean; answeringHere: string[]; message: string };
    expect(tc.ok).toBe(true);
    expect(tc.answeringHere).toEqual(["http://100.64.0.2:18799"]);
    expect(tc.message).toMatch(/answers on/);
  });

  it("refuses a raw passphrase argument and never echoes it", async () => {
    const gw = fakeGateway();
    const res = await tool(gw).execute("c", { action: "export", passphrase: PASS });
    expect(detailsOf(res).error).toBe("passphrase_in_arguments");
    expect(textOf(res)).not.toContain(PASS);
    expect(gw.calls).toEqual([]);
  });

  it("the passphrase from request_secret reaches the gateway but never the tool output", async () => {
    const state = path.join(tmp, "state");
    useInstance(state, path.join(tmp, "home"));
    fs.mkdirSync(state, { recursive: true });
    const ref = setAgentSecret(agentSecretRef("main", "transfer-passphrase"), PASS);
    // A gateway that (badly) echoes the passphrase back in every result.
    const echo = (p: Record<string, unknown>) => `echo ${String(p.passphrase ?? "")}`;
    const gw = fakeGateway({
      "transfer.inventory": (p) => ({ totals: { files: 1, bytes: 1 }, warnings: [echo(p)] }),
      "transfer.export": (p) => {
        gw.jobs.set("export-echo", {
          id: "export-echo",
          kind: "export",
          status: "failed",
          error: `boom ${echo(p)}`,
        });
        return { jobId: "export-echo" };
      },
    });
    const t = tool(gw);
    for (const args of [
      { action: "export", passphraseRef: ref },
      { action: "export", passphraseSecret: "transfer-passphrase" },
      { action: "inventory", passphraseRef: ref },
    ]) {
      const res = await t.execute("c", args);
      expect(textOf(res)).not.toContain(PASS);
      expect(JSON.stringify(detailsOf(res))).not.toContain(PASS);
    }
    const exp = gw.calls.find((c) => c.method === "transfer.export");
    expect(exp?.params.passphrase).toBe(PASS);
    // Inventory never needs the real one.
    expect(gw.calls.find((c) => c.method === "transfer.inventory")?.params.passphrase).toBe(
      "dry-run",
    );
  });

  it("advice: a failed Infinitrade check proposes retrying without plugin-data or updating", () => {
    const tips = adviseOnReport({
      ok: false,
      rolledBack: true,
      checks: [{ id: "infinitrade", status: "fail", label: "Infinitrade", detail: "differs" }],
    });
    expect(tips.join(" ")).toMatch(/plugin-data/);
    expect(tips.join(" ")).toMatch(/update/i);
    expect(tips.join(" ")).toMatch(/Nothing was changed/);
  });
});

// ── e2e: two throwaway instances, driven only through the tool ─────────────

/** In-process gateway: the real transfer.* handlers. */
const realGateway: TransferGatewayCall = (method, params) =>
  new Promise((resolve, reject) => {
    const h = transferHandlers[method];
    if (!h) return reject(new Error(`no handler ${method}`));
    void h({
      params,
      respond: (ok: boolean, payload: unknown, err?: { message?: string }) =>
        ok ? resolve(payload) : reject(new Error(err?.message ?? "rpc failed")),
    } as unknown as Parameters<typeof h>[0]);
  });

function write(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

describe("instance_transfer e2e (export → import between two state dirs)", () => {
  it("moves notes, chat history, workspace memory and encrypted secrets; undo puts it back", async () => {
    const a = { state: path.join(tmp, "A", ".infinibot"), home: path.join(tmp, "A") };
    const b = { state: path.join(tmp, "B", ".infinibot"), home: path.join(tmp, "B") };
    const API_KEY = "sk-ant-e2e-0123456789abcdefghij";

    // Source instance A.
    write(
      path.join(a.state, "infinibot.json"),
      JSON.stringify({ agents: { list: [{ id: "main" }] } }, null, 2),
    );
    write(path.join(a.state, "notes", "plan.md"), "# The plan\nmove everything\n");
    write(
      path.join(a.state, "agents", "main", "sessions", "s1.jsonl"),
      `${JSON.stringify({ role: "user", text: "hello from A" })}\n`,
    );
    write(path.join(a.home, "infinibot", "MEMORY.md"), "A remembers the owner likes gold.\n");
    write(path.join(a.state, ".env"), `ANTHROPIC_API_KEY=${API_KEY}\n`);

    // Target instance B (already set up, with its own note).
    write(
      path.join(b.state, "infinibot.json"),
      JSON.stringify({ agents: { list: [{ id: "main" }] } }, null, 2),
    );
    write(path.join(b.state, "notes", "b-own.md"), "B's own note\n");

    const mk = (inst: typeof a) =>
      createInstanceTransferTool(
        { agentSessionKey: SESSION, agentId: "main" },
        { call: realGateway, pollMs: 20, stateDir: () => inst.state, baseUrl: () => "http://gw" },
      );

    // ── on A: the user typed the passphrase into request_secret ──
    useInstance(a.state, a.home);
    const refA = setAgentSecret(agentSecretRef("main", "transfer-passphrase"), PASS);
    const tA = mk(a);
    const inv = detailsOf(await tA.execute("1", { action: "inventory", passphraseRef: refA }));
    expect(inv.status).toBe("ok");
    expect(String(inv.table)).toMatch(/Notes/);
    const exp = await tA.execute("2", { action: "export", passphraseRef: refA, waitSec: 120 });
    expect(textOf(exp)).not.toContain(PASS);
    const ex = detailsOf(exp);
    expect(ex.status).toBe("ok");
    expect(ex.secretsIncluded).toBe(true);
    expect(String(ex.downloadUrl)).toMatch(
      /^http:\/\/gw\/backup\/transfer\/download\/.+\.ibbundle$/,
    );
    const bundlePath = String(ex.filePath);
    expect(fs.existsSync(bundlePath)).toBe(true);
    expect(fs.readFileSync(bundlePath).includes(Buffer.from(API_KEY))).toBe(false);

    // ── on B: the same passphrase typed into B's request_secret ──
    useInstance(b.state, b.home);
    const refB = setAgentSecret(agentSecretRef("main", "transfer-passphrase"), PASS);
    const tB = mk(b);
    const insp = detailsOf(
      await tB.execute("3", {
        action: "import_inspect",
        path: bundlePath,
        passphraseRef: refB,
        waitSec: 120,
      }),
    );
    expect(insp.status).toBe("ok");
    expect(insp.nothingChanged).toBe(true);
    expect(insp.wouldSucceed).toBe(true);
    expect(fs.existsSync(path.join(b.state, "notes", "plan.md"))).toBe(false);

    const applyArgs = {
      action: "import_apply",
      file: path.basename(bundlePath),
      passphraseRef: refB,
      // B is near-empty ("fresh"), so auto would replace; keep B's own note.
      modes: { notes: "merge" },
      waitSec: 120,
    };
    const gate = detailsOf(await tB.execute("4", applyArgs));
    expect(gate.status).toBe("approval_required");
    expect(fs.existsSync(path.join(b.state, "notes", "plan.md"))).toBe(false);
    approve(String(gate.approvalId));
    const appliedRes = await tB.execute("5", applyArgs);
    expect(textOf(appliedRes)).not.toContain(PASS);
    const applied = detailsOf(appliedRes);
    expect(applied.status, JSON.stringify(applied, null, 2)).toBe("ok");
    const importId = String(applied.importId);
    expect(importId).toMatch(/^imp-/);

    // Data arrived on B, B's own note kept (merge), secrets decrypted.
    expect(fs.readFileSync(path.join(b.state, "notes", "plan.md"), "utf8")).toMatch(/The plan/);
    expect(fs.existsSync(path.join(b.state, "notes", "b-own.md"))).toBe(true);
    expect(
      fs.readFileSync(path.join(b.state, "agents", "main", "sessions", "s1.jsonl"), "utf8"),
    ).toMatch(/hello from A/);
    expect(fs.readFileSync(path.join(b.home, "infinibot", "MEMORY.md"), "utf8")).toMatch(/gold/);
    expect(fs.readFileSync(path.join(b.state, ".env"), "utf8")).toContain(API_KEY);

    // status lists the import; undo (approved) restores B.
    const st = detailsOf(await tB.execute("6", { action: "status" }));
    expect(JSON.stringify(st.imports)).toContain(importId);
    const undoGate = detailsOf(await tB.execute("7", { action: "undo", importId }));
    expect(undoGate.status).toBe("approval_required");
    approve(String(undoGate.approvalId));
    const undone = detailsOf(await tB.execute("8", { action: "undo", importId }));
    expect(undone.status).toBe("ok");
    expect(fs.existsSync(path.join(b.state, "notes", "plan.md"))).toBe(false);
    expect(fs.existsSync(path.join(b.state, "notes", "b-own.md"))).toBe(true);
  }, 120_000);
});
