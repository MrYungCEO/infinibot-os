import { afterEach, describe, expect, it, vi } from "vitest";
import { __setChunkRecoveryEnvForTests } from "./chunk-recovery";
import { createLazyView, LAZY_RETRY_MS, loadOnce } from "./lazy-views";

type T = { strings?: readonly string[]; values?: unknown[] };
const text = (r: unknown): string => {
  const t = r as T;
  return t?.strings ? t.strings.join("") + (t.values ?? []).map((v) => (typeof v === "string" ? v : "")).join("") : String(r);
};
const isPlaceholder = (r: unknown) => /Loading/.test(text(r)) && !/lazy-loading--failed/.test(text(r));
const isFailed = (r: unknown) => /lazy-loading--failed/.test(text(r));
const flush = () => new Promise((r) => setTimeout(r, 0));

function recoveryEnv() {
  const env = { reload: vi.fn(), probe: vi.fn(async () => true), sleep: async () => {}, log: () => {}, storage: null };
  __setChunkRecoveryEnvForTests(env);
  return env;
}

afterEach(() => {
  vi.useRealTimers();
  __setChunkRecoveryEnvForTests(null);
});

describe("createLazyView (page navigation never stays on Loading…)", () => {
  it("renders the page once its chunk loads and asks the app to re-render", async () => {
    const view = createLazyView(async () => ({ page: "mesh page" }), "mesh");
    const update = vi.fn();
    expect(isPlaceholder(view((m) => m.page, update))).toBe(true);
    await flush();
    expect(update).toHaveBeenCalledTimes(1);
    expect(view((m) => m.page, update)).toBe("mesh page");
  });

  it("a failed chunk is not cached forever: shows a reload card, starts recovery, and retries later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const env = recoveryEnv();
    let fail = true;
    const loader = vi.fn(async () => {
      if (fail) throw new TypeError("Failed to fetch dynamically imported module: http://h/assets/index-X.js");
      return { page: "dashboard page" };
    });
    const view = createLazyView(loader, "dashboard");
    const update = vi.fn();
    view((m) => m.page, update);
    await flush();
    await flush();
    // Old behaviour: the rejected promise stayed cached → "Loading dashboard…" until a browser refresh.
    expect(isFailed(view((m) => m.page, update))).toBe(true);
    expect(update).toHaveBeenCalled();
    expect(env.probe).toHaveBeenCalledWith("http://h/assets/index-X.js");
    expect(env.reload).toHaveBeenCalledTimes(1);

    // Re-renders inside the retry window must not hammer import() (a poisoned
    // module map rejects instantly → render loop).
    view((m) => m.page, update);
    view((m) => m.page, update);
    expect(loader).toHaveBeenCalledTimes(1);

    fail = false;
    vi.setSystemTime(Date.now() + LAZY_RETRY_MS);
    expect(isPlaceholder(view((m) => m.page, update))).toBe(true);
    await flush();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(view((m) => m.page, update)).toBe("dashboard page");
  });
});

describe("loadOnce (custom-element pages such as Agent Mesh)", () => {
  it("retries a failed element chunk after the retry window instead of never again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    recoveryEnv();
    const loader = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module: http://h/assets/agent-mesh-page.js")).mockResolvedValue({});
    loadOnce("test-mesh", loader);
    await flush();
    loadOnce("test-mesh", loader); // inside the window: no new import
    expect(loader).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + LAZY_RETRY_MS);
    loadOnce("test-mesh", loader);
    await flush();
    expect(loader).toHaveBeenCalledTimes(2);
    loadOnce("test-mesh", loader); // loaded: never again
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
