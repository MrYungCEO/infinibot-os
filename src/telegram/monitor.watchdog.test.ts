import { beforeEach, describe, expect, it, vi } from "vitest";

type Transformer = (
  prev: (m: string, p: unknown, s?: AbortSignal) => Promise<unknown>,
  method: string,
  payload: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

const { state } = vi.hoisted(() => ({
  state: {
    transformers: [] as Transformer[],
    runs: 0,
    stops: 0,
    stallFirstRunner: true,
  },
}));

vi.mock("../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => ({ agents: { defaults: { maxConcurrent: 2 } }, channels: { telegram: {} } }),
  };
});

vi.mock("./bot.js", () => ({
  createTelegramBot: () => ({
    api: { config: { use: (t: Transformer) => state.transformers.push(t) } },
    init: async () => undefined,
    handleUpdate: async () => undefined,
  }),
  createTelegramWebhookCallback: vi.fn(),
}));

// Runner #1 is wedged: its task never settles and it never polls. Runner #2
// polls successfully, then finishes (simulating a clean stop).
vi.mock("@grammyjs/runner", () => ({
  run: () => {
    state.runs += 1;
    const n = state.runs;
    let finish!: () => void;
    const task = new Promise<void>((r) => (finish = r));
    if (!(n === 1 && state.stallFirstRunner)) {
      setTimeout(async () => {
        const call = (m: string, p: unknown) =>
          state.transformers.reduceRight<(m: string, p: unknown) => Promise<unknown>>(
            (prev, t) => (mm, pp) => t(prev as never, mm, pp),
            async () => ({ ok: true, result: [] }),
          )(m, p);
        await call("getUpdates", { offset: 0 });
        finish();
      }, 10);
    }
    return {
      task: () => task,
      stop: async () => {
        state.stops += 1;
      },
      isRunning: () => true,
    };
  },
}));

import { getTelegramPollHealthSnapshot, resetTelegramPollHealthForTest } from "./reliability.js";
import { monitorTelegramProvider } from "./monitor.js";

describe("telegram polling watchdog", () => {
  beforeEach(() => {
    state.transformers = [];
    state.runs = 0;
    state.stops = 0;
    state.stallFirstRunner = true;
    resetTelegramPollHealthForTest();
  });

  it("restarts a stalled poller (no getUpdates success) and records it in health", async () => {
    const errors: string[] = [];
    await monitorTelegramProvider({
      token: "tok",
      journalPath: null,
      watchdog: { stallMs: 500, checkEveryMs: 25 },
      runtime: {
        log: () => {},
        error: (m: unknown) => errors.push(String(m)),
        exit: () => {},
      } as never,
    });
    expect(state.runs).toBe(2); // wedged runner replaced by a fresh one
    expect(state.stops).toBeGreaterThanOrEqual(1);
    const health = getTelegramPollHealthSnapshot("default");
    expect(health?.stallRestarts).toBe(1);
    expect(health?.lastStallRestartAt).toBeTypeOf("number");
    expect(health?.lastPollOkAt).toBeTypeOf("number");
    expect(health?.stalled).toBe(false);
  });

  it("reports stalled=true in the status snapshot while getUpdates is failing", async () => {
    const h = (await import("./reliability.js")).getOrCreateTelegramPollHealth("acc2");
    h.startedAt = Date.now() - 10 * 60_000;
    h.lastPollOkAt = Date.now() - 5 * 60_000;
    expect(getTelegramPollHealthSnapshot("acc2", { stallMs: 3 * 60_000 })?.stalled).toBe(true);
    h.lastPollOkAt = Date.now();
    expect(getTelegramPollHealthSnapshot("acc2", { stallMs: 3 * 60_000 })?.stalled).toBe(false);
  });
});
