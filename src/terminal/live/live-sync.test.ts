import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveSync, type LiveSyncDeps } from "./live-sync.js";
import type { TmuxSessionRow } from "./sessions.js";
import { parseSessionRows } from "./tmux-read.js";

const ev = (text: string) => `${JSON.stringify({ type: "text", part: { text } })}\n`;

describe("LiveSync", () => {
  let dir: string;
  let rows: TmuxSessionRow[] | null;
  let lists: number;
  let sent: Array<{ event: string; payload: any; to: string[] }>;
  let sync: LiveSync;
  let deps: LiveSyncDeps;

  const row = (name: string, createdAt = 1): TmuxSessionRow => ({
    socket: "own",
    name,
    attached: 0,
    createdAt,
    activityAt: Date.now(),
    command: "sh",
    cwd: "/w",
  });
  const log = (key: string, text: string) => {
    mkdirSync(path.join(dir, key), { recursive: true });
    appendFileSync(path.join(dir, key, "stdout.log"), text);
  };
  const until = (fn: () => unknown, timeout = 2000) =>
    vi.waitFor(
      () => {
        if (!fn()) throw new Error("not yet");
      },
      { timeout, interval: 20 },
    );

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "live-sync-"));
    rows = [];
    lists = 0;
    sent = [];
    deps = {
      listTmux: async (socket) => {
        if (socket !== "own") return [];
        lists++;
        return rows;
      },
      otherSockets: ["default"],
      capture: async () => "screen",
      sources: () => ({
        runs: [],
        record: () => undefined,
        recentRecords: [],
        terminals: [],
        durableKeys: new Map([
          ["a", "a"],
          ["b", "b"],
          ["a_c2", "a-c2"],
        ]),
        facts: () => ({ activityAt: Date.now(), exitCode: 0 }),
      }),
      runDir: (key) => path.join(dir, key),
      broadcast: (event, payload, to) => sent.push({ event, payload, to: [...to] }),
    };
    sync = new LiveSync(deps);
  });
  afterEach(() => {
    sync.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("pushes sessions that appear and end within two seconds, to every client", async () => {
    rows = [row("infinibot_spawn_a")];
    expect((await sync.list("c1")).entries.map((e) => e.id)).toEqual(["spawn:a"]);
    await sync.list("c2");
    sent.length = 0;
    rows = [row("infinibot_spawn_a"), row("infinibot_spawn_b")];
    await until(() => sent.some((s) => s.payload.upsert?.some((e: any) => e.id === "spawn:b")));
    expect(sent[0].to.sort()).toEqual(["c1", "c2"]);
    rows = [row("infinibot_spawn_b")];
    await until(() =>
      sent.some((s) => s.payload.upsert?.some((e: any) => e.id === "spawn:a" && e.finished)),
    );
  });

  it("uses one tmux check for all clients and none when nobody looks", async () => {
    for (const c of ["1", "2", "3", "4"]) await sync.list(c);
    const start = lists;
    await new Promise((r) => setTimeout(r, 2200));
    expect(lists - start).toBeLessThanOrEqual(3);
    for (const c of ["1", "2", "3", "4"]) sync.leave(c);
    expect(sync.stats()).toMatchObject({ clients: 0, streams: 0, running: false });
  });

  it("keeps the last list when tmux does not answer", async () => {
    rows = [row("infinibot_spawn_a")];
    await sync.list("c");
    rows = null;
    await sync.check();
    expect((await sync.list("c")).entries[0]).toMatchObject({ id: "spawn:a", live: true });
  });

  it("streams history, then only new activity, to the clients that watch", async () => {
    rows = [row("infinibot_spawn_a")];
    log("a", ev("one"));
    await sync.list("c1");
    await sync.list("c2");
    const first = (await sync.watch("c1", ["spawn:a"]))["spawn:a"];
    expect(first).toMatchObject({ reset: true, items: [{ text: "one" }] });
    log("a", ev("two"));
    await until(() => sent.some((s) => s.event === "terminal.live.output"));
    const out = sent.find((s) => s.event === "terminal.live.output")!;
    expect(out.to).toEqual(["c1"]);
    expect(out.payload).toMatchObject({ session: "spawn:a", items: [{ text: "two" }] });
    expect(out.payload.reset).toBeUndefined();
    // renewing with the latest cursor sends nothing again
    expect(await sync.watch("c1", ["spawn:a"], { "spawn:a": out.payload.cursor })).toEqual({});
  });

  it("gives a full copy for a cursor from before a restart", async () => {
    rows = [row("infinibot_spawn_a")];
    log("a", ev("one"));
    const old = (await sync.watch("c", ["spawn:a"]))["spawn:a"].cursor;
    sync.stop();
    await new Promise((r) => setTimeout(r, 5));
    sync = new LiveSync(deps);
    expect((await sync.watch("c", ["spawn:a"], { "spawn:a": old }))["spawn:a"]).toMatchObject({
      reset: true,
      items: [{ text: "one" }],
    });
  });

  it("follows a resumed attempt into its new log", async () => {
    rows = [row("infinibot_spawn_a")];
    deps.sources = ((base) => () => ({
      ...base(),
      record: (id: string) =>
        id === "a" ? { runId: "a", state: "running", startedAt: 1, terminalAt: null } : undefined,
    }))(deps.sources);
    sync = new LiveSync(deps);
    log("a", ev("first"));
    await sync.watch("c", ["spawn:a"]);
    log("a-c2", ev("second"));
    rows = [row("infinibot_spawn_a_c2", 2)];
    const texts = () =>
      sent
        .filter((s) => s.event === "terminal.live.output")
        .flatMap((s) => s.payload.items.map((i: any) => i.text));
    await until(() => texts().includes("second"), 3000);
    expect(texts()).toContain("Continued · attempt 2");
  });

  it("starts near the end of a big log on a line boundary", async () => {
    rows = [row("infinibot_spawn_a")];
    log("a", ev("x".repeat(200)).repeat(6000) + ev("last"));
    const out = (await sync.watch("c", ["spawn:a"]))["spawn:a"];
    expect(out.items!.at(-1)!.text).toBe("last");
    expect(out.items!.every((i) => i.kind === "message")).toBe(true);
  });

  it("masks the raw view and refuses unknown sessions", async () => {
    rows = [row("infinibot_spawn_a")];
    log("a", "API_KEY=abcdefghijklmnopqrstuvwxyz\n");
    const raw = await sync.raw("spawn:a", 1000);
    expect(raw.source).toBe("log");
    expect(raw.text).not.toContain("klmnopqrst");
    expect(await sync.raw("other:default:nope", 1000)).toEqual({ text: "", source: "none" });
    expect(await sync.read("term:../../etc")).toBeNull();
  });

  it("merges sessions from joined devices", async () => {
    deps.remote = {
      list: async () => [
        {
          nodeId: "n1",
          nodeName: "Laptop",
          entries: [
            {
              id: "spawn:z",
              group: "subagent",
              label: "Z",
              state: "working",
              finished: false,
              live: true,
              source: "log",
            },
          ],
        },
      ],
      read: async (_n, id) => ({ cursor: 5, items: [], reset: true, model: id }),
    };
    sync = new LiveSync(deps);
    await sync.list("c");
    await until(() =>
      sent.some((s) =>
        s.payload.upsert?.some((e: any) => e.id === "node:n1:spawn:z" && e.nodeName === "Laptop"),
      ),
    );
    expect((await sync.watch("c", ["node:n1:spawn:z"]))["node:n1:spawn:z"].model).toBe("spawn:z");
  });
});

it("parses tmux rows", () => {
  expect(parseSessionRows("a\t1\t10\t20\tclaude\t/x y\n\n", "own")).toEqual([
    {
      socket: "own",
      name: "a",
      attached: 1,
      createdAt: 10_000,
      activityAt: 20_000,
      command: "claude",
      cwd: "/x y",
    },
  ]);
});
