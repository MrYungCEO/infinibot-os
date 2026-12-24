import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  agentImageFor,
  clampParallax,
  coverRect,
  diffCustomization,
  emptyCustomization,
  hexToNumber,
  imageDrawMode,
  isDefaultCustomization,
  isSafeImageUrl,
  mergeCustomization,
  newDecorationId,
  normalizeCustomization,
  resolveMeshTheme,
} from "../mesh-customization";
import {
  MESH_CUSTOMIZATION_EVENT,
  MESH_CUSTOMIZATION_STORAGE_KEY,
  buildGeneratePrompt,
  generateMeshAsset,
  meshCustomizationStore,
  type RpcClient,
} from "../mesh-customization-client";

// Node test env: a tiny in-memory localStorage.
if (typeof globalThis.localStorage === "undefined") {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  };
}

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("normalizeCustomization", () => {
  it("returns an empty v1 object for junk", () => {
    expect(normalizeCustomization(null)).toEqual(emptyCustomization());
    expect(normalizeCustomization("x")).toEqual(emptyCustomization());
  });

  it("drops unsafe urls, bad colours and malformed decorations", () => {
    const c = normalizeCustomization({
      themeId: "neon-tokyo",
      backgroundUrl: "javascript:alert(1)",
      agentImages: { main: "/office-assets/a.png", coder: "file:///etc/passwd", x: 3 },
      roomOverrides: { "the-vault": { name: "  Money Room ", color: "#FF00AA", imageUrl: "ftp://x" }, junk: { color: "red" } },
      decorations: [
        { id: "a", imageUrl: PNG, x: 10, y: 20, scale: 99 },
        { id: "a", imageUrl: PNG, x: 1, y: 1 },
        { id: "", imageUrl: PNG, x: 1, y: 1 },
        { id: "b", imageUrl: "//evil.com/x.png", x: 0, y: 0 },
      ],
      updatedAt: 5,
    });
    expect(c.themeId).toBe("neon-tokyo");
    expect(c.backgroundUrl).toBeUndefined();
    expect(c.agentImages).toEqual({ main: "/office-assets/a.png" });
    expect(c.roomOverrides).toEqual({ "the-vault": { name: "Money Room", color: "#ff00aa" } });
    expect(c.decorations).toEqual([{ id: "a", imageUrl: PNG, x: 10, y: 20, scale: 8 }]);
    expect(c.updatedAt).toBe(5);
  });
});

describe("mergeCustomization", () => {
  const base = normalizeCustomization({
    themeId: "cyan",
    backgroundUrl: "https://cdn.example/bg.jpg",
    agentImages: { main: "/office-assets/main.png", coder: "/office-assets/coder.png" },
    roomOverrides: { "the-vault": { name: "Bank", color: "#112233" } },
    decorations: [{ id: "d1", imageUrl: PNG, x: 1, y: 2 }],
  });

  it("sets, swaps and clears agent images individually", () => {
    const next = mergeCustomization(base, { agentImages: { main: null, ops: "/office-assets/ops.png" } }, 42);
    expect(next.agentImages).toEqual({ coder: "/office-assets/coder.png", ops: "/office-assets/ops.png" });
    expect(next.updatedAt).toBe(42);
    expect(base.agentImages.main).toBe("/office-assets/main.png"); // pure
  });

  it("clears scalars with null / empty string", () => {
    const next = mergeCustomization(base, { themeId: null, backgroundUrl: "" });
    expect(next.themeId).toBeUndefined();
    expect(next.backgroundUrl).toBeUndefined();
    expect(next.agentImages).toEqual(base.agentImages);
  });

  it("merges room override fields and removes cleared ones / whole rooms", () => {
    const a = mergeCustomization(base, { roomOverrides: { "the-vault": { color: null, imageUrl: PNG } } });
    expect(a.roomOverrides!["the-vault"]).toEqual({ name: "Bank", imageUrl: PNG });
    const b = mergeCustomization(a, { roomOverrides: { "the-vault": null } });
    expect(b.roomOverrides).toEqual({});
  });

  it("replaces the decoration list wholesale", () => {
    const next = mergeCustomization(base, { decorations: [{ id: "d2", imageUrl: PNG, x: 5, y: 6, scale: 2 }] });
    expect(next.decorations!.map((d) => d.id)).toEqual(["d2"]);
  });
});

describe("diffCustomization", () => {
  it("reports exactly what changed so the renderer touches only those layers", () => {
    const a = normalizeCustomization({ agentImages: { main: "/a.png", coder: "/c.png" } });
    const b = mergeCustomization(a, { agentImages: { coder: "/c2.png" }, backgroundUrl: "/bg.png" });
    const d = diffCustomization(a, b);
    expect(d).toEqual({ theme: false, background: true, agents: ["coder"], rooms: false, decorations: false, characters: false });
    expect(diffCustomization(null, emptyCustomization())).toEqual({ theme: false, background: false, agents: [], rooms: false, decorations: false, characters: false });
  });
});

describe("helpers", () => {
  it("resolves themes by id or loose name", () => {
    expect(resolveMeshTheme("Neon Tokyo")?.id).toBe("neon-tokyo");
    expect(resolveMeshTheme("neon_tokyo")?.id).toBe("neon-tokyo");
    expect(resolveMeshTheme("GOLD")?.accent).toBe(0xd4af37);
    expect(resolveMeshTheme("nope")).toBeNull();
  });

  it("maps an agent by agentId or session key", () => {
    const c = normalizeCustomization({ agentImages: { coder: "/coder.png" } });
    expect(agentImageFor(c, { agentId: "coder" })).toBe("/coder.png");
    expect(agentImageFor(c, { sessionKey: "agent:coder:subagent:123" })).toBe("/coder.png");
    expect(agentImageFor(c, { agentId: "main", sessionKey: "agent:main:main" })).toBeNull();
  });

  it("cover-fits without distortion and with parallax overscan", () => {
    const r = coverRect(1000, 500, 400, 400);
    expect(r.scale).toBeCloseTo(0.8);
    expect(r.width / r.height).toBeCloseTo(2); // aspect kept
    expect(r.height).toBeCloseTo(400);
    expect(r.x).toBeCloseTo(-200);
    const o = coverRect(1000, 500, 400, 400, 1.1);
    expect(o.height).toBeCloseTo(440);
    expect(clampParallax(100, 400, 1.1)).toBeCloseTo(20);
    expect(clampParallax(-100, 400, 1.1)).toBeCloseTo(-20);
    expect(clampParallax(5, 400, 1)).toBe(0);
  });

  it("detects transparent sprite cut-outs vs opaque portraits", () => {
    const w = 8;
    const h = 8;
    const opaque = new Uint8ClampedArray(w * h * 4).fill(255);
    expect(imageDrawMode(opaque, w, h)).toBe("portrait");
    const cut = new Uint8ClampedArray(w * h * 4);
    for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) cut[(y * w + x) * 4 + 3] = 255;
    expect(imageDrawMode(cut, w, h)).toBe("sprite");
  });

  it("url safety, hex parsing, ids, defaults", () => {
    expect(isSafeImageUrl("/office-assets/x.png")).toBe(true);
    expect(isSafeImageUrl("https://x/y.png")).toBe(true);
    expect(isSafeImageUrl("data:text/html;base64,AA")).toBe(false);
    expect(hexToNumber("#f0a")).toBe(0xff00aa);
    expect(hexToNumber("blue")).toBeNull();
    expect(newDecorationId([{ id: "deco-1" }], 1)).toBe("deco-1-1");
    expect(isDefaultCustomization(emptyCustomization())).toBe(true);
    expect(buildGeneratePrompt("agent-image", "a samurai", "anime", "Coder")).toMatch(/Coder, a samurai, anime/);
  });
});

function fakeClient(handlers: Record<string, (p: any) => unknown>): RpcClient & { emit(evt: string, payload?: unknown): void } {
  const subs = new Set<(e: { event?: string; payload?: unknown }) => void>();
  return {
    async request<T = unknown>(method: string, params?: unknown): Promise<T> {
      const h = handlers[method];
      if (!h) throw new Error(`unknown method: ${method}`);
      return (await h(params)) as T;
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    emit(event, payload) {
      for (const fn of subs) fn({ event, payload });
    },
  };
}

describe("meshCustomizationStore", () => {
  beforeEach(() => {
    localStorage.clear();
    meshCustomizationStore._reset();
  });

  it("falls back to localStorage when the gateway lacks mesh.customization.*", async () => {
    const client = fakeClient({});
    await meshCustomizationStore.attach(client);
    expect(meshCustomizationStore.gatewayBacked).toBe(false);
    await meshCustomizationStore.save({ agentImages: { main: "/m.png" } });
    expect(meshCustomizationStore.get().agentImages.main).toBe("/m.png");
    expect(JSON.parse(localStorage.getItem(MESH_CUSTOMIZATION_STORAGE_KEY)!).agentImages.main).toBe("/m.png");
  });

  it("uses the gateway when present and follows mesh.customization.changed", async () => {
    let stored = normalizeCustomization({ themeId: "violet", updatedAt: 1 });
    const client = fakeClient({
      "mesh.customization.get": () => stored,
      "mesh.customization.save": ({ patch }) => (stored = mergeCustomization(stored, patch, 2)),
    });
    const seen: string[] = [];
    meshCustomizationStore.subscribe((c) => seen.push(c.themeId ?? ""));
    await meshCustomizationStore.attach(client);
    expect(meshCustomizationStore.gatewayBacked).toBe(true);
    expect(meshCustomizationStore.get().themeId).toBe("violet");
    await meshCustomizationStore.save({ backgroundUrl: "/bg.png" });
    expect(stored.backgroundUrl).toBe("/bg.png");
    // An agent changes the map elsewhere → event → reload.
    stored = mergeCustomization(stored, { themeId: "neon-tokyo" }, 3);
    client.emit(MESH_CUSTOMIZATION_EVENT, {});
    await vi.waitFor(() => expect(meshCustomizationStore.get().themeId).toBe("neon-tokyo"));
    expect(seen).toContain("neon-tokyo");
  });

  it("rolls back the optimistic value when the gateway rejects a save", async () => {
    const client = fakeClient({
      "mesh.customization.get": () => emptyCustomization(),
      "mesh.customization.save": () => {
        throw new Error("forbidden");
      },
    });
    await meshCustomizationStore.attach(client);
    await expect(meshCustomizationStore.save({ themeId: "matrix" })).rejects.toThrow("forbidden");
    expect(meshCustomizationStore.get().themeId).toBeUndefined();
  });
});

describe("generateMeshAsset", () => {
  it("prefers office.asset.generate", async () => {
    const client = fakeClient({ "office.asset.generate": () => ({ url: "/office-assets/g.png", flypicJobId: "j1" }) });
    await expect(generateMeshAsset(client, { kind: "background", prompt: "tokyo" })).resolves.toEqual({ url: "/office-assets/g.png", flypicJobId: "j1" });
  });

  it("falls back to the FlyPic plugin and polls the job", async () => {
    vi.useFakeTimers();
    let polls = 0;
    const client = fakeClient({
      "flypic.generate": () => ({ job: { id: "j9", status: "queued" } }),
      "flypic.job.get": () => (++polls < 2 ? { job: { id: "j9", status: "running" } } : { job: { id: "j9", status: "succeeded", outputs: [{ url: "https://flypic/x.png" }] } }),
    });
    const p = generateMeshAsset(client, { kind: "agent-image", prompt: "samurai", agentName: "Coder" });
    await vi.advanceTimersByTimeAsync(6000);
    await expect(p).resolves.toEqual({ url: "https://flypic/x.png", flypicJobId: "j9" });
    vi.useRealTimers();
  });
});
