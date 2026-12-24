import type { Api, Context, Model } from "@mariozechner/pi-ai";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearSpills,
  effectiveNumCtx,
  readVramShare,
  recordSpill,
  stepDownContext,
} from "./ollama-spill-guard.js";
import type { LocalRuntimeSpec } from "./registry.js";
import { wrapStreamFnLocalControls } from "./run-controls.js";

const M = "huihui_ai/Qwen3.8-abliterated:latest";
beforeEach(() => clearSpills());

describe("spill guard", () => {
  it("steps down 8k per recent spill, never below 32768, and recovers after 20 min", () => {
    const t = 1_000_000;
    expect(effectiveNumCtx(M, 65_536, { now: t })).toBe(65_536);
    // measured 11-04: 65536 → 65/66 layers at 23.2 GiB free; 57344 → 66/66 at 23.3
    recordSpill(M, 65_536, 0.93, t);
    expect(effectiveNumCtx(M, 65_536, { now: t + 1000 })).toBe(57_344);
    recordSpill(M, 57_344, 0.9, t);
    expect(effectiveNumCtx(M, 65_536, { now: t + 1000 })).toBe(49_152);
    expect(effectiveNumCtx(M, 65_536, { now: t + 21 * 60_000 })).toBe(65_536);
    expect(stepDownContext(40_000)).toBe(32_768);
  });

  it("never changes a context the owner saved", () => {
    recordSpill(M, 98_304, 0.7);
    expect(effectiveNumCtx(M, 98_304, { pinned: true })).toBe(98_304);
  });

  it("reads the VRAM share from /api/ps", async () => {
    const f = (async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: M, size: 19_000_000_000, size_vram: 15_770_000_000, context_length: 65_536 },
          ],
        }),
      )) as unknown as typeof fetch;
    const v = await readVramShare("http://o", "huihui_ai/Qwen3.8-abliterated", f);
    expect(v?.share).toBeCloseTo(0.83, 2);
    expect(v?.contextLength).toBe(65_536);
  });
});

describe("run-controls uses the guard", () => {
  const OLLAMA = {
    id: "ollama",
    label: "Ollama",
    kind: "ollama",
    baseUrl: "http://o:1",
  } as LocalRuntimeSpec;
  const MODEL = {
    id: M,
    api: "openai-completions",
    provider: "ollama",
    contextWindow: 65_536,
  } as unknown as Model<Api>;
  const CTX: Context = {
    systemPrompt: "s",
    messages: [{ role: "user", content: "hi", timestamp: 1 }],
  };

  function fetchWith(share: number, seen: number[]) {
    return (async (u: string, init?: RequestInit) => {
      if (u.endsWith("/api/ps")) {
        return new Response(
          JSON.stringify({
            models: [{ name: M, size: 100, size_vram: share * 100, context_length: seen.at(-1) }],
          }),
        );
      }
      seen.push(JSON.parse(String(init?.body)).options.num_ctx);
      return new Response(
        `${JSON.stringify({ message: { content: "ok" } })}\n${JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 1 })}\n`,
      );
    }) as unknown as typeof fetch;
  }

  async function turn(fetchImpl: typeof fetch, pinned = false) {
    const fn = wrapStreamFnLocalControls({
      spec: OLLAMA,
      settings: { load: { contextLength: 65_536 } },
      runId: "r",
      contextPinned: pinned,
      fetchImpl,
      emit: () => undefined,
      persist: () => undefined,
    });
    for await (const _ of (await fn(MODEL, CTX, {})) as unknown as AsyncIterable<unknown>) {
      /* drain */
    }
    await new Promise((r) => setTimeout(r, 20)); // the /api/ps check runs after done
  }

  it("a turn that spilled makes the next one step down; a pinned context stays", async () => {
    const seen: number[] = [];
    const f = fetchWith(0.83, seen);
    await turn(f);
    await turn(f);
    expect(seen).toEqual([65_536, 57_344]);
    clearSpills();
    const pinnedSeen: number[] = [];
    const g = fetchWith(0.83, pinnedSeen);
    await turn(g, true);
    await turn(g, true);
    expect(pinnedSeen).toEqual([65_536, 65_536]);
  });

  it("fully on the GPU: no step-down", async () => {
    const seen: number[] = [];
    const f = fetchWith(1, seen);
    await turn(f);
    await turn(f);
    expect(seen).toEqual([65_536, 65_536]);
  });
});
