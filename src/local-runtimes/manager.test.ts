import { describe, expect, it } from "vitest";
import type { RuntimeDeps } from "./drivers.js";
import {
  LocalRuntimeError,
  LocalRuntimeManager,
  type PersistedState,
  type SwapLogEntry,
  type SwapProgress,
} from "./manager.js";
import { resolveManagerPolicy, type LocalRuntimeSpec, type ManagerPolicy } from "./registry.js";

const VLLM: LocalRuntimeSpec = {
  id: "vllm-qwen",
  label: "vLLM Qwen3.8-27B",
  kind: "systemd",
  unit: "vllm-qwen.service",
  baseUrl: "http://172.17.0.1:8010/v1",
  healthUrl: "http://172.17.0.1:8010/v1/models",
  providers: ["vllm-local"],
  models: ["qwen3.8-27b"],
  visionModels: [],
  vramMb: 28_000,
  modelVramMb: {},
  startupTimeoutSec: 420,
  etaSec: 90,
  parallel: 1,
  idleStopMinutes: 30,
  startAtBoot: false,
  ollamaStopMode: "auto",
  serviceScope: "system",
};

const QWEN = "huihui_ai/Qwen3.8-abliterated:latest";

const OLLAMA: LocalRuntimeSpec = {
  id: "ollama",
  label: "Ollama",
  kind: "ollama",
  baseUrl: "http://127.0.0.1:11434",
  healthUrl: "http://127.0.0.1:11434/api/version",
  providers: ["ollama"],
  models: ["*"],
  visionModels: [QWEN],
  vramMb: 20_000,
  modelVramMb: { "nomic-embed-text:latest": 600 },
  startupTimeoutSec: 240,
  etaSec: 40,
  parallel: 1,
  idleStopMinutes: 0,
  startAtBoot: false,
  ollamaStopMode: "auto",
  serviceScope: "system",
};

/**
 * Simulated host: one 32 GB GPU, speaches holding 2.5 GB (never touched),
 * the vLLM user unit, and an Ollama server. Time is virtual.
 */
class World {
  clock = 1_000_000;
  totalMb = 32_607;
  foreignMb = 2_500; // speaches containers — not ours
  vllm: "inactive" | "activating" | "active" | "failed" = "inactive";
  vllmHealthyAfterPolls = 3;
  vllmFailsToStart = false;
  /** Restart=on-failure loop: stays "activating" with SubState auto-restart. */
  vllmCrashLoop = false;
  private polls = 0;
  ollamaUp = true;
  ollamaLoaded = new Map<string, number>(); // name → MiB
  calls: string[] = [];
  journal = "CUDA error: out of memory";
  /** Stopped, yet its process stays on the GPU for this many reads (null = forever). */
  stuckReads: number | null = 0;
  vllmPidOnGpu = false;
  polkit = false;
  ollamaGpuMb = 0;
  serviceActive = true;

  usedMb() {
    let used = this.foreignMb;
    if (this.vllm === "active" || this.vllm === "activating") used += 28_000;
    for (const v of this.ollamaLoaded.values()) used += v;
    return used;
  }

  deps(): RuntimeDeps {
    return {
      now: () => this.clock,
      sleep: (ms) =>
        new Promise((r) => {
          this.clock += ms;
          setTimeout(r, 1);
        }),
      exec: async (cmd, args) => {
        this.calls.push(`${cmd} ${args.join(" ")}`);
        if (cmd === "cat") return { code: 0, stdout: "4242\n", stderr: "" };
        if (cmd === "pkcheck") return { code: this.polkit ? 0 : 1, stdout: "", stderr: "" };
        if (cmd === "nvidia-smi" && args[0]?.startsWith("--query-compute-apps")) {
          const running = this.vllm === "active" || this.vllmPidOnGpu;
          if (this.vllmPidOnGpu && this.vllm !== "active") {
            if (this.stuckReads !== null && this.stuckReads-- <= 0) this.vllmPidOnGpu = false;
          }
          if (this.ollamaGpuMb) {
            return { code: 0, stdout: `4242, ${this.ollamaGpuMb}\n`, stderr: "" };
          }
          return { code: 0, stdout: running ? "4242, 27000\n" : "", stderr: "" };
        }
        if (cmd === "nvidia-smi") {
          const used = this.usedMb();
          return {
            code: 0,
            stdout: `NVIDIA GeForce RTX 5090, ${this.totalMb}, ${used}, ${this.totalMb - used}\n`,
            stderr: "",
          };
        }
        if (cmd === "journalctl") return { code: 0, stdout: this.journal, stderr: "" };
        if (cmd === "systemctl") {
          const verb = args[1];
          if (args[0] === "--no-ask-password") {
            if (verb === "is-active") {
              return {
                code: 0,
                stdout: this.serviceActive ? "active\n" : "inactive\n",
                stderr: "",
              };
            }
            if (verb === "stop") {
              this.serviceActive = false;
              this.ollamaUp = false;
            }
            if (verb === "start") {
              this.serviceActive = true;
              this.ollamaUp = true;
            }
            if (verb === "show") return { code: 0, stdout: "/system.slice/x\n", stderr: "" };
            return { code: 0, stdout: "", stderr: "" };
          }
          if (verb === "show" && args.includes("ControlGroup")) {
            return { code: 0, stdout: "/user.slice/x\n", stderr: "" };
          }
          if (verb === "show") {
            return {
              code: 0,
              stdout:
                this.vllm === "activating" && this.vllmCrashLoop ? "auto-restart\n" : "running\n",
              stderr: "",
            };
          }
          if (verb === "is-active")
            return { code: this.vllm === "active" ? 0 : 3, stdout: `${this.vllm}\n`, stderr: "" };
          if (verb === "start") {
            if (this.usedMb() + 28_000 > this.totalMb || this.vllmFailsToStart) {
              this.vllm = "activating";
              this.polls = -1000; // never healthy
              setTimeout(() => (this.vllm = "failed"), 3);
            } else {
              this.vllm = "activating";
              this.polls = 0;
            }
            return { code: 0, stdout: "", stderr: "" };
          }
          if (verb === "stop") {
            this.vllm = "inactive";
            return { code: 0, stdout: "", stderr: "" };
          }
        }
        return { code: 1, stdout: "", stderr: `unexpected ${cmd}` };
      },
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const json = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
          });
        if (url.endsWith("/v1/models")) {
          if (this.vllm === "activating") {
            this.polls += 1;
            if (this.polls >= this.vllmHealthyAfterPolls) this.vllm = "active";
            else throw new TypeError("fetch failed");
          }
          if (this.vllm === "active") return json({ data: [{ id: "qwen3.8-27b" }] });
          throw new TypeError("fetch failed");
        }
        if (!this.ollamaUp) throw new TypeError("fetch failed");
        if (url.endsWith("/api/version")) return json({ version: "0.20" });
        if (url.endsWith("/api/ps")) {
          return json({
            models: [...this.ollamaLoaded].map(([name, mb]) => ({
              name,
              size_vram: mb * 1024 * 1024,
            })),
          });
        }
        if (url.endsWith("/api/generate")) {
          const body = JSON.parse((init?.body as string | undefined) ?? "{}") as {
            model: string;
            keep_alive?: number | string;
          };
          this.calls.push(`ollama generate ${body.model} keep_alive=${String(body.keep_alive)}`);
          if (body.keep_alive === 0) this.ollamaLoaded.delete(body.model);
          else this.ollamaLoaded.set(body.model, body.model.includes("nomic") ? 600 : 20_000);
          return json({ done: true });
        }
        return json({}, 404);
      }) as typeof fetch,
    };
  }
}

function makeManager(
  world: World,
  opts?: { specs?: LocalRuntimeSpec[]; policy?: Partial<ManagerPolicy> },
) {
  const log: SwapLogEntry[] = [];
  const m = new LocalRuntimeManager({
    deps: world.deps(),
    getSpecs: () => opts?.specs ?? [VLLM, OLLAMA],
    getPolicy: () => ({ ...resolveManagerPolicy(undefined), ...opts?.policy }),
    appendLog: (e) => log.push(e),
    pollMs: 2000,
  });
  return { m, log };
}

const systemctlVerbs = (w: World, verb: string) =>
  w.calls.filter((c) => c.startsWith(`systemctl --user ${verb}`)).length;

describe("LocalRuntimeManager swap state machine", () => {
  it("swaps Ollama → vLLM: unloads Ollama models, starts the unit, waits for health", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m, log } = makeManager(w);
    const phases: SwapProgress[] = [];
    const lease = await m.acquire("vllm-qwen", {
      model: "qwen3.8-27b",
      onProgress: (p) => phases.push(p),
    });
    expect(lease.swapped).toBe(true);
    expect(w.vllm).toBe("active");
    expect(w.ollamaLoaded.size).toBe(0);
    expect(w.calls).toContain(`ollama generate ${QWEN} keep_alive=0`);
    expect(systemctlVerbs(w, "start")).toBe(1);
    const kinds = phases.map((p) => p.phase);
    expect(kinds).toContain("freeing");
    expect(kinds).toContain("starting");
    expect(kinds.at(-1)).toBe("ready");
    expect(phases.find((p) => p.phase === "freeing")?.message).toBe("Stopping Ollama…");
    expect(phases.find((p) => p.phase === "starting")?.message).toMatch(
      /^Starting vLLM Qwen3\.8-27B… \(≈90 s\)$/,
    );
    expect(log.map((e) => e.kind)).toEqual(["stop", "swap"]);
    expect(log[1]).toMatchObject({ runtimeId: "vllm-qwen", from: "ollama" });
    expect(log[1]!.durationMs).toBeGreaterThan(0);
    lease.release();
  });

  it("does nothing when the runtime is already healthy", async () => {
    const w = new World();
    w.vllm = "active";
    const { m, log } = makeManager(w);
    const lease = await m.acquire("vllm-qwen", { model: "qwen3.8-27b" });
    expect(lease.swapped).toBe(false);
    expect(systemctlVerbs(w, "start")).toBe(0);
    expect(log).toEqual([]);
    lease.release();
  });

  it("lets Ollama load on demand when the GPU is free (no swap)", async () => {
    const w = new World();
    const { m } = makeManager(w);
    const lease = await m.acquire("ollama", { model: QWEN, priority: "background" });
    expect(lease.swapped).toBe(false);
    expect(w.calls.some((c) => c.startsWith("ollama generate"))).toBe(false);
    lease.release();
  });

  it("swaps vLLM → Ollama: stops the unit and preloads the model", async () => {
    const w = new World();
    w.vllm = "active";
    const { m, log } = makeManager(w);
    const phases: string[] = [];
    const lease = await m.acquire("ollama", {
      model: QWEN,
      onProgress: (p) => phases.push(p.message),
    });
    expect(w.vllm).toBe("inactive");
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
    expect(phases).toContain("Switching GPU to Ollama…");
    expect(
      phases.some((p) => p.startsWith("Loading huihui_ai/Qwen3.8-abliterated on Ollama")),
    ).toBe(true);
    expect(log.map((e) => e.kind)).toEqual(["stop", "swap"]);
    lease.release();
  });

  it("batches concurrent requests for the same runtime onto one start", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m } = makeManager(w);
    const leases = await Promise.all([
      m.acquire("vllm-qwen", { model: "qwen3.8-27b" }),
      m.acquire("vllm-qwen", { model: "qwen3.8-27b" }),
      m.acquire("vllm-qwen", { model: "qwen3.8-27b" }),
    ]);
    expect(systemctlVerbs(w, "start")).toBe(1);
    expect((await m.status()).runtimes.find((r) => r.id === "vllm-qwen")?.inflight).toBe(3);
    for (const l of leases) l.release();
  });

  it("a swap waits for in-flight requests on the old runtime to finish", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m } = makeManager(w);
    const ollamaLease = await m.acquire("ollama", { model: QWEN });
    const phases: string[] = [];
    const pending = m.acquire("vllm-qwen", { onProgress: (p) => phases.push(p.phase) });
    await new Promise((r) => setTimeout(r, 15));
    // Still draining: Ollama untouched while its request runs.
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
    expect(systemctlVerbs(w, "start")).toBe(0);
    expect(phases).toContain("draining");
    ollamaLease.release();
    const lease = await pending;
    expect(w.vllm).toBe("active");
    expect(w.ollamaLoaded.size).toBe(0);
    lease.release();
  });

  it("drain timeout cancels the swap: active runs are not killed", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m, log } = makeManager(w, { policy: { drainTimeoutMs: 5_000 } });
    const lease = await m.acquire("ollama", { model: QWEN });
    await expect(m.start("vllm-qwen")).rejects.toThrow(/still active on Ollama, so nothing/);
    expect(w.ollamaLoaded.size).toBe(1);
    expect(systemctlVerbs(w, "start")).toBe(0);
    expect(log.map((e) => e.kind)).toContain("drain-timeout");
    const st = await m.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.state).toBe("stopped");
    lease.release();
  });

  it("force is the only way past active runs, and it is logged", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m, log } = makeManager(w);
    const lease = await m.acquire("ollama", { model: QWEN });
    await m.start("vllm-qwen", undefined, { force: true });
    expect(w.vllm).toBe("active");
    expect(log.map((e) => e.kind)).toContain("forced");
    lease.release();
  });

  it("stops the old engine even when VRAM would fit both", async () => {
    const w = new World();
    w.vllm = "active";
    w.foreignMb = 0;
    w.totalMb = 80_000;
    const { m } = makeManager(w);
    await m.start("ollama", undefined, { model: QWEN });
    expect(w.vllm).toBe("inactive");
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
  });

  it("a healthy target still evicts the other engine", async () => {
    const w = new World();
    w.vllm = "active";
    w.foreignMb = 0;
    w.totalMb = 80_000;
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m } = makeManager(w);
    const lease = await m.acquire("ollama", { model: QWEN });
    expect(lease.swapped).toBe(true);
    expect(w.vllm).toBe("inactive");
    lease.release();
  });

  it("a small embedding model does not count as holding the GPU", async () => {
    const w = new World();
    w.vllm = "active";
    w.ollamaLoaded.set("nomic-embed-text:latest", 600);
    const { m, log } = makeManager(w);
    const lease = await m.acquire("vllm-qwen");
    expect(lease.swapped).toBe(false);
    expect(log).toEqual([]);
    lease.release();
  });

  it("waits until the old engine's processes have left the GPU before starting", async () => {
    const w = new World();
    w.vllm = "active";
    w.vllmPidOnGpu = true;
    w.stuckReads = 3;
    const { m } = makeManager(w);
    await m.start("ollama", undefined, { model: QWEN });
    expect(w.vllmPidOnGpu).toBe(false);
    const stop = w.calls.indexOf("systemctl --user stop vllm-qwen.service");
    const load = w.calls.findIndex((c) => c.startsWith(`ollama generate ${QWEN} keep_alive=`));
    const reads = w.calls.slice(stop, load).filter((c) => c.includes("query-compute-apps"));
    expect(reads.length).toBeGreaterThanOrEqual(4);
  });

  it("an engine that never leaves the GPU fails the swap and restores it", async () => {
    const w = new World();
    w.vllm = "active";
    w.vllmPidOnGpu = true;
    w.stuckReads = null;
    const { m } = makeManager(w, { policy: { releaseTimeoutMs: 3_000 } });
    await expect(m.start("ollama", undefined, { model: QWEN })).rejects.toThrow(
      /still holds the GPU/,
    );
    expect(w.ollamaLoaded.size).toBe(0);
    expect(w.vllm).not.toBe("inactive");
  });

  it("missing offline weights refuse before anything is evicted", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const spec = { ...VLLM, offlineWeights: "nvidia/Qwen3.8-27B-NVFP4" };
    const log: SwapLogEntry[] = [];
    const m = new LocalRuntimeManager({
      deps: w.deps(),
      getSpecs: () => [spec, OLLAMA],
      getPolicy: () => resolveManagerPolicy(undefined),
      appendLog: (e) => log.push(e),
      hasWeights: () => false,
    });
    await expect(m.start("vllm-qwen")).rejects.toThrow(
      /weights for nvidia.*are not on this machine/,
    );
    expect(w.ollamaLoaded.size).toBe(1);
    expect(systemctlVerbs(w, "start")).toBe(0);
  });

  it("a share that can never fit is refused up front with a value that fits", async () => {
    const w = new World();
    w.foreignMb = 5_500;
    w.ollamaLoaded.set(QWEN, 16_000);
    w.ollamaGpuMb = 16_000; // measured per process, so no padded estimate
    const spec = { ...VLLM, vramFraction: 0.85 };
    const ollama = { ...OLLAMA, serviceUnit: "ollama.service" };
    const { m } = makeManager(w, { specs: [spec, ollama] });
    const err = await m.start("vllm-qwen").catch((e: Error) => e);
    expect(String(err)).toMatch(/at most \d+ MiB can be free/);
    expect(String(err)).toMatch(/Lower its GPU memory share to about 0\.\d\d/);
    expect(w.ollamaLoaded.size).toBe(1);
  });

  it("failed start plus failed restore says plainly that nothing is running", async () => {
    const w = new World();
    w.vllm = "active";
    w.foreignMb = 0;
    const base = w.deps();
    let unloadedDown = false;
    const deps: RuntimeDeps = {
      ...base,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/generate")) {
          unloadedDown = true;
          return new Response("boom", { status: 500 });
        }
        return base.fetch(input as string, init);
      }) as typeof fetch,
      exec: async (cmd, args, o) => {
        if (cmd === "systemctl" && args[1] === "start" && unloadedDown) {
          return { code: 5, stdout: "", stderr: "unit broken" };
        }
        return base.exec(cmd, args, o);
      },
    };
    const m2 = new LocalRuntimeManager({
      deps,
      getSpecs: () => [VLLM, OLLAMA],
      getPolicy: () => resolveManagerPolicy(undefined),
    });
    await expect(m2.start("ollama", undefined, { model: QWEN })).rejects.toThrow(
      /No local engine is running/,
    );
    const st = await m2.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.state).toBe("failed");
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.error).toMatch(/Restore failed/);
  });

  it("concurrent swaps run one at a time and each ends with only its engine", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m } = makeManager(w);
    const order: string[] = [];
    const a = m.start("vllm-qwen").then(() => order.push(`vllm:${w.vllm}`));
    const b = m.start("ollama", undefined, { model: QWEN }).then(() => {
      order.push(`ollama:${w.ollamaLoaded.size}`);
    });
    await Promise.all([a, b]);
    expect(order).toEqual(["vllm:active", "ollama:1"]);
    expect(w.vllm).toBe("inactive");
  });

  it("uses the service stop when polkit allows it and starts it again", async () => {
    const w = new World();
    w.polkit = true;
    w.ollamaLoaded.set(QWEN, 20_000);
    const spec = { ...OLLAMA, serviceUnit: "ollama.service" };
    const { m } = makeManager(w, { specs: [VLLM, spec] });
    await m.start("vllm-qwen");
    expect(w.calls).toContain("systemctl --no-ask-password stop ollama.service");
    expect(w.serviceActive).toBe(false);
    await m.start("ollama", undefined, { model: QWEN });
    expect(w.calls).toContain("systemctl --no-ask-password start ollama.service");
    expect(w.vllm).toBe("inactive");
  });

  it("without permission it unloads, leaves the service alone, and says so", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const spec = { ...OLLAMA, serviceUnit: "ollama.service" };
    const { m } = makeManager(w, { specs: [VLLM, spec] });
    await m.start("vllm-qwen");
    expect(w.calls.join("\n")).not.toContain("--no-ask-password stop");
    expect(w.ollamaLoaded.size).toBe(0);
    const st = await m.status();
    expect(st.runtimes.find((r) => r.id === "ollama")).toMatchObject({ stopMethod: "unload" });
  });

  it("preload and restore send the model's load profile", async () => {
    const w = new World();
    const seen: unknown[] = [];
    const base = w.deps();
    const deps: RuntimeDeps = {
      ...base,
      fetch: ((input: string, init?: RequestInit) => {
        if (String(input).endsWith("/api/generate")) seen.push(JSON.parse(String(init?.body)));
        return base.fetch(input, init);
      }) as typeof fetch,
    };
    w.vllm = "active";
    const m = new LocalRuntimeManager({
      deps,
      getSpecs: () => [VLLM, OLLAMA],
      getPolicy: () => resolveManagerPolicy(undefined),
      loadProfile: () => ({ options: { num_ctx: 16384 }, keepAlive: "1h" }),
    });
    await m.start("ollama", undefined, { model: QWEN });
    expect(seen.at(-1)).toMatchObject({ options: { num_ctx: 16384 }, keep_alive: "1h" });
  });

  it("failed start: clear error, stops the broken unit, restores the previous runtime", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    w.vllmFailsToStart = true;
    const { m, log } = makeManager(w);
    const phases: SwapProgress[] = [];
    const err = await m
      .acquire("vllm-qwen", { onProgress: (p) => phases.push(p) })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LocalRuntimeError);
    const e = err as LocalRuntimeError;
    expect(e.code).toBe("local_runtime_unavailable");
    expect(e.restoredTo).toBe("Ollama");
    expect(e.message).toMatch(
      /^Couldn't start vLLM Qwen3\.8-27B: .*exited \(failed\).*Back on Ollama\.$/,
    );
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
    expect(w.vllm).toBe("inactive");
    expect(log.map((x) => x.kind)).toEqual(["stop", "failed", "restore"]);
    expect(phases.at(-1)?.phase).toBe("failed");
    const st = await m.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.error).toMatch(/exited/);
  });

  it("a crash-looping unit fails fast with the exception line from its journal", async () => {
    const w = new World();
    w.vllmHealthyAfterPolls = 10_000;
    w.vllmCrashLoop = true;
    w.journal = [
      "(APIServer pid=1) Traceback (most recent call last):",
      "(APIServer pid=1)     raise LocalEntryNotFoundError(",
      "(APIServer pid=1) huggingface_hub.errors.LocalEntryNotFoundError: Cannot find an appropriate cached snapshot folder",
    ].join("\n");
    const { m } = makeManager(w);
    const t0 = w.clock;
    await expect(m.acquire("vllm-qwen")).rejects.toThrow(
      /vllm-qwen\.service is crash-looping — huggingface_hub\.errors\.LocalEntryNotFoundError: Cannot find/,
    );
    expect(w.clock - t0).toBeLessThan(30_000); // not the 420 s health timeout
  });

  it("VRAM moving during vLLM profiling is retried, not reported as a failure", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    w.journal = "AssertionError: Error in memory profiling. Initial free memory 23.1 GiB";
    w.vllmCrashLoop = true;
    w.vllmHealthyAfterPolls = 6;
    const { m } = makeManager(w);
    await m.start("vllm-qwen");
    expect(w.vllm).toBe("active");
    expect(w.ollamaLoaded.size).toBe(0);
  });

  it("health timeout counts as a failed start", async () => {
    const w = new World();
    w.vllmHealthyAfterPolls = 10_000;
    const { m, log } = makeManager(w, { specs: [{ ...VLLM, startupTimeoutSec: 20 }, OLLAMA] });
    await expect(m.acquire("vllm-qwen")).rejects.toThrow(/no health response .* after 20 s/);
    expect(w.vllm).toBe("inactive");
    expect(log.at(-1)?.kind).toBe("failed");
  });

  it("refuses when other GPU processes leave too little VRAM — never kills them", async () => {
    const w = new World();
    w.foreignMb = 10_000;
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m } = makeManager(w);
    await expect(m.acquire("vllm-qwen")).rejects.toThrow(/not enough VRAM: needs ~28512 MiB/);
    // Refused up front: Ollama was never unloaded.
    expect(w.calls.some((c) => c.includes("keep_alive=0"))).toBe(false);
    // Only registry units/models were touched; Ollama put back.
    expect(
      w.calls
        .filter((c) => c.startsWith("systemctl"))
        .every((c) => c.includes("vllm-qwen.service")),
    ).toBe(true);
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
    expect(w.foreignMb).toBe(10_000);
  });

  it("vramFraction sizes the need from the GPU total (vLLM --gpu-memory-utilization)", async () => {
    const w = new World();
    w.foreignMb = 3_000; // desktop + speaches
    w.ollamaLoaded.set(QWEN, 20_000);
    // 0.9 × 32607 = 29347 MiB + 512 reserve = 29859 > 29607 free once Ollama is gone.
    const { m } = makeManager(w, { specs: [{ ...VLLM, vramFraction: 0.9 }, OLLAMA] });
    await expect(m.acquire("vllm-qwen")).rejects.toThrow(/needs ~29859 MiB/); // passes the padded pre-check, caught after eviction
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
  });

  it("only unloads Ollama models listed in the registry", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    w.ollamaLoaded.set("someone-elses-model:7b", 100);
    const { m } = makeManager(w, { specs: [VLLM, { ...OLLAMA, models: [QWEN] }] });
    const lease = await m.acquire("vllm-qwen");
    expect(w.ollamaLoaded.has("someone-elses-model:7b")).toBe(true);
    expect(w.ollamaLoaded.has(QWEN)).toBe(false);
    lease.release();
  });
});

describe("background priority", () => {
  it("background OCR waits instead of evicting vLLM while chat uses it", async () => {
    const w = new World();
    w.vllm = "active";
    const { m } = makeManager(w, { policy: { backgroundSwapIdleMs: 60_000 } });
    const chat = await m.acquire("vllm-qwen", { priority: "interactive" });
    const phases: string[] = [];
    let got = false;
    const ocr = m
      .acquire("ollama", {
        model: QWEN,
        priority: "background",
        onProgress: (p) => phases.push(p.phase),
      })
      .then((l) => {
        got = true;
        return l;
      });
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toBe(false);
    expect(phases).toEqual(["waiting"]);
    expect(w.vllm).toBe("active");
    chat.release();
    // Chat idle past the window → background may now swap.
    const lease = await ocr;
    expect(w.vllm).toBe("inactive");
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
    lease.release();
  });

  it("fifo policy lets background swap immediately once nothing is in flight", async () => {
    const w = new World();
    w.vllm = "active";
    const { m } = makeManager(w, { policy: { backgroundPriority: "fifo" } });
    const chat = await m.acquire("vllm-qwen");
    chat.release();
    const lease = await m.acquire("ollama", { model: QWEN, priority: "background" });
    expect(w.vllm).toBe("inactive");
    lease.release();
  });

  it("background gives up after backgroundWaitTimeoutMs", async () => {
    const w = new World();
    w.vllm = "active";
    const { m } = makeManager(w, { policy: { backgroundWaitTimeoutMs: 20_000 } });
    const chat = await m.acquire("vllm-qwen");
    await expect(m.acquire("ollama", { model: QWEN, priority: "background" })).rejects.toThrow(
      /waiting for the GPU/,
    );
    chat.release();
  });
});

describe("idle policy", () => {
  it("stops vLLM after idleStopMinutes with nothing in flight", async () => {
    const w = new World();
    w.vllm = "active";
    const { m, log } = makeManager(w);
    const lease = await m.acquire("vllm-qwen");
    lease.release();
    w.clock += 29 * 60_000;
    expect(await m.idleSweep()).toEqual([]);
    w.clock += 2 * 60_000;
    expect(await m.idleSweep()).toEqual(["vllm-qwen"]);
    expect(w.vllm).toBe("inactive");
    expect(log.at(-1)).toMatchObject({ kind: "idle-stop", runtimeId: "vllm-qwen" });
  });

  it("never idle-stops with a request in flight, or when idleStopMinutes is 0", async () => {
    const w = new World();
    w.vllm = "active";
    const { m } = makeManager(w);
    const lease = await m.acquire("vllm-qwen");
    w.clock += 120 * 60_000;
    expect(await m.idleSweep()).toEqual([]);
    lease.release();
    const w2 = new World();
    w2.vllm = "active";
    const { m: m2 } = makeManager(w2, { specs: [{ ...VLLM, idleStopMinutes: 0 }, OLLAMA] });
    await m2.status();
    w2.clock += 999 * 60_000;
    expect(await m2.idleSweep()).toEqual([]);
    expect(w2.vllm).toBe("active");
  });
});

describe("manual control + status", () => {
  it("start/stop buttons and status snapshot", async () => {
    const w = new World();
    const { m } = makeManager(w);
    await m.start("vllm-qwen");
    let st = await m.status();
    const v = st.runtimes.find((r) => r.id === "vllm-qwen")!;
    expect(v.state).toBe("ready");
    expect(v.inflight).toBe(0);
    expect(v.idleStopAt).toBeGreaterThan(w.clock);
    expect(st.gpu).toMatchObject({ name: "NVIDIA GeForce RTX 5090", totalMb: 32_607 });
    await m.stop("vllm-qwen");
    st = await m.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.state).toBe("stopped");
    expect(st.log.map((e) => e.kind)).toEqual(["stop", "start"]);
  });

  it("unknown runtime ids are rejected", async () => {
    const { m } = makeManager(new World());
    await expect(m.acquire("speaches")).rejects.toThrow(/Unknown local runtime/);
    await expect(m.stop("speaches")).rejects.toThrow(/Unknown local runtime/);
  });
});

describe("interactive priority on the same runtime", () => {
  it("background leases pause while a chat turn uses the runtime, resume on idle", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const { m } = makeManager(w);
    const events: string[] = [];
    m.onInteractive((e) => events.push(`${e.runtimeId}:${e.state}`));
    let releaseChat!: () => void;
    const chatDone = new Promise<void>((r) => (releaseChat = r));
    const chat = m.withInteractive("ollama", () => chatDone, { model: QWEN });
    await new Promise((r) => setTimeout(r, 5));
    expect(m.isInteractiveBusy("ollama")).toBe(true);
    const phases: SwapProgress[] = [];
    let got = false;
    const ocr = m
      .acquire("ollama", { model: QWEN, priority: "background", onProgress: (p) => phases.push(p) })
      .then((l) => {
        got = true;
        return l;
      });
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toBe(false);
    expect(phases[0]).toMatchObject({ phase: "waiting", message: "Paused — chat is using Ollama" });
    const idle = m.waitForInteractiveIdle("ollama", 60_000);
    releaseChat();
    await chat;
    expect(await idle).toBe(true);
    const lease = await ocr;
    expect(got).toBe(true);
    expect(events).toEqual(["ollama:busy", "ollama:idle"]);
    lease.release();
  });

  it("fifo policy does not pause background on the same runtime", async () => {
    const w = new World();
    const { m } = makeManager(w, { policy: { backgroundPriority: "fifo" } });
    const chat = await m.acquire("ollama", { model: QWEN });
    const lease = await m.acquire("ollama", { model: QWEN, priority: "background" });
    lease.release();
    chat.release();
  });
});

describe("state across a gateway restart", () => {
  const mk = (w: World, state: PersistedState | null, save?: (s: PersistedState) => void) =>
    new LocalRuntimeManager({
      deps: w.deps(),
      getSpecs: () => [VLLM, OLLAMA],
      getPolicy: () => resolveManagerPolicy(undefined),
      loadState: () => state,
      saveState: save,
    });

  it("a swap in progress is on disk before the old engine stops", async () => {
    const w = new World();
    w.ollamaLoaded.set(QWEN, 20_000);
    const saved: PersistedState[] = [];
    const m = mk(w, null, (s) => saved.push(JSON.parse(JSON.stringify(s)) as PersistedState));
    await m.start("vllm-qwen");
    const during = saved.find((s) => s.swap);
    expect(during?.swap).toMatchObject({
      target: "vllm-qwen",
      evicting: [{ id: "ollama", models: [QWEN] }],
    });
    expect(saved.at(-1)?.swap).toBeUndefined();
  });

  it("recover: the target never came up, so clear it and restore the old engine", async () => {
    const w = new World();
    w.vllm = "activating";
    w.vllmHealthyAfterPolls = 999;
    const m = mk(w, {
      swap: {
        target: "vllm-qwen",
        startedAt: 1,
        evicting: [{ id: "ollama", models: [QWEN] }],
      },
    });
    await m.recover();
    expect(w.vllm).toBe("inactive");
    expect(w.ollamaLoaded.has(QWEN)).toBe(true);
    const st = await m.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.error).toMatch(/gateway restarted/);
  });

  it("recover: the target did come up, so keep it", async () => {
    const w = new World();
    w.vllm = "active";
    const m = mk(w, {
      swap: { target: "vllm-qwen", startedAt: 1, evicting: [{ id: "ollama", models: [QWEN] }] },
    });
    await m.recover();
    expect(w.vllm).toBe("active");
    expect(w.ollamaLoaded.size).toBe(0);
  });

  it("a failure stays visible after restart until the engine is healthy", async () => {
    const w = new World();
    const m = mk(w, { failures: { "vllm-qwen": { message: "no weights", at: 1 } } });
    let st = await m.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")).toMatchObject({
      state: "failed",
      error: "no weights",
    });
    w.vllm = "active";
    st = await m.status();
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")).toMatchObject({ state: "ready" });
    expect(st.runtimes.find((r) => r.id === "vllm-qwen")?.error).toBeUndefined();
  });
});
