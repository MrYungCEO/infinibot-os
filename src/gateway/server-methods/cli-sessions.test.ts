import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionEntry } from "../../config/sessions/types.js";
import { CLAUDE_FIXTURE } from "../cli-sessions/test-fixtures.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cli-sessions-rpc-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const storePath = path.join(tmp, "sessions.json");
let store: Record<string, SessionEntry> = {};

vi.mock("../session-utils.js", () => ({
  loadSessionEntry: (key: string) => ({
    storePath,
    entry: store[key],
    canonicalKey: key,
    cfg: {},
    store,
  }),
  loadCombinedSessionStoreForGateway: () => ({ storePath, store }),
}));
vi.mock("../../config/sessions.js", () => ({
  updateSessionStore: async (_p: string, fn: (s: Record<string, SessionEntry>) => void) =>
    fn(store),
}));
vi.mock("../../config/config.js", () => ({ loadConfig: () => ({}) }));

const { CliSessionIndex } = await import("../cli-sessions/index.js");
const { cliSessionsHandlers, __setCliSessionIndexForTest, linkedHistoryMessages } =
  await import("./cli-sessions.js");

const ID = "11111111-2222-4333-8444-555555555555";
fs.mkdirSync(path.join(tmp, "home/.claude/projects/-work-app"), { recursive: true });
fs.writeFileSync(
  path.join(tmp, `home/.claude/projects/-work-app/${ID}.jsonl`),
  `${CLAUDE_FIXTURE.join("\n")}\n`,
);

async function call(method: string, params: Record<string, unknown>) {
  let out: { ok: boolean; payload?: any; error?: any } = { ok: false };
  const broadcast = vi.fn();
  await cliSessionsHandlers[method]({
    params,
    respond: (ok: boolean, payload?: unknown, error?: unknown) => (out = { ok, payload, error }),
    context: { broadcast } as never,
    req: { method, params } as never,
    client: null,
    isWebchatConnect: () => false,
  } as never);
  return out;
}

beforeEach(() => {
  store = {};
  __setCliSessionIndexForTest(
    new CliSessionIndex({
      home: path.join(tmp, "home"),
      env: {},
      liveScan: () => ({ claude: new Map(), ids: new Map(), files: new Map(), cwds: new Map() }),
    }),
  );
});

describe("cli.sessions RPCs", () => {
  it("list returns sessions, per-backend totals and labels", async () => {
    const res = await call("cli.resume.list", { watch: false });
    expect(res.ok).toBe(true);
    expect(res.payload.sessions.map((s: { id: string }) => s.id)).toEqual([ID]);
    expect(
      res.payload.backends.find((b: { backend: string }) => b.backend === "claude-code").total,
    ).toBe(1);
    expect(res.payload.labels["claude-code"]).toBe("Claude Code");
    expect((await call("cli.resume.list", { backend: "nope" })).ok).toBe(false);
  });

  it("history pages a session; unknown ids are an error", async () => {
    const res = await call("cli.resume.history", {
      backend: "claude",
      id: ID,
      limit: 1,
      watch: false,
    });
    expect(res.ok).toBe(true);
    expect(res.payload).toMatchObject({ total: 3, startIndex: 2, hasMore: true });
    expect((await call("cli.resume.history", { backend: "claude", id: "missing" })).ok).toBe(false);
  });

  it("bind points the thread at the session (resume id + original folder) and unbind clears it", async () => {
    const key = "agent:main:webchat:t1";
    const res = await call("cli.resume.bind", {
      sessionKey: key,
      backend: "claude-code",
      id: ID,
    });
    expect(res.ok).toBe(true);
    const st = store[key].cliChat!;
    expect(st).toMatchObject({
      mode: "cli",
      backend: "claude-code",
      cwd: "/work/app",
      sessions: { "claude-code": ID },
    });
    expect(st.link).toMatchObject({
      backend: "claude-code",
      id: ID,
      cwd: "/work/app",
      title: "Fix login bug",
    });
    expect(store[key].label).toBe("Claude Code · Fix login bug");
    // Bound threads show up as an origin of the session.
    const listed = await call("cli.resume.list", { watch: false });
    expect(listed.ok).toBe(true);
    const un = await call("cli.resume.unbind", { sessionKey: key });
    expect(un.ok).toBe(true);
    expect(store[key].cliChat!.link).toBeUndefined();
    expect(store[key].cliChat!.sessions).toEqual({ "claude-code": ID });
    expect((await call("cli.resume.bind", { sessionKey: key, backend: "codex", id: ID })).ok).toBe(
      false,
    );
  });

  it("chat.history of a bound thread = the CLI transcript + later turns with other targets", async () => {
    const boundAt = Date.parse("2026-11-02T12:00:00Z");
    const entry: SessionEntry = {
      sessionId: "s",
      updatedAt: 0,
      cliChat: {
        mode: "cli",
        backend: "claude-code",
        link: { backend: "claude-code", id: ID, cwd: "/work/app", boundAt },
        updatedAt: 0,
      },
    };
    const thread = [
      {
        role: "user",
        content: [{ type: "text", text: "old agent turn" }],
        timestamp: boundAt - 1000,
      },
      {
        role: "user",
        content: [{ type: "text", text: "dup via chat.cli" }],
        timestamp: boundAt + 1000,
        cli: { backend: "claude-code" },
      },
      {
        role: "user",
        content: [{ type: "text", text: "asked the agent" }],
        timestamp: Date.parse("2026-11-02T12:01:00Z"),
      },
    ];
    const msgs = (await linkedHistoryMessages(entry, thread)) as Array<{
      role: string;
      content: Array<{ text: string }>;
      cli?: Record<string, unknown>;
      cliTools?: unknown[];
    }>;
    expect(msgs.map((m) => m.content[0].text)).toEqual([
      "Fix the login bug in auth.ts",
      "Looking at auth.ts.\n\nFixed: the token check was inverted.",
      "/compact",
      "asked the agent",
    ]);
    expect(msgs[1].cli).toMatchObject({
      backend: "claude-code",
      cwd: "/work/app",
      session: ID,
      fromStore: true,
    });
    expect(msgs[1].cliTools).toHaveLength(1);
    expect(await linkedHistoryMessages({ sessionId: "s", updatedAt: 0 }, thread)).toBeNull();
  });
});
