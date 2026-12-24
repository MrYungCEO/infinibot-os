import { describe, expect, it } from "vitest";
import { AgentContactsController, agentContactSessionKey, type AgentContactRow } from "../../chat/agent-contacts-store";
import { MeshWorldModel } from "../../views/agent-ops/mesh-world-model";
import { PINNED_PLAZA_ID, setAgentPinned, withPinnedAgents } from "./pinned-world";

/** A fake gateway that stores pins like agentContacts.* does. */
function fakeGateway(initial: string[]) {
  const pinned = [...initial];
  const row = (id: string): AgentContactRow => ({
    agentId: id,
    pinnedAt: 1,
    sessionKey: agentContactSessionKey(id),
    name: id.toUpperCase(),
    available: true,
    readAt: 0,
    working: false,
    updatedAt: null,
    unread: 0,
  });
  const calls: string[] = [];
  return {
    calls,
    pinned,
    request: async <T,>(method: string, params?: unknown): Promise<T> => {
      calls.push(method);
      const ids = ((params as { agentIds?: string[] })?.agentIds ?? []) as string[];
      if (method === "agentContacts.pin") for (const id of ids) if (!pinned.includes(id)) pinned.push(id);
      if (method === "agentContacts.unpin") for (const id of ids) pinned.splice(pinned.indexOf(id), 1);
      if (method === "agentContacts.list")
        return { contacts: pinned.map(row), catalog: ["main", "cmo", "ops"].map((id) => ({ id, name: id.toUpperCase(), category: "main", source: "main", sessionKey: agentContactSessionKey(id) })) } as T;
      return {} as T;
    },
  };
}

function plazaKeys(contacts: readonly AgentContactRow[]): string[] {
  const m = new MeshWorldModel(() => 0);
  return withPinnedAgents(m.layout(0), { contacts, live: m.agents, now: 0 })
    .layout.agents.filter((p) => p.zoneId === PINNED_PLAZA_ID)
    .map((p) => p.key);
}

describe("pin / unpin sync between the 3D world and the sidebar (one store)", () => {
  it("pinning from the world shows in the sidebar list and on the plaza", async () => {
    const gw = fakeGateway(["main"]);
    const store = new AgentContactsController(() => null);
    store.attach(gw);
    await store.refresh();
    // The sidebar is just another subscriber of the same store.
    let sidebar: string[] = [];
    store.subscribe((s) => (sidebar = s.contacts.map((c) => c.agentId)));
    expect(sidebar).toEqual(["main"]);

    await setAgentPinned(store, "cmo", true);
    expect(gw.calls).toContain("agentContacts.pin");
    expect(gw.pinned).toEqual(["main", "cmo"]);
    expect(sidebar).toEqual(["main", "cmo"]);
    expect(plazaKeys(store.state.contacts)).toEqual(["agent:main:contact", "agent:cmo:contact"]);
  });

  it("unpinning in the sidebar removes the avatar from the world; unpin from the world updates the sidebar", async () => {
    const gw = fakeGateway(["main", "cmo", "ops"]);
    const store = new AgentContactsController(() => null);
    store.attach(gw);
    await store.refresh();
    let sidebar: string[] = [];
    store.subscribe((s) => (sidebar = s.contacts.map((c) => c.agentId)));

    await store.unpin("cmo"); // sidebar menu → Unpin
    expect(plazaKeys(store.state.contacts)).toEqual(["agent:main:contact", "agent:ops:contact"]);

    await setAgentPinned(store, "ops", false); // dock → Unpin
    expect(sidebar).toEqual(["main"]);
    expect(gw.pinned).toEqual(["main"]);
    // No-ops: pinning a pinned agent / unpinning an unpinned one makes no calls.
    const n = gw.calls.length;
    await setAgentPinned(store, "main", true);
    await setAgentPinned(store, "cmo", false);
    expect(gw.calls.length).toBe(n);
  });
});
