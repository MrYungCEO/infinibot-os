import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isExistingUser, resolveUiMode, uiModeHandlers, uiModePath } from "./ui-mode.js";

const prevState = process.env.INFINIBOT_STATE_DIR;
let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-ui-mode-"));
  process.env.INFINIBOT_STATE_DIR = dir;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
});

const user = (authUser: string) => ({ authUser, connId: `c-${authUser}`, connect: {} }) as never;

function call(method: string, params: Record<string, unknown> = {}, client: unknown = null) {
  return new Promise<{ ok: boolean; payload: any; error?: any }>((resolve) => {
    void uiModeHandlers[method]!({
      req: { type: "req", id: "1", method },
      params,
      client,
      isWebchatConnect: () => false,
      respond: (ok: boolean, payload: unknown, error?: unknown) => resolve({ ok, payload, error }),
      context: {} as never,
    } as never);
  });
}

function write(rel: string, body = "{}") {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}

describe("ui.mode defaults", () => {
  it("a brand-new install starts in Simple and remembers that", async () => {
    const r = await call("ui.mode.get");
    expect(r.ok).toBe(true);
    expect(r.payload).toMatchObject({ mode: "simple", source: "default-new" });
    // Persisted: later setup (chats, a saved sidebar) doesn't flip a new user to Advanced.
    write("ui/nav-sidebar.json", '{"categories":[]}');
    write("agents/main/sessions/abc.jsonl", '{"message":{"role":"user","content":"hi"}}\n');
    expect((await call("ui.mode.get")).payload.mode).toBe("simple");
    expect(fs.existsSync(path.join(dir, "ui", "ui-mode.json"))).toBe(true);
  });

  it("an existing install with a saved sidebar layout also starts in Simple", async () => {
    write("ui/nav-sidebar.json", '{"categories":[]}');
    const r = await call("ui.mode.get");
    expect(r.payload).toMatchObject({ mode: "simple", source: "default-new" });
  });

  it("migrates a legacy auto-assigned Advanced to Simple once", async () => {
    write("ui/ui-mode.json", '{"mode":"advanced","source":"default-existing","updatedAt":1}');
    expect((await call("ui.mode.get")).payload).toMatchObject({
      mode: "simple",
      source: "default-new",
    });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "ui", "ui-mode.json"), "utf-8"));
    expect(saved).toMatchObject({ mode: "simple", source: "default-new" });
  });

  it("keeps Advanced when the user chose it themselves", async () => {
    write("ui/ui-mode.json", '{"mode":"advanced","source":"user","updatedAt":1}');
    expect((await call("ui.mode.get")).payload).toMatchObject({ mode: "advanced", source: "user" });
  });

  it("an existing install with chat history but no saved layout starts in Simple", async () => {
    write(
      "agents/main/sessions/0017.jsonl",
      '{"type":"message","message":{"role":"user","content":"hello"}}\n',
    );
    expect(await isExistingUser(null)).toBe(true);
    expect((await call("ui.mode.get")).payload.mode).toBe("simple");
  });

  it("the gateway's own startup sessions (assistant-only, e.g. the MCP note) don't count as history", async () => {
    write(
      "agents/main/sessions/a2a1.jsonl",
      '{"type":"session"}\n{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"MCP orchestrator session"}]}}\n',
    );
    expect(await isExistingUser(null)).toBe(false);
    expect((await call("ui.mode.get")).payload.mode).toBe("simple");
  });

  it("archived transcripts alone (.jsonl.deleted.*) don't count as history", async () => {
    write("agents/main/sessions/0017.jsonl.deleted.2026-09-13", '{"message":{"role":"user"}}');
    write("agents/main/sessions/sessions.json", "{}");
    expect(await isExistingUser(null)).toBe(false);
  });

  it("a workspace user with a per-user saved layout starts in Simple", async () => {
    const c = user("alice");
    const scoped = path.relative(dir, uiModePath(c)).replace("ui-mode.json", "nav-sidebar.json");
    write(scoped, '{"categories":[]}');
    expect((await resolveUiMode(c)).mode).toBe("simple");
  });
});

describe("ui.mode.set", () => {
  it("persists the user's choice per user", async () => {
    const alice = user("alice");
    const bob = user("bob");
    expect((await call("ui.mode.set", { mode: "advanced" }, alice)).ok).toBe(true);
    expect((await call("ui.mode.get", {}, alice)).payload).toMatchObject({
      mode: "advanced",
      source: "user",
    });
    // Bob is new → his own default, unaffected by Alice.
    expect((await call("ui.mode.get", {}, bob)).payload.mode).toBe("simple");
    await call("ui.mode.set", { mode: "simple" }, alice);
    expect((await call("ui.mode.get", {}, alice)).payload.mode).toBe("simple");
    expect(uiModePath(alice)).not.toBe(uiModePath(bob));
  });

  it("rejects anything but simple/advanced", async () => {
    const r = await call("ui.mode.set", { mode: "expert" });
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(dir, "ui", "ui-mode.json"))).toBe(false);
  });

  it("ignores a corrupt file and re-decides the default", async () => {
    write("ui/ui-mode.json", "{not json");
    write("ui/nav-sidebar.json", '{"categories":[]}');
    expect((await call("ui.mode.get")).payload.mode).toBe("simple");
  });
});
