import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __pendingChunkFailure,
  __setChunkRecoveryEnvForTests,
  canAutoReload,
  chunkUrlFromError,
  isChunkLoadError,
  noteNavigation,
  NAV_WINDOW_MS,
  recoverFromChunkFailure,
  RECOVERY_STORAGE_KEY,
  RELOAD_GAP_MS,
  RELOAD_MAX_TOTAL,
  RELOAD_WINDOW_MS,
  reportChunkFailure,
} from "./chunk-recovery";

const CHUNK = "http://127.0.0.1:18789/assets/index-CxHt84ND.js";
const chromeErr = () => new TypeError(`Failed to fetch dynamically imported module: ${CHUNK}`);

function makeEnv(opts: { probe?: boolean[] } = {}) {
  let t = 1_000_000;
  const store = new Map<string, string>();
  const probes = [...(opts.probe ?? [true])];
  const env = {
    now: () => t,
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    reload: vi.fn(),
    probe: vi.fn(async () => (probes.length > 1 ? probes.shift()! : probes[0]!)),
    sleep: vi.fn(async (ms: number) => {
      t += ms;
    }),
    currentUrl: () => "http://127.0.0.1:18789/mesh",
    log: () => {},
  };
  __setChunkRecoveryEnvForTests(env);
  return { env, store, advance: (ms: number) => (t += ms) };
}

afterEach(() => __setChunkRecoveryEnvForTests(null));

describe("isChunkLoadError", () => {
  it("matches Chromium, Firefox, Safari and Vite chunk failures", () => {
    expect(isChunkLoadError(chromeErr())).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module: x.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/a.css"))).toBe(true);
    expect(isChunkLoadError({ name: "ChunkLoadError", message: "" })).toBe(true);
  });
  it("ignores ordinary errors", () => {
    expect(isChunkLoadError(new Error("request timed out"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
  it("extracts the failed asset URL", () => {
    expect(chunkUrlFromError(chromeErr())).toBe(CHUNK);
    expect(chunkUrlFromError(new Error("nope"))).toBeNull();
  });
});

describe("recoverFromChunkFailure", () => {
  it("reloads in place once the failed asset is reachable again", async () => {
    const { env, store } = makeEnv({ probe: [false, false, true] });
    await expect(recoverFromChunkFailure(chromeErr())).resolves.toBe(true);
    expect(env.probe).toHaveBeenCalledWith(CHUNK);
    // 2 failed probes, then asset ×2 (stability) + the page itself.
    expect(env.probe).toHaveBeenCalledTimes(5);
    expect(env.probe).toHaveBeenLastCalledWith("http://127.0.0.1:18789/mesh");
    expect(env.reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(store.get(RECOVERY_STORAGE_KEY)!).url).toBe(CHUNK);
  });

  it("loop guard: the same failed asset reloads at most RELOAD_BUDGET times per window", async () => {
    const { env, advance } = makeEnv();
    await recoverFromChunkFailure(chromeErr());
    expect(env.reload).toHaveBeenCalledTimes(1);
    // Too soon after the last reload: blocked, but remembered for the next navigation.
    advance(RELOAD_GAP_MS - 1);
    await expect(recoverFromChunkFailure(chromeErr())).resolves.toBe(false);
    expect(__pendingChunkFailure()).toBe(CHUNK);
    advance(1);
    noteNavigation();
    await vi.waitFor(() => expect(env.reload).toHaveBeenCalledTimes(2));
    advance(RELOAD_GAP_MS);
    await recoverFromChunkFailure(chromeErr());
    expect(env.reload).toHaveBeenCalledTimes(3);
    // Same asset a 4th time inside the window: no reload (a broken asset can't loop).
    advance(RELOAD_GAP_MS);
    expect(canAutoReload(CHUNK)).toBe(false);
    await expect(recoverFromChunkFailure(chromeErr())).resolves.toBe(false);
    expect(env.reload).toHaveBeenCalledTimes(3);
    // A different asset (a separate network blip) still recovers.
    const other = new TypeError("Failed to fetch dynamically imported module: http://127.0.0.1:18789/assets/notes-AbCd1234.js");
    await expect(recoverFromChunkFailure(other)).resolves.toBe(true);
    expect(env.reload).toHaveBeenCalledTimes(4);
    advance(RELOAD_WINDOW_MS);
    expect(canAutoReload(CHUNK)).toBe(true);
  });

  it("loop guard: at most RELOAD_MAX_TOTAL reloads overall per window", async () => {
    const { env, advance } = makeEnv();
    for (let i = 0; i < RELOAD_MAX_TOTAL + 2; i++) {
      await recoverFromChunkFailure(new TypeError(`Failed to fetch dynamically imported module: http://h/assets/p${i}-AbCd1234.js`));
      advance(RELOAD_GAP_MS);
    }
    expect(env.reload).toHaveBeenCalledTimes(RELOAD_MAX_TOTAL);
  });

  it("does not reload while the gateway stays unreachable; retries on the next navigation", async () => {
    const { env } = makeEnv({ probe: [false] });
    await expect(recoverFromChunkFailure(chromeErr())).resolves.toBe(false);
    expect(env.reload).not.toHaveBeenCalled();
    expect(__pendingChunkFailure()).toBe(CHUNK);
    env.probe.mockResolvedValue(true);
    noteNavigation();
    await vi.waitFor(() => expect(env.reload).toHaveBeenCalledTimes(1));
  });

  it("does not reload in the middle of a network flap (needs two good probes)", async () => {
    const { env } = makeEnv({ probe: [true, false, false, true, true, true] });
    await expect(recoverFromChunkFailure(chromeErr())).resolves.toBe(true);
    // ok → (stable check) fail → retry fail → ok, ok, page ok → reload once.
    expect(env.reload).toHaveBeenCalledTimes(1);
    expect(env.probe.mock.calls.length).toBe(6);
  });

  it("shares one recovery between concurrent failures", async () => {
    const { env } = makeEnv();
    await Promise.all([recoverFromChunkFailure(chromeErr()), recoverFromChunkFailure(chromeErr())]);
    expect(env.reload).toHaveBeenCalledTimes(1);
  });
});

describe("reportChunkFailure", () => {
  it("recovers immediately when the failure follows a navigation", async () => {
    const { env } = makeEnv();
    noteNavigation();
    reportChunkFailure(chromeErr());
    await vi.waitFor(() => expect(env.reload).toHaveBeenCalledTimes(1));
  });

  it("defers a background failure to the next navigation instead of reloading under the user", async () => {
    const { env, advance } = makeEnv();
    noteNavigation();
    advance(NAV_WINDOW_MS + 1);
    reportChunkFailure(chromeErr());
    await Promise.resolve();
    expect(env.reload).not.toHaveBeenCalled();
    expect(__pendingChunkFailure()).toBe(CHUNK);
    noteNavigation();
    await vi.waitFor(() => expect(env.reload).toHaveBeenCalledTimes(1));
  });

  it("ignores non-chunk errors", async () => {
    const { env } = makeEnv();
    noteNavigation();
    reportChunkFailure(new Error("boom"));
    await Promise.resolve();
    expect(env.reload).not.toHaveBeenCalled();
    expect(__pendingChunkFailure()).toBeNull();
  });
});
