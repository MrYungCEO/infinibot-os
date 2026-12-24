import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { collectDescendants, readProcTable } from "../../process/proc-tree.js";
import {
  buildRunResolver,
  createTmuxRunner,
  listTmuxSessions,
  parseTmuxSessions,
  reapSession,
  resolveReaperSettings,
  runDurableReaper,
  selectReapableSessions,
  type RunLiveness,
  type TmuxSessionInfo,
} from "./durable-reaper.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const settings = { finishedGraceMs: 30 * MIN, staleMs: 24 * HOUR };

function sess(name: string, opts: Partial<TmuxSessionInfo> = {}): TmuxSessionInfo {
  return {
    name,
    attached: 0,
    createdAtMs: NOW - 2 * HOUR,
    activityAtMs: NOW - HOUR,
    ...opts,
  };
}

function select(sessions: TmuxSessionInfo[], runs: Record<string, RunLiveness>) {
  return selectReapableSessions({
    sessions,
    resolveRun: (n) => runs[n] ?? { kind: "unknown" },
    now: NOW,
    settings,
  }).map((c) => `${c.session}:${c.reason}`);
}

describe("selectReapableSessions", () => {
  const done = (min: number): RunLiveness => ({
    kind: "terminal",
    runId: "r",
    endedAtMs: NOW - min * MIN,
  });

  it("reaps a detached session of a terminal run past the grace", () => {
    expect(
      select([sess("infinibot_spawn_coder_a")], { infinibot_spawn_coder_a: done(31) }),
    ).toEqual(["infinibot_spawn_coder_a:finished"]);
  });

  it("keeps a terminal run inside the grace", () => {
    expect(
      select([sess("infinibot_spawn_coder_a")], { infinibot_spawn_coder_a: done(10) }),
    ).toEqual([]);
  });

  it("never reaps attached sessions, even long-finished or unknown+stale", () => {
    const old = { attached: 1, createdAtMs: NOW - 400 * HOUR, activityAtMs: NOW - 300 * HOUR };
    expect(
      select([sess("infinibot_spawn_coder_a", old), sess("infinibot_spawn_coder_b", old)], {
        infinibot_spawn_coder_a: done(9999),
      }),
    ).toEqual([]);
  });

  it("never reaps chat, term or foreign sessions", () => {
    const old = { createdAtMs: NOW - 400 * HOUR, activityAtMs: NOW - 300 * HOUR };
    expect(
      select(
        [
          sess("infinibot_chatclaude_x", old),
          sess("infinibot_term_123", old),
          sess("mywork", old),
          sess("0", old),
        ],
        {
          infinibot_chatclaude_x: done(9999),
          infinibot_term_123: done(9999),
          mywork: done(9999),
        },
      ),
    ).toEqual([]);
  });

  it("never reaps active runs or runs waiting on a human", () => {
    const old = { createdAtMs: NOW - 400 * HOUR, activityAtMs: NOW - 300 * HOUR };
    expect(
      select(
        [
          sess("infinibot_spawn_coder_run", old),
          sess("infinibot_spawn_coder_ask", old),
          sess("infinibot_spawn_coder_hold", old),
        ],
        {
          infinibot_spawn_coder_run: { kind: "active", runId: "a" },
          infinibot_spawn_coder_ask: { kind: "hold", runId: "b" },
          infinibot_spawn_coder_hold: { kind: "hold", runId: "c" },
        },
      ),
    ).toEqual([]);
  });

  it("sweeps unknown coder sessions only after 24 h idle", () => {
    expect(
      select(
        [
          sess("infinibot_spawn_coder_fresh", { activityAtMs: NOW - 23 * HOUR }),
          sess("infinibot_spawn_coder_stale", {
            createdAtMs: NOW - 50 * HOUR,
            activityAtMs: NOW - 25 * HOUR,
          }),
          // unknown non-coder spawn panes are never swept
          sess("infinibot_spawn_other", {
            createdAtMs: NOW - 50 * HOUR,
            activityAtMs: NOW - 25 * HOUR,
          }),
        ],
        {},
      ),
    ).toEqual(["infinibot_spawn_coder_stale:stale"]);
  });

  it("grace 0 disables the finished reap but the stale sweep still applies", () => {
    const out = selectReapableSessions({
      sessions: [
        sess("infinibot_spawn_coder_a"),
        sess("infinibot_spawn_coder_b", {
          createdAtMs: NOW - 50 * HOUR,
          activityAtMs: NOW - 30 * HOUR,
        }),
      ],
      resolveRun: () => ({ kind: "terminal", runId: "r", endedAtMs: NOW - 10 * HOUR }),
      now: NOW,
      settings: { finishedGraceMs: 0, staleMs: 24 * HOUR },
    });
    expect(out.map((c) => c.session)).toEqual(["infinibot_spawn_coder_b"]);
  });
});

describe("buildRunResolver", () => {
  const resolve = buildRunResolver({
    records: [
      { runId: "coder-done-1", state: "verified", terminalAt: NOW - HOUR },
      {
        runId: "coder-cont-2",
        state: "failed",
        terminalAt: NOW - HOUR,
        attempts: [{ durableKey: "coder-cont-2" }, { durableKey: "coder-cont-2-c2" }],
      },
      { runId: "coder-ask-3", state: "needs_input", terminalAt: NOW - HOUR },
      { runId: "coder-owner-4", state: "needs_owner", terminalAt: NOW - HOUR },
      { runId: "coder-blocked-5", state: "blocked", terminalAt: NOW - HOUR },
      { runId: "coder-run-6", state: "running", terminalAt: null },
      { runId: "coder-int-7", state: "interrupted", terminalAt: null },
      // registry says ended, verification says still reviewing → active wins
      { runId: "coder-rev-8", state: "reviewing", terminalAt: null },
    ],
    registry: [
      { runId: "coder-rev-8", endedAt: NOW - HOUR },
      { runId: "coder-reg-9", endedAt: NOW - 2 * HOUR },
      { runId: "coder-reg-10" },
    ],
  });

  it("maps sessions (incl. continuation attempts) to run state", () => {
    expect(resolve("infinibot_spawn_coder_done_1").kind).toBe("terminal");
    expect(resolve("infinibot_spawn_coder_cont_2_c2").kind).toBe("terminal");
    expect(resolve("infinibot_spawn_coder_ask_3").kind).toBe("hold");
    expect(resolve("infinibot_spawn_coder_owner_4").kind).toBe("hold");
    expect(resolve("infinibot_spawn_coder_blocked_5").kind).toBe("hold");
    expect(resolve("infinibot_spawn_coder_run_6").kind).toBe("active");
    expect(resolve("infinibot_spawn_coder_int_7").kind).toBe("active");
    expect(resolve("infinibot_spawn_coder_rev_8").kind).toBe("active");
    expect(resolve("infinibot_spawn_coder_reg_9")).toMatchObject({
      kind: "terminal",
      endedAtMs: NOW - 2 * HOUR,
    });
    expect(resolve("infinibot_spawn_coder_reg_10").kind).toBe("active");
    expect(resolve("infinibot_spawn_coder_nobody").kind).toBe("unknown");
  });
});

describe("config", () => {
  it("defaults to 30 min / 24 h and honours 0", () => {
    expect(resolveReaperSettings(undefined)).toEqual({
      finishedGraceMs: 30 * MIN,
      staleMs: 24 * HOUR,
    });
    expect(
      resolveReaperSettings({
        agents: {
          defaults: { subagents: { reapFinishedAfterMinutes: 0, reapStaleAfterHours: 0 } },
        },
      }),
    ).toEqual({ finishedGraceMs: 0, staleMs: 0 });
  });

  it("parses tmux list-sessions output", () => {
    expect(parseTmuxSessions("a\t0\t100\t200\nb\t2\t300\t400\n")).toEqual([
      { name: "a", attached: 0, createdAtMs: 100_000, activityAtMs: 200_000 },
      { name: "b", attached: 2, createdAtMs: 300_000, activityAtMs: 400_000 },
    ]);
  });
});

// Real tmux on a PRIVATE socket — never the default or `infinibot` server.
let hasTmux = false;
try {
  execFileSync("tmux", ["-V"], { stdio: "ignore" });
  hasTmux = process.platform === "linux";
} catch {
  hasTmux = false;
}

describe.runIf(hasTmux)("reap on a private tmux server", () => {
  it("kills the finished session's process tree and leaves the rest alone", async () => {
    const socket = `ramtest-${process.pid}`;
    const tmux = createTmuxRunner(socket);
    const t = (...args: string[]) => execFileSync("tmux", ["-L", socket, ...args]);
    try {
      // "finished" coder pane: a CLI with an MCP-server-like child
      t("new-session", "-d", "-s", "infinibot_spawn_coder_done", "sh -c 'sleep 600 & sleep 600'");
      // active run, chat session, terminal session
      t("new-session", "-d", "-s", "infinibot_spawn_coder_live", "sleep 600");
      t("new-session", "-d", "-s", "infinibot_chatclaude_x", "sleep 600");
      t("new-session", "-d", "-s", "infinibot_term_1", "sleep 600");
      const panePid = Number(
        t("list-panes", "-t", "=infinibot_spawn_coder_done", "-F", "#{pane_pid}").toString().trim(),
      );
      expect(panePid).toBeGreaterThan(1);
      const tree = collectDescendants([panePid], readProcTable());
      expect(tree.length).toBeGreaterThanOrEqual(3); // sh + 2 sleeps

      const res = await runDurableReaper({
        cfg: {},
        tmux,
        now: Date.now() + 2 * HOUR,
        resolveRun: (name) =>
          name === "infinibot_spawn_coder_done"
            ? { kind: "terminal", runId: "done", endedAtMs: Date.now() - HOUR }
            : name === "infinibot_spawn_coder_live"
              ? { kind: "active", runId: "live" }
              : { kind: "unknown" },
        reapOpts: { graceMs: 300 },
      });
      expect(res.reaped.map((r) => r.session)).toEqual(["infinibot_spawn_coder_done"]);

      const left = (await listTmuxSessions(tmux)).map((s) => s.name).sort();
      expect(left).toEqual([
        "infinibot_chatclaude_x",
        "infinibot_spawn_coder_live",
        "infinibot_term_1",
      ]);
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      // Killed processes can linger briefly as zombies until their parent reaps
      // them; under a loaded host that takes longer than the kill itself.
      let survivors = tree.filter(alive);
      for (let i = 0; i < 50 && survivors.length > 0; i++) {
        await new Promise((r) => setTimeout(r, 100));
        survivors = tree.filter(alive);
      }
      expect(survivors).toEqual([]);

      // Reaping an already-gone session degrades gracefully.
      await expect(
        reapSession(tmux, "infinibot_spawn_coder_done", { graceMs: 10 }),
      ).resolves.toMatchObject({ killed: 0 });
    } finally {
      try {
        t("kill-server");
      } catch {
        /* already gone */
      }
    }
  });
});
