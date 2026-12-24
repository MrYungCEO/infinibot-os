import { describe, expect, it } from "vitest";
import type { MeshAgent } from "../../views/agent-ops/activity-map";
import { applyDemoPayload, emptyDemoState, type DemoAgentView } from "./mesh-demo-model";
import { MeshDemoWorldSync, isDemoKey, toolsFor, type WorldEventLike } from "./mesh-demo-world-sync";

const puppet = (id: string, extra: Partial<DemoAgentView> = {}): DemoAgentView => ({
  id,
  sessionKey: `agent:demo:puppet:${id}`,
  demo: true,
  name: id,
  role: "Research",
  brain: "claude",
  state: "working",
  progress: 10,
  log: [],
  createdAt: 1,
  updatedAt: 1,
  expiresAt: 9e12,
  ...extra,
});

function harness(real: MeshAgent[] = [], force: "sim" | "live" | null = null) {
  const world = new Map<string, MeshAgent>(real.map((a) => [a.sessionKey, a]));
  const sent: WorldEventLike[][] = [];
  const follows: Array<string | null> = [];
  const cleans: boolean[] = [];
  let t = 1000;
  const sync = new MeshDemoWorldSync(
    {
      inject: (evs) => {
        sent.push(evs);
        for (const e of evs) {
          if (e.kind === "agent.spawn") world.set(e.agent.sessionKey, e.agent);
          if (e.kind === "agent.leave") world.delete(e.sessionKey);
        }
      },
      agents: () => world.values(),
      follow: (k) => follows.push(k),
      clean: (on) => cleans.push(on),
    },
    { clock: () => t, force },
  );
  return { sync, world, sent, follows, cleans, advance: (ms: number) => (t += ms) };
}

const realAgent = (key: string, status: string): MeshAgent => ({ sessionKey: key, agentId: "main", label: "TOFE WORLD build", nodeId: "local", status, progress: 0 });

describe("MeshDemoWorldSync", () => {
  it("feeds puppets into the real map when no real agent is working, and hides resting real agents", () => {
    const h = harness([realAgent("agent:main:subagent:x", "completed")]);
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("scout")] });
    h.sync.sync(m);
    expect(h.sync.mode).toBe("sim");
    const keys = [...h.world.keys()];
    expect(keys).toEqual(["agent:demo:puppet:scout"]);
    expect(keys.every(isDemoKey)).toBe(true);
    const flat = h.sent.flat();
    expect(flat.some((e) => e.kind === "agent.tool")).toBe(true);
  });

  it("leaves the real activity alone when a real agent is working", () => {
    const h = harness([realAgent("agent:main:subagent:y", "running")]);
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("scout")] });
    h.sync.sync(m);
    expect(h.sync.mode).toBe("live");
    expect(h.sent).toEqual([]);
    expect([...h.world.keys()]).toEqual(["agent:main:subagent:y"]);
  });

  it("maps packets to hand-offs, done to completion, focus to the camera, and restores real agents on clear", () => {
    const h = harness([realAgent("agent:main:subagent:x", "completed")]);
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("a"), puppet("b")] });
    h.sync.sync(m);
    const fx = { fx: "packets" as const, from: "a", to: "b", at: 0 };
    h.sync.sync(m, fx);
    expect(h.sent.flat()).toContainEqual({ kind: "agent.message", from: "agent:demo:puppet:a", to: "agent:demo:puppet:b", type: "handoff" });
    h.sync.sync(m, { fx: "focus", target: "b", at: 0 });
    expect(h.follows).toContain("agent:demo:puppet:b");
    applyDemoPayload(m, { op: "update", agents: [{ ...m.agents.get("a")!, state: "done" }] });
    h.sync.sync(m);
    expect(h.sent.flat()).toContainEqual(expect.objectContaining({ kind: "agent.complete", sessionKey: "agent:demo:puppet:a", success: true }));
    applyDemoPayload(m, { op: "clear" });
    h.sync.sync(m);
    expect(h.sync.mode).toBe("off");
    expect([...h.world.keys()]).toEqual(["agent:main:subagent:x"]);
    expect(h.cleans).toEqual([true, false]);
  });

  it("keeps working puppets moving with periodic tool beats", () => {
    const h = harness();
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("w", { name: "Writer", role: "Scripts" })] });
    h.sync.sync(m);
    const before = h.sent.flat().filter((e) => e.kind === "agent.tool").length;
    h.advance(3300);
    h.sync.tick(m);
    h.advance(3300);
    h.sync.tick(m);
    expect(h.sent.flat().filter((e) => e.kind === "agent.tool").length).toBe(before + 2);
  });

  it("routes roles to rooms by tool kind", () => {
    expect(toolsFor({ name: "Scout", role: "YouTube outliers", brain: "gemini" })[0][0]).toBe("web_search");
    expect(toolsFor({ name: "Builder", role: "Claude Code", brain: "claude" })[0][0]).toBe("edit");
    expect(toolsFor({ name: "Designer", role: "Board", brain: "gemini" })[0][0]).toBe("image_generate");
  });

  it("?demo=sim forces the simulation even while real agents work, and restores them after", () => {
    const h = harness([realAgent("agent:main:subagent:y", "running")], "sim");
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("scout")] });
    h.sync.sync(m);
    expect(h.sync.mode).toBe("sim");
    expect([...h.world.keys()]).toEqual(["agent:demo:puppet:scout"]);
    applyDemoPayload(m, { op: "clear" });
    h.sync.sync(m);
    expect([...h.world.keys()]).toEqual(["agent:main:subagent:y"]);
  });

  it("waits for the map's first snapshot before deciding real vs simulated", () => {
    let ready = false;
    const world = new Map<string, MeshAgent>();
    let t = 0;
    const sync = new MeshDemoWorldSync({ inject: () => {}, agents: () => world.values(), ready: () => ready }, { clock: () => t });
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("scout")] });
    sync.sync(m);
    expect(sync.mode).toBe("off");
    expect(sync.pending).toBe(true);
    // The snapshot lands with a working real agent: real activity wins.
    world.set("agent:main:subagent:y", realAgent("agent:main:subagent:y", "running"));
    ready = true;
    t += 1000;
    sync.sync(m);
    expect(sync.mode).toBe("live");
  });

  it("recovers when the map swaps its world (live-map remount / fresh snapshot): demo team back, real agents hidden again", () => {
    const h = harness([realAgent("agent:main:subagent:x", "completed")]);
    const m = emptyDemoState();
    applyDemoPayload(m, { op: "spawn", agents: [puppet("lead"), puppet("scout")] });
    h.sync.sync(m);
    expect([...h.world.keys()].every(isDemoKey)).toBe(true);
    // The viz remounts: a new world arrives holding only the real (resting) agent.
    h.world.clear();
    h.world.set("agent:main:subagent:x", realAgent("agent:main:subagent:x", "completed"));
    h.advance(1000);
    h.sync.tick(m);
    expect([...h.world.keys()].sort()).toEqual(["agent:demo:puppet:lead", "agent:demo:puppet:scout"]);
    expect(h.cleans.filter(Boolean).length).toBeGreaterThanOrEqual(2);
    // A steady tick adds nothing new.
    const n = h.sent.length;
    h.advance(100);
    h.sync.tick(m);
    expect(h.sent.length).toBe(n);
    // Clearing still restores the real agent exactly once.
    applyDemoPayload(m, { op: "clear" });
    h.sync.sync(m);
    expect([...h.world.keys()]).toEqual(["agent:main:subagent:x"]);
  });
});
