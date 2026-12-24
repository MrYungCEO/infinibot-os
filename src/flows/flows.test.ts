import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlowGraph, FlowNode } from "../shared/flows/types.js";
import { validateFlowGraph } from "../shared/flows/graph.js";
import { WorkflowTriggerManager } from "../workflows/triggers/manager.js";
import { MemoryTriggerSecretStore } from "../workflows/triggers/secrets.js";
import { executeFlow, type ApprovalOutcome, type FlowEngineDeps } from "./engine.js";
import { checkInputFile, parseCsv, parsePdfItems, renderOutput } from "./files.js";
import { NonceCache, signFlowHook, verifyFlowHookV1 } from "./hook-auth.js";
import { deliverSignedHook } from "./hook-delivery.js";
import { runSandboxedCode } from "./sandbox.js";
import { getFlowRun, readRunOutput, revealHookSecret, saveFlow, startFlowRun } from "./service.js";

const CSV =
  "name,score,email\nAda,91,ada@example.com\nBo,40,bo@example.com\nCy,77,cy@example.com\n";

function node(
  id: string,
  type: FlowNode["type"],
  config: Record<string, unknown> = {},
  x = 0,
): FlowNode {
  return { id, type, x, y: 0, config };
}
function chain(...nodes: FlowNode[]): FlowGraph {
  return {
    schema: 1,
    nodes,
    edges: nodes.slice(1).map((n, i) => ({ id: `e${i}`, source: nodes[i].id, target: n.id })),
  };
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flows-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function deps(over: Partial<FlowEngineDeps> = {}): FlowEngineDeps {
  return {
    workDir: path.join(tmp, "work"),
    getSecret: async () => undefined,
    requestApproval: async () => ({ id: "ap1", wait: async () => "approved" as ApprovalOutcome }),
    loadFile: async () => ({ name: "x.csv", data: Buffer.from(CSV) }),
    sleep: async () => undefined,
    ...over,
  };
}
const ctx = (payload: Record<string, unknown> = {}) => ({
  runId: "wfr_test",
  flowId: "flow-t",
  graphVersion: 1,
  trigger: { type: "manual", payload },
});

describe("flow engine", () => {
  it("loads a CSV, filters, sorts and writes a CSV file with the right rows", async () => {
    const g = chain(
      node("t", "trigger.manual"),
      node("f", "file.input", { source: "inline", inlineName: "leads.csv", inlineText: CSV }),
      node("p", "parse.csv"),
      node("k", "transform.filter", { field: "score", op: "gte", value: "70" }),
      node("s", "transform.sort", { field: "score", dir: "desc" }),
      node("o", "output.file", { format: "csv", filename: "hot-leads" }),
    );
    expect(validateFlowGraph(g).filter((i) => i.severity === "error")).toEqual([]);
    const res = await executeFlow(g, ctx(), deps());
    expect(res.status).toBe("completed");
    expect(res.outputFiles).toHaveLength(1);
    const text = fs.readFileSync(res.outputFiles[0].localPath, "utf8");
    expect(text).toBe("name,score,email\nAda,91,ada@example.com\nCy,77,cy@example.com\n");
    expect(res.detail.outputs[0]).toMatchObject({ name: "hot-leads.csv", mime: "text/csv" });
  });

  it("logic.if routes items down yes/no ports", async () => {
    const g: FlowGraph = {
      schema: 1,
      nodes: [
        node("t", "trigger.manual"),
        node("f", "file.input", { source: "inline", inlineName: "a.csv", inlineText: CSV }),
        node("p", "parse.csv"),
        node("i", "logic.if", { field: "score", op: "gt", value: 50 }),
        node("y", "output.file", { format: "json", filename: "yes" }),
        node("n", "output.file", { format: "json", filename: "no" }),
      ],
      edges: [
        { id: "1", source: "t", target: "f" },
        { id: "2", source: "f", target: "p" },
        { id: "3", source: "p", target: "i" },
        { id: "4", source: "i", target: "y", sourcePort: "true" },
        { id: "5", source: "i", target: "n", sourcePort: "false" },
      ],
    };
    const res = await executeFlow(g, ctx(), deps());
    expect(res.status).toBe("completed");
    const yes = JSON.parse(
      fs.readFileSync(res.outputFiles.find((f) => f.name === "yes.json")!.localPath, "utf8"),
    );
    const no = JSON.parse(
      fs.readFileSync(res.outputFiles.find((f) => f.name === "no.json")!.localPath, "utf8"),
    );
    expect(yes.map((r: { name: string }) => r.name)).toEqual(["Ada", "Cy"]);
    expect(no.map((r: { name: string }) => r.name)).toEqual(["Bo"]);
  });

  it("approval gate: a risky POST does not run until approved, and never runs when denied", async () => {
    const calls: string[] = [];
    const fetch: FlowEngineDeps["fetch"] = async (url) => {
      calls.push(url);
      return { status: 200, ok: true, text: async () => "{}", headers: { get: () => null } };
    };
    const g = chain(
      node("t", "trigger.manual"),
      node("h", "http.request", { method: "POST", url: "https://api.example.com/x", retries: 0 }),
    );
    // Denied → no call.
    const denied = await executeFlow(
      g,
      ctx(),
      deps({ fetch, requestApproval: async () => ({ id: "a1", wait: async () => "denied" }) }),
    );
    expect(denied.status).toBe("failed");
    expect(denied.error).toMatch(/You said no/);
    expect(calls).toEqual([]);
    expect(denied.detail.approvals?.[0]).toMatchObject({ approvalId: "a1", status: "denied" });

    // Pending → blocked until we approve.
    let approve!: (o: ApprovalOutcome) => void;
    const gate = new Promise<ApprovalOutcome>((r) => (approve = r));
    const seen: string[] = [];
    const p = executeFlow(
      g,
      ctx(),
      deps({
        fetch,
        requestApproval: async () => ({ id: "a2", wait: () => gate }),
        onNode: (n) => seen.push(`${n.nodeId}:${n.status}`),
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
    expect(seen).toContain("h:waiting_approval");
    approve("approved");
    const ok = await p;
    expect(ok.status).toBe("completed");
    expect(calls).toEqual(["https://api.example.com/x"]);
  });

  it("GET calls do not need approval; retries 5xx with backoff and keeps one idempotency key", async () => {
    let n = 0;
    const keys: string[] = [];
    const waits: number[] = [];
    let asked = false;
    const fetch: FlowEngineDeps["fetch"] = async (_u, init) => {
      keys.push(init.headers["idempotency-key"]);
      n++;
      return n < 3
        ? { status: 503, ok: false, text: async () => "busy", headers: { get: () => null } }
        : { status: 200, ok: true, text: async () => '{"ok":1}', headers: { get: () => null } };
    };
    const g = chain(
      node("t", "trigger.manual"),
      node("h", "http.request", {
        method: "GET",
        url: "https://api.example.com/y",
        retries: 3,
        backoffMs: 200,
      }),
    );
    const res = await executeFlow(
      g,
      ctx(),
      deps({
        fetch,
        sleep: async (ms) => void waits.push(ms),
        requestApproval: async () => ((asked = true), { id: "x", wait: async () => "approved" }),
      }),
    );
    expect(res.status).toBe("completed");
    expect(asked).toBe(false);
    expect(n).toBe(3);
    expect(new Set(keys).size).toBe(1);
    expect(waits[1]).toBeGreaterThan(waits[0]);
  });

  it("resolves secrets by name and never leaks them in previews or errors", async () => {
    const SECRET = "very-secret-value-123456";
    const fetch: FlowEngineDeps["fetch"] = async () => ({
      status: 400,
      ok: false,
      text: async () => `bad token ${SECRET}`,
      headers: { get: () => null },
    });
    const g = chain(
      node("t", "trigger.manual"),
      node("h", "http.request", {
        method: "GET",
        url: "https://api.example.com/z",
        secretRef: "MY_API",
        retries: 0,
      }),
    );
    const res = await executeFlow(
      g,
      ctx(),
      deps({ fetch, getSecret: async (n) => (n === "MY_API" ? SECRET : undefined) }),
    );
    expect(res.status).toBe("failed");
    expect(JSON.stringify(res)).not.toContain(SECRET);
  });

  it("rejects graphs that contain secret-looking values", () => {
    const g = chain(
      node("t", "trigger.manual"),
      node("h", "http.request", {
        method: "GET",
        url: "https://x.example.com",
        headers: { authorization: "Bearer sk-abcdefghijklmnopqrstuvwx" },
      }),
    );
    const errs = validateFlowGraph(g).filter((i) => i.severity === "error");
    expect(errs.some((e) => /password or key/.test(e.message))).toBe(true);
  });

  it("writes PDF, MD, JSON and ZIP outputs; the PDF parses back", async () => {
    const items = parseCsv(CSV);
    const pdf = await renderOutput("pdf", items, { filename: "r", title: "Hot leads" });
    expect(pdf.data.subarray(0, 4).toString()).toBe("%PDF");
    const back = await parsePdfItems(pdf.data);
    expect(String(back[0].json.text)).toContain("Hot leads");
    const zip = await renderOutput("zip", items, { filename: "bundle" });
    expect(zip.data.subarray(0, 2).toString("latin1")).toBe("PK");
    const md = await renderOutput("md", items, { filename: "r", title: "T" });
    expect(md.data.toString()).toContain("| name | score | email |");
  });

  it("CSV output neutralises spreadsheet formulas", async () => {
    const out = await renderOutput("csv", [{ json: { a: '=HYPERLINK("x")' } }], { filename: "f" });
    expect(out.data.toString()).toContain("'=HYPERLINK");
  });
});

describe("file limits", () => {
  it("rejects disallowed types, oversized files and magic-byte mismatches", () => {
    expect(() => checkInputFile("run.exe", Buffer.from("MZ"))).toThrow(/not allowed/);
    expect(() => checkInputFile("page.html", Buffer.from("<script>"))).toThrow(/not allowed/);
    expect(() => checkInputFile("big.csv", Buffer.alloc(10 * 1024 * 1024 + 1, 97))).toThrow(
      /too big/,
    );
    expect(() => checkInputFile("fake.pdf", Buffer.from("hello"))).toThrow(/content is text/);
    expect(() => checkInputFile("bin.csv", Buffer.from([0, 1, 2, 3]))).toThrow(
      /content is unknown/,
    );
    expect(checkInputFile("ok.csv", Buffer.from(CSV)).mime).toBe("text/csv");
    expect(checkInputFile("ok.pdf", Buffer.from("%PDF-1.7\n")).mime).toBe("application/pdf");
  });
});

describe("code sandbox", () => {
  it("runs pure data code", async () => {
    expect(
      await runSandboxedCode("return items.map((i) => ({ ...i, n: i.n * 2 }));", [{ n: 2 }]),
    ).toEqual([{ n: 4 }]);
  });
  it("has no process, require, fetch or eval", async () => {
    const out = await runSandboxedCode(
      "return [{ p: typeof process, r: typeof require, f: typeof fetch, b: typeof Buffer }];",
      [],
    );
    expect(out[0]).toEqual({ p: "undefined", r: "undefined", f: "undefined", b: "undefined" });
    await expect(runSandboxedCode("return eval('1+1');", [])).rejects.toThrow(/Code error/);
    await expect(
      runSandboxedCode("return [this.constructor.constructor('return process')()];", []),
    ).rejects.toThrow(/Code error/);
  });
  it("kills infinite loops", async () => {
    await expect(runSandboxedCode("while(true){}", [])).rejects.toThrow();
  }, 10000);
});

describe("webhook v1 signatures", () => {
  const secret = "s3cret-signing-key";
  const body = '{"lead":"ada"}';
  const nowS = () => String(Math.floor(Date.now() / 1000));
  const h = (ts: string, nonce: string, sig: string) => ({
    "x-kv-timestamp": ts,
    "x-kv-nonce": nonce,
    "x-kv-signature": sig,
  });

  it("static token: direct header or the KV proxy's SHA-256, never a wrong one", () => {
    const nonces = new NonceCache();
    const TOKEN = "static-token-abcdef";
    const mk = (extra: Record<string, string>, nonce: string) => {
      const ts = nowS();
      return { ...h(ts, nonce, signFlowHook(secret, ts, nonce, body)), ...extra };
    };
    const base = {
      secret,
      rawBody: body,
      nonces,
      scope: "tok",
      requireToken: true,
      tokenSecret: TOKEN,
    };
    expect(
      verifyFlowHookV1({ ...base, headers: mk({ "x-kv-token": TOKEN }, "tok-nonce-000000001") }),
    ).toEqual({ ok: true });
    const sha = createHash("sha256").update(TOKEN).digest("hex");
    expect(
      verifyFlowHookV1({
        ...base,
        headers: mk({ "x-kv-token-sha256": sha }, "tok-nonce-000000002"),
      }),
    ).toEqual({ ok: true });
    expect(
      verifyFlowHookV1({ ...base, headers: mk({ "x-kv-token": "nope" }, "tok-nonce-000000003") }),
    ).toEqual({ ok: false, reason: "bad_token" });
    expect(verifyFlowHookV1({ ...base, headers: mk({}, "tok-nonce-000000004") })).toEqual({
      ok: false,
      reason: "bad_token",
    });
  });

  it("accepts valid, rejects invalid / stale / replayed / missing", () => {
    const nonces = new NonceCache();
    const ts = nowS();
    const nonce = "nonce-abcdefghijkl1";
    const sig = signFlowHook(secret, ts, nonce, body);
    expect(
      verifyFlowHookV1({ secret, headers: h(ts, nonce, sig), rawBody: body, nonces, scope: "t" }),
    ).toEqual({ ok: true });
    expect(
      verifyFlowHookV1({ secret, headers: h(ts, nonce, sig), rawBody: body, nonces, scope: "t" }),
    ).toEqual({ ok: false, reason: "replay" });
    const n2 = "nonce-abcdefghijkl2";
    expect(
      verifyFlowHookV1({
        secret,
        headers: h(ts, n2, signFlowHook("wrong", ts, n2, body)),
        rawBody: body,
        nonces,
        scope: "t",
      }),
    ).toEqual({ ok: false, reason: "bad_signature" });
    expect(
      verifyFlowHookV1({
        secret,
        headers: h(ts, n2, signFlowHook(secret, ts, n2, body)),
        rawBody: body + "x",
        nonces,
        scope: "t",
      }),
    ).toEqual({ ok: false, reason: "bad_signature" });
    const old = String(Math.floor(Date.now() / 1000) - 301);
    expect(
      verifyFlowHookV1({
        secret,
        headers: h(old, n2, signFlowHook(secret, old, n2, body)),
        rawBody: body,
        nonces,
        scope: "t",
      }),
    ).toEqual({ ok: false, reason: "stale" });
    expect(verifyFlowHookV1({ secret, headers: {}, rawBody: body, nonces, scope: "t" })).toEqual({
      ok: false,
      reason: "missing_signature",
    });
  });

  it("end to end: a saved flow's webhook fires a run that makes a file; bad / replayed / oversized are refused", async () => {
    const secrets = new MemoryTriggerSecretStore();
    const engineDeps = {
      getSecret: async () => undefined,
      requestApproval: async () => ({ id: "a", wait: async () => "approved" as ApprovalOutcome }),
    };
    const manager: WorkflowTriggerManager = new WorkflowTriggerManager({
      stateDir: tmp,
      secrets,
      startRun: async ({ workflow, trigger }) => ({
        run: startFlowRun(tmp, workflow, { trigger, deps: engineDeps }),
      }),
    });
    manager.start();
    const g = chain(
      node("w", "trigger.webhook", { maxBodyBytes: 2048 }),
      node("s", "transform.set", {
        fields: { lead: "{{trigger.body.lead}}", source: "webhook" },
        keepOthers: false,
      }),
      node("o", "output.file", { format: "json", filename: "lead" }),
    );
    const { flow } = await saveFlow(tmp, manager, {
      name: "Hook test",
      graph: g,
      kvFlowId: "kv-1",
      kvHooks: { w: "https://kinglyvault.com/hooks/abc" },
    });
    expect(flow.version).toBe(1);
    expect(flow.triggers[0]).toMatchObject({
      type: "trigger.webhook",
      enabled: true,
      hookUrl: "https://kinglyvault.com/hooks/abc",
    });
    // Secret is in the vault, never in the stored flow file.
    const { secret: sec } = await revealHookSecret(manager, tmp, flow.id, "w", false);
    const file = fs.readFileSync(path.join(tmp, "workflows", `${flow.id}.md`), "utf8");
    expect(file).not.toContain(sec);
    const tid = (flow.graph.nodes[0].config.triggerId as string)!;

    const ts = nowS();
    const nonce = "nonce-e2e-0000000001";
    const good = await deliverSignedHook(manager, {
      triggerId: tid,
      method: "POST",
      headers: {
        ...h(ts, nonce, signFlowHook(sec, ts, nonce, body)),
        "content-type": "application/json",
      },
      rawBody: Buffer.from(body),
      via: "kv-proxy",
    });
    expect(good).toMatchObject({ status: 202, accepted: true });
    const replay = await deliverSignedHook(manager, {
      triggerId: tid,
      method: "POST",
      headers: {
        ...h(ts, nonce, signFlowHook(sec, ts, nonce, body)),
        "content-type": "application/json",
      },
      rawBody: Buffer.from(body),
      via: "kv-proxy",
    });
    expect(replay).toMatchObject({ status: 409, reason: "replay" });
    const bad = await deliverSignedHook(manager, {
      triggerId: tid,
      method: "POST",
      headers: h(ts, "nonce-e2e-0000000002", "v1=" + "0".repeat(64)),
      rawBody: Buffer.from(body),
      via: "kv-proxy",
    });
    expect(bad).toMatchObject({ status: 401, reason: "bad_signature" });
    const big = Buffer.alloc(4096, 97);
    const oversized = await deliverSignedHook(manager, {
      triggerId: tid,
      method: "POST",
      headers: h(ts, "nonce-e2e-0000000003", signFlowHook(sec, ts, "nonce-e2e-0000000003", big)),
      rawBody: big,
      via: "kv-proxy",
    });
    expect(oversized).toMatchObject({ status: 413 });

    // The run finishes and its output file has the webhook data.
    let run = getFlowRun(tmp, good.runId!);
    for (let i = 0; i < 50 && run.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      run = getFlowRun(tmp, good.runId!);
    }
    expect(run.status).toBe("completed");
    expect(run.kvFlowId).toBe("kv-1");
    const out = readRunOutput(tmp, run.id, "lead.json");
    expect(JSON.parse(Buffer.from(out.dataB64, "base64").toString())).toEqual([
      { lead: "ada", source: "webhook" },
    ]);
    // Scratch inputs are unloaded after the run.
    expect(fs.existsSync(path.join(tmp, "flows", "runs", run.id, "work"))).toBe(false);

    // Re-save bumps the version and keeps the same trigger id + secret.
    const again = await saveFlow(tmp, manager, {
      id: flow.id,
      name: "Hook test",
      graph: flow.graph,
    });
    expect(again.flow.version).toBe(2);
    expect(again.flow.graph.nodes[0].config.triggerId).toBe(tid);
    expect((await revealHookSecret(manager, tmp, flow.id, "w", false)).secret).toBe(sec);
    expect(again.flow.versions.map((v) => v.version)).toEqual([2, 1]);
    manager.stop();
  });
});
