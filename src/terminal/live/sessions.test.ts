import { describe, expect, it } from "vitest";

import {
  buildLiveSessions,
  sameEntry,
  toWire,
  type BuildInput,
  type LiveSessionInternal,
  type TmuxSessionRow,
} from "./sessions.js";

const NOW = 1_800_000_000_000;
const row = (name: string, over: Partial<TmuxSessionRow> = {}): TmuxSessionRow => ({
  socket: "own",
  name,
  attached: 0,
  createdAt: NOW - 60_000,
  activityAt: NOW - 1000,
  command: "sh",
  cwd: "/w",
  ...over,
});
const build = (over: Partial<BuildInput> = {}) =>
  buildLiveSessions({
    now: NOW,
    tmux: [],
    runs: [],
    record: () => undefined,
    recentRecords: [],
    terminals: [],
    durableKeys: new Map([
      ["coder_a", "coder-a"],
      ["coder_a_c2", "coder-a-c2"],
    ]),
    facts: () => ({ activityAt: NOW - 1000, backend: "claude-code" }),
    ...over,
  });
const record = (state: string, over = {}) => ({
  runId: "coder-a",
  label: "Fix it",
  backend: "codex",
  state,
  startedAt: NOW - 90_000,
  terminalAt: null,
  ...over,
});

describe("buildLiveSessions", () => {
  it("sorts sessions into subagents, terminals and others", () => {
    const list = build({
      tmux: [
        row("infinibot_spawn_coder_a"),
        row("infinibot_term_1_x", { command: "claude" }),
        row("infinibot_chatclaude_1"),
        row("mywork", { socket: "default" }),
        row("infinibot_spawn_coder_foreign"),
      ],
      terminals: [{ id: "term-1-x", title: "API", cwd: "/api" }],
    });
    const by = Object.fromEntries(list.map((e) => [e.id, e]));
    expect(by["spawn:coder-a"]).toMatchObject({
      group: "subagent",
      state: "working",
      source: "log",
      backend: "claude-code",
    });
    expect(by["term:term_1_x"]).toMatchObject({
      group: "terminal",
      label: "API",
      backend: "claude-code",
      source: "pane",
    });
    expect(by["term:chatclaude_1"].label).toBe("CLI chat");
    expect(by["other:default:mywork"]).toMatchObject({ group: "other", source: "pane" });
    // another gateway's run is listed but can never be read
    expect(by["other:own:infinibot_spawn_coder_foreign"]).toMatchObject({
      group: "other",
      source: "none",
    });
  });

  it("follows a resumed attempt as the same tile", () => {
    const list = build({
      tmux: [
        row("infinibot_spawn_coder_a", { createdAt: 1 }),
        row("infinibot_spawn_coder_a_c2", { createdAt: 2 }),
      ],
      record: (id) => (id === "coder-a" ? record("running") : undefined),
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: "spawn:coder-a",
      durableKey: "coder-a-c2",
      attempt: 2,
      label: "Fix it",
    });
  });

  it.each([
    ["reviewing", "reviewing", false],
    ["verified", "verified", true],
    ["unverified", "unverified", true],
    ["failed", "failed", true],
    ["stalled", "stalled", false],
    ["needs_input", "waiting", false],
  ])("record %s → %s", (state, want, finished) => {
    const [e] = build({ tmux: [row("infinibot_spawn_coder_a")], record: () => record(state) });
    expect(e).toMatchObject({ state: want, finished });
  });

  it("marks waiting and quiet runs", () => {
    const tmux = [row("infinibot_spawn_coder_a")];
    expect(build({ tmux, waitingOn: () => "Ship it?" })[0]).toMatchObject({
      state: "waiting",
      reason: "Ship it?",
    });
    expect(build({ tmux, facts: () => ({ activityAt: NOW - 25 * 60_000 }) })[0]).toMatchObject({
      state: "stalled",
      reason: "No output for 25 minutes.",
    });
  });

  it("shows a run as reviewing from the moment its session ends", () => {
    const tmux = [row("infinibot_spawn_coder_a")];
    const run = { runId: "coder-a", coderBackend: "claude-code", createdAt: NOW - 5000 };
    const base = { runs: [run], record: () => record("running") };
    const previous = new Map(build({ ...base, tmux }).map((e) => [e.id, e]));
    expect(build({ ...base, previous })[0]).toMatchObject({ state: "reviewing", live: false });
    // not started yet: no session so far, and no exit code
    expect(build({ ...base, facts: () => ({ exitCode: null }) })[0].state).toBe("working");
  });

  it("drops a review that was left behind by a crash", () => {
    const quiet = (min: number) => ({
      runs: [{ runId: "coder-a", coderBackend: "claude-code", createdAt: NOW - 5 * 3_600_000 }],
      record: () => record("reviewing"),
      facts: () => ({ activityAt: NOW - min * 60_000 }),
    });
    expect(build(quiet(30))[0]).toMatchObject({ state: "reviewing" });
    expect(build(quiet(90))).toEqual([]);
    // Still running in tmux: always listed.
    expect(build({ ...quiet(90), tmux: [row("infinibot_spawn_coder_a")] })).toHaveLength(1);
  });

  it("settles an ended run, keeps it a while, then drops it", () => {
    const live = build({ tmux: [row("infinibot_spawn_coder_a")] });
    const previous = new Map<string, LiveSessionInternal>(live.map((e) => [e.id, e]));
    const [done] = build({ previous, facts: () => ({ exitCode: 0 }) });
    expect(done).toMatchObject({ state: "finished", finished: true, live: false, endedAt: NOW });
    expect(build({ previous, facts: () => ({ exitCode: 3 }) })[0]).toMatchObject({
      state: "failed",
    });
    expect(build({ previous, facts: () => ({ exitCode: null }) })[0]).toMatchObject({
      state: "stopped",
    });
    expect(
      build({
        previous: new Map([[done.id, done]]),
        now: NOW + 11 * 60_000,
        facts: () => ({ exitCode: 0 }),
      }),
    ).toEqual([]);
  });

  it("rebuilds the Finished group from records after a restart", () => {
    const rec = record("verified", { terminalAt: NOW - 60_000 });
    const [e] = build({ recentRecords: [rec], record: () => rec });
    expect(e).toMatchObject({
      state: "verified",
      finished: true,
      endedAt: NOW - 60_000,
      source: "log",
    });
  });

  it("shows CLI runs without a tmux session, and stopped ones as stopped", () => {
    const run = { runId: "r1", coderBackend: "grok", createdAt: NOW - 5000 };
    expect(build({ runs: [run] })[0]).toMatchObject({
      state: "working",
      live: true,
      source: "none",
      backend: "grok",
    });
    expect(
      build({
        runs: [
          { ...run, endedAt: NOW - 10, outcome: { status: "error", error: "Stopped by operator" } },
        ],
      })[0].state,
    ).toBe("stopped");
    expect(build({ runs: [{ runId: "api", createdAt: NOW }] })).toEqual([]); // not a CLI run
  });

  it("keeps a stopped run stopped after the registry forgets it", () => {
    const run = {
      runId: "coder-a",
      coderBackend: "codex",
      createdAt: NOW,
      endedAt: NOW,
      outcome: { status: "error", error: "Stopped by operator" },
    };
    const rec = record("failed", { terminalAt: NOW });
    const previous = new Map(build({ runs: [run], record: () => rec }).map((e) => [e.id, e]));
    expect(build({ previous, record: () => rec })[0].state).toBe("stopped");
    expect(build({ recentRecords: [rec], record: () => rec })[0].state).toBe("failed");
  });

  it("does not leak tmux targets, and ignores small activity moves", () => {
    const [e] = build({ tmux: [row("infinibot_spawn_coder_a")] });
    expect(toWire(e)).not.toHaveProperty("tmux");
    expect(sameEntry(e, { ...e, lastActivityAt: e.lastActivityAt! + 1000 })).toBe(true);
    expect(sameEntry(e, { ...e, state: "waiting" })).toBe(false);
  });
});
