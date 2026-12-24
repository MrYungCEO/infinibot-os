/**
 * Integration: workflow with a webhook trigger + condition. A matching POST and
 * a non-matching POST go through the real HTTP handler, the real trigger
 * manager and the real workflow runner (only the gateway `sessions.spawn` RPC
 * is stubbed). Exactly one run must exist, carrying the payload in its context.
 */

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const spawnCalls: Array<Record<string, unknown>> = [];
vi.mock("./call.js", () => ({
  callGateway: vi.fn(async (req: { method: string; params: Record<string, unknown> }) => {
    if (req.method === "sessions.spawn") {
      spawnCalls.push(req.params);
      return {
        childSessionKey: `agent:main:subagent:${spawnCalls.length}`,
        runId: `run_${spawnCalls.length}`,
        status: "accepted",
      };
    }
    return {};
  }),
}));

const { WorkflowStore } = await import("../workflows/store.js");
const { WorkflowRunStore, runWorkflow } = await import("../workflows/runner.js");
const { WorkflowTriggerManager } = await import("../workflows/triggers/manager.js");
const { MemoryTriggerSecretStore } = await import("../workflows/triggers/secrets.js");
const { computeHmacSha256Hex } = await import("../workflows/triggers/webhook-auth.js");
const { createWorkflowTriggerHttpHandler, resetWorkflowWebhookIpLimiter } =
  await import("./workflow-trigger-http.js");

let tmp: string;
let server: http.Server;
let base: string;
let manager: InstanceType<typeof WorkflowTriggerManager>;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wf-trigger-it-"));
  new WorkflowStore(tmp).create({
    id: "lead-intake",
    name: "Lead intake",
    body: "Send a welcome email to {{trigger.body.email}} (plan {{trigger.body.plan}}).",
  });
  manager = new WorkflowTriggerManager({
    stateDir: tmp,
    secrets: new MemoryTriggerSecretStore(),
    startRun: async ({ workflow, inputs, trigger }) =>
      runWorkflow({ stateDir: tmp, workflowId: workflow.id, opts: { inputs, trigger } }),
  });
  const handler = createWorkflowTriggerHttpHandler(() => manager);
  server = http.createServer(async (req, res) => {
    if (!(await handler(req, res))) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  resetWorkflowWebhookIpLimiter();
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("webhook trigger → workflow run (integration)", () => {
  it("creates exactly one run for the matching payload, none for the non-matching one", async () => {
    const { trigger, revealedSecret } = await manager.upsertTrigger("lead-intake", {
      type: "webhook",
      name: "Stripe-ish signup",
      config: { auth: "hmac", responseMode: "immediate" },
      filter: {
        conditions: {
          combinator: "and",
          rules: [
            { field: "body.plan", op: "equals", value: "pro" },
            { field: "body.email", op: "regex", value: "@" },
          ],
        },
      },
    });
    expect(revealedSecret).toBeTruthy();
    const url = `${base}/hooks/wf/${trigger.id}`;
    const post = (body: unknown, secret = revealedSecret!) => {
      const raw = JSON.stringify(body);
      return fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature-256": `sha256=${computeHmacSha256Hex(secret, raw)}`,
        },
        body: raw,
      });
    };

    // Matching
    const ok = await post({ email: "ada@example.com", plan: "pro" });
    const okBody = (await ok.json()) as { status: string; runId: string };
    expect(ok.status).toBe(202);
    expect(okBody.status).toBe("fired");
    expect(okBody.runId).toMatch(/^wfr_/);

    // Non-matching (plan = free)
    const skip = await post({ email: "bob@example.com", plan: "free" });
    expect(skip.status).toBe(200);
    expect(((await skip.json()) as { status: string }).status).toBe("filtered");

    // Bad signature never runs
    const bad = await post({ email: "eve@example.com", plan: "pro" }, "wrong-secret");
    expect(bad.status).toBe(401);

    const runs = new WorkflowRunStore(tmp).list({ workflowId: "lead-intake" });
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run.id).toBe(okBody.runId);
    expect(run.status).toBe("running");
    expect(run.trigger?.triggerId).toBe(trigger.id);
    expect(run.trigger?.type).toBe("webhook");
    expect((run.trigger?.payload as { body: unknown }).body).toEqual({
      email: "ada@example.com",
      plan: "pro",
    });
    expect((run.trigger?.payload as { method: string }).method).toBe("POST");
    // Signature header is redacted in the stored context.
    expect(
      (run.trigger?.payload as { headers: Record<string, string> }).headers["x-signature-256"],
    ).toBe("••••••");

    // The agent task got the payload, templated + inside the untrusted-content wrapper.
    expect(spawnCalls).toHaveLength(1);
    const task = String(spawnCalls[0].task);
    expect(task).toContain("Send a welcome email to ada@example.com (plan pro).");
    expect(task).toContain("<trigger>");
    expect(task).toMatch(/EXTERNAL|external/);

    const execs = manager.state.get(trigger.id).executions.map((e) => e.status);
    expect(execs).toEqual(["rejected", "filtered", "fired"]);

    // Summary line for the report.
    console.log(
      `[integration] runs=${runs.length} runId=${run.id} trigger.payload.body=${JSON.stringify(
        (run.trigger?.payload as { body: unknown }).body,
      )} executions=${execs.join(",")}`,
    );
  });

  it("test-capture mode captures the next request without starting the workflow", async () => {
    const { trigger } = await manager.upsertTrigger("lead-intake", {
      type: "webhook",
      config: { auth: "none" },
    });
    manager.startCapture(trigger.id);
    const res = await fetch(`${base}/hooks/wf/${trigger.id}?source=test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "cap@example.com" }),
    });
    expect(((await res.json()) as { captured: boolean }).captured).toBe(true);
    const cap = manager.getCapture(trigger.id);
    expect(cap.captured?.payload).toMatchObject({
      method: "POST",
      query: { source: "test" },
      body: { email: "cap@example.com" },
    });
    expect(new WorkflowRunStore(tmp).list({ workflowId: "lead-intake" })).toHaveLength(1);
  });

  it("token auth, GET query payload, body cap, rate limit, 404s", async () => {
    const { trigger, revealedSecret } = await manager.upsertTrigger("lead-intake", {
      type: "webhook",
      config: { auth: "token", maxBodyBytes: 1024, rateLimitPerMinute: 3 },
    });
    const url = `${base}/hooks/wf/${trigger.id}`;
    expect(
      (await fetch(`${url}?email=a@b.c`, { headers: { "x-webhook-token": "nope" } })).status,
    ).toBe(401);
    const g = await fetch(`${url}?email=a@b.c`, {
      headers: { authorization: `Bearer ${revealedSecret}` },
    });
    expect(g.status).toBe(202);
    const big = await fetch(url, {
      method: "POST",
      headers: { "x-webhook-token": revealedSecret!, "content-type": "application/json" },
      body: JSON.stringify({ blob: "x".repeat(4096) }),
    });
    expect(big.status).toBe(413);
    expect((await fetch(url, { headers: { "x-webhook-token": revealedSecret! } })).status).toBe(
      429,
    );
    expect((await fetch(`${base}/hooks/wf/wft_doesnotexist`)).status).toBe(404);
  });
});
