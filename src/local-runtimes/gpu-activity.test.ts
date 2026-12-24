import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeDeps } from "./drivers.js";
import {
  gpuActivityKey,
  parseComputeApps,
  probeGpuActivity,
  resetGpuActivityForTest,
  resolveGpuActivity,
} from "./gpu-activity.js";

afterEach(() => resetGpuActivityForTest());

describe("resolveGpuActivity", () => {
  it("is inactive when nothing answers", () => {
    const a = resolveGpuActivity({
      health: [{ id: "x", label: "x", url: "u", status: null }],
      now: 1,
    });
    expect(a).toEqual({ active: false, loading: false, runtimes: [], checkedAt: 1 });
  });

  it("marks a healthy llama.cpp server active and a 503 one loading", () => {
    const a = resolveGpuActivity({
      health: [
        { id: "llamacpp-worker", label: "llama.cpp (:8091)", url: "u", status: 200 },
        { id: "llamacpp-orchestrator", label: "llama.cpp (:8090)", url: "u", status: 503 },
        { id: "vllm-qwen", label: "vLLM", url: "u", status: null },
      ],
    });
    expect(a.active).toBe(true);
    expect(a.loading).toBe(true);
    expect(a.runtimes.map((r) => `${r.id}:${r.state}`)).toEqual([
      "llamacpp-orchestrator:loading",
      "llamacpp-worker:active",
    ]);
  });

  it("counts only GPU-resident Ollama models", () => {
    expect(resolveGpuActivity({ ollama: [{ name: "cpu-only", sizeVramMb: 0 }] }).active).toBe(
      false,
    );
    const a = resolveGpuActivity({ ollama: [{ name: "qwen3:8b", sizeVramMb: 6100 }] });
    expect(a.active).toBe(true);
    expect(a.runtimes[0]).toMatchObject({ id: "ollama", vramMb: 6100, source: "ollama" });
  });

  it("detects LLM servers from nvidia-smi and ignores the desktop / tiny contexts", () => {
    const a = resolveGpuActivity({
      computeApps: [
        { pid: 1, name: "/usr/lib/xorg/Xorg", usedMb: 900 },
        { pid: 2, name: "/home/u/llama.cpp/build-cuda/bin/llama-server", usedMb: 500 },
        { pid: 3, name: "python3 -m vllm", usedMb: 100 },
      ],
    });
    expect(a.runtimes).toEqual([
      { id: "pid-2", label: "llama-server", state: "active", vramMb: 500, source: "nvidia-smi" },
    ]);
  });

  it("folds nvidia-smi VRAM into a runtime already found by its health probe", () => {
    const a = resolveGpuActivity({
      health: [{ id: "llamacpp-worker", label: "llama.cpp (:8091)", url: "u", status: 200 }],
      computeApps: [{ pid: 9, name: "llama-server", usedMb: 21000 }],
    });
    expect(a.runtimes).toHaveLength(1);
    expect(a.runtimes[0]!.vramMb).toBe(21000);
  });

  it("treats an in-flight manager swap as loading", () => {
    const a = resolveGpuActivity({ managerSwap: { target: "vllm-qwen", label: "vLLM Qwen" } });
    expect(a).toMatchObject({ active: true, loading: true });
  });

  it("change key ignores VRAM wobble", () => {
    const base = { health: [{ id: "a", label: "a", url: "u", status: 200 }] };
    const k1 = gpuActivityKey(
      resolveGpuActivity({ ...base, computeApps: [{ pid: 1, name: "llama-server", usedMb: 500 }] }),
    );
    const k2 = gpuActivityKey(
      resolveGpuActivity({ ...base, computeApps: [{ pid: 1, name: "llama-server", usedMb: 530 }] }),
    );
    expect(k1).toBe(k2);
  });
});

describe("parseComputeApps", () => {
  it("parses nvidia-smi csv rows", () => {
    expect(
      parseComputeApps(
        "150417, /snap/x/usr/bin/snapd-desktop-integration, 12\n3979007, /home/u/llama-server, 500\n",
      ),
    ).toEqual([
      { pid: 150417, name: "/snap/x/usr/bin/snapd-desktop-integration", usedMb: 12 },
      { pid: 3979007, name: "/home/u/llama-server", usedMb: 500 },
    ]);
  });
});

describe("probeGpuActivity", () => {
  it("probes health + ollama + nvidia-smi read-only", async () => {
    const calls: string[] = [];
    const deps: RuntimeDeps = {
      now: () => 42,
      sleep: async () => undefined,
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        return { code: 0, stdout: "77, llama-server, 4000\n", stderr: "" };
      },
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (url.endsWith("/api/ps"))
          return new Response(JSON.stringify({ models: [] }), { status: 200 });
        if (url.includes(":8091")) return new Response("{}", { status: 200 });
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    };
    const a = await probeGpuActivity({ deps, ollamaUrl: "http://127.0.0.1:11434" });
    expect(a.active).toBe(true);
    expect(a.runtimes.map((r) => r.id)).toEqual(["llamacpp-worker"]);
    expect(a.runtimes[0]!.vramMb).toBe(4000);
    // Never a DELETE / start / stop.
    expect(calls.every((c) => !/^(DELETE|POST)/.test(c))).toBe(true);
    expect(calls.some((c) => c.startsWith("nvidia-smi --query-compute-apps"))).toBe(true);
  });
});
