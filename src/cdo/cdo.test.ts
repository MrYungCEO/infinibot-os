import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildBrief } from "./brief.js";
import { setCdoBridgesForTests, type RunState } from "./bridges.js";
import { probeUrl, rollingErrorRatePct, type FetchLike } from "./checks.js";
import { acceptRequest, CdoRuleError, recordEvidence, setRequestStatus } from "./ledger.js";
import { checkMonitorNow, dueMonitors } from "./monitor-engine.js";
import { setCdoSendForTests } from "./notify.js";
import {
  addBlocker,
  addMonitor,
  getMonitor,
  getRequest,
  linkRun,
  loadCdoState,
  sanitizeRemediation,
  setCdoStoreDirForTests,
  updateRequest,
  updateSettings,
} from "./store.js";
import { runWatchdogPass } from "./watchdog.js";

let dir: string;
let sent: Array<{ chatId: string; text: string }>;
let woke: string[];
let kanbanNotes: string[];
let runStates: Map<string, RunState>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdo-test-"));
  setCdoStoreDirForTests(dir);
  updateSettings({ alertChatId: "424242" });
  sent = [];
  woke = [];
  kanbanNotes = [];
  runStates = new Map();
  setCdoSendForTests(async (chatId, text) => {
    sent.push({ chatId, text });
    return { ok: true };
  });
  setCdoBridgesForTests({
    kanban: {
      createTask: async () => "task-1",
      setStatus: async () => true,
      appendNote: async (_id, note) => {
        kanbanNotes.push(note);
        return true;
      },
    },
    wake: async (_agent, msg) => {
      woke.push(msg);
      return { ok: true, detail: "woke cdo" };
    },
    runState: (id) => runStates.get(id) ?? null,
  });
});

afterEach(() => {
  setCdoStoreDirForTests(null);
  setCdoSendForTests(null);
  setCdoBridgesForTests({ kanban: null, wake: null, runState: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Fake site: `mode.down` flips it to 503. */
function fakeSite(mode: { down: boolean; body?: string }): FetchLike {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (mode.down) return new Response("Service Unavailable", { status: 503 });
    if (url.endsWith("/missing")) return new Response("nope", { status: 404 });
    return new Response(mode.body ?? "<html>Welcome to Acme</html>", { status: 200 });
  }) as FetchLike;
}

const noSsl = async () => ({ validTo: Date.now() + 90 * 86_400_000, issuer: "Test CA" });

describe("completion ledger", () => {
  it("creates a request with criteria and a kanban task", async () => {
    const r = await acceptRequest({
      title: "Acme site up",
      ask: "make sure our client's website is up",
      criteria: ["homepage returns 200", { text: "pricing page renders", check: "screenshot" }],
    });
    // The kanban mirror runs in the background.
    await new Promise((res) => setTimeout(res, 10));
    expect(getRequest(r.id)!.kanbanTaskId).toBe("task-1");
    expect(r.criteria).toHaveLength(2);
    expect(r.criteria[1]!.check).toBe("screenshot");
    expect(loadCdoState().requests).toHaveLength(1);
  });

  it("never blocks on a slow kanban board and retries a failed mirror", async () => {
    let calls = 0;
    setCdoBridgesForTests({
      kanban: {
        createTask: async () => {
          calls += 1;
          if (calls === 1) throw new Error("Notion 502");
          return "task-9";
        },
        setStatus: async () => true,
        appendNote: async () => true,
      },
    });
    const r = await acceptRequest({ title: "slow board", criteria: ["x"] });
    expect(r.kanbanTaskId).toBeUndefined();
    await new Promise((res) => setTimeout(res, 10));
    expect(getRequest(r.id)!.log.some((l) => l.text.includes("kanban mirror failed"))).toBe(true);
    const actions = await runWatchdogPass(Date.now() + 11 * 60_000);
    expect(actions.some((a) => a.kind === "kanban-retry")).toBe(true);
    await new Promise((res) => setTimeout(res, 10));
    expect(getRequest(r.id)!.kanbanTaskId).toBe("task-9");
  });

  it("refuses done until every criterion has passing evidence", async () => {
    const r = await acceptRequest({ title: "Ship fix", criteria: ["a", "b"] });
    await expect(setRequestStatus(r.id, "done")).rejects.toBeInstanceOf(CdoRuleError);
    await recordEvidence(r.id, {
      kind: "http",
      summary: "GET / → 200",
      criteria: [r.criteria[0]!.id],
    });
    // Failing evidence does not satisfy a criterion.
    await recordEvidence(r.id, {
      kind: "test",
      summary: "tests failed",
      criteria: [r.criteria[1]!.id],
      ok: false,
    });
    await expect(setRequestStatus(r.id, "done")).rejects.toThrow(/not proven yet/);
    await recordEvidence(r.id, {
      kind: "test",
      summary: "pnpm test exit 0",
      criteria: [r.criteria[1]!.id],
    });
    const done = await setRequestStatus(r.id, "done");
    expect(done.status).toBe("done");
    expect(done.closedAt).toBeTypeOf("number");
    expect(kanbanNotes.some((n) => n.includes("pnpm test exit 0"))).toBe(true);
  });

  it("refuses a request with no criteria and unknown criteria ids", async () => {
    const r = await acceptRequest({ title: "vague" });
    await expect(setRequestStatus(r.id, "done")).rejects.toThrow(
      /at least one acceptance criterion/,
    );
    await expect(
      recordEvidence(r.id, { kind: "note", summary: "x", criteria: ["ac_nope"] }),
    ).rejects.toThrow(/unknown criteria/);
  });

  it("monitoring status needs a linked monitor", async () => {
    const r = await acceptRequest({ title: "keep it up", criteria: ["up"] });
    await recordEvidence(r.id, { kind: "http", summary: "200", criteria: [r.criteria[0]!.id] });
    await expect(setRequestStatus(r.id, "monitoring")).rejects.toThrow(/needs a monitor/);
    addMonitor({ url: "https://acme.test", requestId: r.id });
    expect((await setRequestStatus(r.id, "monitoring")).status).toBe("monitoring");
  });
});

describe("checks", () => {
  it("probe reports status, latency and missing text", async () => {
    const ok = await probeUrl("https://acme.test/", {
      timeoutMs: 1000,
      fetch: fakeSite({ down: false }),
    });
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe(200);
    const miss = await probeUrl("https://acme.test/", {
      timeoutMs: 1000,
      mustContain: "Checkout",
      fetch: fakeSite({ down: false }),
    });
    expect(miss.ok).toBe(false);
    expect(miss.problems?.[0]).toMatch(/does not contain/);
  });

  it("a single dropped probe recovers on the confirm-retry", async () => {
    let n = 0;
    const flaky = (async () => {
      n += 1;
      if (n === 1)
        throw Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
      return new Response("<html>ok</html>", { status: 200 });
    }) as unknown as FetchLike;
    const m = addMonitor({ url: "https://flaky.test", failThreshold: 1, remediation: [] });
    const out = await checkMonitorNow(m.id, { fetch: flaky, sslInfo: noSsl, retryDelayMs: 0 });
    expect(out.result.state).toBe("up");
    expect(out.result.main.problems?.[0]).toMatch(/recovered on retry/);
    expect(sent).toHaveLength(0);
  });

  it("probe times out", async () => {
    const hang = (async (_u: string, init?: RequestInit) =>
      new Promise((_r, rej) =>
        init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))),
      )) as unknown as FetchLike;
    const p = await probeUrl("https://slow.test/", { timeoutMs: 50, fetch: hang });
    expect(p.ok).toBe(false);
    expect(p.error).toMatch(/timed out/);
  });

  it("withTimeout never hangs and a throwing fallback rejects", async () => {
    const { withTimeout } = await import("./checks.js");
    const never = new Promise<number>(() => {});
    expect(await withTimeout(never, 10, () => 7)).toBe(7);
    await expect(
      withTimeout(never, 10, () => {
        throw new Error("too slow");
      }),
    ).rejects.toThrow("too slow");
    expect(await withTimeout(Promise.resolve(1), 1000, () => 2)).toBe(1);
  });

  it("a hung TLS lookup does not wedge the check", async () => {
    const m = addMonitor({
      url: "https://hang.test",
      failThreshold: 1,
      remediation: [],
      timeoutMs: 1000,
    });
    const hang = () => new Promise<never>(() => {});
    const out = await checkMonitorNow(m.id, {
      fetch: fakeSite({ down: false }),
      sslInfo: hang,
      retryDelayMs: 0,
    });
    expect(out.result.ssl?.error).toMatch(/no answer/);
    expect(out.result.main.ok).toBe(true);
  }, 60_000);

  it("error rate counts the last hour", () => {
    const now = Date.now();
    const h = [
      { at: now - 10_000, ok: false, state: "down" as const },
      { at: now - 20_000, ok: true, state: "up" as const },
      { at: now - 7_200_000, ok: false, state: "down" as const },
    ];
    expect(rollingErrorRatePct(h, true, now)).toBe(33);
  });

  it("remediation is sanitized to the safe set", () => {
    expect(
      sanitizeRemediation([
        { kind: "shell", cmd: "rm -rf /" },
        { kind: "fly_restart", app: "bad app; rm" },
        { kind: "fly_restart", app: "my-app" },
        { kind: "http_hook", url: "https://api.netlify.com/build_hooks/x" },
        { kind: "agent" },
      ]),
    ).toEqual([
      { kind: "fly_restart", app: "my-app" },
      { kind: "http_hook", url: "https://api.netlify.com/build_hooks/x", method: "POST" },
      { kind: "agent" },
    ]);
  });
});

describe("monitor engine", () => {
  it("detects a simulated outage, alerts with evidence, remediates and resolves", async () => {
    const site = { down: false };
    const fetch = fakeSite(site);
    const hookCalls: string[] = [];
    const m = addMonitor({
      url: "https://acme.test",
      name: "Acme (test)",
      keyPages: [{ path: "/pricing" }],
      test: true,
      failThreshold: 2,
      remediation: [{ kind: "http_hook", url: "https://hooks.test/purge" }, { kind: "agent" }],
    });
    const deps = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).startsWith("https://hooks.test")) {
          hookCalls.push(String(input));
          return new Response("ok", { status: 200 });
        }
        return fetch(input as string, init);
      }) as FetchLike,
      sslInfo: noSsl,
      retryDelayMs: 0,
      wakeAgent: async (msg: string) => {
        woke.push(msg);
        return { ok: true, detail: "woke" };
      },
    };

    const up = await checkMonitorNow(m.id, deps);
    expect(up.result.state).toBe("up");
    expect(up.result.ssl?.daysLeft).toBeGreaterThan(80);

    site.down = true;
    const f1 = await checkMonitorNow(m.id, deps);
    expect(f1.result.state).toBe("down");
    expect(f1.incident).toBeUndefined(); // flap guard: 1 < failThreshold
    expect(sent).toHaveLength(0);

    const f2 = await checkMonitorNow(m.id, deps);
    expect(f2.incident?.severity).toBe("down");
    expect(sent[0]!.chatId).toBe("424242");
    expect(sent[0]!.text).toMatch(/TEST/);
    expect(sent[0]!.text).toMatch(/HTTP 503/);
    expect(sent[0]!.text).toMatch(/2 failed checks/);
    // First remediation ran right away and a re-check was requested.
    expect(hookCalls).toEqual(["https://hooks.test/purge"]);
    expect(getMonitor(m.id)!.nextCheckAt).toBeTypeOf("number");
    expect(dueMonitors([getMonitor(m.id)!], Date.now() + 31_000)).toHaveLength(1);

    site.down = false;
    const rec = await checkMonitorNow(m.id, deps);
    expect(rec.incident?.resolvedAt).toBeTypeOf("number");
    expect(sent.at(-1)!.text).toMatch(/RECOVERED/);
    expect(sent.at(-1)!.text).toMatch(/Fixed by: POST hook → HTTP 200/);
    expect(getMonitor(m.id)!.openIncidentId).toBeUndefined();
    expect(loadCdoState().incidents[0]!.alerts).toHaveLength(2);
  });

  it("flags a missing key page and slow responses", async () => {
    const m = addMonitor({
      url: "https://acme.test",
      keyPages: [{ path: "/missing" }],
      failThreshold: 1,
      remediation: [],
    });
    const out = await checkMonitorNow(m.id, {
      fetch: fakeSite({ down: false }),
      sslInfo: noSsl,
      retryDelayMs: 0,
    });
    expect(out.result.state).toBe("down");
    expect(out.result.reasons.join(" ")).toMatch(/\/missing: HTTP 404/);
    expect(sent[0]!.text).toMatch(/DOWN/);
  });

  it("warns about TLS expiry once per bucket without an incident", async () => {
    const m = addMonitor({ url: "https://acme.test", failThreshold: 1, remediation: [] });
    const soon = async () => ({ validTo: Date.now() + 5.5 * 86_400_000, issuer: "CA" });
    const a = await checkMonitorNow(m.id, {
      fetch: fakeSite({ down: false }),
      sslInfo: soon,
      retryDelayMs: 0,
    });
    expect(a.result.state).toBe("degraded");
    expect(a.incident).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toMatch(/expires in 5 day/);
    await checkMonitorNow(m.id, {
      fetch: fakeSite({ down: false }),
      sslInfo: soon,
      retryDelayMs: 0,
    });
    expect(sent).toHaveLength(1); // same bucket → no repeat
  });

  it("escalates once the remediation ladder is used up", async () => {
    const m = addMonitor({
      url: "https://acme.test",
      failThreshold: 1,
      remediation: [{ kind: "agent" }],
      maxRemediations: 1,
    });
    const deps = {
      fetch: fakeSite({ down: true }),
      sslInfo: noSsl,
      retryDelayMs: 0,
      wakeAgent: async () => ({ ok: true, detail: "woke" }),
    };
    await checkMonitorNow(m.id, deps); // opens + runs agent remediation
    // Pretend the last remediation was long ago.
    const st = loadCdoState();
    st.incidents[0]!.remediations[0]!.at = Date.now() - 10 * 60_000;
    const out = await checkMonitorNow(m.id, deps);
    expect(out.incident?.escalated).toBe(true);
    expect(sent.at(-1)!.text).toMatch(/STILL DOWN/);
  });
});

describe("watchdog", () => {
  it("records a verified run as evidence", async () => {
    const r = await acceptRequest({ title: "fix", criteria: ["x"] });
    linkRun(r.id, "run-ok", "coder");
    runStates.set("run-ok", { state: "verified", terminal: true, ok: true, reasons: [] });
    const actions = await runWatchdogPass();
    expect(actions.map((a) => a.kind)).toContain("run-verified");
    expect(getRequest(r.id)!.evidence.at(-1)!.ref).toBe("run-ok");
    // Handled once.
    expect(
      (await runWatchdogPass(Date.now() + 1)).filter((a) => a.kind === "run-verified"),
    ).toHaveLength(0);
  });

  it("resumes a failed run (403 hint), then escalates when resumes are used up", async () => {
    updateSettings({ maxAutoResumes: 1 });
    const r = await acceptRequest({ title: "deploy", criteria: ["live"] });
    linkRun(r.id, "run-1");
    runStates.set("run-1", {
      state: "failed",
      terminal: true,
      ok: false,
      reasons: ["HTTP 403 Forbidden from proxy"],
    });
    const a1 = await runWatchdogPass();
    expect(a1[0]!.kind).toBe("resume");
    expect(woke[0]).toMatch(/403\/auth die-off/);
    expect(woke[0]).toMatch(/different coder backend/);

    linkRun(r.id, "run-2");
    runStates.set("run-2", { state: "stalled", terminal: true, ok: false, reasons: [] });
    const a2 = await runWatchdogPass();
    expect(a2.map((a) => a.kind)).toContain("escalate");
    expect(sent.at(-1)!.text).toMatch(/CDO needs you/);
  });

  it("wakes the CDO on a stalled request and reminds about unanswered blockers", async () => {
    const r = await acceptRequest({ title: "idle", criteria: ["x"] });
    updateRequest(r.id, (x) => (x.lastProgressAt = Date.now() - 3 * 3_600_000));
    const a = await runWatchdogPass();
    expect(a[0]!.kind).toBe("resume");
    expect(woke[0]).toMatch(/no progress/);

    const b = await acceptRequest({ title: "needs key", criteria: ["x"] });
    addBlocker(b.id, "What is the Netlify token?");
    const later = Date.now() + 5 * 3_600_000;
    const a2 = await runWatchdogPass(later);
    expect(a2.some((x) => x.kind === "blocker-reminder")).toBe(true);
    expect(sent.some((s) => s.text.includes("What is the Netlify token?"))).toBe(true);
  });

  it("treats an overdue running run as hung", async () => {
    const r = await acceptRequest({ title: "slow", criteria: ["x"] });
    linkRun(r.id, "run-h");
    runStates.set("run-h", {
      state: "running",
      terminal: false,
      ok: false,
      reasons: [],
      overdue: true,
    });
    const a = await runWatchdogPass();
    expect(a[0]!.kind).toBe("resume");
    expect(woke[0]).toMatch(/long past its deadline/);
  });
});

describe("daily brief", () => {
  it("lists done + verified, monitored and open risks", async () => {
    const r = await acceptRequest({ title: "Landing fix", criteria: ["ok"] });
    await recordEvidence(r.id, {
      kind: "http",
      summary: "GET / 200",
      criteria: [r.criteria[0]!.id],
    });
    await setRequestStatus(r.id, "done");
    const b = await acceptRequest({ title: "Waiting", criteria: ["x"] });
    addBlocker(b.id, "approve the DNS change?");
    const m = addMonitor({
      url: "https://acme.test",
      name: "Acme",
      failThreshold: 1,
      remediation: [],
    });
    await checkMonitorNow(m.id, {
      fetch: fakeSite({ down: false }),
      sslInfo: noSsl,
      retryDelayMs: 0,
    });
    const text = buildBrief();
    expect(text).toMatch(/Done \+ verified \(24 h\): 1/);
    expect(text).toMatch(/Landing fix/);
    expect(text).toMatch(/Acme — UP · uptime 100%/);
    expect(text).toMatch(/Blocked: Waiting — waiting on you: approve the DNS change\?/);
  });
});
