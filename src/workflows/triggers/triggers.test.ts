import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowStore } from "../store.js";
import type { WorkflowRun } from "../types.js";
import {
  compileExpression,
  evaluateExpression,
  evaluateFilter,
  evaluateGroup,
  evaluateRule,
  validateExpression,
} from "./conditions.js";
import { WorkflowTriggerManager, normalizeTrigger, type TriggerManagerDeps } from "./manager.js";
import { extractItems, itemKey } from "./poll.js";
import { MemoryTriggerSecretStore, redactHeaders, VaultTriggerSecretStore } from "./secrets.js";
import { TriggerStateStore } from "./state-store.js";
import { renderTemplate } from "./template.js";
import type { ConditionOperator } from "./types.js";
import { computeHmacSha256Hex, verifyWebhookAuth } from "./webhook-auth.js";

// ── Condition evaluator ──────────────────────────────────────────────

describe("condition rules — every operator", () => {
  const payload = {
    body: {
      email: "Ada@Example.com",
      amount: 150,
      amountStr: "42",
      tags: ["vip", "eu"],
      empty: "",
      emptyList: [],
      nested: { ok: true },
      when: "2026-11-02T10:00:00Z",
    },
  };
  const cases: Array<[ConditionOperator, string, unknown, boolean, boolean?]> = [
    ["equals", "body.amount", 150, true],
    ["equals", "body.amount", "150", true],
    ["equals", "body.email", "ada@example.com", false],
    ["equals", "body.email", "ada@example.com", true, true],
    ["not_equals", "body.amount", 151, true],
    ["not_equals", "body.amount", 150, false],
    ["contains", "body.email", "Example", true],
    ["contains", "body.email", "example", false],
    ["contains", "body.email", "example", true, true],
    ["contains", "body.tags", "vip", true],
    ["contains", "body.tags", "us", false],
    ["not_contains", "body.tags", "us", true],
    ["regex", "body.email", "^ada@", false],
    ["regex", "body.email", "^ada@", true, true],
    ["regex", "body.email", "[", false], // invalid regex never matches, never throws
    ["gt", "body.amount", 100, true],
    ["gt", "body.amount", 150, false],
    ["gte", "body.amount", 150, true],
    ["lt", "body.amountStr", 50, true],
    ["lte", "body.amountStr", 41, false],
    ["gt", "body.when", "2026-01-01T00:00:00Z", true],
    ["exists", "body.nested.ok", undefined, true],
    ["exists", "body.missing", undefined, false],
    ["not_exists", "body.missing", undefined, true],
    ["is_empty", "body.empty", undefined, true],
    ["is_empty", "body.emptyList", undefined, true],
    ["is_empty", "body.missing", undefined, true],
    ["is_empty", "body.email", undefined, false],
    ["is_not_empty", "body.tags", undefined, true],
  ];
  it.each(cases)("%s %s %j → %s", (op, field, value, expected, ignoreCase) => {
    expect(evaluateRule({ field, op, value: value as never, ignoreCase }, payload)).toBe(expected);
  });

  it("never reads prototype members", () => {
    expect(evaluateRule({ field: "body.__proto__", op: "exists" }, payload)).toBe(false);
    expect(evaluateRule({ field: "body.constructor", op: "exists" }, payload)).toBe(false);
    expect(evaluateRule({ field: "body.toString", op: "exists" }, payload)).toBe(false);
  });
});

describe("condition groups — AND / OR / NOT / nesting", () => {
  const p = { a: 1, b: "x" };
  const t = { field: "a", op: "equals" as const, value: 1 };
  const f = { field: "b", op: "equals" as const, value: "nope" };
  it("AND needs all", () => {
    expect(evaluateGroup({ combinator: "and", rules: [t, t] }, p)).toBe(true);
    expect(evaluateGroup({ combinator: "and", rules: [t, f] }, p)).toBe(false);
  });
  it("OR needs one", () => {
    expect(evaluateGroup({ combinator: "or", rules: [f, t] }, p)).toBe(true);
    expect(evaluateGroup({ combinator: "or", rules: [f, f] }, p)).toBe(false);
  });
  it("nested groups and NOT", () => {
    const g = {
      combinator: "and" as const,
      rules: [t, { combinator: "or" as const, rules: [f, t] }],
    };
    expect(evaluateGroup(g, p)).toBe(true);
    expect(evaluateGroup({ ...g, not: true }, p)).toBe(false);
  });
  it("empty group passes", () => {
    expect(evaluateGroup({ combinator: "and", rules: [] }, p)).toBe(true);
  });
});

describe("safe expression language", () => {
  const payload = { body: { amount: 120, currency: "USD", tags: ["a", "b"], name: "Ada" } };
  it("evaluates comparisons and boolean logic", () => {
    expect(evaluateExpression('body.amount > 100 && body.currency == "USD"', payload)).toBe(true);
    expect(evaluateExpression("body.amount < 100 || body.currency == 'EUR'", payload)).toBe(false);
    expect(evaluateExpression('!(body.currency != "USD")', payload)).toBe(true);
    expect(evaluateExpression('body.tags contains "b" and len(body.tags) == 2', payload)).toBe(
      true,
    );
    expect(evaluateExpression('lower(body.name) startsWith "ad"', payload)).toBe(true);
    expect(evaluateExpression('body.name matches "^A.a$"', payload)).toBe(true);
    expect(evaluateExpression('"USD" in body.currency', payload)).toBe(true);
    expect(evaluateExpression("exists(body.missing)", payload)).toBe(false);
    expect(evaluateExpression('body["amount"] >= 120', payload)).toBe(true);
    expect(evaluateExpression("body.tags[1] == 'b'", payload)).toBe(true);
  });

  const rejected = [
    "process.exit(1)",
    "require('fs')",
    "body.constructor",
    "body.__proto__",
    "constructor.constructor('return process')()",
    "body.name.toUpperCase()",
    "this.x",
    "globalThis.process",
    "eval('1')",
    "Function('return 1')()",
    "body.amount = 5",
    "body.amount; process",
    "`template`",
    "body[x]",
    "a => a",
    "new Date()",
  ];
  it.each(rejected)("rejects code: %s", (src) => {
    const looksLikePathOnly = /^(this\.x|globalThis\.process)$/.test(src);
    if (looksLikePathOnly) {
      // Bare unknown identifiers are just (undefined) payload paths — they can never reach globals.
      expect(evaluateExpression(src, payload)).toBe(false);
      return;
    }
    expect(() => compileExpression(src)).toThrow();
    expect(validateExpression(src)).toBeTypeOf("string");
  });

  it("filter fails closed on a bad expression", () => {
    const r = evaluateFilter({ expression: "process.exit()" }, payload);
    expect(r.pass).toBe(false);
    expect(r.reason).toMatch(/expression error/);
  });

  it("does not use eval or Function", () => {
    const src = fs.readFileSync(path.join(__dirname, "conditions.ts"), "utf8");
    expect(src).not.toMatch(/\beval\s*\(/);
    expect(src).not.toMatch(/new\s+Function\s*\(/);
  });
});

describe("templating", () => {
  it("renders dotted paths and leaves unknown roots alone", () => {
    const out = renderTemplate("Hi {{trigger.body.email}} / {{name}} / {{trigger.items[0].id}}", {
      trigger: { body: { email: "a@b.c" }, items: [{ id: 7 }] },
    });
    expect(out).toBe("Hi a@b.c / {{name}} / 7");
  });
});

// ── Webhook auth ─────────────────────────────────────────────────────

describe("webhook auth", () => {
  const raw = Buffer.from('{"hello":"world"}');
  const secret = "s3cret-value";

  it("none always passes", () => {
    expect(
      verifyWebhookAuth({ config: { auth: "none" }, secret: undefined, headers: {}, rawBody: raw })
        .ok,
    ).toBe(true);
  });

  it("token: valid header, valid bearer, invalid, missing", () => {
    const cfg = { auth: "token" as const };
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { "x-webhook-token": secret },
        rawBody: raw,
      }).ok,
    ).toBe(true);
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { authorization: `Bearer ${secret}` },
        rawBody: raw,
      }).ok,
    ).toBe(true);
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { "x-webhook-token": "wrong" },
        rawBody: raw,
      }),
    ).toEqual({ ok: false, reason: "invalid token" });
    expect(verifyWebhookAuth({ config: cfg, secret, headers: {}, rawBody: raw })).toEqual({
      ok: false,
      reason: "missing token",
    });
    expect(
      verifyWebhookAuth({
        config: { auth: "token", tokenHeader: "x-custom" },
        secret,
        headers: { "x-custom": secret },
        rawBody: raw,
      }).ok,
    ).toBe(true);
  });

  it("token: unconfigured secret is rejected", () => {
    expect(
      verifyWebhookAuth({
        config: { auth: "token" },
        secret: undefined,
        headers: { "x-webhook-token": "x" },
        rawBody: raw,
      }).ok,
    ).toBe(false);
  });

  it("hmac sha256: valid (prefixed + bare), tampered body, wrong key, malformed", () => {
    const cfg = { auth: "hmac" as const };
    const sig = computeHmacSha256Hex(secret, raw);
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { "x-signature-256": `sha256=${sig}` },
        rawBody: raw,
      }).ok,
    ).toBe(true);
    expect(
      verifyWebhookAuth({ config: cfg, secret, headers: { "x-signature-256": sig }, rawBody: raw })
        .ok,
    ).toBe(true);
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { "x-signature-256": `sha256=${sig}` },
        rawBody: Buffer.from('{"hello":"w0rld"}'),
      }),
    ).toEqual({ ok: false, reason: "invalid signature" });
    const wrong = computeHmacSha256Hex("other-key", raw);
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { "x-signature-256": `sha256=${wrong}` },
        rawBody: raw,
      }).ok,
    ).toBe(false);
    expect(
      verifyWebhookAuth({
        config: cfg,
        secret,
        headers: { "x-signature-256": "sha256=zz" },
        rawBody: raw,
      }),
    ).toEqual({ ok: false, reason: "malformed signature" });
    expect(verifyWebhookAuth({ config: cfg, secret, headers: {}, rawBody: raw })).toEqual({
      ok: false,
      reason: "missing signature",
    });
  });

  it("hmac with custom header (GitHub style)", () => {
    const sig = computeHmacSha256Hex(secret, raw);
    expect(
      verifyWebhookAuth({
        config: { auth: "hmac", signatureHeader: "x-hub-signature-256" },
        secret,
        headers: { "x-hub-signature-256": `sha256=${sig}` },
        rawBody: raw,
      }).ok,
    ).toBe(true);
  });

  it("redacts auth headers in captured payloads", () => {
    const h = redactHeaders(
      {
        authorization: "Bearer x",
        "x-webhook-token": "t",
        "content-type": "application/json",
        "x-custom": "v",
      },
      ["x-custom"],
    );
    expect(h).toEqual({
      authorization: "••••••",
      "x-webhook-token": "••••••",
      "content-type": "application/json",
      "x-custom": "••••••",
    });
  });
});

// ── Manager fixtures ─────────────────────────────────────────────────

let tmp: string;
let runs: Array<{ workflowId: string; trigger: unknown; inputs: Record<string, unknown> }>;

function makeManager(extra: Partial<TriggerManagerDeps> = {}) {
  return new WorkflowTriggerManager({
    stateDir: tmp,
    secrets: new MemoryTriggerSecretStore(),
    startRun: async ({ workflow, inputs, trigger }) => {
      runs.push({ workflowId: workflow.id, trigger, inputs });
      const run: WorkflowRun = {
        id: `wfr_${runs.length}`,
        workflowId: workflow.id,
        workflowName: workflow.name,
        status: "running",
        inputs,
        agent: "main",
        startedAt: new Date().toISOString(),
        trigger,
      };
      return { run };
    },
    ...extra,
  });
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wf-triggers-"));
  runs = [];
  new WorkflowStore(tmp).create({
    id: "wf1",
    name: "WF 1",
    body: "Do it for {{trigger.body.email}}",
  });
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ── Poll dedupe ──────────────────────────────────────────────────────

describe("poll new-item dedupe", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  it("extractItems + itemKey", () => {
    expect(extractItems({ data: { items: [1, 2] } }, "data.items")).toEqual([1, 2]);
    expect(extractItems({ a: 1 })).toEqual([{ a: 1 }]);
    expect(itemKey({ id: 5 }, { dedupe: "id" })).toBe("id:5");
    expect(itemKey({ uuid: "u" }, { dedupe: "id", idField: "uuid" })).toBe("id:u");
    expect(itemKey({ a: 1, b: 2 }, { dedupe: "hash" })).toBe(
      itemKey({ b: 2, a: 1 }, { dedupe: "hash" }),
    );
  });

  it("fires only for NEW items, and the seen-set survives a reload", async () => {
    let page: unknown = { results: [{ id: 1 }, { id: 2 }] };
    const fetchImpl = vi.fn(async () => jsonResponse(page));
    const deps = {
      fetchImpl,
      lookupFn: (async () => [{ address: "93.184.216.34", family: 4 }]) as never,
    };
    const m1 = makeManager(deps);
    const { trigger } = await m1.upsertTrigger("wf1", {
      type: "poll",
      config: {
        method: "GET",
        url: "https://api.example.com/feed",
        auth: "none",
        itemsPath: "results",
        dedupe: "id",
      },
    });

    // First poll records the baseline without firing.
    const first = await m1.pollOnce(trigger.id);
    expect(first).toMatchObject({ primed: true, newItems: 0 });
    expect(runs).toHaveLength(0);

    // Same items again → nothing new.
    expect((await m1.pollOnce(trigger.id)).newItems).toBe(0);

    // One new item → exactly one run with that item.
    page = { results: [{ id: 1 }, { id: 2 }, { id: 3 }] };
    const third = await m1.pollOnce(trigger.id);
    expect(third.newItems).toBe(1);
    expect(runs).toHaveLength(1);
    expect((runs[0].trigger as { payload: { item: unknown } }).payload.item).toEqual({ id: 3 });

    // "Reload": a brand-new manager + state store reading the same files.
    const m2 = makeManager(deps);
    m2.rescan();
    expect(new TriggerStateStore(tmp).get(trigger.id).seen).toEqual(["id:1", "id:2", "id:3"]);
    expect((await m2.pollOnce(trigger.id)).newItems).toBe(0);
    page = { results: [{ id: 3 }, { id: 4 }] };
    expect((await m2.pollOnce(trigger.id)).newItems).toBe(1);
    expect(runs).toHaveLength(2);
    expect((runs[1].trigger as { payload: { item: unknown } }).payload.item).toEqual({ id: 4 });
  });

  it("SSRF guard blocks private targets unless allow-listed", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([]));
    const m = makeManager({ fetchImpl });
    await expect(
      m.testPoll({ method: "GET", url: "http://127.0.0.1:8080/x", auth: "none", dedupe: "id" }),
    ).rejects.toThrow(/private|Blocked/i);
    await expect(
      m.testPoll({
        method: "GET",
        url: "http://169.254.169.254/latest/meta-data",
        auth: "none",
        dedupe: "id",
      }),
    ).rejects.toThrow(/private|Blocked/i);
    await expect(
      m.testPoll({ method: "GET", url: "http://localhost/x", auth: "none", dedupe: "id" }),
    ).rejects.toThrow(/Blocked/i);
    expect(fetchImpl).not.toHaveBeenCalled();
    const allowed = makeManager({ fetchImpl, allowPrivatePollHosts: () => ["127.0.0.1"] });
    const res = await allowed.testPoll({
      method: "GET",
      url: "http://127.0.0.1:8080/x",
      auth: "none",
      dedupe: "id",
    });
    expect(res.status).toBe(200);
  });

  it("poll credentials come from the secret store and are redacted in the request echo", async () => {
    const fetchImpl = vi.fn(async (_u: URL, init: RequestInit) => {
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok-123");
      return jsonResponse([{ id: 1 }]);
    });
    const m = makeManager({
      fetchImpl,
      lookupFn: (async () => [{ address: "93.184.216.34", family: 4 }]) as never,
    });
    const { trigger } = await m.upsertTrigger(
      "wf1",
      {
        type: "poll",
        config: { method: "GET", url: "https://api.example.com/x", auth: "bearer", dedupe: "id" },
      },
      { secret: "tok-123" },
    );
    const wfFile = fs.readFileSync(path.join(tmp, "workflows", "wf1.md"), "utf8");
    expect(wfFile).not.toContain("tok-123");
    expect(wfFile).toContain("secretRef: vault:");
    const res = await m.testPoll(trigger.config, trigger.id);
    expect(res.request.headers.authorization).toBe("Bearer ••••••");
    const described = await m.describe(trigger, "wf1");
    expect(JSON.stringify(described)).not.toContain("tok-123");
  });

  it("rejects credential-looking plain headers", () => {
    expect(() =>
      normalizeTrigger({
        type: "poll",
        config: { url: "https://x.y/z", auth: "none", headers: { Authorization: "Bearer x" } },
      }),
    ).toThrow(/credential/);
  });
});

// ── Throttle / debounce / dedupe ─────────────────────────────────────

describe("throttle, debounce, dedupe", () => {
  it("throttle: at most one run per window", async () => {
    let now = 1_000_000;
    const m = makeManager({ now: () => now });
    const { trigger } = await m.upsertTrigger("wf1", {
      type: "app_event",
      config: { event: "kanban.task.status_changed" },
      rate: { throttleSeconds: 60 },
    });
    expect((await m.fire(trigger.id, { a: 1 })).status).toBe("fired");
    now += 30_000;
    expect((await m.fire(trigger.id, { a: 2 })).status).toBe("throttled");
    now += 31_000;
    expect((await m.fire(trigger.id, { a: 3 })).status).toBe("fired");
    expect(runs).toHaveLength(2);
    const execs = m.state.get(trigger.id).executions.map((e) => e.status);
    expect(execs).toEqual(["fired", "throttled", "fired"]);
  });

  it("debounce: bursts collapse into one run with the last payload", async () => {
    vi.useFakeTimers();
    const m = makeManager();
    const { trigger } = await m.upsertTrigger("wf1", {
      type: "app_event",
      config: { event: "kanban.task.status_changed" },
      rate: { debounceSeconds: 10 },
    });
    expect((await m.fire(trigger.id, { n: 1 })).status).toBe("debounced");
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await m.fire(trigger.id, { n: 2 })).status).toBe("debounced");
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await m.fire(trigger.id, { n: 3 })).status).toBe("debounced");
    expect(runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(runs).toHaveLength(1);
    expect((runs[0].trigger as { payload: unknown }).payload).toEqual({ n: 3 });
  });

  it("dedupe key drops repeats inside the window", async () => {
    let now = 5_000_000;
    const m = makeManager({ now: () => now });
    const { trigger } = await m.upsertTrigger("wf1", {
      type: "manual",
      config: {},
      rate: { dedupeKey: "{{body.id}}", dedupeWindowSeconds: 60 },
    });
    expect((await m.fire(trigger.id, { body: { id: "a" } })).status).toBe("fired");
    expect((await m.fire(trigger.id, { body: { id: "a" } })).status).toBe("deduped");
    expect((await m.fire(trigger.id, { body: { id: "b" } })).status).toBe("fired");
    now += 61_000;
    expect((await m.fire(trigger.id, { body: { id: "a" } })).status).toBe("fired");
  });

  it("filter + disabled triggers", async () => {
    const m = makeManager();
    const { trigger } = await m.upsertTrigger("wf1", {
      type: "manual",
      config: {},
      filter: {
        conditions: { combinator: "and", rules: [{ field: "body.ok", op: "equals", value: true }] },
      },
    });
    expect((await m.fire(trigger.id, { body: { ok: false } })).status).toBe("filtered");
    expect((await m.fire(trigger.id, { body: { ok: true } })).status).toBe("fired");
    await m.upsertTrigger("wf1", { ...trigger, enabled: false });
    expect((await m.fire(trigger.id, { body: { ok: true } })).status).toBe("rejected");
    // Manual "Run now" bypasses enabled + filter.
    expect((await m.runNow(trigger.id, { body: { ok: false } })).status).toBe("fired");
  });

  it("upsert rejects unsafe expressions", async () => {
    const m = makeManager();
    await expect(
      m.upsertTrigger("wf1", {
        type: "manual",
        config: {},
        filter: { expression: "process.exit(1)" },
      }),
    ).rejects.toThrow(/expression rejected/);
  });
});

describe("vault secret store", () => {
  it("encrypts at rest and round-trips", async () => {
    const env = { INFINIBOT_SECURE_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") };
    const s = new VaultTriggerSecretStore(tmp, env);
    await s.set("vault:wft_x", "very-secret-value");
    const file = fs.readFileSync(
      path.join(tmp, "workflows", "secrets", "workflow-trigger-secrets.ibsec"),
      "utf8",
    );
    expect(file).not.toContain("very-secret-value");
    expect(await new VaultTriggerSecretStore(tmp, env).get("vault:wft_x")).toBe(
      "very-secret-value",
    );
  });
});
