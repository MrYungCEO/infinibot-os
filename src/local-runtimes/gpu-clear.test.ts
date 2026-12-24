import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyHolder,
  clearGpu,
  readReservations,
  selectClearTargets,
  snapshotGpu,
  unitFromCgroup,
  type GpuHolder,
  type ProcessFacts,
} from "./gpu-clear.js";
import type { RuntimeDeps } from "./drivers.js";

const f = (o: Partial<ProcessFacts> & { pid: number; args: string }): ProcessFacts => ({
  name: o.args.split(" ")[0]!,
  mb: 1000,
  ancestors: [],
  ...o,
});

describe("classifyHolder", () => {
  it("never clears the gateway, compositor or browsers", () => {
    for (const args of [
      "/usr/bin/Xorg :0",
      "Hyprland",
      "/usr/bin/Xwayland :1",
      "/opt/google/chrome/chrome --type=gpu-process",
      "infinibot-gateway",
    ]) {
      const h = classifyHolder(f({ pid: 5, args }));
      expect(h.protected).toBe(true);
      expect(h.clearable).toBe(false);
    }
    const self = classifyHolder(f({ pid: 42, args: "node server.js" }), { gatewayPid: 42 });
    expect(self.kind).toBe("gateway");
    expect(self.clearable).toBe(false);
  });

  it("classifies ollama, voice, comfyui and unknown processes", () => {
    expect(
      classifyHolder(f({ pid: 1, args: "/usr/local/lib/ollama/llama-server --model x" }), {
        ollamaModels: ["m:1"],
      }),
    ).toMatchObject({ kind: "ollama", label: "m:1", autoEligible: true });
    expect(
      classifyHolder(
        f({
          pid: 2,
          args: "/usr/bin/python3 /home/u/.infinibot/services/stt-gpu/server.py",
          unit: "infinibot-stt-gpu.service",
        }),
      ).kind,
    ).toBe("voice-stt");
    expect(
      classifyHolder(
        f({
          pid: 3,
          args: "/home/u/.infinibot/chatterbox/venv/bin/python -P /home/u/.infinibot/chatterbox/server.py",
        }),
      ).kind,
    ).toBe("voice-tts");
    expect(
      classifyHolder(
        f({ pid: 11, args: "/home/u/.infinibot/chatterbox/venv/bin/python /tmp/hog.py" }),
      ).kind,
    ).toBe("other");
    expect(classifyHolder(f({ pid: 4, args: "python main.py ComfyUI" })).autoEligible).toBe(false);
    const other = classifyHolder(f({ pid: 6, args: "/usr/bin/blender" }));
    expect(other).toMatchObject({ kind: "other", needsConfirm: true, clearable: false });
  });

  it("locks holders under a reservation or a bench process", () => {
    const r = classifyHolder(f({ pid: 7, args: "/x/basalt-bench --pack unc" }));
    expect(r.locked).toBe(true);
    const viaAncestor = classifyHolder(
      f({ pid: 8, args: "/usr/local/lib/ollama/llama-server", ancestors: [99] }),
      {
        reservations: [{ owner: "window", pid: 99 }],
      },
    );
    expect(viaAncestor.locked).toBe(true);
    expect(viaAncestor.clearable).toBe(false);
  });

  it("a busy registry runtime is locked", () => {
    const rt = new Map([
      ["ib-x.service", { runtimeId: "x", label: "X", unit: "ib-x.service", busy: true }],
    ]);
    const h = classifyHolder(f({ pid: 9, args: "/bin/engine", unit: "ib-x.service" }), {
      runtimes: rt,
    });
    expect(h).toMatchObject({ kind: "infinibot-runtime", locked: true, clearable: false });
  });

  it("parses the unit out of a cgroup path", () => {
    expect(
      unitFromCgroup(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/chatterbox-tts.service\n",
      ),
    ).toBe("chatterbox-tts.service");
  });
});

const holder = (
  o: Partial<GpuHolder> & { kind: GpuHolder["kind"]; pid: number; mb: number },
): GpuHolder => ({
  key: `${o.kind}:${o.pid}`,
  name: "p",
  label: `${o.kind}-${o.pid}`,
  kindLabel: o.kind,
  protected: false,
  locked: false,
  clearable: true,
  needsConfirm: false,
  autoEligible: o.kind === "ollama" || o.kind.startsWith("voice"),
  ...o,
});

describe("selectClearTargets", () => {
  const ollama = holder({ kind: "ollama", pid: 1, mb: 2302 });
  const stt = holder({ kind: "voice-stt", pid: 2, mb: 2870 });
  const tts = holder({ kind: "voice-tts", pid: 3, mb: 498 });
  const gw = holder({ kind: "gateway", pid: 4, mb: 388, protected: true, clearable: false });
  const desk = holder({ kind: "desktop", pid: 5, mb: 900, protected: true, clearable: false });
  const locked = holder({
    kind: "ollama",
    pid: 6,
    mb: 5000,
    locked: true,
    lockedBy: "bench",
    clearable: false,
  });
  const unknown = holder({ kind: "other", pid: 7, mb: 4000, needsConfirm: true, clearable: false });
  const all = [stt, ollama, tts, gw, desk, locked, unknown];

  it("frees the minimum, Ollama first", () => {
    const r = selectClearTargets(all, { shortfallMb: 350 });
    expect(r.picked.map((h) => h.kind)).toEqual(["ollama"]);
    expect(r.enough).toBe(true);
  });
  it("adds voice services only when Ollama is not enough", () => {
    const r = selectClearTargets(all, { shortfallMb: 4000 });
    expect(r.picked.map((h) => h.pid)).toContain(1);
    expect(r.picked.some((h) => h.kind.startsWith("voice"))).toBe(true);
  });
  it("never picks gateway, desktop, locked or unconfirmed unknown holders", () => {
    const r = selectClearTargets(all, { shortfallMb: 999_999 });
    const pids = r.picked.map((h) => h.pid);
    for (const bad of [4, 5, 6, 7]) expect(pids).not.toContain(bad);
    expect(r.enough).toBe(false);
  });
  it("explicit targets are filtered by the same safety rules", () => {
    const r = selectClearTargets(all, {
      targets: ["gateway:4", "desktop:5", "ollama:6", "other:7", "voice-tts:3"],
    });
    expect(r.picked.map((h) => h.pid)).toEqual([3]);
    expect(r.skipped.map((s) => s.key).sort()).toEqual([
      "desktop:5",
      "gateway:4",
      "ollama:6",
      "other:7",
    ]);
  });
  it("an unknown process needs an explicit per-pid confirm", () => {
    const r = selectClearTargets(all, { targets: ["other:7"], confirmPids: [7] });
    expect(r.picked.map((h) => h.pid)).toEqual([7]);
  });
  it("autoOnly keeps to idle Ollama + voice and never the runtime being started", () => {
    const comfy = holder({ kind: "comfyui", pid: 8, mb: 6000, autoEligible: false });
    const rt = holder({
      kind: "infinibot-runtime",
      pid: 9,
      mb: 20000,
      runtimeId: "basalt",
      autoEligible: false,
    });
    const r = selectClearTargets([comfy, rt, ollama], {
      shortfallMb: 100_000,
      autoOnly: true,
      keepRuntimeId: "basalt",
    });
    expect(r.picked.map((h) => h.pid)).toEqual([1]);
  });
});

describe("reservations", () => {
  it("ignores stale (past until / dead pid) reservations", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpures-"));
    fs.writeFileSync(path.join(dir, "a.json"), JSON.stringify({ owner: "old", until: 1 }));
    fs.writeFileSync(path.join(dir, "b.json"), JSON.stringify({ owner: "dead", pid: 2_999_999 }));
    fs.writeFileSync(
      path.join(dir, "c.json"),
      JSON.stringify({ owner: "live", pid: process.pid, until: Date.now() + 60_000 }),
    );
    expect(readReservations(Date.now(), dir).map((r) => r.owner)).toEqual(["live"]);
  });
});

function fakeDeps(state: { ollama: boolean; free: number }): RuntimeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    now: () => Date.now(),
    sleep: async () => undefined,
    exec: async (cmd, args) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      if (cmd === "nvidia-smi" && args.some((a) => a.includes("compute-apps")))
        return {
          code: 0,
          stderr: "",
          stdout: state.ollama
            ? "1333656, /usr/local/lib/ollama/llama-server, 2302\n900886, infinibot-gateway, 388\n"
            : "900886, infinibot-gateway, 388\n",
        };
      if (cmd === "nvidia-smi")
        return {
          code: 0,
          stderr: "",
          stdout: `GPU, 32768, ${32768 - state.free}, ${state.free}\n`,
        };
      if (cmd === "ps")
        return {
          code: 0,
          stderr: "",
          stdout: "1333656 1 /usr/local/lib/ollama/llama-server --x\n900886 1 infinibot-gateway\n",
        };
      return { code: 0, stderr: "", stdout: "" };
    },
    fetch: (async (url: string, init?: { method?: string; body?: string }) => {
      if (String(url).endsWith("/api/ps"))
        return new Response(
          JSON.stringify({
            models: state.ollama ? [{ name: "huihui:q", size_vram: 2302 * 1048576, size: 1 }] : [],
          }),
        );
      if (String(url).endsWith("/api/generate")) {
        if (JSON.parse(init?.body ?? "{}").keep_alive === 0) {
          state.ollama = false;
          state.free += 2302;
        }
        return new Response("{}");
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch,
  };
}

describe("clearGpu", () => {
  it("unloads the idle Ollama model, leaves the gateway, and measures the gain", async () => {
    const state = { ollama: true, free: 24225 };
    const deps = fakeDeps(state);
    const res = await clearGpu({
      deps,
      shortfallMb: 351,
      settleMs: 100,
      reservations: undefined,
    } as never);
    expect(res.cleared.map((c) => c.kind)).toEqual(["ollama"]);
    expect(res.cleared[0]!.ok).toBe(true);
    expect(res.freeMbAfter).toBe(24225 + 2302);
    expect(deps.calls.join("\n")).not.toMatch(/kill|systemctl/);
  });
  it("refuses entirely while the GPU is reserved", async () => {
    const state = { ollama: true, free: 100 };
    const snap = await snapshotGpu({
      deps: fakeDeps(state),
      reservations: [
        { owner: "uncensored-pack test window", all: true, until: Date.now() + 600_000 },
      ],
    });
    const res = await clearGpu({ deps: fakeDeps(state), snapshot: snap, shortfallMb: 500 });
    expect(res.ok).toBe(false);
    expect(res.cleared).toEqual([]);
    expect(res.message).toMatch(/reserved by uncensored-pack test window/);
  });
});
