/**
 * Standard capability probe (federation multi-device, 2026-12-06).
 *
 * One report shape for every node. Every entry says HOW it was verified:
 *   - "ready"      → a real check succeeded (HTTP answered, binary ran, GPU queried)
 *   - "installed"  → files/binary found but the service is not answering
 *   - "configured" → a cloud provider key/config is present (not probed — honest label)
 *   - "missing"    → nothing found; `setup` tells the user how to add it
 *   - "error"      → the check itself failed unexpectedly / resource too low
 *
 * Pure orchestration over injectable runners so tests never touch the host.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CAPABILITY_REPORT_SCHEMA = 1 as const;

export type CapabilityStatus = "ready" | "installed" | "configured" | "missing" | "error";
export type CapabilityCategory =
  | "system"
  | "gpu"
  | "coder"
  | "image"
  | "video"
  | "voice"
  | "llm"
  | "browser"
  | "network";
export type CapabilityVerifier = "http" | "exec" | "fs" | "os" | "config";

export interface CapabilitySetupHint {
  summary: string;
  steps: string[];
}

export interface CapabilityEntry {
  id: string;
  category: CapabilityCategory;
  label: string;
  status: CapabilityStatus;
  verifiedBy: CapabilityVerifier;
  detail?: string;
  version?: string;
  endpoint?: string;
  durationMs: number;
  setup?: CapabilitySetupHint;
}

export interface GpuInfo {
  name: string;
  vramMB: number;
  vramFreeMB: number;
  utilPct: number;
}

export interface CapabilityReport {
  schema: typeof CAPABILITY_REPORT_SCHEMA;
  hostname: string;
  platform: string;
  arch: string;
  osRelease: string;
  cpu: { model: string; cores: number; loadPct: number };
  memory: { totalMB: number; freeMB: number; usedPct: number };
  disk: { path: string; totalGB: number; freeGB: number; usedPct: number } | null;
  gpus: GpuInfo[];
  entries: CapabilityEntry[];
  /** ids whose status is "ready" — the scheduler matches on these. */
  ready: string[];
  probedAt: number;
  durationMs: number;
}

export interface ProbeRunners {
  exec(cmd: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string }>;
  http(url: string, timeoutMs: number): Promise<{ ok: boolean; status: number; body: string }>;
  exists(p: string): boolean;
  readdir(p: string): string[];
  statfs(p: string): { totalBytes: number; freeBytes: number } | null;
  env: Record<string, string | undefined>;
  now(): number;
  os: {
    hostname(): string;
    platform(): string;
    arch(): string;
    release(): string;
    cpus(): { model: string }[];
    loadavg(): number[];
    totalmem(): number;
    freemem(): number;
    homedir(): string;
  };
}

export const defaultProbeRunners: ProbeRunners = {
  exec(cmd, args, timeoutMs) {
    return new Promise((resolve) => {
      try {
        execFile(
          cmd,
          args,
          { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout, stderr) => {
            const out = `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`;
            resolve({ ok: !err, stdout: out });
          },
        );
      } catch {
        resolve({ ok: false, stdout: "" });
      }
    });
  },
  async http(url, timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      const body = (await res.text()).slice(0, 64 * 1024);
      return { ok: res.ok, status: res.status, body };
    } catch {
      return { ok: false, status: 0, body: "" };
    }
  },
  exists: (p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  },
  readdir: (p) => {
    try {
      return fs.readdirSync(p);
    } catch {
      return [];
    }
  },
  statfs: (p) => {
    try {
      const s = fs.statfsSync(p);
      return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
    } catch {
      return null;
    }
  },
  env: process.env,
  now: () => Date.now(),
  os,
};

export interface ProbeOptions {
  runners?: Partial<ProbeRunners>;
  /** Directory whose filesystem is measured for free disk (default: home). */
  diskPath?: string;
  /** Minimum free disk (GB) before system.disk is flagged "error". */
  minFreeDiskGB?: number;
  /** Per-check timeout. */
  timeoutMs?: number;
}

const CODER_CLIS: { id: string; bin: string; label: string; install: string }[] = [
  {
    id: "coder.claude",
    bin: "claude",
    label: "Claude Code CLI",
    install: "npm i -g @anthropic-ai/claude-code && claude login",
  },
  {
    id: "coder.codex",
    bin: "codex",
    label: "Codex CLI",
    install: "npm i -g @openai/codex && codex login",
  },
  {
    id: "coder.opencode",
    bin: "opencode",
    label: "OpenCode CLI",
    install: "curl -fsSL https://opencode.ai/install | bash",
  },
  {
    id: "coder.gemini",
    bin: "gemini",
    label: "Gemini CLI",
    install: "npm i -g @google/gemini-cli",
  },
];

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 120);
}

function parseVersion(s: string): string | undefined {
  const m = s.match(/(\d+\.\d+(?:\.\d+)?(?:[-+.][\w.]+)?)/);
  return m?.[1];
}

/** Parse `nvidia-smi --query-gpu=name,memory.total,memory.free,utilization.gpu --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(out: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const line of out.split(/\r?\n/)) {
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length < 4) continue;
    const [name, total, free, util] = parts;
    const vramMB = Number(total);
    if (!name || !Number.isFinite(vramMB)) continue;
    gpus.push({
      name,
      vramMB,
      vramFreeMB: Number(free) || 0,
      utilPct: Number(util) || 0,
    });
  }
  return gpus;
}

/** Endpoints: env overrides (comma lists allowed) then well-known local defaults. */
function endpoints(env: ProbeRunners["env"], key: string, defaults: string[]): string[] {
  const raw = env[key];
  const list = raw
    ? raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return [...list, ...defaults].map((u) => u.replace(/\/+$/, ""));
}

function comfyDirs(r: ProbeRunners): string[] {
  const home = r.os.homedir();
  const fromEnv = r.env.INFINIBOT_COMFYUI_DIR ? [r.env.INFINIBOT_COMFYUI_DIR] : [];
  return [
    ...fromEnv,
    path.join(home, "ComfyUI"),
    path.join(home, "Desktop", "ComfyUI"),
    path.join(home, "comfy", "ComfyUI"),
    "/opt/ComfyUI",
    "C:\\ComfyUI",
    "D:\\ComfyUI",
  ].filter((d) => r.exists(path.join(d, "main.py")));
}

function findModels(r: ProbeRunners, dirs: string[], sub: string[], re: RegExp): string[] {
  const hits: string[] = [];
  for (const d of dirs) {
    for (const s of sub) {
      for (const f of r.readdir(path.join(d, "models", s))) {
        if (re.test(f)) hits.push(`${s}/${f}`);
      }
    }
  }
  return hits;
}

type Timed = Omit<CapabilityEntry, "durationMs">;

async function timed(r: ProbeRunners, fn: () => Promise<Timed>): Promise<CapabilityEntry> {
  const t0 = r.now();
  try {
    const e = await fn();
    return { ...e, durationMs: r.now() - t0 };
  } catch (err) {
    return {
      id: "probe.error",
      category: "system",
      label: "probe",
      status: "error",
      verifiedBy: "os",
      detail: err instanceof Error ? err.message : String(err),
      durationMs: r.now() - t0,
    };
  }
}

/** Run the full standard probe. Never throws. */
export async function probeCapabilities(opts: ProbeOptions = {}): Promise<CapabilityReport> {
  const r: ProbeRunners = { ...defaultProbeRunners, ...opts.runners } as ProbeRunners;
  const t = opts.timeoutMs ?? 4000;
  const t0 = r.now();
  const env = r.env;

  // ── system facts (os module, always present) ──
  const cpus = r.os.cpus();
  const cores = cpus.length || 1;
  const loadPct = Math.min(100, Math.round(((r.os.loadavg()[0] ?? 0) / cores) * 100));
  const totalMB = Math.round(r.os.totalmem() / 1048576);
  const freeMB = Math.round(r.os.freemem() / 1048576);
  const diskPath = opts.diskPath ?? r.os.homedir();
  const fsInfo = r.statfs(diskPath);
  const disk = fsInfo
    ? {
        path: diskPath,
        totalGB: Math.round(fsInfo.totalBytes / 1e9),
        freeGB: Math.round(fsInfo.freeBytes / 1e9),
        usedPct: fsInfo.totalBytes
          ? Math.round((1 - fsInfo.freeBytes / fsInfo.totalBytes) * 100)
          : 0,
      }
    : null;
  const minFree = opts.minFreeDiskGB ?? 15;

  const comfyInstalls = comfyDirs(r);

  const checks: Promise<CapabilityEntry>[] = [];

  checks.push(
    timed(r, async () => ({
      id: "system.disk",
      category: "system",
      label: "Free disk",
      status: !disk ? "error" : disk.freeGB < minFree ? "error" : "ready",
      verifiedBy: "os",
      detail: disk
        ? `${disk.freeGB} GB free of ${disk.totalGB} GB (${disk.path})`
        : "statfs failed",
      setup:
        disk && disk.freeGB < minFree
          ? {
              summary: `Free disk below ${minFree} GB`,
              steps: ["Free space before assigning repo/media work to this device"],
            }
          : undefined,
    })),
  );

  checks.push(
    timed(r, async () => {
      const res = await r.exec("git", ["--version"], t);
      return {
        id: "system.git",
        category: "system",
        label: "Git",
        status: res.ok ? "ready" : "missing",
        verifiedBy: "exec",
        version: res.ok ? parseVersion(res.stdout) : undefined,
        setup: res.ok
          ? undefined
          : {
              summary: "Install Git",
              steps: [
                "Linux: sudo apt install git",
                "macOS: xcode-select --install",
                "Windows: winget install Git.Git",
              ],
            },
      };
    }),
  );

  for (const c of CODER_CLIS) {
    checks.push(
      timed(r, async () => {
        const res = await r.exec(c.bin, ["--version"], Math.max(t, 8000));
        return {
          id: c.id,
          category: "coder",
          label: c.label,
          status: res.ok ? "ready" : "missing",
          verifiedBy: "exec",
          version: res.ok ? parseVersion(res.stdout) : undefined,
          detail: res.ok ? firstLine(res.stdout) : `${c.bin} not on PATH`,
          setup: res.ok ? undefined : { summary: `Install ${c.label}`, steps: [c.install] },
        };
      }),
    );
  }

  // GPU (NVIDIA via nvidia-smi; others fall back to "missing" honestly)
  const gpuPromise = r.exec(
    "nvidia-smi",
    ["--query-gpu=name,memory.total,memory.free,utilization.gpu", "--format=csv,noheader,nounits"],
    t,
  );
  checks.push(
    timed(r, async () => {
      const res = await gpuPromise;
      const gpus = res.ok ? parseNvidiaSmi(res.stdout) : [];
      return {
        id: "gpu.nvidia",
        category: "gpu",
        label: "NVIDIA GPU",
        status: gpus.length ? "ready" : "missing",
        verifiedBy: "exec",
        detail: gpus.length
          ? gpus
              .map(
                (g) =>
                  `${g.name} ${Math.round(g.vramMB / 1024)} GB (${Math.round(g.vramFreeMB / 1024)} GB free)`,
              )
              .join("; ")
          : "nvidia-smi unavailable",
        setup: gpus.length
          ? undefined
          : {
              summary: "No NVIDIA GPU detected",
              steps: [
                "Install the NVIDIA driver so `nvidia-smi` works",
                "Without a GPU this device takes CPU-only tasks",
              ],
            },
      };
    }),
  );

  // ComfyUI (image engine) — ready only when /system_stats answers.
  const comfyUrls = endpoints(env, "INFINIBOT_COMFYUI_URL", ["http://127.0.0.1:8188"]);
  const comfyPromise = (async () => {
    for (const u of comfyUrls) {
      const res = await r.http(`${u}/system_stats`, t);
      if (res.ok && /"system"/.test(res.body)) return { url: u, body: res.body };
    }
    return null;
  })();
  checks.push(
    timed(r, async () => {
      const live = await comfyPromise;
      const ckpts = findModels(
        r,
        comfyInstalls,
        ["checkpoints", "diffusion_models", "unet"],
        /\.(safetensors|ckpt|gguf)$/i,
      );
      if (live) {
        return {
          id: "image.comfyui",
          category: "image",
          label: "ComfyUI (local image gen)",
          status: "ready",
          verifiedBy: "http",
          endpoint: live.url,
          detail: `${ckpts.length} model file(s)`,
        };
      }
      return {
        id: "image.comfyui",
        category: "image",
        label: "ComfyUI (local image gen)",
        status: comfyInstalls.length ? "installed" : "missing",
        verifiedBy: comfyInstalls.length ? "fs" : "http",
        detail: comfyInstalls.length
          ? `installed at ${comfyInstalls[0]} but not answering on ${comfyUrls.join(", ")}`
          : "not found",
        setup: comfyInstalls.length
          ? {
              summary: "Start ComfyUI",
              steps: [
                `cd ${comfyInstalls[0]} && python main.py --listen 127.0.0.1 --port 8188`,
                "Or set INFINIBOT_COMFYUI_URL if it runs on another port",
              ],
            }
          : {
              summary: "Install ComfyUI for local image/video generation",
              steps: [
                "git clone https://github.com/comfyanonymous/ComfyUI ~/ComfyUI",
                "cd ~/ComfyUI && pip install -r requirements.txt",
                "python main.py --port 8188",
              ],
            },
      };
    }),
  );

  // MiniMax H3 video (runs inside ComfyUI).
  checks.push(
    timed(r, async () => {
      const live = await comfyPromise;
      const h3 = findModels(r, comfyInstalls, ["diffusion_models", "unet", "checkpoints"], /h3/i);
      const base = {
        id: "video.h3",
        category: "video" as const,
        label: "MiniMax H3 video (ComfyUI)",
      };
      if (h3.length && live) {
        return {
          ...base,
          status: "ready" as const,
          verifiedBy: "http" as const,
          endpoint: live.url,
          detail: h3.slice(0, 3).join(", "),
        };
      }
      if (h3.length) {
        return {
          ...base,
          status: "installed" as const,
          verifiedBy: "fs" as const,
          detail: `${h3.length} H3 model(s) on disk; ComfyUI not answering`,
          setup: {
            summary: "Start ComfyUI to use H3",
            steps: [`cd ${comfyInstalls[0]} && python main.py --port 8188`],
          },
        };
      }
      return {
        ...base,
        status: "missing" as const,
        verifiedBy: "fs" as const,
        detail: "no H3 model in ComfyUI/models",
        setup: {
          summary: "Add H3 models to ComfyUI",
          steps: [
            "Install ComfyUI (see image.comfyui)",
            "Put minimax_h3_* weights in ComfyUI/models/diffusion_models",
          ],
        },
      };
    }),
  );

  // ffmpeg (video encode) — NVENC from the real encoder list.
  checks.push(
    timed(r, async () => {
      const v = await r.exec("ffmpeg", ["-hide_banner", "-version"], t);
      if (!v.ok) {
        return {
          id: "video.ffmpeg",
          category: "video",
          label: "FFmpeg",
          status: "missing",
          verifiedBy: "exec",
          setup: {
            summary: "Install FFmpeg",
            steps: [
              "Linux: sudo apt install ffmpeg",
              "macOS: brew install ffmpeg",
              "Windows: winget install Gyan.FFmpeg",
            ],
          },
        };
      }
      const enc = await r.exec("ffmpeg", ["-hide_banner", "-encoders"], t);
      const nvenc = enc.ok && /\bh264_nvenc\b|\bhevc_nvenc\b/.test(enc.stdout);
      return {
        id: "video.ffmpeg",
        category: "video",
        label: "FFmpeg",
        status: "ready",
        verifiedBy: "exec",
        version: parseVersion(v.stdout),
        detail: nvenc ? "NVENC encoders present" : "software encode",
      };
    }),
  );

  // Ollama (local LLM)
  checks.push(
    timed(r, async () => {
      const urls = endpoints(env, "OLLAMA_HOST_URL", ["http://127.0.0.1:11434"]);
      for (const u of urls) {
        const res = await r.http(`${u}/api/tags`, t);
        if (res.ok) {
          let n = 0;
          try {
            n = (JSON.parse(res.body) as { models?: unknown[] }).models?.length ?? 0;
          } catch {
            /* ignore */
          }
          return {
            id: "llm.ollama",
            category: "llm",
            label: "Ollama",
            status: "ready",
            verifiedBy: "http",
            endpoint: u,
            detail: `${n} model(s)`,
          };
        }
      }
      return {
        id: "llm.ollama",
        category: "llm",
        label: "Ollama",
        status: "missing",
        verifiedBy: "http",
        setup: {
          summary: "Install Ollama for local models",
          steps: ["curl -fsSL https://ollama.com/install.sh | sh", "ollama pull llama3.2"],
        },
      };
    }),
  );

  // Voice: local services answering, else configured cloud keys (labelled honestly).
  const voiceCheck = (
    id: string,
    label: string,
    envKey: string,
    defaults: string[],
    cloudKeys: string[],
    hint: CapabilitySetupHint,
  ) =>
    timed(r, async () => {
      for (const u of endpoints(env, envKey, defaults)) {
        for (const p of ["/health", "/v1/models", "/"]) {
          const res = await r.http(`${u}${p}`, t);
          if (res.ok) {
            return {
              id,
              category: "voice",
              label,
              status: "ready",
              verifiedBy: "http",
              endpoint: u,
              detail: firstLine(res.body),
            };
          }
        }
      }
      const key = cloudKeys.find((k) => env[k]);
      if (key)
        return {
          id,
          category: "voice",
          label,
          status: "configured",
          verifiedBy: "config",
          detail: `cloud key ${key} present (not probed)`,
        };
      return { id, category: "voice", label, status: "missing", verifiedBy: "http", setup: hint };
    });
  checks.push(
    voiceCheck(
      "voice.stt",
      "Speech-to-text",
      "INFINIBOT_STT_URL",
      ["http://127.0.0.1:8003"],
      ["OPENAI_API_KEY", "DEEPGRAM_API_KEY"],
      {
        summary: "Add speech-to-text",
        steps: [
          "Run a local faster-whisper server and set INFINIBOT_STT_URL",
          "Or add a Deepgram/OpenAI key in Settings → Voice",
        ],
      },
    ),
  );
  checks.push(
    voiceCheck(
      "voice.tts",
      "Text-to-speech",
      "INFINIBOT_TTS_URL",
      ["http://127.0.0.1:8893", "http://127.0.0.1:8880"],
      ["ELEVENLABS_API_KEY"],
      {
        summary: "Add text-to-speech",
        steps: [
          "Run Kokoro/Chatterbox locally and set INFINIBOT_TTS_URL",
          "Or add an ElevenLabs key in Settings → Voice",
        ],
      },
    ),
  );

  // Browser (headless automation)
  checks.push(
    timed(r, async () => {
      const candidates = [
        env.INFINIBOT_CHROME_PATH,
        "/opt/google/chrome/chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      ].filter((p): p is string => !!p);
      const found = candidates.find((p) => r.exists(p));
      if (!found) {
        return {
          id: "browser.chrome",
          category: "browser",
          label: "Chrome / Chromium",
          status: "missing",
          verifiedBy: "fs",
          setup: {
            summary: "Install Chrome for browser automation",
            steps: ["https://www.google.com/chrome/ or sudo apt install chromium"],
          },
        };
      }
      const v = await r.exec(found, ["--version"], t);
      return {
        id: "browser.chrome",
        category: "browser",
        label: "Chrome / Chromium",
        status: v.ok ? "ready" : "installed",
        verifiedBy: v.ok ? "exec" : "fs",
        version: v.ok ? parseVersion(v.stdout) : undefined,
        detail: found,
      };
    }),
  );

  // Tailscale (reachability across networks)
  checks.push(
    timed(r, async () => {
      const res = await r.exec("tailscale", ["ip", "-4"], t);
      const ip = res.ok ? firstLine(res.stdout) : "";
      return {
        id: "network.tailscale",
        category: "network",
        label: "Tailscale",
        status: ip && /^100\./.test(ip) ? "ready" : res.ok ? "installed" : "missing",
        verifiedBy: "exec",
        detail: ip || undefined,
        setup: ip
          ? undefined
          : {
              summary: "Join the tailnet to connect from any network",
              steps: ["https://tailscale.com/download", "tailscale up"],
            },
      };
    }),
  );

  const entries = await Promise.all(checks);
  const gpuRes = await gpuPromise;
  const gpus = gpuRes.ok ? parseNvidiaSmi(gpuRes.stdout) : [];

  return {
    schema: CAPABILITY_REPORT_SCHEMA,
    hostname: r.os.hostname(),
    platform: r.os.platform(),
    arch: r.os.arch(),
    osRelease: r.os.release(),
    cpu: { model: cpus[0]?.model?.trim() ?? "unknown", cores, loadPct },
    memory: { totalMB, freeMB, usedPct: totalMB ? Math.round((1 - freeMB / totalMB) * 100) : 0 },
    disk,
    gpus,
    entries,
    ready: entries.filter((e) => e.status === "ready").map((e) => e.id),
    probedAt: r.now(),
    durationMs: r.now() - t0,
  };
}

/** Does a report satisfy a requirement list? Requirements are capability ids
 *  ("video.h3") or category wildcards ("coder.*"). Also accepts legacy names. */
const LEGACY_ALIASES: Record<string, string> = {
  gpu: "gpu.nvidia",
  comfyui: "image.comfyui",
  ollama: "llm.ollama",
  ffmpeg: "video.ffmpeg",
  voice: "voice.tts",
  tts: "voice.tts",
  stt: "voice.stt",
  browser: "browser.chrome",
  git: "system.git",
  claude: "coder.claude",
  codex: "coder.codex",
  opencode: "coder.opencode",
  gemini: "coder.gemini",
  h3: "video.h3",
};

export function normalizeRequirement(req: string): string {
  const k = req.trim().toLowerCase();
  return LEGACY_ALIASES[k] ?? k;
}

export function missingRequirements(
  ready: readonly string[],
  required: readonly string[],
): string[] {
  const set = new Set(ready);
  const missing: string[] = [];
  for (const raw of required) {
    const req = normalizeRequirement(raw);
    if (req.endsWith(".*")) {
      const prefix = req.slice(0, -1);
      if (!ready.some((id) => id.startsWith(prefix))) missing.push(req);
    } else if (!set.has(req)) {
      missing.push(req);
    }
  }
  return missing;
}
