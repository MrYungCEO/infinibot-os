import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A small config: main + two roster agents + the CMO plugin agent + a custom agent.
vi.mock("../../config/config.js", async (orig) => {
  const actual = await orig<typeof import("../../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => ({
      agents: {
        list: [
          { id: "main", default: true },
          { id: "coder" },
          { id: "qa" },
          { id: "cmo", name: "CMO" },
          { id: "my-helper", name: "Helper" },
        ],
      },
    }),
  };
});

import {
  agentIdFromContactKey,
  agentContactSessionKey,
  isAgentContactKey,
} from "../../shared/agent-contacts/keys.js";
import {
  agentContactsHandlers,
  agentContactsPath,
  applyLabel,
  applyPin,
  applyRead,
  applyReorder,
  applyUnpin,
  buildAgentCatalog,
  emptyContactsRecord,
  mutateContacts,
  parseContactsRecord,
  readContacts,
  resetPluginRosterCacheForTest,
  summarizeTranscriptTail,
} from "./agent-contacts.js";

let dir = "";
let prevState: string | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-agent-contacts-"));
  prevState = process.env.INFINIBOT_STATE_DIR;
  process.env.INFINIBOT_STATE_DIR = dir;
});

afterEach(() => {
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
  fs.rmSync(dir, { recursive: true, force: true });
});

function call(method: string, params: Record<string, unknown> = {}, broadcast = vi.fn()) {
  return new Promise<{ ok: boolean; payload: any; broadcast: typeof broadcast }>((resolve) => {
    void agentContactsHandlers[method]!({
      req: {} as never,
      params,
      client: null,
      isWebchatConnect: () => false,
      context: { broadcast, chatAbortControllers: new Map() } as never,
      respond: (ok: boolean, payload: unknown) => resolve({ ok, payload, broadcast }),
    });
  });
}

describe("agent contact session key", () => {
  it("is deterministic per agent", () => {
    expect(agentContactSessionKey("cmo")).toBe("agent:cmo:contact");
    expect(agentContactSessionKey("CMO")).toBe("agent:cmo:contact");
    expect(agentContactSessionKey(" coder ")).toBe(agentContactSessionKey("coder"));
  });

  it("round-trips and is recognised", () => {
    const key = agentContactSessionKey("head-of-dev");
    expect(isAgentContactKey(key)).toBe(true);
    expect(agentIdFromContactKey(key)).toBe("head-of-dev");
  });

  it("never matches regular chat keys", () => {
    for (const k of [
      "agent:main:main",
      "agent:main:webchat-abc",
      "agent:main:groupchat-x",
      "agent:cmo:cmo-chat",
      "agent:main:contact-x",
      null,
    ]) {
      expect(isAgentContactKey(k)).toBe(false);
    }
  });

  it("rejects unsafe agent ids", () => {
    expect(() => agentContactSessionKey("a:b")).toThrow();
    expect(() => agentContactSessionKey("")).toThrow();
  });
});

describe("pure operations", () => {
  it("pin appends in order, dedupes and is idempotent", () => {
    let r = applyPin(emptyContactsRecord(), ["coder", "qa", "coder"], 1);
    expect(r.contacts.map((c) => c.agentId)).toEqual(["coder", "qa"]);
    const same = applyPin(r, ["qa"], 2);
    expect(same).toBe(r);
    r = applyPin(r, ["main"], 3);
    expect(r.contacts.map((c) => c.agentId)).toEqual(["coder", "qa", "main"]);
  });

  it("unpin removes but keeps the read mark", () => {
    let r = applyPin(emptyContactsRecord(), ["coder", "qa"], 1);
    r = applyRead(r, "coder", 50, 100);
    r = applyUnpin(r, ["coder"], 2);
    expect(r.contacts.map((c) => c.agentId)).toEqual(["qa"]);
    expect(r.readAt.coder).toBe(50);
  });

  it("reorder never drops or adds contacts", () => {
    const r = applyPin(emptyContactsRecord(), ["a1", "b2", "c3"], 1);
    expect(applyReorder(r, ["c3", "a1", "b2"]).contacts.map((c) => c.agentId)).toEqual([
      "c3",
      "a1",
      "b2",
    ]);
    // stale client: missing ids keep their order after the listed ones; unknown ids ignored
    expect(applyReorder(r, ["c3", "zz"]).contacts.map((c) => c.agentId)).toEqual([
      "c3",
      "a1",
      "b2",
    ]);
    expect(applyReorder(r, ["a1", "b2", "c3"])).toBe(r);
  });

  it("label sets, trims and clears", () => {
    let r = applyPin(emptyContactsRecord(), ["cmo"], 1);
    r = applyLabel(r, "cmo", "  Growth   lead ");
    expect(r.contacts[0].label).toBe("Growth lead");
    r = applyLabel(r, "cmo", "");
    expect(r.contacts[0].label).toBeUndefined();
    expect(applyLabel(r, "nope", "x")).toBe(r);
  });

  it("parse is lenient", () => {
    const r = parseContactsRecord({
      contacts: [
        { agentId: "coder", pinnedAt: 1 },
        { agentId: "BAD:ID" },
        { agentId: "coder" },
        null,
      ],
      readAt: { coder: 5, "x:y": 9 },
    });
    expect(r.contacts.map((c) => c.agentId)).toEqual(["coder"]);
    expect(r.readAt).toEqual({ coder: 5 });
  });
});

describe("store file", () => {
  it("persists pin/unpin/reorder across a reload of the store file", async () => {
    const file = agentContactsPath(null);
    expect(file).toBe(path.join(dir, "ui", "agent-contacts.json"));
    await mutateContacts(file, (r) => applyPin(r, ["coder", "qa", "cmo"]));
    await mutateContacts(file, (r) => applyReorder(r, ["cmo", "coder", "qa"]));
    // Simulates a gateway restart: nothing in memory, read straight from disk.
    const reloaded = await readContacts(file);
    expect(reloaded.contacts.map((c) => c.agentId)).toEqual(["cmo", "coder", "qa"]);
    const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
    expect(raw.version).toBe(1);
  });

  it("serializes concurrent mutations (no lost writes)", async () => {
    const file = agentContactsPath(null);
    await Promise.all(
      ["a1", "b2", "c3", "d4"].map((id) => mutateContacts(file, (r) => applyPin(r, [id]))),
    );
    expect((await readContacts(file)).contacts.map((c) => c.agentId).sort()).toEqual([
      "a1",
      "b2",
      "c3",
      "d4",
    ]);
  });

  it("scopes per user", () => {
    const a = agentContactsPath({ authUser: "alice" } as never);
    const b = agentContactsPath({ authUser: "bob" } as never);
    expect(a).not.toBe(b);
    expect(a).toContain(path.join("ui", "users"));
  });

  it("a corrupt file reads as empty instead of throwing", async () => {
    const file = agentContactsPath(null);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{nope");
    expect((await readContacts(file)).contacts).toEqual([]);
  });
});

describe("handlers", () => {
  it("starts empty, pins known agents only, broadcasts changes", async () => {
    const empty = await call("agentContacts.list");
    expect(empty.ok).toBe(true);
    expect(empty.payload.contacts).toEqual([]);
    expect(empty.payload.catalog.map((a: { id: string }) => a.id)).toEqual(
      expect.arrayContaining(["main", "coder", "qa", "cmo", "my-helper"]),
    );

    const pinned = await call("agentContacts.pin", { agentIds: ["cmo", "coder", "ghost", "qa"] });
    expect(pinned.ok).toBe(true);
    expect(pinned.payload.contacts.map((c: { agentId: string }) => c.agentId)).toEqual([
      "cmo",
      "coder",
      "qa",
    ]);
    expect(pinned.broadcast).toHaveBeenCalledWith(
      "agentContacts.changed",
      expect.any(Object),
      expect.any(Object),
    );

    const again = await call("agentContacts.pin", { agentIds: ["cmo"] });
    expect(again.payload.changed).toBe(false);
    expect(again.broadcast).not.toHaveBeenCalled();

    const list = await call("agentContacts.list");
    expect(list.payload.contacts.map((c: { sessionKey: string }) => c.sessionKey)).toEqual([
      "agent:cmo:contact",
      "agent:coder:contact",
      "agent:qa:contact",
    ]);
    expect(list.payload.contacts[0]).toMatchObject({
      name: "CMO",
      available: true,
      working: false,
      unread: 0,
    });
  });

  it("unpin then re-pin returns the same session key (history is in the session, untouched)", async () => {
    await call("agentContacts.pin", { agentIds: ["coder"] });
    const before = (await call("agentContacts.list")).payload.contacts[0].sessionKey;
    await call("agentContacts.unpin", { agentIds: ["coder"] });
    expect((await call("agentContacts.list")).payload.contacts).toEqual([]);
    await call("agentContacts.pin", { agentIds: ["coder"] });
    expect((await call("agentContacts.list")).payload.contacts[0].sessionKey).toBe(before);
  });

  it("reorder + rename + read", async () => {
    await call("agentContacts.pin", { agentIds: ["main", "coder", "qa"] });
    await call("agentContacts.reorder", { agentIds: ["qa", "main", "coder"] });
    await call("agentContacts.update", { agentId: "qa", label: "Tester" });
    await call("agentContacts.read", { agentId: "qa" });
    const { contacts } = (await call("agentContacts.list")).payload;
    expect(contacts.map((c: { agentId: string }) => c.agentId)).toEqual(["qa", "main", "coder"]);
    expect(contacts[0].label).toBe("Tester");
    expect(contacts[0].readAt).toBeGreaterThan(0);
  });
});

describe("catalog", () => {
  it("groups main, roster, plugin and custom agents", () => {
    // test/setup.ts points bundled plugins at an empty dir; use the real rosters here.
    const prev = process.env.INFINIBOT_BUNDLED_PLUGINS_DIR;
    process.env.INFINIBOT_BUNDLED_PLUGINS_DIR = path.resolve(__dirname, "../../../extensions");
    resetPluginRosterCacheForTest();
    const cat = buildAgentCatalog({
      agents: {
        list: [
          { id: "main", default: true },
          { id: "coder" },
          { id: "cmo" },
          { id: "my-helper", name: "Helper" },
        ],
      },
    } as never);
    const by = Object.fromEntries(cat.map((a) => [a.id, a]));
    expect(by.main).toMatchObject({ category: "main", source: "main" });
    expect(by.coder).toMatchObject({ category: "engineering", source: "roster" });
    expect(by.coder.description).toBeTruthy();
    expect(by.cmo).toMatchObject({ source: "plugin", plugin: "content-studio" });
    expect(by["my-helper"]).toMatchObject({ category: "custom", source: "custom", name: "Helper" });
    expect(by.cmo.sessionKey).toBe("agent:cmo:contact");
    process.env.INFINIBOT_BUNDLED_PLUGINS_DIR = prev;
    resetPluginRosterCacheForTest();
  });
});

describe("transcript tail summary", () => {
  it("previews the last message and counts replies after readAt", () => {
    const file = path.join(dir, "t.jsonl");
    const line = (role: string, text: string, ts: number) =>
      JSON.stringify({
        type: "message",
        message: { role, content: [{ type: "text", text }], timestamp: ts },
      });
    fs.writeFileSync(
      file,
      [
        line("user", "hi", 10),
        line("assistant", "hello", 20),
        JSON.stringify({
          type: "message",
          message: { role: "toolResult", content: "x", timestamp: 25 },
        }),
        line("assistant", "second reply", 30),
        "{broken",
      ].join("\n"),
    );
    expect(summarizeTranscriptTail(file, 0)).toEqual({
      unread: 2,
      lastMessagePreview: "second reply",
      lastMessageRole: "assistant",
    });
    expect(summarizeTranscriptTail(file, 25).unread).toBe(1);
    expect(summarizeTranscriptTail(file, 99).unread).toBe(0);
    expect(summarizeTranscriptTail(path.join(dir, "missing.jsonl"), 0)).toEqual({ unread: 0 });
  });
});
