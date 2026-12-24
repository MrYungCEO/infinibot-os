import { afterEach, describe, expect, it, vi } from "vitest";

import { onDiscordCommunityEvent, type DiscordCommunityEvent } from "../community-events.js";
import {
  directInteractionRest,
  dispatchComponent,
  dispatchModalSubmit,
  modalFields,
} from "./community-components.js";

describe("community modal submit", () => {
  const unsubs: Array<() => void> = [];
  afterEach(() => unsubs.splice(0).forEach((u) => u()));

  it("defers ephemerally, publishes the fields, then edits the original reply", async () => {
    const seen: DiscordCommunityEvent[] = [];
    unsubs.push(
      onDiscordCommunityEvent(async (ev) => {
        seen.push(ev);
        return { content: "checked" };
      }),
    );
    const calls: Array<{ m: string; path: string; body: unknown }> = [];
    const rest = {
      post: async (path: string, o: { body: unknown }) =>
        void calls.push({ m: "post", path, body: o.body }),
      patch: async (path: string, o: { body: unknown }) =>
        void calls.push({ m: "patch", path, body: o.body }),
    };
    await dispatchModalSubmit(
      rest,
      {
        id: "i1",
        token: "tok",
        application_id: "app1",
        guild_id: "g1",
        channel_id: "c1",
        member: { user: { id: "u1", username: "maya" }, roles: ["r1"] },
        data: {
          custom_id: "cmm:a=sp",
          components: [{ type: 1, components: [{ type: 4, custom_id: "email", value: "a@b.co" }] }],
        },
      },
      "ycs",
    );
    expect(calls[0]).toMatchObject({
      m: "post",
      path: "/interactions/i1/tok/callback",
      body: { type: 5, data: { flags: 64 } },
    });
    expect(calls[1]).toMatchObject({
      m: "patch",
      path: "/webhooks/app1/tok/messages/@original",
      body: { content: "checked" },
    });
    expect(seen[0]).toMatchObject({
      kind: "modal_submit",
      accountId: "ycs",
      guildId: "g1",
      customId: "cmm:a=sp",
      fields: { email: "a@b.co" },
      memberRoleIds: ["r1"],
    });
  });

  it("parses Label-wrapped inputs too", () => {
    expect(
      modalFields([{ type: 18, component: { type: 4, custom_id: "email", value: "x@y.io" } }]),
    ).toEqual({ email: "x@y.io" });
  });
});

const MODAL = {
  custom_id: "cmm:a=sp",
  title: "Signal access check",
  components: [{ type: 1, components: [] }],
};

function fakeRest(clock: { t: number }) {
  const calls: Array<{ m: string; path: string; body: unknown; at: number }> = [];
  return {
    calls,
    rest: {
      post: async (path: string, o: { body: unknown }) =>
        void calls.push({ m: "post", path, body: o.body, at: clock.t }),
      patch: async (path: string, o: { body: unknown }) =>
        void calls.push({ m: "patch", path, body: o.body, at: clock.t }),
    },
  };
}

const press = (customId = "cm:a=sp") => ({
  id: "i1",
  token: "tok",
  application_id: "app1",
  guild_id: "g1",
  channel_id: "c1",
  member: { user: { id: "u1", username: "maya" }, roles: [] },
  data: { custom_id: customId },
});

describe("community button press", () => {
  const unsubs: Array<() => void> = [];
  afterEach(() => unsubs.splice(0).forEach((u) => u()));

  it("posts the Modal callback before a slow second subscriber finishes", async () => {
    const order: string[] = [];
    unsubs.push(onDiscordCommunityEvent(() => ({ content: "", modal: MODAL })));
    unsubs.push(
      onDiscordCommunityEvent(async () => {
        await new Promise((r) => setTimeout(r, 200));
        order.push("slow-subscriber-done");
      }),
    );
    const clock = { t: 0 };
    const { calls, rest } = fakeRest(clock);
    const wrapped = {
      post: async (p: string, o: { body: unknown }) => {
        order.push("callback");
        return rest.post(p, o);
      },
      patch: rest.patch,
    };
    // The slow subscriber takes 200 ms; the Modal must not wait for it.
    const started = Date.now();
    await dispatchComponent(wrapped, press(), "ycs", []);
    expect(calls[0]).toMatchObject({
      m: "post",
      path: "/interactions/i1/tok/callback",
      body: { type: 9, data: MODAL },
    });
    expect(Date.now() - started).toBeLessThan(100);
    expect(order).toEqual(["callback"]);
    await new Promise((r) => setTimeout(r, 250));
    expect(order).toEqual(["callback", "slow-subscriber-done"]);
  });

  it("a slow subscriber registered BEFORE the modal one does not hold the Modal back", async () => {
    unsubs.push(onDiscordCommunityEvent(() => new Promise<void>((r) => setTimeout(r, 3000))));
    unsubs.push(onDiscordCommunityEvent(() => ({ content: "", modal: MODAL })));
    const { calls, rest } = fakeRest({ t: 0 });
    const started = Date.now();
    await dispatchComponent(rest, press(), "ycs", [], { deferAfterMs: 1500 });
    expect(Date.now() - started).toBeLessThan(100);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ m: "post", body: { type: 9, data: MODAL } });
  });

  it("answers within the defer window even when a subscriber hangs, then edits @original", async () => {
    let release!: (v: { content: string }) => void;
    unsubs.push(onDiscordCommunityEvent(() => new Promise((r) => (release = r))));
    const clock = { t: 0 };
    const { calls, rest } = fakeRest(clock);
    const started = Date.now();
    const done = dispatchComponent(rest, press("cm:a=help"), "ycs", [], { deferAfterMs: 50 });
    await new Promise((r) => setTimeout(r, 120));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ m: "post", body: { type: 5, data: { flags: 64 } } });
    expect(Date.now() - started).toBeLessThan(500);
    release({ content: "here is help" });
    await done;
    expect(calls[1]).toMatchObject({
      m: "patch",
      path: "/webhooks/app1/tok/messages/@original",
      body: { content: "here is help" },
    });
  });

  it("a modal that arrives after the defer window tells the member to press again", async () => {
    unsubs.push(
      onDiscordCommunityEvent(async () => {
        await new Promise((r) => setTimeout(r, 80));
        return { content: "", modal: MODAL };
      }),
    );
    const { calls, rest } = fakeRest({ t: 0 });
    await dispatchComponent(rest, press(), "ycs", [], { deferAfterMs: 20 });
    expect(calls.map((c) => c.m)).toEqual(["post", "patch"]);
    expect((calls[1]!.body as { content: string }).content).toMatch(/press the button again/);
  });

  it("fast text replies go out as a normal ephemeral message", async () => {
    unsubs.push(onDiscordCommunityEvent(() => ({ content: "ok" })));
    const { calls, rest } = fakeRest({ t: 0 });
    await dispatchComponent(rest, press("cm:a=verify"), "ycs", []);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ body: { type: 4, data: { content: "ok", flags: 64 } } });
  });

  it("the modal submit still edits @original after a 60 s lookup", async () => {
    vi.useFakeTimers();
    try {
      unsubs.push(
        onDiscordCommunityEvent(async (ev) => {
          if (ev.kind !== "modal_submit") return;
          await new Promise((r) => setTimeout(r, 65_000));
          return { content: "checked" };
        }),
      );
      const { calls, rest } = fakeRest({ t: 0 });
      const p = dispatchModalSubmit(
        rest,
        { ...press("cmm:a=sp"), data: { custom_id: "cmm:a=sp", components: [] } },
        "ycs",
      );
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ body: { type: 5 } });
      await vi.advanceTimersByTimeAsync(65_000);
      await p;
      expect(calls[1]).toMatchObject({
        m: "patch",
        path: "/webhooks/app1/tok/messages/@original",
        body: { content: "checked" },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("directInteractionRest", () => {
  it("posts straight to Discord without a bot token and surfaces errors", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const ok = directInteractionRest((async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch);
    await ok.post("/interactions/i1/tok/callback", { body: { type: 9 } });
    expect(seen[0]!.url).toBe("https://discord.com/api/v10/interactions/i1/tok/callback");
    expect(seen[0]!.init.method).toBe("POST");
    expect(JSON.stringify(seen[0]!.init.headers)).not.toMatch(/authorization/i);
    const bad = directInteractionRest(
      (async () =>
        new Response(JSON.stringify({ message: "Unknown interaction", code: 10062 }), {
          status: 404,
        })) as unknown as typeof fetch,
    );
    await expect(bad.post("/x", { body: {} })).rejects.toThrow(/Unknown interaction \(10062\)/);
  });
});
