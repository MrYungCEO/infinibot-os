import { describe, expect, it } from "vitest";
import {
  agentPick,
  buildCallContacts,
  readSavedPick,
  resolvePick,
  writeSavedPick,
  type CallContact,
} from "./call-contacts.js";
import { resolveCallTarget } from "./call-target.js";

const agents = [
  { id: "main", name: "Infini" },
  { id: "cmo", name: "CMO" },
  { id: "kv-manager", name: "KV Manager" },
];

const contacts = [
  { agentId: "main", sessionKey: "agent:main:contact", name: "Infini", updatedAt: 1_000, pinnedAt: 1 },
  { agentId: "cmo", sessionKey: "agent:cmo:contact", name: "CMO", updatedAt: 5_000, pinnedAt: 2 },
  { agentId: "kv-manager", sessionKey: "agent:kv-manager:contact", name: "KV Manager", updatedAt: null, pinnedAt: 3 },
];

const recent = [
  { key: "agent:main:webchat-old", derivedTitle: "Old chat", updatedAt: 2_000 },
  { key: "agent:main:webchat-new", label: "Launch plan", updatedAt: 9_000 },
  { key: "agent:main:subagent:abc", updatedAt: 9_500 },
  { key: "agent:main:voicecall-owner:local:x", updatedAt: 9_600 },
  { key: "agent:ghost:webchat-1", updatedAt: 9_700 },
  { key: "agent:cmo:contact", updatedAt: 9_800 },
];

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("Voice page contact list", () => {
  const list = buildCallContacts({ contacts, recent, agents });

  it("pinned contacts first, most recent first; then recent chats, most recent first", () => {
    expect(list.map((c) => `${c.kind}:${c.key}`)).toEqual([
      "contact:agent:cmo:contact",
      "contact:agent:main:contact",
      "contact:agent:kv-manager:contact",
      "recent:agent:main:webchat-new",
      "recent:agent:main:webchat-old",
    ]);
  });

  it("never lists sub-agent runs, orphan voice sessions, unknown agents or duplicates", () => {
    const keys = list.map((c) => c.key);
    expect(keys.some((k) => k.includes(":subagent:") || k.includes(":voicecall") || k.includes("ghost"))).toBe(false);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("labels: contact name / chat title, agent as the second line", () => {
    const chat = list.find((c) => c.key === "agent:main:webchat-new")!;
    expect(chat).toMatchObject({ label: "Launch plan", sub: "Infini", agentId: "main", pinned: false });
    expect(list[0]).toMatchObject({ label: "CMO", pinned: true });
  });

  it("pinning moves a chat into the pinned group (server list is the source of truth)", () => {
    const before = buildCallContacts({ contacts: contacts.slice(0, 1), recent, agents });
    expect(before.filter((c) => c.pinned).map((c) => c.agentId)).toEqual(["main"]);
    // agent:cmo:contact shows as a recent chat until pinned…
    expect(before.find((c) => c.key === "agent:cmo:contact")?.pinned).toBe(false);
    const after = buildCallContacts({ contacts, recent, agents });
    expect(after.filter((c) => c.key === "agent:cmo:contact")).toHaveLength(1);
    expect(after.find((c) => c.key === "agent:cmo:contact")?.pinned).toBe(true);
  });
});

describe("the remembered pick", () => {
  const list = buildCallContacts({ contacts, recent, agents });

  it("a /voice contact maps to the same session key its chat uses", () => {
    const res = resolvePick({ key: "agent:cmo:contact" }, list, agents);
    expect(res.kind).toBe("ok");
    const c = (res as { contact: CallContact }).contact;
    expect(c.key).toBe("agent:cmo:contact");
    // What the console hands the call: the exact chat key, same agent.
    expect(resolveCallTarget({ agentId: c.agentId, sessionKey: c.key })).toEqual({ agentId: "cmo", sessionKey: "agent:cmo:contact" });
    // A recent chat: its own webchat key.
    const r = resolvePick({ key: "agent:main:webchat-new" }, list, agents) as { contact: CallContact };
    expect(resolveCallTarget({ agentId: r.contact.agentId, sessionKey: r.contact.key }).sessionKey).toBe("agent:main:webchat-new");
  });

  it("survives a reload (localStorage round trip)", () => {
    const st = memStorage();
    writeSavedPick(list[1], st);
    const saved = readSavedPick(st);
    expect(saved).toEqual({ key: "agent:main:contact", label: "Infini", agentId: "main" });
    expect(resolvePick(saved, list, agents)).toMatchObject({ kind: "ok", contact: { key: "agent:main:contact" } });
  });

  it("an older chat not in the short list still resolves while its agent exists", () => {
    const res = resolvePick({ key: "agent:main:webchat-from-last-month", label: "Taxes" }, list, agents);
    expect(res).toMatchObject({ kind: "ok", contact: { key: "agent:main:webchat-from-last-month", label: "Taxes", agentId: "main" } });
  });

  it("before agents load (gateway restarting) the pick is kept, not replaced", () => {
    const res = resolvePick({ key: "agent:cmo:webchat-9", label: "Ads" }, [], null);
    expect(res).toMatchObject({ kind: "ok", contact: { key: "agent:cmo:webchat-9" } });
  });

  it("never silently falls back to another agent: a gone agent is reported missing", () => {
    const res = resolvePick({ key: "agent:ghost:contact", label: "Ghost" }, list, agents);
    expect(res.kind).toBe("missing");
    expect((res as { reason: string }).reason).toMatch(/ghost/);
    const removed = buildCallContacts({ contacts: [{ ...contacts[1], available: false }], recent: [], agents });
    expect(resolvePick({ key: "agent:cmo:contact" }, removed, agents).kind).toBe("missing");
  });

  it("nothing remembered → the top of the list (a pinned contact), shown to the user", () => {
    expect(resolvePick(null, list, agents)).toMatchObject({ kind: "ok", contact: { key: "agent:cmo:contact" } });
    expect(resolvePick(null, [], agents)).toEqual({ kind: "none" });
  });

  it("picking an agent from the agent menu = that agent's contact chat", () => {
    expect(agentPick({ id: "kv-manager", name: "KV Manager" })).toMatchObject({ key: "agent:kv-manager:contact", agentId: "kv-manager" });
  });

  it("the CLI session target is unbound and only valid while routing is on", () => {
    const cli: CallContact = { key: "", agentId: "main", label: "CLI", kind: "cli", pinned: false, lastAt: null, available: true };
    expect(resolvePick({ key: "" }, [cli, ...list], agents)).toMatchObject({ kind: "ok", contact: { kind: "cli" } });
    expect(resolvePick({ key: "" }, list, agents).kind).toBe("missing");
  });
});
