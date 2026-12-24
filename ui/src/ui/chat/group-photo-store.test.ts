import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearGroupPhoto,
  cropRect,
  ensureGroupPhotos,
  groupMembersOf,
  groupPhotoErrorText,
  groupPhotoUrl,
  handleGroupPhotoEvent,
  noteGroupPhotoVersion,
  resetGroupPhotosForTest,
  setGroupPhoto,
  subscribeGroupPhotos,
} from "./group-photo-store";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
};

const G = "agent:main:groupchat-g1";
const G2 = "agent:main:groupchat-g2";

function fakeGateway() {
  const server = new Map<string, { v: number; dataUrl: string } | null>();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = {
    supports: (m: string) => m.startsWith("groupchat."),
    request: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "groupchat.photo.get") {
        const known = (params.known ?? {}) as Record<string, number>;
        const photos: Record<string, unknown> = {};
        for (const k of params.keys as string[]) {
          const p = server.get(k);
          photos[k] = p ? (known[k] === p.v ? { v: p.v, unchanged: true, members: ["cmo", "ledger"] } : { ...p, members: ["cmo", "ledger"] }) : { v: null, members: ["cmo", "ledger"] };
        }
        return { photos };
      }
      if (method === "groupchat.photo.set") {
        const v = Date.now();
        server.set(params.key as string, { v, dataUrl: params.data as string });
        return { v };
      }
      if (method === "groupchat.photo.clear") {
        server.set(params.key as string, null);
        return { v: null };
      }
      throw new Error(`unknown method ${method}`);
    }),
  };
  return { server, calls, client: client as unknown as Parameters<typeof ensureGroupPhotos>[0] & {} };
}

describe("group photo store", () => {
  beforeEach(() => {
    mem.clear();
    resetGroupPhotosForTest();
  });

  it("batch-fetches, caches by version and skips bytes it already has", async () => {
    const gw = fakeGateway();
    gw.server.set(G, { v: 5, dataUrl: "data:image/webp;base64,AAA" });
    await ensureGroupPhotos(gw.client, [G, G2, "agent:main:webchat-x"]);
    expect(gw.calls[0].params.keys).toEqual([G, G2]);
    expect(groupPhotoUrl(G)).toBe("data:image/webp;base64,AAA");
    expect(groupPhotoUrl(G2)).toBeNull();
    expect(groupMembersOf(G2)).toEqual(["cmo", "ledger"]);
    // Already checked this load → no second request.
    await ensureGroupPhotos(gw.client, [G]);
    expect(gw.calls).toHaveLength(1);
    // Forced (meta event): sends known versions, gets "unchanged".
    await ensureGroupPhotos(gw.client, [G], true);
    expect(gw.calls[1].params.known).toEqual({ [G]: 5 });
    expect(groupPhotoUrl(G)).toBe("data:image/webp;base64,AAA");
  });

  it("set + clear update every subscriber at once (the second tab gets it via the meta event)", async () => {
    const gw = fakeGateway();
    let n = 0;
    subscribeGroupPhotos(() => n++);
    await setGroupPhoto(gw.client, G, "data:image/webp;base64,BBB");
    expect(groupPhotoUrl(G)).toBe("data:image/webp;base64,BBB");
    expect(n).toBe(1);
    // Another tab: only knows the meta event.
    resetGroupPhotosForTest();
    await ensureGroupPhotos(gw.client, [G]);
    expect(groupPhotoUrl(G)).toBe("data:image/webp;base64,BBB");
    await clearGroupPhoto(gw.client, G);
    expect(groupPhotoUrl(G)).toBeNull();
    gw.server.set(G, { v: 99, dataUrl: "data:image/webp;base64,CCC" });
    handleGroupPhotoEvent("groupchat", { type: "meta", groupKey: G }, gw.client);
    await vi.waitFor(() => expect(groupPhotoUrl(G)).toBe("data:image/webp;base64,CCC"));
    // groupchat.get reporting no photo clears the cache.
    noteGroupPhotoVersion(gw.client, G, null);
    expect(groupPhotoUrl(G)).toBeNull();
  });

  it("degrades to the collage on a gateway without the methods", async () => {
    const client = { supports: () => false, request: vi.fn() };
    await ensureGroupPhotos(client as never, [G]);
    expect(client.request).not.toHaveBeenCalled();
    expect(groupPhotoUrl(G)).toBeNull();
  });

  it("explains permission and restart errors in plain words", () => {
    expect(groupPhotoErrorText(new Error("missing scope: operator.admin"))).toMatch(/owner or an admin/);
    expect(groupPhotoErrorText(new Error("unknown method: groupchat.photo.set"))).toMatch(/restart/);
  });

  it("crop geometry covers the square and clamps the pan", () => {
    const r = cropRect(1000, 500, 512, { scale: 1, dx: 0, dy: 0 });
    expect(r.h).toBeCloseTo(512);
    expect(r.w).toBeCloseTo(1024);
    expect(r.x).toBeCloseTo(-256);
    const panned = cropRect(1000, 500, 512, { scale: 1, dx: 5, dy: 5 });
    expect(panned.x).toBeCloseTo(0); // clamped: never shows past the image edge
    expect(panned.y).toBeCloseTo(0);
  });
});
