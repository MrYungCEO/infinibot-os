import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { CliSessionIndex, resumeCommandFor } from "./index.js";
import type { LiveProcesses } from "./live.js";
import { backendOfArgv, sessionIdsFromArgv } from "./live.js";
import { CLAUDE_FIXTURE, CODEX_FIXTURE } from "./test-fixtures.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-sessions-home-"));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const j = (o: unknown) => JSON.stringify(o);
const write = (rel: string, body: string) => {
  const p = path.join(home, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
};

const CLAUDE_ID = "11111111-2222-4333-8444-555555555555";
const CODEX_ID = "019e-codex";
const claudeFile = write(
  `.claude/projects/-work-app/${CLAUDE_ID}.jsonl`,
  `${CLAUDE_FIXTURE.join("\n")}\n`,
);
// Sidechain transcripts live deeper and must not be listed.
write(`.claude/projects/-work-app/${CLAUDE_ID}/subagents/agent-1.jsonl`, `${CLAUDE_FIXTURE[2]}\n`);
// An empty session (no prompt) is hidden, like /resume does.
write(
  `.claude/projects/-work-app/99999999-2222-4333-8444-555555555555.jsonl`,
  `${j({ type: "mode", mode: "normal" })}\n`,
);
write(
  `.codex/sessions/2026/10/26/rollout-2026-10-26T13-08-43-${"01a176d3-49bf-7a10-a83e-e729c0a113de"}.jsonl`,
  `${CODEX_FIXTURE.join("\n")}\n`,
);
write(
  ".codex/session_index.jsonl",
  `${j({ id: CODEX_ID, thread_name: "Health route", updated_at: "2026-10-26T06:10:00Z" })}\n`,
);
const geminiHash = createHash("sha256").update("/work/gem").digest("hex");
write(".gemini/projects.json", j({ projects: { "/work/gem": "gem" } }));
write(
  `.gemini/tmp/${geminiHash}/chats/session-2026-06-01T21-09-c8cdefd0.json`,
  j({
    sessionId: "gem-1",
    projectHash: geminiHash,
    startTime: "2026-06-01T21:09:55.862Z",
    lastUpdated: "2026-06-01T21:10:06.111Z",
    messages: [
      { id: "1", type: "user", content: "gemini question", timestamp: "2026-06-01T21:09:55.862Z" },
      {
        id: "2",
        type: "gemini",
        content: "gemini answer",
        timestamp: "2026-06-01T21:10:06.111Z",
        model: "gemini-2.5-flash",
      },
    ],
  }),
);
write(
  `.grok/sessions/${encodeURIComponent("/work/grok")}/0199-grok/updates.jsonl`,
  [
    j({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "grok question" } }),
    j({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "grok answer" } }),
  ].join("\n") + "\n",
);
write(
  `.grok/sessions/${encodeURIComponent("/work/grok")}/0199-grok/summary.json`,
  j({ generated_title: "Grok chat", model_id: "grok-code-fast" }),
);

// OpenCode: a real SQLite db with the columns the index reads.
const ocDir = path.join(home, ".local/share/opencode");
fs.mkdirSync(ocDir, { recursive: true });
{
  const Database = createRequire(import.meta.url)("better-sqlite3") as new (f: string) => {
    exec: (s: string) => void;
    prepare: (s: string) => { run: (...a: unknown[]) => void };
    close: () => void;
  };
  const db = new Database(path.join(ocDir, "opencode.db"));
  db.exec(`CREATE TABLE session (id text primary key, project_id text, parent_id text, directory text, title text, model text, time_created integer, time_updated integer, time_archived integer);
    CREATE TABLE message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    CREATE TABLE part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);`);
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?)").run(
    "ses_oc1",
    "p",
    null,
    "/work/oc",
    "New session - 2026-11-03T15:50:57.812Z",
    j({ id: "minimax-m3" }),
    1793700000000,
    1793700100000,
    null,
  );
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?)").run(
    "ses_child",
    "p",
    "ses_oc1",
    "/work/oc",
    "child",
    null,
    1,
    2,
    null,
  );
  db.prepare("INSERT INTO message VALUES (?,?,?,?,?)").run(
    "msg_1",
    "ses_oc1",
    1793700000001,
    1,
    j({ role: "user" }),
  );
  db.prepare("INSERT INTO message VALUES (?,?,?,?,?)").run(
    "msg_2",
    "ses_oc1",
    1793700000002,
    1,
    j({ role: "assistant", modelID: "minimax-m3" }),
  );
  db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)").run(
    "prt_1",
    "msg_1",
    "ses_oc1",
    1,
    1,
    j({ type: "text", text: "opencode question" }),
  );
  db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)").run(
    "prt_2",
    "msg_2",
    "ses_oc1",
    2,
    2,
    j({ type: "text", text: "opencode answer" }),
  );
  db.close();
}

function liveWith(partial: Partial<LiveProcesses>): () => LiveProcesses {
  return () => ({
    claude: new Map(),
    ids: new Map(),
    files: new Map(),
    cwds: new Map(),
    ...partial,
  });
}

function makeIndex(live = liveWith({}), cacheFile?: string) {
  return new CliSessionIndex({ home, env: {}, liveScan: live, cacheFile });
}

describe("CliSessionIndex", () => {
  it("lists every backend's sessions with summaries", async () => {
    const idx = makeIndex();
    const res = await idx.list({ limit: 50 });
    const byBackend = Object.fromEntries(res.backends.map((b) => [b.backend, b.total]));
    expect(byBackend).toEqual({ "claude-code": 1, codex: 1, opencode: 1, gemini: 1, grok: 1 });
    const claude = res.sessions.find((s) => s.backend === "claude-code")!;
    expect(claude).toMatchObject({
      id: CLAUDE_ID,
      title: "Fix login bug",
      firstPrompt: "Fix the login bug in auth.ts",
      cwd: "/work/app",
      model: "claude-opus-5-5",
      gitBranch: "main",
      messageCount: 3,
      open: false,
      resumeCommand: `cd "/work/app" && claude --resume ${CLAUDE_ID}`,
    });
    expect((claude as Record<string, unknown>).file).toBeUndefined();
    const codex = res.sessions.find((s) => s.backend === "codex")!;
    expect(codex).toMatchObject({
      id: CODEX_ID,
      title: "Health route",
      cwd: "/work/api",
      model: "gpt-5.6-sol",
      source: "cli",
      messageCount: 3,
    });
    expect(res.sessions.find((s) => s.backend === "gemini")).toMatchObject({
      id: "gem-1",
      cwd: "/work/gem",
      messageCount: 2,
    });
    expect(res.sessions.find((s) => s.backend === "grok")).toMatchObject({
      id: "0199-grok",
      title: "Grok chat",
      cwd: "/work/grok",
      model: "grok-code-fast",
    });
    // OpenCode's placeholder "New session - …" title falls back to the first prompt; child sessions hidden.
    expect(res.sessions.find((s) => s.backend === "opencode")).toMatchObject({
      id: "ses_oc1",
      title: "opencode question",
      cwd: "/work/oc",
      model: "minimax-m3",
      messageCount: 2,
    });
    expect(res.projects.map((p) => p.cwd).sort()).toEqual([
      "/work/api",
      "/work/app",
      "/work/gem",
      "/work/grok",
      "/work/oc",
    ]);
  });

  it("filters by backend, query, folder and open state; paginates", async () => {
    const idx = makeIndex(liveWith({ ids: new Map([["codex", new Set([CODEX_ID])]]) }));
    expect((await idx.list({ backend: "codex" })).sessions.map((s) => s.id)).toEqual([CODEX_ID]);
    expect((await idx.list({ query: "login auth" })).sessions.map((s) => s.id)).toEqual([
      CLAUDE_ID,
    ]);
    expect((await idx.list({ cwd: "/work/gem" })).sessions.map((s) => s.id)).toEqual(["gem-1"]);
    const shared = makeIndex(
      liveWith({ files: new Map([["opencode", new Set([path.join(ocDir, "opencode.db")])]]) }),
    );
    expect((await shared.list({ openOnly: true })).total).toBe(0);
    const open = await idx.list({ openOnly: true });
    expect(open.sessions.map((s) => [s.id, s.openVia])).toEqual([[CODEX_ID, "process"]]);
    const p1 = await idx.list({ limit: 2 });
    expect(p1.sessions[0].id).toBe(CODEX_ID); // open sessions first
    expect(p1.nextOffset).toBe(2);
    const p3 = await idx.list({ limit: 2, offset: 4 });
    expect(p3.sessions).toHaveLength(1);
    expect(p3.nextOffset).toBeNull();
  });

  it("marks Claude sessions open from its live session files and adds InfiniBot origins", async () => {
    const idx = makeIndex(
      liveWith({
        claude: new Map([
          [
            CLAUDE_ID,
            { pid: 1, sessionId: CLAUDE_ID, status: "busy", tmux: "spawn_x:@1.%1", name: "ib-1" },
          ],
        ]),
      }),
    );
    idx.originsProvider = () => ({
      origins: new Map([
        [
          `codex:${CODEX_ID}`,
          [{ kind: "chat", sessionKey: "agent:main:webchat:abc", label: "API work" }],
        ],
      ]),
      active: new Set([`codex:${CODEX_ID}`]),
    });
    const res = await idx.list({});
    const claude = res.sessions.find((s) => s.backend === "claude-code")!;
    expect(claude).toMatchObject({ open: true, openVia: "tmux", status: "busy" });
    expect(claude.origins).toEqual([{ kind: "terminal", tmux: "spawn_x:@1.%1", name: "ib-1" }]);
    const codex = res.sessions.find((s) => s.backend === "codex")!;
    expect(codex).toMatchObject({ open: true, openVia: "chat-turn" });
    expect(codex.origins?.[0]).toMatchObject({
      kind: "chat",
      sessionKey: "agent:main:webchat:abc",
    });
  });

  it("returns paged normalized history for each backend", async () => {
    const idx = makeIndex();
    const h = await idx.history("claude-code", CLAUDE_ID, { limit: 2 });
    expect(h).toMatchObject({ total: 3, startIndex: 1, hasMore: true });
    expect(h!.messages.map((m) => m.role)).toEqual(["assistant", "user"]);
    const older = await idx.history("claude-code", CLAUDE_ID, { limit: 2, beforeIndex: 1 });
    expect(older!.messages.map((m) => m.text)).toEqual(["Fix the login bug in auth.ts"]);
    for (const [b, id, want] of [
      ["codex", CODEX_ID, "Add a /health route"],
      ["gemini", "gem-1", "gemini question"],
      ["grok", "0199-grok", "grok question"],
      ["opencode", "ses_oc1", "opencode question"],
    ] as const) {
      const r = await idx.history(b, id);
      expect(r?.messages[0].text, b).toBe(want);
      expect(r?.messages[1]?.role, b).toBe("assistant");
    }
    expect(await idx.history("codex", "nope")).toBeNull();
  });

  it("picks up appended turns incrementally (live tail)", async () => {
    const idx = makeIndex();
    const before = await idx.history("claude-code", CLAUDE_ID);
    expect(before!.total).toBe(3);
    fs.appendFileSync(
      claudeFile,
      `${j({ type: "assistant", isSidechain: false, message: { role: "assistant", content: [{ type: "text", text: "Compacted the chat." }] }, uuid: "a9", timestamp: "2026-11-02T11:05:00.000Z" })}\n` +
        `${j({ type: "user", isSidechain: false, message: { role: "user", content: "and add a test" }, uuid: "u9", timestamp: "2026-11-02T11:06:00.000Z" })}\n`,
    );
    const after = await idx.history("claude-code", CLAUDE_ID);
    expect(after!.messages.slice(-2).map((m) => m.text)).toEqual([
      "Compacted the chat.",
      "and add a test",
    ]);
    await idx.refresh(true);
    const listed = (await idx.list({ backend: "claude-code" })).sessions[0];
    expect(listed.messageCount).toBe(5);
    expect(listed.lastPrompt).toBe("and add a test");
  });

  it("persists the summary cache across instances", async () => {
    const cache = path.join(home, "state", "cache.json");
    const a = makeIndex(liveWith({}), cache);
    await a.list({});
    await new Promise((r) => setTimeout(r, 2_200));
    expect(fs.existsSync(cache)).toBe(true);
    const b = makeIndex(liveWith({}), cache);
    const res = await b.list({});
    expect(res.total).toBe(5);
  });

  it("pushes changed sessions while watching", async () => {
    const idx = makeIndex();
    await idx.list({});
    const got: string[] = [];
    idx.onChange = (s) => got.push(...s.map((x) => x.id));
    idx.watch(60_000);
    fs.appendFileSync(
      claudeFile,
      `${j({ type: "user", isSidechain: false, message: { role: "user", content: "watch me" }, uuid: "u10" })}\n`,
    );
    for (let i = 0; i < 40 && !got.length; i++) await new Promise((r) => setTimeout(r, 100));
    idx.stopWatching();
    expect(got).toContain(CLAUDE_ID);
  });
});

describe("OpenCode live sync", () => {
  it("pushes a session whose rows changed in the database", async () => {
    const idx = makeIndex();
    await idx.list({});
    const got: string[] = [];
    idx.onChange = (s) => got.push(...s.map((x) => x.id));
    idx.watch(60_000);
    const Database = createRequire(import.meta.url)("better-sqlite3") as new (f: string) => {
      prepare: (s: string) => { run: (...a: unknown[]) => void };
      close: () => void;
    };
    const db = new Database(path.join(ocDir, "opencode.db"));
    db.prepare("INSERT INTO message VALUES (?,?,?,?,?)").run(
      "msg_3",
      "ses_oc1",
      1793700000003,
      1,
      j({ role: "user" }),
    );
    db.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(1793700200000, "ses_oc1");
    db.close();
    for (let i = 0; i < 40 && !got.length; i++) await new Promise((r) => setTimeout(r, 100));
    idx.stopWatching();
    expect(got).toContain("ses_oc1");
    expect((await idx.get("opencode", "ses_oc1"))?.messageCount).toBe(3);
  });
});

describe("live process helpers", () => {
  it("maps argv to backends and session ids", () => {
    expect(backendOfArgv(["/home/u/.codex/packages/bin/codex", "app-server"])).toBe("codex");
    expect(
      backendOfArgv(["node", "/usr/lib/node_modules/@google/gemini-cli/dist/gemini.js", "-r", "x"]),
    ).toBe("gemini");
    expect(backendOfArgv(["/usr/bin/vim"])).toBeNull();
    expect(sessionIdsFromArgv(["codex", "exec", "resume", "019e-abc", "--json"])).toEqual([
      "019e-abc",
    ]);
    expect(sessionIdsFromArgv(["opencode", "run", "--session", "ses_e5de4bde", "hi"])).toEqual([
      "ses_e5de4bde",
    ]);
  });

  it("builds native resume commands", () => {
    expect(resumeCommandFor("codex", "x")).toBe("codex resume x");
    expect(resumeCommandFor("gemini", "x", "/p")).toBe('cd "/p" && gemini --resume x');
    expect(resumeCommandFor("opencode", "ses_1")).toBe("opencode --session ses_1");
    expect(resumeCommandFor("grok", "g")).toBe("grok --resume g");
  });
});
