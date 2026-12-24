import { describe, expect, it } from "vitest";

import {
  checkGpu,
  containerIdFromCgroup,
  explainGpuBusy,
  isGpuOutOfMemory,
  parseGpuProcesses,
  parseGpuSummary,
  type GpuReport,
} from "./gpu-check.js";
import {
  LocalVoicePipeline,
  deriveComponentStatus,
  ownedContainer,
  silentWav,
  type ComponentFacts,
  type PipelineDeps,
} from "./pipeline.js";
import type { SetupState } from "./runner.js";
import { normalizeVoiceConfig } from "../config.js";

const facts = (f: Partial<ComponentFacts>): ComponentFacts => ({
  id: "stt",
  backend: "docker",
  provider: "speaches",
  installed: true,
  answers: false,
  ...f,
});

describe("deriveComponentStatus (status machine)", () => {
  it("not installed → Start", () => {
    const s = deriveComponentStatus(facts({ backend: "none", installed: false }));
    expect(s.phase).toBe("not-installed");
    expect(s.actions).toEqual(["start"]);
  });

  it("setup job downloading → downloading x%", () => {
    const s = deriveComponentStatus(
      facts({
        backend: "none",
        installed: false,
        job: { running: true, phase: "downloading", percent: 42, error: null },
      }),
    );
    expect(s.phase).toBe("downloading");
    expect(s.percent).toBe(42);
    expect(s.detail).toContain("42%");
  });

  it("setup job starting / model → starting / warming", () => {
    expect(
      deriveComponentStatus(
        facts({ job: { running: true, phase: "starting", percent: null, error: null } }),
      ).phase,
    ).toBe("starting");
    expect(
      deriveComponentStatus(
        facts({ job: { running: true, phase: "model", percent: null, error: null } }),
      ).phase,
    ).toBe("warming");
  });

  it("container stopped → stopped with Start", () => {
    const s = deriveComponentStatus(facts({ containerStatus: "exited" }));
    expect(s.phase).toBe("stopped");
    expect(s.actions).toEqual(["start"]);
  });

  it("container running but not answering → starting", () => {
    expect(deriveComponentStatus(facts({ containerStatus: "running" })).phase).toBe("starting");
  });

  it("answering + warming → warming, then ready with stop/restart", () => {
    expect(deriveComponentStatus(facts({ answers: true, warming: true })).phase).toBe("warming");
    const ready = deriveComponentStatus(
      facts({ answers: true, container: "infinibot-speaches", onGpu: true }),
    );
    expect(ready.phase).toBe("ready");
    expect(ready.detail).toContain("infinibot-speaches");
    expect(ready.detail).toContain("graphics card");
    expect(ready.actions).toEqual(["stop", "restart"]);
  });

  it("start failure → error with a plain-English fix", () => {
    const s = deriveComponentStatus(
      facts({ lastError: "Error: port is already allocated: 8002", containerStatus: "exited" }),
    );
    expect(s.phase).toBe("error");
    expect(s.error?.code).toBe("port");
    expect(s.error?.action).toMatch(/Close the other app/);
  });

  it("engine crashed → error", () => {
    const s = deriveComponentStatus(
      facts({ backend: "engine", provider: "engine", engineStatus: "crashed", lastError: "boom" }),
    );
    expect(s.phase).toBe("error");
    expect(s.actions).toContain("restart");
  });

  it("cloud with a key → ready; without → error asking for the key", () => {
    expect(
      deriveComponentStatus(
        facts({ backend: "cloud", provider: "deepgram", hasKey: true, answers: true }),
      ).phase,
    ).toBe("ready");
    const s = deriveComponentStatus(
      facts({ id: "tts", backend: "cloud", provider: "elevenlabs", hasKey: false, answers: true }),
    );
    expect(s.phase).toBe("error");
    expect(s.error?.code).toBe("no-key");
    expect(s.error?.title).toContain("ElevenLabs");
  });

  it("setup waiting on Docker → error telling the user what to do", () => {
    const s = deriveComponentStatus(
      facts({ job: { running: false, phase: "needs-docker", percent: null, error: null } }),
    );
    expect(s.phase).toBe("error");
    expect(s.error?.code).toBe("needs-docker");
  });
});

describe("GPU-busy fallback", () => {
  const OOM =
    '{"detail":"CUDA failed with error out of memory"} RuntimeError: CUDA failed with error out of memory';

  it("detects CUDA out-of-memory texts", () => {
    expect(isGpuOutOfMemory(OOM)).toBe(true);
    expect(isGpuOutOfMemory("torch.cuda.OutOfMemoryError: CUDA out of memory.")).toBe(true);
    expect(isGpuOutOfMemory("model not found")).toBe(false);
    expect(isGpuOutOfMemory(null)).toBe(false);
  });

  it("parses nvidia-smi output, including process names with commas", () => {
    expect(parseGpuSummary("NVIDIA GeForce RTX 5090, 31000, 32607\n")).toEqual({
      name: "NVIDIA GeForce RTX 5090",
      usedMb: 31000,
      totalMb: 32607,
    });
    const procs = parseGpuProcesses(
      "6570, /home/ubuntu/speaches/.venv/bin/python, 3066\n2188067, /usr/local/lib/ollama/llama-server, 3346\n99, /opt/google/chrome/chrome --type=gpu-process --x=a,b, 50\n",
    );
    expect(procs.map((p) => p.pid)).toEqual([6570, 2188067, 99]);
    expect(procs[2]!.usedMb).toBe(50);
  });

  it("maps a process to its Docker container", async () => {
    expect(containerIdFromCgroup("0::/system.slice/docker-" + "a".repeat(64) + ".scope\n")).toBe(
      "a".repeat(64),
    );
    const exec = async (cmd: string, args: string[]) => {
      if (cmd === "nvidia-smi" && args[0]!.startsWith("--query-gpu"))
        return { ok: true, code: 0, stdout: "RTX 5090, 31500, 32607\n", stderr: "" };
      if (cmd === "nvidia-smi")
        return {
          ok: true,
          code: 0,
          stdout:
            "6570, /home/ubuntu/speaches/.venv/bin/python, 3066\n777, /home/u/ComfyUI/venv/bin/python, 27000\n",
          stderr: "",
        };
      return { ok: true, code: 0, stdout: `${"b".repeat(64)} infinibot-speaches\n`, stderr: "" };
    };
    const gpu = await checkGpu({
      exec,
      readFile: (p) => (p === "/proc/6570/cgroup" ? `0::/docker/${"b".repeat(64)}\n` : ""),
      totalmem: () => 0,
      freemem: () => 0,
    });
    expect(gpu.busy).toBe(true);
    expect(gpu.processes[0]!.label).toMatch(/ComfyUI/);
    expect(gpu.processes[1]!.container).toBe("infinibot-speaches");
  });

  it("explains who holds the GPU and offers processor / smaller model / retry", () => {
    const gpu: GpuReport = {
      available: true,
      name: "RTX",
      usedMb: 31500,
      totalMb: 32607,
      freeMb: 1107,
      busy: true,
      processes: [
        { pid: 1, name: "comfy", usedMb: 27000, label: "ComfyUI (image/video generation)" },
        {
          pid: 2,
          name: "py",
          usedMb: 3066,
          container: "infinibot-speaches",
          label: "infinibot-speaches (Docker)",
        },
      ],
    };
    const e = explainGpuBusy(gpu, "infinibot-speaches");
    expect(e.message).toContain("ComfyUI");
    expect(e.message).not.toContain("infinibot-speaches");
    expect(e.fixes.map((f) => f.id)).toEqual(["cpu", "smaller-model", "retry"]);
    const s = deriveComponentStatus(
      facts({ answers: true, lastError: OOM, gpuBusy: { message: e.message, fixes: e.fixes } }),
    );
    expect(s.phase).toBe("error");
    expect(s.error?.code).toBe("gpu-busy");
    expect(s.error?.fixes?.length).toBe(3);
  });
});

describe("ownedContainer", () => {
  it("only InfiniBot's own containers, never robovoice-*", () => {
    expect(ownedContainer("infinibot-speaches", null)).toBe(true);
    expect(ownedContainer("infinibot-voice-kokoro", null)).toBe(true);
    expect(ownedContainer("robovoice-speaches", null)).toBe(false);
    expect(ownedContainer("postgres", null)).toBe(false);
    expect(
      ownedContainer("my-stt", {
        services: { speaches: { container: "my-stt" } },
      } as unknown as SetupState),
    ).toBe(true);
  });
});

describe("LocalVoicePipeline (Docker speaches serving STT + TTS)", () => {
  function harness(opts: { running: boolean; oom?: boolean }) {
    const calls: string[] = [];
    let running = opts.running;
    const voice = normalizeVoiceConfig({
      mode: "docker",
      stt: { provider: "speaches" },
      tts: { provider: "native" },
    });
    let hint = false;
    const deps: PipelineDeps = {
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        if (args[0] === "container" && args[2] === "infinibot-speaches")
          return { ok: true, code: 0, stdout: running ? "running\n" : "exited\n", stderr: "" };
        if (args[0] === "container")
          return { ok: false, code: 1, stdout: "", stderr: "No such container" };
        if (args[0] === "start") {
          running = true;
          return { ok: true, code: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "stop") {
          running = false;
          return { ok: true, code: 0, stdout: "", stderr: "" };
        }
        return { ok: false, code: 1, stdout: "", stderr: "" };
      },
      fetch: (async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith("http://localhost:8882")) throw new Error("ECONNREFUSED");
        if (!running) throw new Error("ECONNREFUSED");
        if (u.endsWith("/health")) return new Response("OK");
        if (u.endsWith("/v1/models"))
          return Response.json({
            data: [
              { id: "speaches-ai/Kokoro-82M-v1.0-ONNX-fp16" },
              { id: "Systran/faster-whisper-small" },
            ],
          });
        if (u.endsWith("/v1/audio/speech")) {
          const body = JSON.parse(String(init?.body));
          calls.push(`tts model=${body.model}`);
          return new Response(new Uint8Array(4000));
        }
        if (u.endsWith("/v1/audio/transcriptions")) {
          if (opts.oom)
            return new Response('{"detail":"CUDA failed with error out of memory"}', {
              status: 500,
            });
          return Response.json({ text: "Hello, your voice is ready." });
        }
        return new Response("nope", { status: 404 });
      }) as typeof fetch,
      now: (() => {
        let t = 0;
        return () => (t += 500);
      })(),
      sleep: async () => undefined,
      dockerCli: "docker",
      gpu: async () => ({
        available: true,
        usedMb: 32000,
        totalMb: 32607,
        freeMb: 607,
        busy: true,
        processes: [
          {
            pid: 9,
            name: "/usr/local/lib/ollama/llama-server",
            usedMb: 20000,
            label: "Ollama (local AI model)",
          },
        ],
      }),
      ram: () => ({ totalGb: 64, freeGb: 30, low: false }),
      setupState: () => null,
      runner: () => ({
        start: () => {
          calls.push("runner.start");
          return {} as SetupState;
        },
        status: () => ({}) as SetupState,
        isRunning: () => false,
        cancel: () => ({}) as SetupState,
        onChange: () => () => undefined,
      }),
      engine: () => ({
        state: { status: "stopped", url: null, lastError: null, sttDevice: null },
        isRunning: () => false,
        start: () => undefined,
        stop: () => undefined,
        waitReady: async () => false,
      }),
      voice: () => voice,
      saveVoice: () => undefined,
      urls: () => ({ kokoro: "http://localhost:8882", speaches: "http://localhost:8002" }),
      hasCloudKey: () => false,
      localSttModel: () => "Systran/faster-whisper-small",
      cloudTts: async () => Buffer.alloc(0),
      cloudStt: async () => "",
      healthTimeoutMs: 10_000,
      speachesServesTts: { get: () => hint, set: (v) => void (hint = v) },
    };
    return { pipeline: new LocalVoicePipeline(deps), calls };
  }

  it("Start brings up the stopped container, TTS is served by Speaches, both ready", async () => {
    const { pipeline, calls } = harness({ running: false });
    const s = await pipeline.start("all");
    expect(calls).toContain("docker start infinibot-speaches");
    expect(calls.filter((c) => c === "docker start infinibot-speaches")).toHaveLength(1);
    expect(calls).not.toContain("runner.start");
    expect(s.components.map((c) => [c.id, c.phase, c.provider])).toEqual([
      ["stt", "ready", "speaches"],
      ["tts", "ready", "speaches"],
    ]);
    expect(calls).toContain("tts model=speaches-ai/Kokoro-82M-v1.0-ONNX-fp16");
  });

  it("boot start never installs anything", async () => {
    const { pipeline, calls } = harness({ running: false });
    // No container at all → nothing to start on boot.
    (pipeline as unknown as { deps: PipelineDeps }).deps.exec = async () => ({
      ok: false,
      code: 1,
      stdout: "",
      stderr: "",
    });
    const s = await pipeline.start("all", { boot: true });
    expect(calls).not.toContain("runner.start");
    expect(s.components[0]!.phase).toBe("not-installed");
  });

  it("self-test speaks a phrase and hears it back", async () => {
    const { pipeline } = harness({ running: true });
    const r = await pipeline.selfTest();
    expect(r.ok).toBe(true);
    expect(r.heard).toMatch(/voice is ready/i);
    expect(r.summary).toMatch(/works/);
  });

  it("a full GPU during warm-up shows gpu-busy with who holds it, not a 500", async () => {
    const { pipeline } = harness({ running: true, oom: true });
    const s = await pipeline.start("stt");
    const stt = s.components.find((c) => c.id === "stt")!;
    expect(stt.phase).toBe("error");
    expect(stt.error?.code).toBe("gpu-busy");
    expect(stt.error?.message).toContain("Ollama");
    expect(stt.error?.fixes?.map((f) => f.id)).toContain("cpu");
    expect(s.warnings.join(" ")).toMatch(/nearly full/);
  });

  it("Stop only stops InfiniBot's container", async () => {
    const { pipeline, calls } = harness({ running: true });
    await pipeline.stop("stt");
    expect(calls).toContain("docker stop infinibot-speaches");
    expect(calls.some((c) => c.includes("robovoice"))).toBe(false);
  });

  it("silentWav is a valid WAV header", () => {
    const w = silentWav(100);
    expect(w.subarray(0, 4).toString()).toBe("RIFF");
    expect(w.subarray(8, 12).toString()).toBe("WAVE");
  });
});

describe("GPU-suspect (bare 500 while the GPU is nearly full)", () => {
  it("a local STT 5xx with a busy GPU is shown as the graphics card being full", () => {
    const s = deriveComponentStatus(
      facts({
        answers: true,
        lastError: "speech-to-text HTTP 500: Internal Server Error",
        gpuSuspect: true,
        gpuBusy: {
          message:
            "Your graphics card ran out of memory for speech-to-text. It is being used by Ollama.",
          fixes: [],
        },
      }),
    );
    expect(s.error?.code).toBe("gpu-busy");
    expect(s.error?.message).toMatch(/most likely ran out of memory/);
    expect(s.error?.message).toMatch(/Ollama/);
  });

  it("an unknown runtime error never says 'setup didn't finish'", () => {
    const s = deriveComponentStatus(
      facts({ answers: true, lastError: "speech-to-text HTTP 500: weird" }),
    );
    expect(s.phase).toBe("error");
    expect(s.error?.title).toBe("Speech-to-text isn't working");
    expect(s.error?.action).toMatch(/Restart/);
  });
});
