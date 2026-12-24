import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TTL_SEC,
  DEMO_KEY_PREFIX,
  MAX_PUPPETS,
  MeshDemoStore,
  isDemoSessionKey,
  normalizeBrain,
  type MeshDemoEventPayload,
} from "./store.js";

function mk(start = 1_000_000) {
  let t = start;
  const events: MeshDemoEventPayload[] = [];
  const store = new MeshDemoStore(
    (p) => events.push(p),
    () => t,
  );
  return { store, events, tick: (ms: number) => (t += ms) };
}

describe("MeshDemoStore", () => {
  it("spawns flagged puppets with demo keys and broadcasts them", () => {
    const { store, events } = mk();
    const [a] = store.spawn({
      id: "scout",
      name: "Scout",
      role: "research",
      brain: "claude",
      state: "thinking",
    });
    expect(a.demo).toBe(true);
    expect(a.sessionKey).toBe(`${DEMO_KEY_PREFIX}scout`);
    expect(isDemoSessionKey(a.sessionKey)).toBe(true);
    expect(a.brain).toBe("claude");
    expect(a.state).toBe("thinking");
    expect(a.expiresAt).toBe(1_000_000 + DEFAULT_TTL_SEC * 1000);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ demo: true, op: "spawn", seq: 1 });
  });

  it("spawns a batch and normalizes brain aliases", () => {
    const { store } = mk();
    const out = store.spawn({
      agents: [
        { id: "a", brain: "gpt-4o" },
        { id: "b", brain: "ollama" },
        { id: "c", brain: "codex" },
        { id: "d" },
      ],
    });
    expect(out.map((x) => x.brain)).toEqual(["chatgpt", "local", "codex", "infinibot"]);
    expect(normalizeBrain("anthropic")).toBe("claude");
    expect(() => normalizeBrain("nope")).toThrow(/unknown brain/);
  });

  it("rejects bad ids, states and the puppet cap", () => {
    const { store } = mk();
    expect(() => store.spawn({ id: "../etc" })).toThrow(/id must be/);
    expect(() => store.spawn({ id: "x", state: "sleeping" })).toThrow(/unknown state/);
    for (let i = 0; i < MAX_PUPPETS; i++) store.spawn({ id: `p${i}` });
    expect(() => store.spawn({ id: "one-more" })).toThrow(/at most/);
    // Re-spawning an existing id replaces it and is allowed at the cap.
    expect(() => store.spawn({ id: "p0", name: "again" })).not.toThrow();
  });

  it("updates state/progress, appends capped logs, done → 100%", () => {
    const { store, events } = mk();
    store.spawn({ id: "w", progress: 10 });
    for (let i = 0; i < 12; i++) store.update({ id: "w", log: `line ${i}` });
    const done = store.update({ id: "w", state: "done" });
    expect(done.progress).toBe(100);
    expect(done.log).toHaveLength(8);
    expect(done.log.at(-1)).toBe("line 11");
    expect(store.update({ id: "w", progress: 400 }).progress).toBe(100);
    expect(events.at(-1)?.op).toBe("update");
    expect(() => store.update({ id: "ghost" })).toThrow(/no demo agent/);
  });

  it("links, unlinks and drops links with their agents", () => {
    const { store, events } = mk();
    store.spawn({ agents: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    const l = store.link({ from: "a", to: "b", label: "brief" });
    expect(l).toMatchObject({ id: "a--b", from: "a", to: "b", demo: true });
    store.link({ from: "b", to: "c" });
    expect(() => store.link({ from: "a", to: "a" })).toThrow(/two different/);
    expect(store.unlink({ from: "b", to: "a" })).toEqual(["a--b"]);
    const removed = store.remove({ id: "c" });
    expect(removed).toEqual(["c"]);
    expect(events.at(-1)).toMatchObject({ op: "remove", removed: ["c"], removedLinks: ["b--c"] });
    expect(store.snapshot().links).toHaveLength(0);
  });

  it("validates fx targets", () => {
    const { store, events } = mk();
    store.spawn({ agents: [{ id: "a" }, { id: "b" }] });
    expect(store.fx({ fx: "verified", target: "a" })).toMatchObject({
      fx: "verified",
      target: "a",
    });
    expect(
      store.fx({ fx: "packets", from: "a", to: "b", opts: { count: 5, nested: { x: 1 } } }).opts,
    ).toEqual({ count: 5 });
    expect(store.fx({ fx: "assemble" }).ids).toEqual(["a", "b"]);
    expect(store.fx({ fx: "resetCamera" }).fx).toBe("resetCamera");
    expect(() => store.fx({ fx: "explode", target: "a" })).toThrow(/unknown fx/);
    expect(() => store.fx({ fx: "focus", target: "zzz" })).toThrow(/no demo agent/);
    expect(events.filter((e) => e.op === "fx")).toHaveLength(4);
  });

  it("expires puppets after their TTL (sweep + snapshot)", () => {
    const { store, events, tick } = mk();
    store.spawn({ id: "short", ttlSec: 10 });
    store.spawn({ id: "long", ttlSec: 600 });
    tick(11_000);
    expect(store.snapshot().agents.map((a) => a.id)).toEqual(["long"]);
    expect(events.at(-1)).toMatchObject({ op: "remove", removed: ["short"], reason: "ttl" });
    tick(600_000);
    expect(store.sweep()).toEqual(["long"]);
    expect(store.size).toBe(0);
  });

  it("clamps TTL to the 2 h maximum and clear() resets the stage", () => {
    const { store } = mk(0);
    const [a] = store.spawn({ id: "x", ttlSec: 99_999 });
    expect(a.expiresAt).toBe(2 * 60 * 60 * 1000);
    store.setStage({ hideReal: true });
    expect(store.snapshot().stage.hideReal).toBe(true);
    expect(store.clear()).toBe(1);
    expect(store.snapshot()).toMatchObject({ agents: [], links: [], stage: { hideReal: false } });
  });

  it("the sweep timer is unref'd and stoppable", () => {
    vi.useFakeTimers();
    try {
      const { store } = mk();
      store.startSweep(1000);
      store.stopSweep();
    } finally {
      vi.useRealTimers();
    }
  });
});
