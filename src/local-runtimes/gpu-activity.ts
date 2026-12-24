/**
 * "Is a local LLM using the GPU right now?" — the signal behind the control
 * UI's `auto` GPU mode. When a local model server (llama.cpp, vLLM, Ollama) is
 * loaded or loading, every MB the browser's GPU process holds is context the
 * model can't use, so the UI drops to `low` until it goes away.
 *
 * Sources (all cheap, read-only, never start/stop anything):
 *   - HTTP health probes of the known local servers (llama.cpp :8090/:8091,
 *     vLLM :8010, the registry's systemd runtimes). 200 = active, 503 = loading.
 *   - Ollama `GET /api/ps` — a model with `size_vram > 0` is GPU-resident.
 *   - `nvidia-smi --query-compute-apps` — an LLM server process holding VRAM.
 *   - The runtime manager's in-flight swap (a model is being loaded).
 *
 * The gateway polls on a slow timer and broadcasts `localRuntimes.gpuActivity`
 * only when the answer changes; clients also read it once via the RPC.
 */

import { createSubsystemLogger } from "../logging/subsystem.js";
import { realDeps, type RuntimeDeps } from "./drivers.js";
import { DEFAULT_OLLAMA_URL } from "./registry.js";

const log = createSubsystemLogger("gpu-activity");

export const GPU_ACTIVITY_EVENT = "localRuntimes.gpuActivity";

export type GpuActivityRuntime = {
  id: string;
  label: string;
  state: "active" | "loading";
  vramMb?: number;
  source: "health" | "ollama" | "nvidia-smi" | "manager";
};

export type GpuActivity = {
  /** A local model is resident on the GPU (or loading). Drives auto → low. */
  active: boolean;
  /** At least one runtime is still loading weights. */
  loading: boolean;
  runtimes: GpuActivityRuntime[];
  checkedAt: number;
};

export type HealthProbe = { id: string; label: string; url: string };

export type HealthResult = HealthProbe & { status: number | null };

export type ComputeApp = { pid: number; name: string; usedMb: number };

export type OllamaModel = { name: string; sizeVramMb: number };

/** Default local LLM endpoints on this box (llama.cpp orchestrator/worker, vLLM). */
export const DEFAULT_HEALTH_PROBES: HealthProbe[] = [
  { id: "llamacpp-orchestrator", label: "llama.cpp (:8090)", url: "http://127.0.0.1:8090/health" },
  { id: "llamacpp-worker", label: "llama.cpp (:8091)", url: "http://127.0.0.1:8091/health" },
  { id: "vllm-qwen", label: "vLLM (:8010)", url: "http://127.0.0.1:8010/health" },
];

/** Process names that are local LLM servers (not the desktop compositor etc.). */
const LLM_PROCESS_RE =
  /(llama-server|llama\.cpp|vllm|ollama|sglang|text-generation|tabbyapi|exllama|koboldcpp|lmstudio|lms\b)/i;

/** Ignore tiny CUDA contexts (a probe process, nvidia-smi itself). */
const MIN_PROCESS_MB = 256;

/** Pure: fold the probe results into one answer. Order-stable for change detection. */
export function resolveGpuActivity(input: {
  health?: HealthResult[];
  ollama?: OllamaModel[] | null;
  computeApps?: ComputeApp[] | null;
  managerSwap?: { target: string; label?: string } | null;
  now?: number;
}): GpuActivity {
  const runtimes: GpuActivityRuntime[] = [];
  const seen = new Set<string>();
  const add = (r: GpuActivityRuntime) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    runtimes.push(r);
  };
  for (const h of input.health ?? []) {
    if (h.status === null) continue;
    if (h.status >= 200 && h.status < 300) {
      add({ id: h.id, label: h.label, state: "active", source: "health" });
    } else if (h.status === 503) {
      // llama.cpp answers 503 {"error":"Loading model"} while weights load.
      add({ id: h.id, label: h.label, state: "loading", source: "health" });
    }
  }
  const ollamaGpu = (input.ollama ?? []).filter((m) => m.sizeVramMb > 0);
  if (ollamaGpu.length > 0) {
    add({
      id: "ollama",
      label: `Ollama (${ollamaGpu.map((m) => m.name).join(", ")})`,
      state: "active",
      vramMb: ollamaGpu.reduce((s, m) => s + m.sizeVramMb, 0),
      source: "ollama",
    });
  }
  if (input.managerSwap?.target) {
    add({
      id: input.managerSwap.target,
      label: input.managerSwap.label ?? input.managerSwap.target,
      state: "loading",
      source: "manager",
    });
  }
  for (const app of input.computeApps ?? []) {
    if (app.usedMb < MIN_PROCESS_MB || !LLM_PROCESS_RE.test(app.name)) continue;
    const base = app.name.split("/").pop() ?? app.name;
    // Attach VRAM to a runtime we already know from a probe instead of duplicating it.
    const kind = /llama/i.test(base)
      ? "llama"
      : /vllm/i.test(base)
        ? "vllm"
        : /ollama/i.test(base)
          ? "ollama"
          : "";
    const known = runtimes.find((r) => kind && r.id.toLowerCase().includes(kind));
    if (known) {
      known.vramMb = (known.vramMb ?? 0) + app.usedMb;
      continue;
    }
    add({
      id: `pid-${app.pid}`,
      label: base,
      state: "active",
      vramMb: app.usedMb,
      source: "nvidia-smi",
    });
  }
  runtimes.sort((a, b) => a.id.localeCompare(b.id));
  return {
    active: runtimes.length > 0,
    loading: runtimes.some((r) => r.state === "loading"),
    runtimes,
    checkedAt: input.now ?? Date.now(),
  };
}

/** Stable key so a VRAM wobble of a few MB doesn't re-broadcast. */
export function gpuActivityKey(a: GpuActivity): string {
  return JSON.stringify([a.active, a.loading, a.runtimes.map((r) => `${r.id}:${r.state}`)]);
}

export function parseComputeApps(stdout: string): ComputeApp[] {
  const out: ComputeApp[] = [];
  for (const line of stdout.split("\n")) {
    const parts = line.split(",").map((s) => s.trim());
    if (parts.length < 3) continue;
    const pid = Number.parseInt(parts[0] ?? "", 10);
    const usedMb = Number.parseInt(parts[parts.length - 1] ?? "", 10);
    const name = parts.slice(1, -1).join(",");
    if (!Number.isFinite(pid) || !Number.isFinite(usedMb)) continue;
    out.push({ pid, name, usedMb });
  }
  return out;
}

export type GpuActivityProbeOptions = {
  deps?: RuntimeDeps;
  probes?: HealthProbe[];
  ollamaUrl?: string;
  managerSwap?: () => { target: string; label?: string } | null;
};

async function probeHealth(deps: RuntimeDeps, p: HealthProbe): Promise<HealthResult> {
  try {
    const res = await deps.fetch(p.url, { signal: AbortSignal.timeout(1500) });
    // Drain so the socket is released promptly.
    await res.arrayBuffer().catch(() => undefined);
    return { ...p, status: res.status };
  } catch {
    return { ...p, status: null };
  }
}

async function probeOllama(deps: RuntimeDeps, base: string): Promise<OllamaModel[] | null> {
  try {
    // GET only — never the DELETE form (it can deadlock the Ollama server).
    const res = await deps.fetch(`${base.replace(/\/$/, "")}/api/ps`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      models?: Array<{ name?: string; model?: string; size_vram?: number }>;
    };
    return (body.models ?? []).map((m) => ({
      name: String(m.name ?? m.model ?? ""),
      sizeVramMb: Math.round((m.size_vram ?? 0) / (1024 * 1024)),
    }));
  } catch {
    return null;
  }
}

async function probeComputeApps(deps: RuntimeDeps): Promise<ComputeApp[] | null> {
  try {
    const r = await deps.exec(
      "nvidia-smi",
      ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"],
      { timeoutMs: 4000 },
    );
    return r.code === 0 ? parseComputeApps(r.stdout) : null;
  } catch {
    return null;
  }
}

function extraProbesFromEnv(): HealthProbe[] {
  const raw = process.env.INFINIBOT_LOCAL_LLM_PROBE_URLS?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//.test(u))
    .map((url) => ({ id: url, label: url.replace(/^https?:\/\//, ""), url }));
}

export async function probeGpuActivity(opts: GpuActivityProbeOptions = {}): Promise<GpuActivity> {
  const deps = opts.deps ?? realDeps();
  const probes = [...(opts.probes ?? DEFAULT_HEALTH_PROBES), ...extraProbesFromEnv()];
  const [health, ollama, computeApps] = await Promise.all([
    Promise.all(probes.map((p) => probeHealth(deps, p))),
    probeOllama(deps, opts.ollamaUrl ?? process.env.OLLAMA_HOST_URL ?? DEFAULT_OLLAMA_URL),
    probeComputeApps(deps),
  ]);
  let managerSwap: { target: string; label?: string } | null = null;
  try {
    managerSwap = opts.managerSwap?.() ?? null;
  } catch {
    managerSwap = null;
  }
  return resolveGpuActivity({ health, ollama, computeApps, managerSwap, now: deps.now() });
}

// ── gateway watcher ─────────────────────────────────────────────────────

type Broadcast = (event: string, payload: unknown) => void;

let last: GpuActivity | null = null;
let lastKey = "";
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<GpuActivity> | null = null;
let watcherOpts: GpuActivityProbeOptions = {};

/** Latest answer (probing now when none is cached or it is older than maxAgeMs). */
export async function getGpuActivity(maxAgeMs = 10_000): Promise<GpuActivity> {
  if (last && Date.now() - last.checkedAt < maxAgeMs) return last;
  return refresh(null);
}

async function refresh(broadcast: Broadcast | null): Promise<GpuActivity> {
  inflight ??= probeGpuActivity(watcherOpts).finally(() => {
    inflight = null;
  });
  const next = await inflight;
  last = next;
  const key = gpuActivityKey(next);
  if (key !== lastKey) {
    const first = lastKey === "";
    lastKey = key;
    if (!first)
      log.info(
        `local GPU activity: ${next.active ? next.runtimes.map((r) => `${r.label}=${r.state}`).join(", ") : "none"}`,
      );
    broadcast?.(GPU_ACTIVITY_EVENT, next);
  }
  return next;
}

export function startGpuActivityWatcher(
  broadcast: Broadcast,
  opts: GpuActivityProbeOptions & { intervalMs?: number } = {},
): () => void {
  stopGpuActivityWatcher();
  watcherOpts = opts;
  const tick = () =>
    void refresh(broadcast).catch((err) => log.warn(`gpu activity probe failed: ${String(err)}`));
  tick();
  timer = setInterval(tick, opts.intervalMs ?? 15_000);
  timer.unref?.();
  return stopGpuActivityWatcher;
}

export function stopGpuActivityWatcher(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Test seam. */
export function resetGpuActivityForTest(): void {
  stopGpuActivityWatcher();
  last = null;
  lastKey = "";
  inflight = null;
  watcherOpts = {};
}
