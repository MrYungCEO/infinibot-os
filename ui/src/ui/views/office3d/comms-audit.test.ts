import { describe, expect, it } from "vitest";
import { bindOfficeAgents, type LiveRun } from "./agent-binding";
import { AUDIT_TIMEOUT_MS, CommsDirector, DESK_WALK_MS, WALK_TIMEOUT_MS, MAX_BEATS_PER_SEC, REPORT_MS, RESTING_MS, VERDICT_MS, normalizeFrame, resolveParticipant, signalsFromRecords } from "./comms-model";
import { TOOL_HOT_MS, THINK_AFTER_MS, derivePhase, toolFamily, verdictOf } from "./run-phase";

const now = 1_800_000_000_000;
const run = (p: Partial<LiveRun> & { sessionKey: string; agentId: string }): LiveRun => ({ label: p.sessionKey, status: "running", lastActivityAt: now - 1000, ...p });

describe("run phase derivation (real run data → clear status)", () => {
  it("idle / thinking / working / tool / approval / blocked / failed", () => {
    expect(derivePhase({ now }).phase).toBe("idle");
    expect(derivePhase({ run: { status: "running", lastActivityAt: now - 500 }, now }).phase).toBe("working");
    expect(derivePhase({ run: { status: "running", lastActivityAt: now - THINK_AFTER_MS - 1 }, now }).phase).toBe("thinking");
    const t = derivePhase({ run: { status: "running" }, tool: { kind: "bash", label: "Bash: pnpm test", at: now - 2000 }, now });
    expect(t).toMatchObject({ phase: "tool", toolLabel: "Bash: pnpm test", toolFamily: "shell" });
    expect(derivePhase({ run: { status: "running" }, tool: { kind: "bash", label: "x", at: now - TOOL_HOT_MS - 1 }, now }).phase).toBe("working");
    expect(derivePhase({ run: { status: "needs_input" }, now }).phase).toBe("approval");
    expect(derivePhase({ run: { status: "running" }, checkpointPending: true, now }).phase).toBe("approval");
    expect(derivePhase({ run: { status: "blocked" }, now }).phase).toBe("blocked");
    expect(derivePhase({ run: { status: "failed" }, now }).phase).toBe("failed");
  });

  it("verification reviewing → in audit; journey verdicts → done / failed / blocked", () => {
    expect(derivePhase({ run: { status: "running" }, verification: { state: "reviewing" }, now }).phase).toBe("audit");
    expect(derivePhase({ journey: { stage: "audit" }, now }).phase).toBe("audit");
    expect(derivePhase({ journey: { stage: "verdict", verdict: "VERIFIED" }, now })).toMatchObject({ phase: "done", verdict: "VERIFIED", progress: 1 });
    expect(derivePhase({ journey: { stage: "verdict", verdict: "FAILED" }, now }).phase).toBe("failed");
    expect(derivePhase({ journey: { stage: "to-desk", verdict: "UNVERIFIED" }, now }).phase).toBe("blocked");
    expect(derivePhase({ journey: { stage: "to-spawner", verdict: "VERIFIED" }, now }).label).toBe("Reporting back");
  });

  it("progress + elapsed + tool families match the 2D map", () => {
    const p = derivePhase({ run: { status: "running", progress: 42, startedAt: now - 65_000 }, now });
    expect(p.progress).toBeCloseTo(0.42);
    expect(p.elapsedMs).toBe(65_000);
    expect(toolFamily("Edit")).toBe("edit");
    expect(toolFamily("web_fetch")).toBe("web");
    expect(toolFamily("sessions_send")).toBe("agent");
    expect(verdictOf("stalled")).toBe("UNVERIFIED");
    expect(verdictOf("reviewing")).toBeNull();
  });
});

describe("parent resolution for report-back", () => {
  const occ = new Set(["main", "cmo", "agent:main:subagent:aa"]);
  const runKeys = new Map([["agent:cmo:contact", "cmo"]]);
  it("maps spawner session keys to the agent that spawned the run", () => {
    expect(resolveParticipant("agent:main:mcp-my-host-2550165-68e16b", occ, runKeys, { operatorId: "main" })).toBe("main");
    expect(resolveParticipant("agent:main:voicecall-owner:local:mobile-x:dlg-1", occ, runKeys, { operatorId: "main" })).toBe("main");
    expect(resolveParticipant("agent:cmo:contact", occ, runKeys)).toBe("cmo");
    expect(resolveParticipant("agent:main:subagent:aa", occ, runKeys)).toBe("agent:main:subagent:aa");
    expect(resolveParticipant("operator", occ, runKeys, { operatorId: "main" })).toBe("main");
    // A run spawned by an agent nobody shows → the operator desk.
    expect(resolveParticipant("agent:scout:main", occ, runKeys, { operatorId: "main" })).toBe("main");
    expect(resolveParticipant("run:r1", occ, runKeys, { runIdToKey: new Map([["r1", "agent:main:subagent:aa"]]) })).toBe("agent:main:subagent:aa");
  });

  it("normalizes the real gateway payloads", () => {
    const spawn = normalizeFrame({ event: "subagent.spawned", payload: { runId: "r1", sessionKey: "agent:main:subagent:aa", requesterSessionKey: "agent:main:mcp-x", label: "Fix VG link", task: "Fix /mobile-web 503", ts: now } });
    expect(spawn[0]).toMatchObject({ kind: "spawn", key: "agent:main:subagent:aa", parentKey: "agent:main:mcp-x", runId: "r1" });
    expect(normalizeFrame({ event: "subagent.error", payload: { sessionKey: "k", outcome: { status: "error" } } })[0]).toMatchObject({ kind: "complete", success: false });
    expect(normalizeFrame({ event: "verification.completion", payload: { childSessionKey: "k", state: "verified", verdict: "VERIFIED" } })[0]).toMatchObject({ kind: "verdict", verdict: "VERIFIED" });
    expect(normalizeFrame({ event: "verification.completion", payload: { childSessionKey: "k", state: "continuing" } })[0]).toMatchObject({ kind: "continue" });
    expect(normalizeFrame({ event: "subagent.message", payload: { sessionKey: "k", text: "also add tests", from: "operator", status: "delivered" } })).toEqual([]);
    expect(normalizeFrame({ event: "agent.mail", payload: { fromAgentId: "monitor", toAgentId: "main", text: "Health pulse" } })[0]).toMatchObject({ kind: "message", from: "agent:monitor:main", to: "agent:main:main" });
    expect(signalsFromRecords([{ childSessionKey: "k", state: "reviewing" }, { childSessionKey: "j", state: "failed" }]).map((s) => s.kind)).toEqual(["reviewing", "verdict"]);
  });
});

describe("audit-phase sequencing (every run visits the Auditor room before completion)", () => {
  const occupants = new Set(["main", "agent:main:subagent:aa"]);
  const mk = () => new CommsDirector({ resolve: (k) => resolveParticipant(k, occupants, new Map(), { operatorId: "main" }) });

  it("VERIFIED: work → to-audit → audit → verdict → to-spawner → report → leave → gone", () => {
    const d = mk();
    const K = "agent:main:subagent:aa";
    d.ingest(normalizeFrame({ event: "subagent.spawned", payload: { sessionKey: K, requesterSessionKey: "agent:main:mcp-1", label: "Ship VG", task: "Build it" } }), now);
    const assign = d.takeBeats();
    expect(assign).toHaveLength(1);
    expect(assign[0]).toMatchObject({ kind: "assign", from: "main", to: K });
    d.ingest(normalizeFrame({ event: "subagent.complete", payload: { sessionKey: K } }), now + 10);
    expect(d.journeyOf(K)!.stage).toBe("to-audit");
    // Verdict arrives while still walking: it is held until the run is IN the Auditor room.
    d.ingest(normalizeFrame({ event: "verification.completion", payload: { childSessionKey: K, state: "verified", verdict: "VERIFIED", summary: "Built + tests green" } }), now + 20);
    expect(d.journeyOf(K)!.stage).toBe("to-audit");
    d.arrived(K, now + 30);
    expect(d.journeyOf(K)).toMatchObject({ stage: "verdict", verdict: "VERIFIED" });
    expect(d.takeBeats().map((b) => b.kind)).toEqual(["burst", "verdict"]);
    d.tick(now + 30 + VERDICT_MS + 1);
    expect(d.journeyOf(K)!.stage).toBe("to-spawner");
    const rep = d.takeBeats();
    expect(rep[0]).toMatchObject({ kind: "report", from: K, to: "main", text: "Built + tests green", verdict: "VERIFIED" });
    d.arrived(K, now + 40 + VERDICT_MS);
    expect(d.journeyOf(K)!.stage).toBe("report");
    expect(d.takeBeats().map((b) => b.kind)).toEqual(["burst"]);
    d.tick(now + 50 + VERDICT_MS + REPORT_MS);
    expect(d.journeyOf(K)!.stage).toBe("leave");
    d.arrived(K, now + 60 + VERDICT_MS + REPORT_MS);
    expect(d.journeyOf(K)!.stage).toBe("gone");
  });

  it("FAILED / UNVERIFIED: stamp, back to the desk, rest, leave; auto-continue returns to work", () => {
    const d = mk();
    const K = "agent:main:subagent:aa";
    d.track(K, { label: "Fix", parentKey: "agent:main:mcp-1" }, now);
    d.ingest([{ kind: "reviewing", key: K, at: now }], now);
    d.arrived(K, now + 1);
    expect(d.journeyOf(K)!.stage).toBe("audit");
    d.ingest([{ kind: "verdict", key: K, verdict: "UNVERIFIED", at: now + 2 }], now + 2);
    expect(d.journeyOf(K)).toMatchObject({ stage: "verdict", verdict: "UNVERIFIED" });
    d.tick(now + 3 + VERDICT_MS);
    expect(d.journeyOf(K)!.stage).toBe("to-desk");
    // Desk walks aren't errands: they settle on their own.
    d.tick(now + 4 + VERDICT_MS + DESK_WALK_MS);
    expect(d.journeyOf(K)!.stage).toBe("resting");
    d.ingest([{ kind: "continue", key: K, at: now + 5 + VERDICT_MS }], now + 5 + VERDICT_MS);
    expect(d.journeyOf(K)!.stage).toBe("work");
    d.ingest([{ kind: "complete", key: K, success: false, at: now + 6 + VERDICT_MS }], now + 6 + VERDICT_MS);
    d.arrived(K, now + 7 + VERDICT_MS);
    d.tick(now + 8 + VERDICT_MS + AUDIT_TIMEOUT_MS);
    expect(d.journeyOf(K)).toMatchObject({ stage: "verdict", verdict: "FAILED" });
    d.tick(now + 9 + 2 * VERDICT_MS + AUDIT_TIMEOUT_MS);
    d.arrived(K, now + 10 + 2 * VERDICT_MS + AUDIT_TIMEOUT_MS);
    d.tick(now + 11 + 2 * VERDICT_MS + AUDIT_TIMEOUT_MS + RESTING_MS);
    expect(d.journeyOf(K)!.stage).toBe("leave");
  });

  it("walks that never report arrival settle (no run gets stuck on stage)", () => {
    const d = mk();
    const K = "agent:main:subagent:aa";
    d.track(K, {}, now);
    d.ingest([{ kind: "complete", key: K, success: true, at: now }], now);
    d.tick(now + WALK_TIMEOUT_MS + 1);
    expect(d.journeyOf(K)!.stage).toBe("audit");
  });

  it("old verdicts of runs never seen working stay off the map", () => {
    const d = mk();
    d.ingest(signalsFromRecords([{ childSessionKey: "agent:main:subagent:old", state: "verified" }]), now);
    expect(d.journeyOf("agent:main:subagent:old")).toBeUndefined();
    expect(d.takeBeats()).toEqual([]);
  });
});

describe("cross-message arc creation", () => {
  it("operator / agent mail / review messages become arcs between the right avatars, deduped + throttled", () => {
    const occupants = new Set(["main", "cmo", "agent:main:subagent:aa", "qa"]);
    const d = new CommsDirector({ resolve: (k) => resolveParticipant(k, occupants, new Map(), { operatorId: "main", auditorId: "qa", runIdToKey: new Map([["r1", "agent:main:subagent:aa"]]) }) });
    d.ingest(normalizeFrame({ event: "subagent.message", payload: { runId: "r1", sessionKey: "agent:main:subagent:aa", text: "Also add tests", from: "operator", status: "queued", ts: now } }), now);
    d.ingest(normalizeFrame({ event: "subagent.message", payload: { runId: "r1", sessionKey: "agent:main:subagent:aa", text: "Also add tests", from: "operator", status: "queued", ts: now } }), now);
    d.ingest(normalizeFrame({ event: "agent.mail", payload: { fromAgentId: "cmo", toAgentId: "main", text: "Campaign brief ready", via: "agent_bus" } }), now);
    d.ingest(normalizeFrame({ event: "review.message", payload: { message: { runId: "r1", from: "auditor", fromAgent: "auditor", title: "Missing evidence", text: "Add a screenshot" } } }), now);
    const beats = d.takeBeats();
    expect(beats.map((b) => b.kind === "message" && [b.from, b.to, b.label])).toEqual([
      ["main", "agent:main:subagent:aa", "Operator message"],
      ["cmo", "main", "Agent mail"],
      ["qa", "agent:main:subagent:aa", "Auditor review"],
    ]);
    expect(d.log).toHaveLength(3);
    for (let i = 0; i < 20; i++) d.ingest([{ kind: "message", from: "agent:cmo:main", to: "agent:main:main", text: `burst ${i}`, via: "agent_bus", at: now + 5000 }], now + 5000);
    expect(d.takeBeats().length).toBe(MAX_BEATS_PER_SEC);
  });
});

describe("office population: pinned ∪ running only", () => {
  const rows = ["main", "acme-ceo", "cmo", "cdo", "scout", "ledger", "designer"].map((id) => ({ id }));
  it("shows pinned agents + agents/runs actually running; idle unpinned agents and finished runs stay out", () => {
    const list = bindOfficeAgents({
      rows,
      defaultId: "main",
      now,
      pinned: ["acme-ceo", "cmo", "main"],
      runs: [
        run({ sessionKey: "agent:scout:main", agentId: "scout", status: "running" }),
        run({ sessionKey: "agent:main:subagent:a", agentId: "main", label: "Coder A", isBuild: true }),
        run({ sessionKey: "agent:main:subagent:b", agentId: "main", label: "Coder B", isBuild: true }),
        run({ sessionKey: "agent:main:subagent:old", agentId: "main", status: "completed" }),
        run({ sessionKey: "agent:ledger:main", agentId: "ledger", status: "completed" }),
      ],
    });
    expect(list.map((a) => a.id).sort()).toEqual(["agent:main:subagent:a", "agent:main:subagent:b", "cmo", "acme-ceo", "main", "scout"].sort());
    const a = list.find((x) => x.id === "agent:main:subagent:a")!;
    expect(a).toMatchObject({ worker: true, role: "engineering", agentId: "main" });
    expect(list.find((x) => x.id === "acme-ceo")).toMatchObject({ pinned: true, role: "ceo", status: "idle" });
    expect(list.find((x) => x.id === "main")!.run).toBeUndefined(); // main's sub-agent runs are separate workers
  });

  it("finished runs stay only while lingering (audit / report walk), then leave", () => {
    const base = { rows, defaultId: "main", now, pinned: [] as string[] };
    const done = run({ sessionKey: "agent:main:subagent:a", agentId: "main", status: "completed", label: "Coder A" });
    expect(bindOfficeAgents({ ...base, runs: [done] })).toEqual([]);
    const lingering = bindOfficeAgents({ ...base, runs: [done], lingering: [done] });
    expect(lingering.map((x) => [x.id, x.lingering])).toEqual([["agent:main:subagent:a", true]]);
    // A pinned agent's own finished run walks as the agent itself, not a duplicate avatar.
    const cmoRun = run({ sessionKey: "agent:cmo:subagent:z", agentId: "cmo", status: "completed" });
    const cmo = bindOfficeAgents({ ...base, pinned: ["cmo"], runs: [cmoRun], lingering: [cmoRun] });
    expect(cmo.map((x) => x.id)).toEqual(["cmo"]);
    expect(cmo[0]).toMatchObject({ lingering: true, sessionKey: "agent:cmo:subagent:z" });
  });

  it("the occupant budget never drops a pinned agent", () => {
    const runs = Array.from({ length: 30 }, (_, i) => run({ sessionKey: `agent:main:subagent:${i}`, agentId: "main" }));
    const list = bindOfficeAgents({ rows, defaultId: "main", now, pinned: ["acme-ceo", "cmo", "cdo", "main"], runs, max: 12 });
    expect(list).toHaveLength(12);
    for (const id of ["acme-ceo", "cmo", "cdo", "main"]) expect(list.some((a) => a.id === id)).toBe(true);
  });

  it("demo/harness only: no pinned list seats every configured agent", () => {
    expect(bindOfficeAgents({ rows, defaultId: "main", now, runs: [] })).toHaveLength(rows.length);
  });
});
