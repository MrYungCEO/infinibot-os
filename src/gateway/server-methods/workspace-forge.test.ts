import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetForgeWatchesForTest,
  __tickForgeWatchForTest,
  commonPrefix,
  FORGE_UPDATE_EVENT,
  forgeConnectionClosed,
  forgeWatchStats,
} from "../../workspace/forge/live-hub.js";
import {
  importRunId,
  runImport,
  sampleEvenly,
  type ImportJob,
} from "../../workspace/forge/import-project.js";
import {
  __setUiForgeModulesForTest,
  type ForgeLine,
  type ForgeSnapshot,
  type ReplayModule,
  type TimelineModule,
} from "../../workspace/forge/ui-forge.js";
import { handleWorkspaceForgeHttpRequest } from "../workspace-forge-http.js";
import { workspaceForgeHandlers } from "./workspace-forge.js";

let tmp: string;
let lines: ForgeLine[];
let signature: string;

function snapshot(id: string): ForgeSnapshot {
  return {
    id,
    title: "Halcyon",
    phase: "round",
    round: 1,
    best: { round: 0, overall: 80 },
    live: true,
    pages: [{ id: "home", label: "Home", sections: [{ id: "hero", stem: "home__hero" }] }],
    slots: { home__hero: { status: "ok" } },
    rounds: [
      {
        round: 0,
        overall: 80,
        areas: { premium: 80 },
        independent: null,
        decision: "keep-best",
        tasks: [],
        shots: {
          home: {
            "1440": {
              full: "rounds/round-0/shots/home-1440-full.png",
              viewport: "rounds/round-0/shots/home-1440.png",
            },
          },
        },
        interaction: "rounds/round-0/interaction.mp4",
      },
    ],
    areas: ["premium"],
    lines,
    boxes: { rounds: {}, source: {} },
    hasBuild: true,
    replays: { "16x9": { file: "/x/replay-16x9.mp4", bytes: 10, mtime: 1234 } },
    signature,
  };
}

function fakeTimeline(): TimelineModule {
  return {
    FORGE_ROOT: tmp,
    EXT_RUNS_DIR: path.join(tmp, "ext"),
    OUT_DIR: path.join(tmp, "out"),
    listRuns: () => [
      {
        id: "r1",
        title: "Halcyon",
        phase: "round",
        round: 1,
        best: null,
        live: true,
        hasBuild: true,
        replays: {},
      },
    ],
    runSnapshot: (id) => {
      if (id === "missing") throw new Error("no state for missing");
      return snapshot(id);
    },
    runSignature: () => signature,
    runFile: (id, rel) => {
      const dir = path.join(tmp, "runs", id);
      const f = path.resolve(dir, rel);
      if (!f.startsWith(dir + path.sep)) return null;
      if (!/^(rounds|final|app\/dist)\//.test(path.relative(dir, f))) return null;
      return fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
    },
    runDir: (id) => path.join(tmp, "runs", id),
  };
}

const replay: ReplayModule = {
  startReplay: vi.fn(() => ({ started: true, pid: 42 })),
  replayStatus: vi.fn(() => ({
    status: { state: "done", progress: 1, message: "ready" },
    files: {
      "16x9": path.join(tmp, "out", "r1", "replay-16x9.mp4"),
      "9x16": null,
      "16x9.components": path.join(tmp, "out", "r1", "replay-16x9.components.mp4"),
    },
  })),
};

async function call(
  method: string,
  params: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  let out: { ok: boolean; payload?: unknown; error?: { code: string; message: string } } = {
    ok: false,
  };
  await workspaceForgeHandlers[method]!({
    params,
    respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) =>
      (out = { ok, payload, error }),
    ...extra,
  } as never);
  return out;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ws-forge-test-"));
  lines = [
    { at: "2026-12-18T17:00:00Z", role: "system", text: "Run started" },
    { at: "2026-12-18T17:01:00Z", role: "coder", text: "Coder: writing hero" },
    { at: "2026-12-18T17:02:00Z", role: "system", text: "Phase: round 1", kind: "phase" },
  ];
  signature = "sig-1";
  __setUiForgeModulesForTest({ timeline: fakeTimeline(), replay });
});

afterEach(() => {
  __resetForgeWatchesForTest();
  __setUiForgeModulesForTest(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("workspace.forge.* RPCs", () => {
  it("lists runs with mapped replay URLs", async () => {
    const r = await call("workspace.forge.runs");
    expect(r.ok).toBe(true);
    const p = r.payload as { available: boolean; runs: Array<{ id: string; live: boolean }> };
    expect(p.available).toBe(true);
    expect(p.runs[0]).toMatchObject({ id: "r1", live: true });
  });

  it("maps snapshot file paths to gateway URLs and drops absolute paths", async () => {
    const r = await call("workspace.forge.snapshot", { runId: "r1" });
    expect(r.ok).toBe(true);
    const s = r.payload as Record<string, any>;
    expect(s.rounds[0].shots.home["1440"].full).toBe(
      "/api/workspace/forge/r1/file/rounds/round-0/shots/home-1440-full.png",
    );
    expect(s.rounds[0].interaction).toBe(
      "/api/workspace/forge/r1/file/rounds/round-0/interaction.mp4",
    );
    expect(s.buildUrl).toBe("/api/workspace/forge/r1/file/app/dist/index.html");
    expect(s.replays["16x9"].url).toBe("/api/workspace/forge/r1/replay/replay-16x9.mp4?v=1234");
    expect(JSON.stringify(s)).not.toContain("/x/replay-16x9.mp4");
    expect(s.slots).toBeUndefined();
  });

  it("rejects bad run ids", async () => {
    const r = await call("workspace.forge.snapshot", { runId: "../etc" });
    expect(r.ok).toBe(false);
    expect((await call("workspace.forge.snapshot", { runId: "missing" })).ok).toBe(false);
  });

  it("subscribe pushes a delta only on signature change, to subscribed connections only", async () => {
    const broadcast = vi.fn();
    const r = await call(
      "workspace.forge.subscribe",
      { runId: "r1" },
      { client: { connId: "c1" }, context: { broadcast } },
    );
    expect(r.ok).toBe(true);
    expect(forgeWatchStats()).toEqual([{ runId: "r1", subscribers: 1, polling: true }]);

    await __tickForgeWatchForTest("r1");
    expect(broadcast).not.toHaveBeenCalled();

    // the trailing phase line moves and a new line lands
    lines = [
      lines[0]!,
      lines[1]!,
      {
        at: "2026-12-18T17:03:00Z",
        role: "judge",
        text: "Judge: round 1 scored 84",
        kind: "score",
      },
      { at: "2026-12-18T17:04:00Z", role: "system", text: "Phase: round 2", kind: "phase" },
    ];
    signature = "sig-2";
    await __tickForgeWatchForTest("r1");
    expect(broadcast).toHaveBeenCalledTimes(1);
    const [event, payload, opts] = broadcast.mock.calls[0]!;
    expect(event).toBe(FORGE_UPDATE_EVENT);
    expect(payload.base).toBe(2);
    expect(payload.lines.map((l: ForgeLine) => l.text)).toEqual([
      "Judge: round 1 scored 84",
      "Phase: round 2",
    ]);
    expect(payload.total).toBe(4);
    expect(payload.head.rounds[0].shots.home["1440"].viewport).toContain(
      "/api/workspace/forge/r1/file/",
    );
    expect([...opts.connIds]).toEqual(["c1"]);
  });

  it("stops polling when the last subscriber leaves or disconnects", async () => {
    const broadcast = vi.fn();
    await call(
      "workspace.forge.subscribe",
      { runId: "r1" },
      { client: { connId: "c1" }, context: { broadcast } },
    );
    await call(
      "workspace.forge.subscribe",
      { runId: "r1" },
      { client: { connId: "c2" }, context: { broadcast } },
    );
    expect(forgeWatchStats()[0]!.subscribers).toBe(2);
    await call("workspace.forge.unsubscribe", { runId: "r1" }, { client: { connId: "c1" } });
    expect(forgeWatchStats()[0]!.subscribers).toBe(1);
    forgeConnectionClosed("c2");
    expect(forgeWatchStats()).toEqual([]);
  });

  it("replay.render / replay.status go through the replay api", async () => {
    const r = await call("workspace.replay.render", { runId: "r1", variant: "9x16" });
    expect(r.ok).toBe(true);
    expect(replay.startReplay).toHaveBeenCalledWith("r1", {
      variant: "9x16",
      force: false,
      overlay: "elements",
    });
    await call("workspace.replay.render", { runId: "r1", variant: "16x9", overlay: "components" });
    expect(replay.startReplay).toHaveBeenLastCalledWith("r1", {
      variant: "16x9",
      force: false,
      overlay: "components",
    });
    await call("workspace.replay.render", { runId: "r1", overlay: "../../etc" });
    expect(replay.startReplay).toHaveBeenLastCalledWith("r1", {
      variant: "16x9",
      force: false,
      overlay: "elements",
    });
    const s = await call("workspace.replay.status", { runId: "r1" });
    expect(s.ok).toBe(true);
    const p = s.payload as { status: { state: string }; files: Record<string, string | null> };
    expect(p.status.state).toBe("done");
    expect(p.files["16x9"]).toMatch(/^\/api\/workspace\/forge\/r1\/replay\/replay-16x9\.mp4/);
    expect(p.files["9x16"]).toBeNull();
    expect(p.files["16x9.components"]).toMatch(
      /^\/api\/workspace\/forge\/r1\/replay\/replay-16x9\.components\.mp4/,
    );
    expect(p.files["9x16.sections"]).toBeNull();
  });

  it("degrades gracefully when ui-forge is missing", async () => {
    __setUiForgeModulesForTest({ timeline: null, replay: null });
    const r = await call("workspace.forge.runs");
    expect(r.ok).toBe(true);
    expect((r.payload as { available: boolean; runs: unknown[] }).available).toBe(false);
    expect((await call("workspace.forge.snapshot", { runId: "r1" })).ok).toBe(false);
  });
});

describe("live-hub delta", () => {
  it("commonPrefix stops at the first differing line", () => {
    const a = [{ text: "a" }, { text: "b" }, { text: "c" }] as ForgeLine[];
    const b = [{ text: "a" }, { text: "b" }, { text: "x" }, { text: "y" }] as ForgeLine[];
    expect(commonPrefix(a, b)).toBe(2);
    expect(commonPrefix([], b)).toBe(0);
  });
});

// ── HTTP ─────────────────────────────────────────────────────────────

async function http(url: string, headers: Record<string, string> = {}) {
  const req = { url, method: "GET", headers } as unknown as IncomingMessage;
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on("data", (c) => chunks.push(Buffer.from(c)));
  let status = 0;
  let resHeaders: Record<string, string> = {};
  const done = new Promise<void>((resolve) => sink.on("end", () => resolve()));
  const res = Object.assign(sink, {
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      resHeaders = { ...resHeaders, ...(h ?? {}) };
      return res;
    },
    setHeader(k: string, v: string) {
      resHeaders[k] = v;
    },
  }) as unknown as ServerResponse;
  const handled = await handleWorkspaceForgeHttpRequest(req, res);
  await done;
  return { handled, status, headers: resHeaders, body: Buffer.concat(chunks) };
}

describe("workspace forge HTTP route", () => {
  beforeEach(() => {
    const shots = path.join(tmp, "runs", "r1", "rounds", "round-0", "shots");
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, "home-1440.png"), Buffer.from("PNGDATA"));
    fs.writeFileSync(path.join(tmp, "runs", "r1", "state.json"), "{}");
    fs.mkdirSync(path.join(tmp, "runs", "r1", "app", "dist"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "runs", "r1", "app", "dist", "index.html"), "<html></html>");
    fs.mkdirSync(path.join(tmp, "out", "r1"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "out", "r1", "replay-16x9.mp4"), Buffer.from("0123456789"));
    fs.writeFileSync(
      path.join(tmp, "out", "r1", "replay-9x16.sections.mp4"),
      Buffer.from("abcdef"),
    );
  });

  it("ignores other paths", async () => {
    const req = { url: "/api/other", method: "GET", headers: {} } as unknown as IncomingMessage;
    expect(await handleWorkspaceForgeHttpRequest(req, {} as ServerResponse)).toBe(false);
  });

  it("serves shots and the built app", async () => {
    const r = await http("/api/workspace/forge/r1/file/rounds/round-0/shots/home-1440.png");
    expect(r.status).toBe(200);
    expect(r.headers["Content-Type"]).toBe("image/png");
    expect(r.body.toString()).toBe("PNGDATA");
    const b = await http("/api/workspace/forge/r1/file/app/dist/");
    expect(b.status).toBe(200);
    expect(b.body.toString()).toContain("<html>");
  });

  it("refuses traversal and files outside rounds/final/app/dist", async () => {
    expect((await http("/api/workspace/forge/r1/file/state.json")).status).toBe(404);
    expect((await http("/api/workspace/forge/r1/file/rounds/../state.json")).status).not.toBe(200);
    expect((await http("/api/workspace/forge/r1/file/rounds/%2e%2e/state.json")).status).not.toBe(
      200,
    );
    expect((await http("/api/workspace/forge/r1/file/rounds/a%5C..%5Cstate.json")).status).toBe(
      403,
    );
    expect((await http("/api/workspace/forge/..%2Fx/file/a.png")).status).toBe(400);
  });

  it("streams replay MP4s with Range support", async () => {
    const full = await http("/api/workspace/forge/r1/replay/replay-16x9.mp4");
    expect(full.status).toBe(200);
    expect(full.headers["Accept-Ranges"]).toBe("bytes");
    const part = await http("/api/workspace/forge/r1/replay/replay-16x9.mp4", {
      range: "bytes=2-5",
    });
    expect(part.status).toBe(206);
    expect(part.headers["Content-Range"]).toBe("bytes 2-5/10");
    expect(part.body.toString()).toBe("2345");
    const tail = await http("/api/workspace/forge/r1/replay/replay-16x9.mp4", {
      range: "bytes=-3",
    });
    expect(tail.body.toString()).toBe("789");
    const bad = await http("/api/workspace/forge/r1/replay/replay-16x9.mp4", {
      range: "bytes=50-",
    });
    expect(bad.status).toBe(416);
    const dl = await http("/api/workspace/forge/r1/replay/replay-16x9.mp4?download=1");
    expect(dl.headers["Content-Disposition"]).toContain("attachment");
    expect((await http("/api/workspace/forge/r1/replay/other.mp4")).status).toBe(404);
    const lvl = await http("/api/workspace/forge/r1/replay/replay-9x16.sections.mp4");
    expect(lvl.status).toBe(200);
    expect((await http("/api/workspace/forge/r1/replay/replay-9x16.bogus.mp4")).status).toBe(404);
  });
});

// ── importer ────────────────────────────────────────────────────────

describe("workspace timeline import", () => {
  it("samples evenly keeping first and last", () => {
    const xs = Array.from({ length: 30 }, (_, i) => i);
    const s = sampleEvenly(xs, 12);
    expect(s).toHaveLength(12);
    expect(s[0]).toBe(0);
    expect(s.at(-1)).toBe(29);
    expect(sampleEvenly([1, 2, 3], 12)).toEqual([1, 2, 3]);
  });

  it("builds a stable ext-run id", () => {
    expect(importRunId("My Cool App!", new Date(2026, 11, 19, 9, 5))).toBe(
      "ws-my-cool-app-202612190905",
    );
  });

  it("converts git commits into rounds, events and shots", async () => {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    const g = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Coder",
          GIT_AUTHOR_EMAIL: "c@x",
          GIT_COMMITTER_NAME: "Coder",
          GIT_COMMITTER_EMAIL: "c@x",
          GIT_CONFIG_NOSYSTEM: "1",
        },
        stdio: "pipe",
      });
    g("init", "-q");
    for (let i = 0; i < 4; i++) {
      fs.writeFileSync(path.join(repo, "index.html"), `<h1>v${i}</h1>`);
      g("add", "-A");
      g("commit", "-q", "-m", `step ${i}`);
    }
    const ext = path.join(tmp, "ext");
    const shot = vi.fn(async (site: string, out: string) => {
      expect(fs.readFileSync(path.join(site, "index.html"), "utf8")).toMatch(/<h1>v\d<\/h1>/);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, "home-1440.png"), "x");
      return 1;
    });
    const job: ImportJob = {
      runId: "ws-repo-1",
      directoryId: "d1",
      state: "importing",
      step: 0,
      steps: 0,
      message: "",
      startedAt: 0,
    };
    await runImport(
      {
        directoryId: "d1",
        dirPath: repo,
        name: "repo",
        extRunsDir: ext,
        maxSteps: 3,
        screenshot: shot,
      },
      job,
      new Date(),
    );
    expect(job.state).toBe("done");
    expect(shot).toHaveBeenCalledTimes(3);
    const state = JSON.parse(fs.readFileSync(path.join(ext, "ws-repo-1", "state.json"), "utf8"));
    expect(state.phase).toBe("done");
    expect(state.source).toBe("workspace");
    expect(state.rounds.map((r: { round: number }) => r.round)).toEqual([0, 1, 2]);
    const events = fs
      .readFileSync(path.join(ext, "ws-repo-1", "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(events.filter((e) => e.step === "commit")).toHaveLength(3);
    expect(events.filter((e) => e.step === "shot")).toHaveLength(3);
    expect(events.find((e) => e.step === "edit")?.file).toBe("index.html");
    expect(
      fs.existsSync(path.join(ext, "ws-repo-1", "rounds", "round-2", "shots", "home-1440.png")),
    ).toBe(true);
  });
});
