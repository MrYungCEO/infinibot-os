import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  clients: [] as Array<Record<string, unknown>>,
  failure: undefined as Error | undefined,
}));

vi.mock("./ipc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ipc.js")>();
  return {
    ...actual,
    listClients: vi.fn(async () => {
      if (mock.failure) throw mock.failure;
      return mock.clients;
    }),
    listMonitors: vi.fn(async () => [
      { id: 0, name: "HDMI-A-1", focused: true, activeWorkspace: { id: 1, name: "1" } },
    ]),
    listWorkspaces: vi.fn(async () => []),
    subscribe: vi.fn(async () => {
      const stream = new EventEmitter() as EventEmitter & { close: () => void };
      stream.close = vi.fn();
      return stream;
    }),
  };
});

const { disposeSharedWorld, getSharedWorld } = await import("./state.js");

afterEach(async () => {
  await disposeSharedWorld();
  mock.clients = [];
  mock.failure = undefined;
});

describe("getSharedWorld", () => {
  it("refreshes an existing world before returning its snapshot", async () => {
    mock.clients = [{ address: "0x1", workspace: { id: 1 } }];
    const world = await getSharedWorld();
    expect(world.snapshot().windows).toHaveLength(1);

    mock.clients = [
      { address: "0x1", workspace: { id: 1 } },
      { address: "0x2", workspace: { id: 1 } },
    ];
    expect(await getSharedWorld()).toBe(world);
    expect(world.snapshot().windows).toHaveLength(2);
  });

  it("propagates session discovery failures instead of returning an empty world", async () => {
    mock.failure = new Error("no live Hyprland session found for this user; log in and retry");
    await expect(getSharedWorld()).rejects.toThrow(/no live Hyprland session.*log in and retry/);
  });
});
