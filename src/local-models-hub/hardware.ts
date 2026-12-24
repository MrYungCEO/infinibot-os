/**
 * GPU / RAM / disk detection for the Local Models hub.
 * NVIDIA: nvidia-smi (Linux + Windows). Windows other vendors: DXGI adapter
 * memory via PowerShell CIM. macOS: Metal unified memory (system_profiler).
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

export type GpuDevice = {
  name: string;
  vendor: "nvidia" | "amd" | "intel" | "apple" | "unknown";
  vramMb: number;
  freeMb?: number;
  /** NVIDIA compute capability ("12.0" on Blackwell RTX 50xx), when nvidia-smi reports it. */
  computeCap?: string;
  /** Apple / iGPU share system memory. */
  unified?: boolean;
  source: "nvidia-smi" | "dxgi" | "metal" | "none";
};

export type Hardware = {
  gpus: GpuDevice[];
  /** Largest card, the one picks are made for. */
  primary: GpuDevice | null;
  vramClassGb: number;
  ramMb: number;
  freeRamMb: number;
  disk: { path: string; freeMb: number; totalMb: number };
  platform: NodeJS.Platform;
  arch: string;
};

export type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;

export const realExec: Exec = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true }, (err, stdout) => {
      resolve({ code: err ? 1 : 0, stdout: String(stdout ?? "") });
    });
  });

export const VRAM_CLASSES = [8, 12, 16, 24, 32] as const;

/** Snap a card to the published-number class at or below it (a 10 GB card reads as 8). */
export function vramClassOf(vramMb: number): number {
  const gb = vramMb / 1024;
  let best: number = VRAM_CLASSES[0];
  for (const c of VRAM_CLASSES) if (gb >= c - 0.75) best = c;
  return gb < 6 ? 0 : best;
}

function vendorOf(name: string): GpuDevice["vendor"] {
  const n = name.toLowerCase();
  if (n.includes("nvidia") || n.includes("geforce") || n.includes("rtx")) return "nvidia";
  if (n.includes("amd") || n.includes("radeon")) return "amd";
  if (n.includes("intel") || n.includes("arc")) return "intel";
  if (n.includes("apple")) return "apple";
  return "unknown";
}

export function parseNvidiaSmi(csv: string): GpuDevice[] {
  return csv
    .split("\n")
    .map((l) => l.split(",").map((s) => s.trim()))
    .filter((p) => p.length >= 3 && p[0] && Number.isFinite(Number(p[1])))
    .map((p) => ({
      name: p[0],
      vendor: "nvidia" as const,
      vramMb: Number(p[1]),
      freeMb: Number(p[2]),
      ...(p[3] && /^\d+\.\d+$/.test(p[3]) ? { computeCap: p[3] } : {}),
      source: "nvidia-smi" as const,
    }));
}

/**
 * Basalt's cards: NVIDIA Blackwell (sm_120 / sm_121). Without a compute
 * capability (old nvidia-smi) fall back to the RTX 50 / RTX PRO Blackwell names.
 */
export function isBlackwell(
  g: Pick<GpuDevice, "vendor" | "name" | "computeCap"> | null | undefined,
): boolean {
  if (!g || g.vendor !== "nvidia") return false;
  if (g.computeCap) return /^12\.[01]$/.test(g.computeCap);
  return /\bRTX\s*50\d0|\bRTX PRO \d{4} Blackwell|\bGB10\b|DGX Spark/i.test(g.name);
}

/** PowerShell JSON of Win32_VideoController (AdapterRAM caps at 4 GB, so prefer qwMemorySize). */
export function parseDxgi(json: string): GpuDevice[] {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return [];
  }
  const list = (Array.isArray(rows) ? rows : [rows]) as Array<{ Name?: string; Bytes?: number }>;
  return list
    .filter((r) => r?.Name && Number(r.Bytes) > 0)
    .map((r) => ({
      name: String(r.Name),
      vendor: vendorOf(String(r.Name)),
      vramMb: Math.round(Number(r.Bytes) / 1048576),
      source: "dxgi" as const,
    }));
}

const DXGI_PS =
  "$o=@();Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | " +
  "Where-Object {$_.'HardwareInformation.qwMemorySize'} | ForEach-Object {$o+=[pscustomobject]@{Name=$_.DriverDesc;Bytes=[int64]$_.'HardwareInformation.qwMemorySize'}};$o|ConvertTo-Json -Compress";

async function detectGpus(exec: Exec, platform: NodeJS.Platform): Promise<GpuDevice[]> {
  // compute_cap needs a 2021+ driver; ask without it when the field is unknown.
  for (const fields of [
    "name,memory.total,memory.free,compute_cap",
    "name,memory.total,memory.free",
  ]) {
    const smi = await exec("nvidia-smi", [
      `--query-gpu=${fields}`,
      "--format=csv,noheader,nounits",
    ]);
    if (smi.code === 0) {
      const g = parseNvidiaSmi(smi.stdout);
      if (g.length) return g;
    }
  }
  if (platform === "win32") {
    const r = await exec("powershell", ["-NoProfile", "-Command", DXGI_PS]);
    if (r.code === 0) return parseDxgi(r.stdout);
  }
  if (platform === "darwin" && os.arch() === "arm64") {
    // Metal can wire roughly 75% of unified memory to the GPU by default.
    const ram = Math.round(os.totalmem() / 1048576);
    return [
      {
        name: "Apple Silicon GPU",
        vendor: "apple",
        vramMb: Math.round(ram * 0.75),
        unified: true,
        source: "metal",
      },
    ];
  }
  return [];
}

export function diskFree(p: string): { path: string; freeMb: number; totalMb: number } {
  try {
    const s = fs.statfsSync(p);
    return {
      path: p,
      freeMb: Math.round((s.bavail * s.bsize) / 1048576),
      totalMb: Math.round((s.blocks * s.bsize) / 1048576),
    };
  } catch {
    return { path: p, freeMb: 0, totalMb: 0 };
  }
}

let cached: { at: number; hw: Hardware } | null = null;

export async function detectHardware(opts?: {
  exec?: Exec;
  modelsDir?: string;
  fresh?: boolean;
}): Promise<Hardware> {
  if (!opts?.fresh && !opts?.exec && cached && Date.now() - cached.at < 15_000) return cached.hw;
  const platform = process.platform;
  const gpus = await detectGpus(opts?.exec ?? realExec, platform);
  const primary = gpus.reduce<GpuDevice | null>(
    (a, g) => (!a || g.vramMb > a.vramMb ? g : a),
    null,
  );
  const dir = opts?.modelsDir ?? os.homedir();
  const hw: Hardware = {
    gpus,
    primary,
    vramClassGb: primary ? vramClassOf(primary.vramMb) : 0,
    ramMb: Math.round(os.totalmem() / 1048576),
    freeRamMb: Math.round(os.freemem() / 1048576),
    disk: diskFree(fs.existsSync(dir) ? dir : os.homedir()),
    platform,
    arch: os.arch(),
  };
  if (!opts?.exec) cached = { at: Date.now(), hw };
  return hw;
}
