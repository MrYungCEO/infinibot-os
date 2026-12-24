/**
 * Regression: the #signal-proof "Submit email" button must open its form
 * before ANY other awaited work, and interaction events must never wait in
 * Carbon's gateway event queue behind message/presence listeners.
 */
import { EventHandler } from "@buape/carbon";
import { afterEach, describe, expect, it } from "vitest";

import {
  onDiscordCommunityEvent,
  registerDiscordCommunityInstantModal,
} from "../community-events.js";
import { dispatchComponent } from "./community-components.js";
import {
  installInteractionFastLane,
  takeInteractionReceivedAt,
  type FastLaneClient,
} from "./interaction-fast-lane.js";

const MODAL = {
  custom_id: "cmm:a=sp",
  title: "Signal access check",
  components: [{ type: 1, components: [] }],
};

const press = (customId = "cm:a=sp") => ({
  id: "1316000000000000000",
  token: "tok",
  application_id: "app1",
  guild_id: "g1",
  channel_id: "c1",
  member: { user: { id: "u1", username: "maya" }, roles: ["r-signals"] },
  data: { custom_id: customId },
});

describe("instant modal: the form opens before any other awaited work", () => {
  const offs: Array<() => void> = [];
  afterEach(() => offs.splice(0).forEach((u) => u()));

  it("posts the Modal callback synchronously, before any subscriber runs", async () => {
    const order: string[] = [];
    offs.push(registerDiscordCommunityInstantModal("cm:a=sp", MODAL));
    // A subscriber doing slow work (config read, ledger query, permission fetch…).
    offs.push(
      onDiscordCommunityEvent(async (ev) => {
        order.push(`subscriber:${ev.kind}`);
        await new Promise((r) => setTimeout(r, 50));
        return { content: "would have been too late", modal: MODAL };
      }),
    );
    const calls: Array<{ path: string; body: unknown }> = [];
    const rest = {
      post: async (path: string, o: { body: unknown }) => {
        order.push("modal-callback");
        calls.push({ path, body: o.body });
      },
      patch: async () => {
        order.push("patch");
      },
    };
    const p = dispatchComponent(rest, press(), "ycs", []);
    // No `await` has happened yet: the callback must already be in flight.
    expect(order).toEqual(["modal-callback"]);
    expect(calls[0]).toMatchObject({
      path: "/interactions/1316000000000000000/tok/callback",
      body: { type: 9, data: MODAL },
    });
    await p;
    await new Promise((r) => setTimeout(r, 80));
    // Subscribers still see the press afterwards; their reply is not sent.
    expect(order).toEqual(["modal-callback", "subscriber:component"]);
    expect(calls).toHaveLength(1);
  });

  it("other buttons keep the subscriber path", async () => {
    offs.push(registerDiscordCommunityInstantModal("cm:a=sp", MODAL));
    offs.push(onDiscordCommunityEvent(() => ({ content: "hi" })));
    const calls: Array<{ body: unknown }> = [];
    const rest = {
      post: async (_p: string, o: { body: unknown }) => void calls.push({ body: o.body }),
      patch: async () => {},
    };
    await dispatchComponent(rest, press("cm:a=help"), "ycs", []);
    expect(calls[0]).toMatchObject({ body: { type: 4, data: { content: "hi" } } });
  });

  it("unregister falls back to the subscriber path", async () => {
    const off = registerDiscordCommunityInstantModal("cm:a=sp", MODAL);
    off();
    let seen = 0;
    offs.push(onDiscordCommunityEvent(() => (seen++, { content: "", modal: MODAL })));
    const rest = { post: async () => {}, patch: async () => {} };
    await dispatchComponent(rest, press(), "ycs", []);
    expect(seen).toBe(1);
  });
});

describe("interaction fast lane", () => {
  /** A stand-in for Carbon's EventQueue: everything else is stuck behind slow listeners. */
  function stuckClient() {
    const queued: string[] = [];
    const handled: string[] = [];
    const listener = (type: string) => ({
      type,
      parseRawData: (d: unknown) => d as Record<string, unknown>,
      handle: (d: Record<string, unknown>) => void handled.push(`${type}:${String(d.id)}`),
    });
    const client: FastLaneClient = {
      listeners: [listener("MESSAGE_CREATE"), listener("INTERACTION_CREATE")],
      eventHandler: {
        // 50 slow MESSAGE_CREATE handlers fill the queue: nothing gets through.
        handleEvent: (_payload: unknown, type: string) => (queued.push(type), true),
      },
    };
    return { client, queued, handled };
  }

  it("dispatches INTERACTION_CREATE immediately, not behind queued message events", () => {
    const { client, queued, handled } = stuckClient();
    installInteractionFastLane(client, { now: () => 1234 });
    for (let i = 0; i < 60; i++) client.eventHandler.handleEvent({ id: `m${i}` }, "MESSAGE_CREATE");
    client.eventHandler.handleEvent({ id: "ix1", clientId: "app" }, "INTERACTION_CREATE");
    // Handled synchronously, in the same tick the gateway frame arrived.
    expect(handled).toEqual(["INTERACTION_CREATE:ix1"]);
    expect(queued.filter((t) => t === "INTERACTION_CREATE")).toHaveLength(0);
    expect(queued.filter((t) => t === "MESSAGE_CREATE")).toHaveLength(60);
    expect(takeInteractionReceivedAt("ix1")).toBe(1234);
    expect(takeInteractionReceivedAt("ix1")).toBeNull();
  });

  it("is idempotent and survives a throwing listener", () => {
    const { client, handled } = stuckClient();
    client.listeners.unshift({
      type: "INTERACTION_CREATE",
      parseRawData: () => {
        throw new Error("boom");
      },
      handle: () => {},
    });
    installInteractionFastLane(client);
    installInteractionFastLane(client);
    client.eventHandler.handleEvent({ id: "ix2" }, "INTERACTION_CREATE");
    expect(handled).toEqual(["INTERACTION_CREATE:ix2"]);
  });

  it("with Carbon's real EventQueue saturated by slow message listeners, a press is still handled at once", async () => {
    const handled: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const client = {
      options: { eventQueue: { maxConcurrency: 2, listenerTimeout: 60_000 } },
      listeners: [
        {
          type: "MESSAGE_CREATE",
          parseRawData: (d: unknown) => d as Record<string, unknown>,
          handle: async () => gate, // slow listener (LLM turn, member fetch…)
        },
        {
          type: "INTERACTION_CREATE",
          parseRawData: (d: unknown) => d as Record<string, unknown>,
          handle: async (d: Record<string, unknown>) => void handled.push(String(d.id)),
        },
      ],
    };
    const eventHandler = new EventHandler(client as never);
    const lane = { listeners: client.listeners, eventHandler } as unknown as FastLaneClient;

    // Without the fast lane the press queues behind the stuck messages.
    lane.eventHandler.handleEvent({ id: "m1" }, "MESSAGE_CREATE");
    lane.eventHandler.handleEvent({ id: "m2" }, "MESSAGE_CREATE");
    lane.eventHandler.handleEvent({ id: "queued-press" }, "INTERACTION_CREATE");
    await new Promise((r) => setTimeout(r, 20));
    expect(handled).toEqual([]);

    installInteractionFastLane(lane);
    lane.eventHandler.handleEvent({ id: "fast-press" }, "INTERACTION_CREATE");
    await Promise.resolve();
    expect(handled).toEqual(["fast-press"]);
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(handled).toEqual(["fast-press", "queued-press"]);
  });
});
