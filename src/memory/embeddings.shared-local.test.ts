/**
 * Local embedder sharing (live gateway leak 2026-11-19): every agent's memory index created
 * its own local provider, and each one loaded its own copy of the GGUF model + embedding
 * context into GPU-mapped host memory (/dev/nvidiactl grew to 2.5 GB of RSS).
 * 10,000 providers for the same model must load the model ONCE.
 */
import v8 from "node:v8";
import vm from "node:vm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;
const heapMb = () => {
  gc();
  gc();
  return process.memoryUsage().heapUsed / 1048576;
};

const native = { loads: 0, contexts: 0 };
vi.mock("./node-llama.js", () => ({
  importNodeLlamaCpp: async () => ({
    LlamaLogLevel: { error: "error" },
    resolveModelFile: async (p: string) => p,
    getLlama: async () => ({
      loadModel: async () => {
        native.loads += 1;
        // stand-in for the model weights a real load pins (kept alive by the model)
        const weights = new Uint8Array(64 * 1024).fill(1);
        return {
          weights,
          createEmbeddingContext: async () => {
            native.contexts += 1;
            const scratch = new Float32Array(8 * 1024);
            return {
              scratch,
              getEmbeddingFor: async (text: string) => ({
                vector: new Float32Array([text.length, weights[0], scratch.length]),
              }),
            };
          },
        };
      },
    }),
  }),
}));

const { createEmbeddingProvider, getLocalEmbedderStats, resetLocalEmbeddersForTests } =
  await import("./embeddings.js");

const opts = (modelPath = "/models/embed.gguf") => ({
  config: {} as never,
  provider: "local" as const,
  model: "",
  fallback: "none" as const,
  local: { modelPath },
});

describe("local embedding provider sharing", () => {
  beforeEach(() => {
    resetLocalEmbeddersForTests();
    native.loads = 0;
    native.contexts = 0;
  });
  afterAll(() => vi.restoreAllMocks());

  it("10,000 providers (agents / knowledge index) for one model load it once", async () => {
    const before = heapMb();
    const keep: unknown[] = [];
    for (let i = 0; i < 10_000; i++) {
      const { provider } = await createEmbeddingProvider(opts());
      const v = await provider.embedQuery(`query ${i}`);
      expect(v[0]).toBe(`query ${i}`.length);
      keep.push(provider); // providers stay alive like cached MemoryIndexManagers do
    }
    const after = heapMb();
    console.log(
      `[mem] 10000 local providers: model loads ${native.loads}, contexts ${native.contexts}, heap ${before.toFixed(1)} -> ${after.toFixed(1)} MB`,
    );
    expect(native.loads).toBe(1);
    expect(native.contexts).toBe(1);
    expect(getLocalEmbedderStats().sharedContexts).toBe(1);
    expect(after - before).toBeLessThan(40);
    expect(keep.length).toBe(10_000);
  });

  it("concurrent first embeds share one in-flight load; distinct models stay separate", async () => {
    const providers = await Promise.all(
      Array.from({ length: 50 }, () => createEmbeddingProvider(opts()).then((r) => r.provider)),
    );
    await Promise.all(providers.map((p) => p.embedBatch(["a", "bb"])));
    expect(native.loads).toBe(1);
    const other = (await createEmbeddingProvider(opts("/models/other.gguf"))).provider;
    await other.embedQuery("x");
    expect(native.loads).toBe(2);
    expect(getLocalEmbedderStats().sharedContexts).toBe(2);
  });
});
