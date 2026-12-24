import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APPEARANCE_CACHE_KEY,
  APPEARANCE_CHANGED_EVENT,
  APPEARANCE_DEFAULTS,
  BUILTIN_BACKGROUNDS,
  __resetAppearanceForTests,
  __setStatsForTests,
  computeScrim,
  getAppearance,
  hydrateAppearance,
  normalizeRecord,
  onAppearanceChange,
  photoUrl,
  resetAppearance,
  setAppearance,
} from "./appearance-background";

class MemStorage {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

let store: MemStorage;
beforeEach(() => {
  store = new MemStorage();
  vi.stubGlobal("localStorage", store);
  __resetAppearanceForTests();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fakeClient(answers: Record<string, unknown>) {
  const calls: Array<{ method: string; params: unknown }> = [];
  let handler: ((evt: { event?: string; payload?: unknown }) => void) | null = null;
  return {
    calls,
    emit: (evt: { event?: string; payload?: unknown }) => handler?.(evt),
    request: async <T,>(method: string, params?: unknown): Promise<T> => {
      calls.push({ method, params });
      const a = answers[method];
      if (a instanceof Error) throw a;
      return (typeof a === "function" ? (a as (p: unknown) => unknown)(params) : a) as T;
    },
    subscribe: (fn: (evt: { event?: string; payload?: unknown }) => void) => {
      handler = fn;
      return () => (handler = null);
    },
  };
}

describe("normalizeRecord", () => {
  it("clamps and rejects foreign photo refs", () => {
    const r = normalizeRecord({
      backgroundPhoto: "javascript:alert(1)",
      backgroundBlur: 400,
      backgroundDim: -3,
      glassClarity: "55",
      orbPhoto: "none",
    });
    expect(r).toMatchObject({ backgroundPhoto: null, backgroundBlur: 40, backgroundDim: 0, glassClarity: 55, orbPhoto: "none" });
  });
  it("ships 6–8 curated built-ins with both tones", () => {
    expect(BUILTIN_BACKGROUNDS.length).toBeGreaterThanOrEqual(6);
    expect(BUILTIN_BACKGROUNDS.length).toBeLessThanOrEqual(8);
    expect(new Set(BUILTIN_BACKGROUNDS.map((b) => b.tone))).toEqual(new Set(["dark", "light"]));
  });
  it("resolves built-in URLs on this origin only", () => {
    expect(photoUrl("builtin:dunes")).toBe("./backgrounds/dunes.jpg");
    expect(photoUrl("builtin:nope")).toBeNull();
    expect(photoUrl("custom", null)).toBeNull();
  });
});

describe("hydrate / set / reset", () => {
  it("hydrates from the gateway and caches for first paint", async () => {
    const client = fakeClient({
      "ui.appearance.get": { ...APPEARANCE_DEFAULTS, backgroundPhoto: "builtin:lake", backgroundBlur: 20, updatedAt: 5 },
    });
    const seen: string[] = [];
    onAppearanceChange((r) => seen.push(String(r.backgroundPhoto)));
    await hydrateAppearance(client);
    expect(getAppearance().backgroundPhoto).toBe("builtin:lake");
    expect(JSON.parse(store.getItem(APPEARANCE_CACHE_KEY)!).backgroundBlur).toBe(20);
    expect(seen).toEqual(["builtin:lake"]);
  });

  it("keeps the cached look on a gateway that predates the feature", async () => {
    const client = fakeClient({ "ui.appearance.get": new Error("unknown method: ui.appearance.get") });
    await setAppearance({ backgroundPhoto: "builtin:dunes" });
    await hydrateAppearance(client);
    expect(getAppearance().backgroundPhoto).toBe("builtin:dunes");
  });

  it("set is optimistic, debounced and sends one merged patch", async () => {
    vi.useFakeTimers();
    const client = fakeClient({
      "ui.appearance.get": { ...APPEARANCE_DEFAULTS },
      "ui.appearance.set": (p: unknown) => ({ ...APPEARANCE_DEFAULTS, ...(p as { patch: object }).patch, updatedAt: 9 }),
    });
    await hydrateAppearance(client);
    const a = setAppearance({ backgroundBlur: 5 });
    const b = setAppearance({ backgroundBlur: 30, glassClarity: 80 });
    expect(getAppearance().backgroundBlur).toBe(30); // applied immediately
    await vi.advanceTimersByTimeAsync(300);
    await Promise.all([a, b]);
    const sets = client.calls.filter((c) => c.method === "ui.appearance.set");
    expect(sets).toHaveLength(1);
    expect(sets[0]!.params).toEqual({ patch: { backgroundBlur: 30, glassClarity: 80 } });
  });

  it("re-reads on ui.appearance.changed from another device", async () => {
    let photo = "builtin:lake";
    const client = fakeClient({ "ui.appearance.get": () => ({ ...APPEARANCE_DEFAULTS, backgroundPhoto: photo, updatedAt: Date.now() + 1000 }) });
    await hydrateAppearance(client);
    photo = "builtin:coast";
    client.emit({ event: APPEARANCE_CHANGED_EVENT, payload: { scope: null, updatedAt: Date.now() + 5000 } });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(getAppearance().backgroundPhoto).toBe("builtin:coast");
  });

  it("reset restores defaults locally and on the gateway", async () => {
    const client = fakeClient({
      "ui.appearance.get": { ...APPEARANCE_DEFAULTS, backgroundPhoto: "builtin:lake" },
      "ui.appearance.reset": { ...APPEARANCE_DEFAULTS, updatedAt: 3 },
    });
    await hydrateAppearance(client);
    await resetAppearance();
    expect(getAppearance().backgroundPhoto).toBeNull();
    expect(client.calls.some((c) => c.method === "ui.appearance.reset")).toBe(true);
  });
});

describe("auto scrim", () => {
  it("is the user's dim without a photo", () => {
    expect(computeScrim({ ...APPEARANCE_DEFAULTS, backgroundDim: 30 }, "dark")).toBeCloseTo(0.3, 5);
  });
  it("is conservative before the photo is sampled, then relaxes for a dark photo", () => {
    const rec = { ...APPEARANCE_DEFAULTS, backgroundPhoto: "builtin:city-night", backgroundDim: 10 };
    const unknown = computeScrim(rec, "dark", undefined);
    __setStatsForTests("builtin:city-night", { bright: 0.3, dark: 0, mean: 0.12 });
    const known = computeScrim(rec, "dark");
    expect(unknown).toBeGreaterThan(known);
    expect(known).toBeCloseTo(0.1, 5);
  });
  it("raises the dim for a bright photo", () => {
    const rec = { ...APPEARANCE_DEFAULTS, backgroundPhoto: "builtin:coast", backgroundDim: 0, glassClarity: 100 };
    expect(computeScrim(rec, "dark", { bright: 0.98, dark: 0.3 })).toBeGreaterThan(0.3);
  });
});
