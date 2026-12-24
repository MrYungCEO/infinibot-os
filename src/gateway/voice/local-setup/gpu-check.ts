/**
 * GPU + memory check for local voice.
 *
 * Speech-to-text on the graphics card fails with "CUDA failed with error out
 * of memory" when another job (an image/video render, a local LLM, a second
 * voice stack) holds the GPU memory. Instead of a bare 500 we say WHICH
 * process holds it and offer the two ways out: run speech-to-text on the
 * processor, or load a smaller model.
 *
 * Everything that touches the host is injected (`exec`, `readFile`) so the
 * parsing and the decision are unit-tested without a GPU.
 */

import * as fs from "node:fs";
import * as os from "node:os";

import type { Exec } from "./detect.js";

export interface GpuProcess {
  pid: number;
  /** Executable path or name nvidia-smi reports. */
  name: string;
  usedMb: number;
  /** Docker container name when the process runs inside one. */
  container?: string;
  /** Plain label for the UI: "infinibot-speaches (Docker)" / "ollama". */
  label: string;
}

export interface GpuReport {
  available: boolean;
  name?: string;
  usedMb?: number;
  totalMb?: number;
  freeMb?: number;
  /** Biggest holders first. */
  processes: GpuProcess[];
  /** Free memory below what a speech model needs. */
  busy: boolean;
}

export interface RamReport {
  totalGb: number;
  freeGb: number;
  /** Too little free memory to load a speech model comfortably. */
  low: boolean;
}

export interface GpuFix {
  id: "cpu" | "smaller-model" | "retry";
  label: string;
  detail: string;
}

/** GPU memory (MB) the speech-to-text model needs to load safely. */
export const STT_GPU_HEADROOM_MB = 2000;
/** Smaller Whisper model offered when the GPU is tight (≈0.5 GB vs ≈1.6 GB). */
export const SMALLER_STT_MODEL = "Systran/faster-whisper-small";
/** Free RAM (GB) below which loading a model on the processor is risky. */
export const LOW_RAM_GB = 1.5;

/** True when an error text is the GPU running out of memory. */
export function isGpuOutOfMemory(text: string | null | undefined): boolean {
  if (!text) return false;
  return /cuda[^\n]{0,60}out of memory|out of memory[^\n]{0,40}cuda|cudaErrorMemoryAllocation|CUBLAS_STATUS_ALLOC_FAILED|torch\.cuda\.OutOfMemoryError|failed to allocate[^\n]{0,40}(gpu|device) memory/i.test(
    text,
  );
}

/** `nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader,nounits` */
export function parseGpuSummary(
  stdout: string,
): { name: string; usedMb: number; totalMb: number } | null {
  const line = stdout.split(/\r?\n/).find((l) => l.trim());
  if (!line) return null;
  const parts = line.split(",").map((s) => s.trim());
  if (parts.length < 3) return null;
  const usedMb = Number(parts[1]);
  const totalMb = Number(parts[2]);
  if (!Number.isFinite(usedMb) || !Number.isFinite(totalMb)) return null;
  return { name: parts[0]!, usedMb, totalMb };
}

/** `nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader,nounits` */
export function parseGpuProcesses(stdout: string): Array<Omit<GpuProcess, "label">> {
  const out: Array<Omit<GpuProcess, "label">> = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // The process name can itself contain commas (Chrome's flags): pid first, memory last.
    const first = line.indexOf(",");
    const last = line.lastIndexOf(",");
    if (first < 0 || last <= first) continue;
    const pid = Number(line.slice(0, first).trim());
    const usedMb = Number(
      line
        .slice(last + 1)
        .trim()
        .replace(/\s*MiB$/i, ""),
    );
    if (!Number.isInteger(pid) || !Number.isFinite(usedMb)) continue;
    out.push({ pid, name: line.slice(first + 1, last).trim(), usedMb });
  }
  return out;
}

/** Docker container id from /proc/<pid>/cgroup (cgroup v1 and v2 layouts). */
export function containerIdFromCgroup(cgroup: string): string | null {
  const m =
    /docker-([0-9a-f]{12,64})\.scope/.exec(cgroup) ??
    /\/docker\/([0-9a-f]{12,64})/.exec(cgroup) ??
    /\/containerd\/[^\n]*?([0-9a-f]{64})/.exec(cgroup);
  return m ? m[1]! : null;
}

/** Short, recognisable name for a process path ("/usr/local/lib/ollama/llama-server" → "ollama"). */
export function processLabel(name: string): string {
  const exe = name.split(/\s+--?/)[0]!.trim();
  if (/ollama/i.test(exe)) return "Ollama (local AI model)";
  if (/comfyui/i.test(exe)) return "ComfyUI (image/video generation)";
  if (/speaches/i.test(exe)) return "a speech-to-text server (Speaches)";
  if (/chrome|chromium/i.test(exe)) return "Chrome";
  const base = exe.split(/[\\/]/).pop() || exe;
  return base || `process ${name}`;
}

export interface GpuCheckDeps {
  exec: Exec;
  readFile: (p: string) => string | null;
  totalmem: () => number;
  freemem: () => number;
}

export function realGpuCheckDeps(exec: Exec): GpuCheckDeps {
  return {
    exec,
    readFile: (p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
    totalmem: () => os.totalmem(),
    freemem: () => os.freemem(),
  };
}

export function checkRam(deps: Pick<GpuCheckDeps, "totalmem" | "freemem">): RamReport {
  const gb = (b: number) => Math.round((b / 1024 ** 3) * 10) / 10;
  const freeGb = gb(deps.freemem());
  return { totalGb: gb(deps.totalmem()), freeGb, low: freeGb < LOW_RAM_GB };
}

/** Read the GPU, who holds its memory and (for containers) which container. */
export async function checkGpu(deps: GpuCheckDeps, dockerCli = "docker"): Promise<GpuReport> {
  const summary = await deps.exec(
    "nvidia-smi",
    ["--query-gpu=name,memory.used,memory.total", "--format=csv,noheader,nounits"],
    { timeoutMs: 6000 },
  );
  const s = summary.ok ? parseGpuSummary(summary.stdout) : null;
  if (!s) return { available: false, processes: [], busy: false };
  const apps = await deps.exec(
    "nvidia-smi",
    ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"],
    { timeoutMs: 6000 },
  );
  const procs = apps.ok ? parseGpuProcesses(apps.stdout) : [];
  // Container ids → names, one `docker ps` for all of them.
  const ids = new Map<number, string>();
  for (const p of procs) {
    const id = containerIdFromCgroup(deps.readFile(`/proc/${p.pid}/cgroup`) ?? "");
    if (id) ids.set(p.pid, id);
  }
  const names = new Map<string, string>();
  if (ids.size > 0) {
    const ps = await deps.exec(dockerCli, ["ps", "--no-trunc", "--format", "{{.ID}} {{.Names}}"], {
      timeoutMs: 6000,
    });
    if (ps.ok) {
      for (const line of ps.stdout.split(/\r?\n/)) {
        const [id, name] = line.trim().split(/\s+/);
        if (id && name) names.set(id, name);
      }
    }
  }
  const processes: GpuProcess[] = procs
    .map((p) => {
      const id = ids.get(p.pid);
      const container = id
        ? ([...names.entries()].find(([full]) => full.startsWith(id) || id.startsWith(full))?.[1] ??
          undefined)
        : undefined;
      return {
        ...p,
        ...(container ? { container } : {}),
        label: container ? `${container} (Docker)` : processLabel(p.name),
      };
    })
    .sort((a, b) => b.usedMb - a.usedMb);
  const freeMb = s.totalMb - s.usedMb;
  return {
    available: true,
    name: s.name,
    usedMb: s.usedMb,
    totalMb: s.totalMb,
    freeMb,
    processes,
    busy: freeMb < STT_GPU_HEADROOM_MB,
  };
}

/**
 * The plain-English explanation + choices when speech-to-text hit a full GPU.
 * `ownContainer` is the speech container itself, which is not "someone else".
 */
export function explainGpuBusy(
  gpu: GpuReport,
  ownContainer?: string | null,
): { message: string; holders: GpuProcess[]; fixes: GpuFix[] } {
  const holders = gpu.processes.filter((p) => !ownContainer || p.container !== ownContainer);
  const top = holders.slice(0, 3).map((p) => `${p.label} (${fmtMb(p.usedMb)})`);
  const mem =
    gpu.available && gpu.totalMb
      ? ` ${fmtMb(gpu.usedMb ?? 0)} of ${fmtMb(gpu.totalMb)} is in use.`
      : "";
  const who = top.length ? ` It is being used by ${joinList(top)}.` : "";
  return {
    message: `Your graphics card ran out of memory for speech-to-text.${mem}${who}`,
    holders,
    fixes: [
      {
        id: "cpu",
        label: "Use the processor instead",
        detail:
          "Speech-to-text runs on the processor with the built-in engine. A little slower, never blocked by the graphics card.",
      },
      {
        id: "smaller-model",
        label: "Use a smaller speech model",
        detail: `Switches to ${SMALLER_STT_MODEL} (about 0.5 GB of graphics memory instead of 1.6 GB).`,
      },
      {
        id: "retry",
        label: "Try again",
        detail: "Works once the other job finishes and frees the graphics card.",
      },
    ],
  };
}

function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
