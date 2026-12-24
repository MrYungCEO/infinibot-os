import { Type } from "@sinclair/typebox";
import { beforeEach, describe, expect, it } from "vitest";

import type { AnyAgentTool } from "../../agents/tools/common.js";
import {
  applyVoicePartial,
  handleVoiceTurnRequest,
  setVoiceSpeculationHubForTests,
} from "../server-voice-turn.js";
import { clearAcksForTests } from "./voice-ack.js";
import { clearBackgroundForTests } from "./voice-pending.js";
import {
  prefillFastVoice,
  runFastVoiceTurn,
  type FastModelHandle,
  type FastStreamEvent,
  type FastTurnDeps,
} from "./voice-fast-turn.js";
import {
  VoiceTurnAbortedError,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
} from "./voice-llm-turn.js";
import { clearVoiceRoutesForTests } from "./voice-route.js";
import {
  SpeculationCancelledError,
  VoiceSpeculationHub,
  isSpeculativeSafeToolCall,
  type PrefillInput,
  type PrefillOutcome,
} from "./voice-speculation.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => sleep(0);

/** A controllable prefill: each call waits until released; records its words + abort. */
function fakePrefill() {
  const calls: Array<{
    text: string;
    signal: AbortSignal;
    release: (o?: Partial<PrefillOutcome>) => void;
  }> = [];
  const fn = (input: PrefillInput, signal: AbortSignal) =>
    new Promise<PrefillOutcome>((resolve) => {
      calls.push({
        text: input.text,
        signal,
        release: (o = {}) => resolve({ ok: true, ms: 40, model: "local/qwen", ...o }),
      });
    });
  return { fn, calls };
}

const P = (seq: number, stable: string, over: Record<string, unknown> = {}) => ({
  callKey: "local-1",
  agentId: "main",
  seq,
  stable,
  callerIsOwner: true,
  ...over,
});

describe("progressive injection: partial → prefill", () => {
  it("warms the model on stable words while the caller talks; one prefill in flight, the newest waits", async () => {
    const pf = fakePrefill();
    const hub = new VoiceSpeculationHub({ prefill: pf.fn });
    expect(hub.partial(P(1, "can")).prefill).toBe("skipped"); // too short
    expect(hub.partial(P(2, "can you check")).prefill).toBe("started");
    expect(pf.calls.map((c) => c.text)).toEqual(["can you check"]);
    // Grows while the first prefill runs: queued, not a second concurrent request.
    expect(hub.partial(P(3, "can you check the board")).prefill).toBe("queued");
    expect(hub.partial(P(4, "can you check the board for")).prefill).toBe("queued");
    pf.calls[0].release();
    await tick();
    await tick();
    // Only the NEWEST pending prefix is sent next.
    expect(pf.calls.map((c) => c.text)).toEqual(["can you check", "can you check the board for"]);
    pf.calls[1].release();
    await tick();
    const commit = hub.commit("local-1", "Can you check the board for today?");
    expect(commit.hit).toBe(true);
    expect(commit.prefillWarm).toBe(true);
    expect(commit.prefills).toBe(2);
    expect(commit.prefixWords).toBe(6);
  });

  it("waits for N new words before warming again", async () => {
    const pf = fakePrefill();
    const hub = new VoiceSpeculationHub({ prefill: pf.fn, minGrowthWords: 3 });
    hub.partial(P(1, "open my notes"));
    pf.calls[0].release();
    await tick();
    expect(hub.partial(P(2, "open my notes and")).prefillReason).toBe("not enough new words");
    expect(hub.partial(P(3, "open my notes and read the")).prefill).toBe("started");
  });

  it("ignores late partials (smaller seq)", () => {
    const hub = new VoiceSpeculationHub({ prefill: fakePrefill().fn });
    hub.partial(P(5, "open the board"));
    const late = hub.partial(P(4, "open the"));
    expect(late.accepted).toBe(false);
    expect(hub.snapshot("local-1")?.prefix).toBe("open the board");
  });

  it("never prefills a CLI-routed or agent-mode call", () => {
    const pf = fakePrefill();
    const hub = new VoiceSpeculationHub({ prefill: pf.fn });
    expect(hub.partial(P(1, "fix the build please", { useCliRoute: true })).prefillReason).toBe(
      "cli route",
    );
    expect(hub.partial(P(2, "fix the build please now", { mode: "agent" })).prefillReason).toBe(
      "agent mode",
    );
    expect(pf.calls).toHaveLength(0);
  });

  it("a correction aborts the prefill derived from the old words and re-warms right away", async () => {
    const pf = fakePrefill();
    const hub = new VoiceSpeculationHub({ prefill: pf.fn });
    hub.partial(P(1, "send the report to mark"));
    expect(pf.calls[0].signal.aborted).toBe(false);
    const ack = hub.partial(P(2, "send the report to Mike"));
    expect(ack.corrected).toBe(true);
    expect(pf.calls[0].signal.aborted).toBe(true);
    expect(pf.calls[0].signal.reason).toBeInstanceOf(SpeculationCancelledError);
    expect(ack.prefill).toBe("started");
    expect(pf.calls[1].text).toBe("send the report to Mike");
    expect(hub.snapshot("local-1")?.corrections).toBe(1);
  });
});

describe("speculative tool work: cancel-on-correction guard", () => {
  it("safe work runs from the stable prefix and is aborted when a correction contradicts it", async () => {
    const hub = new VoiceSpeculationHub();
    hub.partial(P(1, "what is on my kanban"));
    let signal!: AbortSignal;
    const r = hub.speculate("local-1", "main", {
      key: "kanban:list",
      prefix: "what is on my kanban",
      safe: true,
      run: (s) => {
        signal = s;
        return new Promise<string>(() => undefined);
      },
    });
    expect(r.state).toBe("running");
    hub.partial(P(2, "what is on my calendar"));
    expect(signal.aborted).toBe(true);
    expect(hub.snapshot("local-1")?.tasks).toEqual([]);
  });

  it("work whose prefix still holds survives the correction of LATER words", () => {
    const hub = new VoiceSpeculationHub();
    hub.partial(P(1, "check my board and"));
    let signal!: AbortSignal;
    hub.speculate("local-1", "main", {
      key: "board",
      prefix: "check my board",
      safe: true,
      run: (s) => ((signal = s), Promise.resolve("3 tasks")),
    });
    hub.partial(P(2, "check my board then email"));
    expect(signal.aborted).toBe(false);
  });

  it("unsafe work is only PLANNED from a partial, never run; commit returns it when the final still matches", () => {
    const hub = new VoiceSpeculationHub();
    hub.partial(P(1, "text mark that I am late"));
    let ran = false;
    const r = hub.speculate("local-1", "main", {
      key: "telegram_send",
      prefix: "text mark that I am late",
      safe: false,
      run: async () => ((ran = true), "sent"),
    });
    expect(r.state).toBe("planned");
    expect(ran).toBe(false);
    const c = hub.commit("local-1", "Text Mark that I am late.");
    expect(c.planned).toEqual(["telegram_send"]);
    expect(c.cancelled).toBe(0);
  });

  it("commit cancels what the final transcript contradicts and hands back the results that hold", async () => {
    const hub = new VoiceSpeculationHub();
    hub.partial(P(1, "search the web for qwen"));
    let aborted = false;
    hub.speculate("local-1", "main", {
      key: "a",
      prefix: "search the web for qwen",
      safe: true,
      run: (s) =>
        new Promise((_, rej) =>
          s.addEventListener("abort", () => ((aborted = true), rej(s.reason))),
        ),
    });
    hub.speculate("local-1", "main", {
      key: "b",
      prefix: "search the web",
      safe: true,
      run: async () => "warm",
    });
    hub.speculate("local-1", "main", {
      key: "plan",
      prefix: "search the web for qwen",
      safe: false,
      run: async () => "x",
    });
    const c = hub.commit("local-1", "search the web for llama benchmarks");
    expect(aborted).toBe(true);
    expect(c.hit).toBe(false);
    expect(c.cancelled).toBe(2); // "a" (running) + "plan" (planned)
    expect([...c.reuse.keys()]).toEqual(["b"]);
    expect(await c.reuse.get("b")).toBe("warm");
    // Next utterance starts clean.
    expect(hub.snapshot("local-1")?.tasks).toEqual([]);
  });

  it("rejects work derived from words that are not the current stable prefix", () => {
    const hub = new VoiceSpeculationHub();
    hub.partial(P(1, "open the board"));
    expect(
      hub.speculate("local-1", "main", {
        key: "x",
        prefix: "open the calendar",
        safe: true,
        run: async () => 1,
      }).state,
    ).toBe("rejected");
  });

  it("classifies voice tool calls: reads may run early, writes wait", () => {
    expect(isSpeculativeSafeToolCall("web_search", { query: "x" })).toBe(true);
    expect(isSpeculativeSafeToolCall("kanban", { action: "list" })).toBe(true);
    expect(isSpeculativeSafeToolCall("kanban", { action: "create", title: "x" })).toBe(false);
    expect(isSpeculativeSafeToolCall("kanban", {})).toBe(false);
    expect(isSpeculativeSafeToolCall("telegram_send", { text: "hi" })).toBe(false);
    expect(isSpeculativeSafeToolCall("sessions_spawn", {})).toBe(false);
  });
});

describe("barge-in: cancel everything at once", () => {
  it("aborts the running prefill, the speculative tasks and any waiting speculative turn", async () => {
    const pf = fakePrefill();
    const hub = new VoiceSpeculationHub({ prefill: pf.fn });
    hub.partial(P(1, "tell me about the"));
    let toolSignal!: AbortSignal;
    hub.speculate("local-1", "main", {
      key: "t",
      prefix: "tell me about",
      safe: true,
      run: (s) => ((toolSignal = s), new Promise(() => undefined)),
    });
    const gate = hub.waitForCommit("local-1", "turn-1");
    const n = hub.cancel("local-1", "barge-in");
    expect(n).toBe(3);
    expect(pf.calls[0].signal.aborted).toBe(true);
    expect(toolSignal.aborted).toBe(true);
    await expect(gate).rejects.toBeInstanceOf(SpeculationCancelledError);
    expect(hub.snapshot("local-1")).toBeNull();
  });
});

describe("commit gate of a speculative turn", () => {
  it("confirm opens it; reject closes it; a confirm that beats the turn is remembered", async () => {
    const hub = new VoiceSpeculationHub();
    const a = hub.waitForCommit("c", "t1");
    expect(hub.confirm("c", "t1")).toBe(true);
    await expect(a).resolves.toBeUndefined();
    const b = hub.waitForCommit("c", "t2");
    hub.reject("c", "t2");
    await expect(b).rejects.toBeInstanceOf(SpeculationCancelledError);
    expect(hub.confirm("c", "t3")).toBe(false); // before the turn asked
    await expect(hub.waitForCommit("c", "t3")).resolves.toBeUndefined();
  });

  it("times out closed, and closes when the turn's request is aborted", async () => {
    const hub = new VoiceSpeculationHub({ gateTimeoutMs: 20 });
    await expect(hub.waitForCommit("c", "slow")).rejects.toThrow(/timed out/);
    const ctl = new AbortController();
    const g = hub.waitForCommit("c", "ab", ctl.signal);
    ctl.abort();
    await expect(g).rejects.toThrow(/aborted/);
  });
});

// ── the fast step honours the gate ────────────────────────────────────────────

const handle = {
  ref: "local/qwen",
  model: {
    id: "qwen",
    provider: "llamacpp",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:8093/v1",
  },
  apiKey: "k",
} as unknown as FastModelHandle;

const owner = (over: Partial<VoiceLlmTurnRequest> = {}): VoiceLlmTurnRequest => ({
  agentId: "main",
  backend: "gateway",
  mode: "auto",
  message: "add ship voice to my board",
  callKey: "local-1",
  provider: "local",
  callerIsOwner: true,
  onDelta: () => {},
  ...over,
});

function tool(name: string, run: (args: unknown) => string): AnyAgentTool {
  return {
    name,
    label: name,
    description: `${name} tool`,
    parameters: Type.Object({}),
    execute: async (_id: string, args: unknown) => ({
      content: [{ type: "text", text: run(args) }],
      details: {},
    }),
  } as unknown as AnyAgentTool;
}

function scripted(rounds: FastStreamEvent[][]) {
  const queue = [...rounds];
  return async function* () {
    for (const ev of queue.shift() ?? []) yield ev;
  };
}

const noAgent: GatewayTurnDeps = {
  onAgentEvent: () => () => {},
  runAgent: async () => {
    throw new Error("the full agent must not run");
  },
};

beforeEach(() => {
  clearVoiceRoutesForTests();
  clearBackgroundForTests();
  clearAcksForTests();
});

function toolTurnDeps(
  log: string[],
  call: { name: string; args: Record<string, unknown> },
): FastTurnDeps {
  return {
    resolveModel: async () => handle,
    persona: () => "",
    gateway: noAgent,
    chatSessionKey: async () => undefined,
    watchChildren: async () => null,
    tools: async () => [
      tool("kanban", (a) => {
        log.push(`kanban:${JSON.stringify(a)}`);
        return "ok";
      }),
    ],
    stream: scripted([
      [
        {
          type: "toolcall",
          call: { type: "toolCall", id: "c1", name: call.name, arguments: call.args },
        },
      ],
      [{ type: "text", delta: "Done, it is on your board now." }],
    ]),
  };
}

describe("fast step on a speculative turn", () => {
  it("a write tool waits for the confirmation, then runs", async () => {
    const log: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const turn = runFastVoiceTurn(
      owner({ commitGate: () => gate }),
      toolTurnDeps(log, { name: "kanban", args: { action: "create", title: "ship voice" } }),
    );
    await sleep(20);
    expect(log).toEqual([]); // planned, not dispatched
    open();
    const r = await turn;
    expect(log).toEqual(['kanban:{"action":"create","title":"ship voice"}']);
    expect(r.text).toContain("Done");
  });

  it("a rejected speculative turn never runs the write tool and ends as an aborted turn", async () => {
    const log: string[] = [];
    const turn = runFastVoiceTurn(
      owner({ commitGate: () => Promise.reject(new SpeculationCancelledError("rejected")) }),
      toolTurnDeps(log, { name: "kanban", args: { action: "create", title: "ship voice" } }),
    );
    await expect(turn).rejects.toBeInstanceOf(VoiceTurnAbortedError);
    expect(log).toEqual([]);
  });

  it("a read-only tool runs from the partial without waiting", async () => {
    const log: string[] = [];
    const never = new Promise<void>(() => undefined);
    const r = await runFastVoiceTurn(
      owner({ message: "what is on my board", commitGate: () => never }),
      toolTurnDeps(log, { name: "kanban", args: { action: "list" } }),
    );
    expect(log).toEqual(['kanban:{"action":"list"}']);
    expect(r.text).toContain("Done");
  });
});

describe("prefillFastVoice", () => {
  it("sends the turn's own context (same system prompt, tools, history + the stable words) and stops at the first event", async () => {
    const seen: Array<{ system: string; last: string; tools: string[] }> = [];
    const deps: Pick<FastTurnDeps, "resolveModel" | "stream" | "persona" | "tools" | "now"> = {
      resolveModel: async () => handle,
      persona: () => "Your name is INFINI.",
      tools: async () => [],
      now: () => new Date("2026-12-16T08:00:00Z"),
      stream: async function* (_h, ctx) {
        const last = ctx.messages[ctx.messages.length - 1];
        seen.push({
          system: ctx.systemPrompt ?? "",
          last: typeof last.content === "string" ? last.content : "",
          tools: (ctx.tools ?? []).map((t) => t.name),
        });
        yield { type: "text", delta: "Su" };
        throw new Error("must not read past the first event");
      },
    };
    const out = await prefillFastVoice(
      owner({ message: "tell me a fun fact about", callerIsOwner: false }),
      new AbortController().signal,
      { ...deps, policy: "local" },
    );
    expect(out.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0].last).toBe("tell me a fun fact about");
    expect(seen[0].system).toContain("Your name is INFINI.");
    expect(seen[0].tools).toContain("handoff_to_agent");
  });

  it("local policy: a remote model is never prefilled (nothing billed)", async () => {
    const remote = {
      ...handle,
      ref: "openai/gpt",
      model: { ...handle.model, provider: "openai", baseUrl: "https://api.openai.com/v1" },
    } as FastModelHandle;
    let streamed = false;
    const out = await prefillFastVoice(
      owner({ message: "hello there friend" }),
      new AbortController().signal,
      {
        resolveModel: async () => remote,
        persona: () => "",
        tools: async () => [],
        policy: "local",
        stream: async function* () {
          streamed = true;
        },
      },
    );
    expect(out.skipped).toMatch(/remote/);
    expect(streamed).toBe(false);
  });
});

describe("/api/voice/partial + /api/voice/turn", () => {
  it("partial → prefill, then the turn reports what was warm", async () => {
    const pf = fakePrefill();
    const hub = new VoiceSpeculationHub({ prefill: pf.fn });
    setVoiceSpeculationHubForTests(hub);
    try {
      expect(
        applyVoicePartial(hub, { callKey: "local-1", seq: 1, stable: "how are you" }).body.prefill,
      ).toBe("started");
      pf.calls[0].release({ ms: 120 });
      await tick();
      expect(applyVoicePartial(hub, { callKey: "bad key!", seq: 1, stable: "x" }).status).toBe(400);
      expect(applyVoicePartial(hub, { callKey: "local-1", stable: "x" }).status).toBe(400);

      const out = await runTurnRequest(
        { message: "How are you doing today?", callKey: "local-1" },
        async (r) => {
          r.onDelta("Great, thanks.");
          return {
            text: "Great, thanks.",
            backend: "gateway",
            sessionKey: "s",
            trust: "owner",
            firstTokenMs: 5,
            totalMs: 9,
            timings: { path: "fast", prepMs: 1, firstTokenMs: 5, firstSentenceMs: 5, totalMs: 9 },
          };
        },
      );
      const done = out.find((e) => e.done) as { timings: { speculation: Record<string, unknown> } };
      expect(done.timings.speculation).toMatchObject({
        hit: true,
        prefillWarm: true,
        prefills: 1,
        prefillMs: 120,
      });
    } finally {
      setVoiceSpeculationHubForTests(null);
    }
  });

  it("a speculative turn's gate opens on {confirm} and the run sees commitGate", async () => {
    const hub = new VoiceSpeculationHub();
    setVoiceSpeculationHubForTests(hub);
    try {
      let gated = false;
      const p = runTurnRequest(
        { message: "open the board", callKey: "local-2", speculative: true, turnId: "t-9" },
        async (r) => {
          expect(r.commitGate).toBeTypeOf("function");
          await r.commitGate!();
          gated = true;
          return {
            text: "ok",
            backend: "gateway",
            sessionKey: "s",
            trust: "owner",
            firstTokenMs: 1,
            totalMs: 1,
          };
        },
      );
      await sleep(10);
      expect(gated).toBe(false);
      expect(applyVoicePartial(hub, { callKey: "local-2", confirm: "t-9" }).body).toMatchObject({
        confirmed: true,
      });
      await p;
      expect(gated).toBe(true);
    } finally {
      setVoiceSpeculationHubForTests(null);
    }
  });

  it("{cancel} (barge-in) rejects a waiting speculative turn", async () => {
    const hub = new VoiceSpeculationHub();
    setVoiceSpeculationHubForTests(hub);
    try {
      let outcome = "";
      const p = runTurnRequest(
        { message: "delete the draft", callKey: "local-3", speculative: true, turnId: "t-1" },
        async (r) => {
          await r.commitGate!().then(
            () => (outcome = "ran"),
            () => (outcome = "stopped"),
          );
          return {
            text: "",
            backend: "gateway",
            sessionKey: "s",
            trust: "owner",
            firstTokenMs: null,
            totalMs: 1,
          };
        },
      );
      await sleep(10);
      applyVoicePartial(hub, { callKey: "local-3", cancel: true });
      await p;
      expect(outcome).toBe("stopped");
    } finally {
      setVoiceSpeculationHubForTests(null);
    }
  });
});

/** Drive handleVoiceTurnRequest with an in-memory request/response; returns the SSE events. */
async function runTurnRequest(
  body: Record<string, unknown>,
  run: (r: VoiceLlmTurnRequest) => Promise<import("./voice-llm-turn.js").VoiceLlmTurnResult>,
): Promise<Array<Record<string, unknown>>> {
  const { Readable, Writable } = await import("node:stream");
  const raw = JSON.stringify(body);
  const req = Object.assign(Readable.from([raw]), { url: "/api/voice/turn", method: "POST" });
  let out = "";
  const res = Object.assign(
    new Writable({
      write(chunk, _enc, cb) {
        out += String(chunk);
        cb();
      },
    }),
    { writeHead: () => res },
  );
  await handleVoiceTurnRequest(req as never, res as never, { run });
  return out
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => JSON.parse(b.slice(6)) as Record<string, unknown>);
}
