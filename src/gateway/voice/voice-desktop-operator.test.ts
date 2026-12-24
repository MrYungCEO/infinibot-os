import { describe, expect, it, vi } from "vitest";

import {
  cancelOperator,
  heuristicDesktopClass,
  maybeRunOperatorTurn,
  operatorOnPartial,
  preloadOperator,
  setDesktopClassifierForTests,
} from "./voice-desktop-operator.js";
import { VoiceSpeculationHub } from "./voice-speculation.js";

vi.mock("../../desktop/operator/early.js", async (orig) => {
  const real = await orig<typeof import("../../desktop/operator/early.js")>();
  return {
    ...real,
    startPrep: vi.fn(async () => ({
      window: null,
      intent: { key: "k" },
      ms: 5,
      at: Date.now(),
      prefilled: true,
      actions: [],
    })),
  };
});
vi.mock("../../desktop/operator/operator.js", () => ({
  runOperator: vi.fn(async (req: { task: string; signal: AbortSignal }) => {
    await new Promise((r, j) => {
      const t = setTimeout(r, 40);
      req.signal.addEventListener("abort", () => {
        clearTimeout(t);
        j(new Error("x"));
      });
    }).catch(() => undefined);
    return req.signal.aborted
      ? {
          status: "cancelled",
          say: "Stopped.",
          turnId: "t",
          steps: 0,
          modelCalls: 0,
          firstActionMs: null,
          totalMs: 1,
          trace: [],
          traceFile: null,
        }
      : {
          status: "done",
          say: `did ${req.task}`,
          turnId: "t",
          steps: 1,
          modelCalls: 1,
          firstActionMs: 10,
          totalMs: 40,
          trace: [],
          traceFile: null,
        };
  }),
}));

describe("voice → desktop operator routing", () => {
  it("heuristic: in-app / chained desktop steps → complex; questions / chat → none", () => {
    expect(
      heuristicDesktopClass(
        "open Gmail in Chrome, search invoices from Stripe, open the newest one",
      ),
    ).toBe("complex-desktop");
    expect(heuristicDesktopClass("in Notes type 'call mom' and save")).toBe("complex-desktop");
    expect(heuristicDesktopClass("click the blue Export button")).toBe("complex-desktop");
    expect(heuristicDesktopClass("open chrome")).toBe("simple");
    expect(heuristicDesktopClass("what's the weather in Bangkok")).toBe("none");
    expect(heuristicDesktopClass("tell me a joke about buttons")).toBe("none");
  });

  it("a stable app/site prefix starts SAFE speculative prep once; a correction cancels it", async () => {
    await preloadOperator();
    const hub = new VoiceSpeculationHub({ prefill: async () => ({ ok: true, ms: 1 }) });
    hub.partial({ callKey: "c1", agentId: "main", seq: 1, stable: "open gmail in chrome and" });
    expect(
      operatorOnPartial(hub, { callKey: "c1", agentId: "main", stable: "open gmail in chrome and" })
        .prep,
    ).toBe("started");
    expect(
      operatorOnPartial(hub, { callKey: "c1", agentId: "main", stable: "open gmail in chrome and" })
        .prep,
    ).toBe("duplicate");
    expect(operatorOnPartial(hub, { callKey: "c1", agentId: "main", stable: "tell me" }).prep).toBe(
      "none",
    );
  });

  it("routes desktop turns to the operator, leaves chat to the agent, and barge-in cancels", async () => {
    setDesktopClassifierForTests(null);
    const deltas: string[] = [];
    const r = await maybeRunOperatorTurn({
      message: "click the blue Export button",
      callKey: "c2",
      signal: new AbortController().signal,
      onDelta: (t) => deltas.push(t),
    });
    expect(r?.status).toBe("done");
    expect(deltas).toEqual(["did click the blue Export button"]);
    expect(
      await maybeRunOperatorTurn({
        message: "how are you today",
        callKey: "c2",
        signal: new AbortController().signal,
        onDelta: () => {},
      }),
    ).toBeNull();
    const p = maybeRunOperatorTurn({
      message: "in notes type hi and save",
      callKey: "c3",
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    await new Promise((r2) => setTimeout(r2, 10));
    expect(cancelOperator("c3")).toBe(true);
    expect((await p)?.status).toBe("cancelled");
  });

  it("with the fast path's classifier present only complex-desktop comes here", async () => {
    setDesktopClassifierForTests(() => "simple");
    expect(
      await maybeRunOperatorTurn({
        message: "open chrome",
        callKey: "c4",
        signal: new AbortController().signal,
        onDelta: () => {},
      }),
    ).toBeNull();
    setDesktopClassifierForTests(undefined);
  });
});
