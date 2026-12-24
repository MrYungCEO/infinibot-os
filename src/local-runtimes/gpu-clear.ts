/**
 * "Clear GPU": list what holds VRAM right now and free the minimum needed so a
 * local runtime can start. Pure classification + selection live at the top
 * (unit-tested); the I/O half (nvidia-smi, ps, /proc, Ollama API, systemctl)
 * is injected through RuntimeDeps so tests never touch a real GPU.
 *
 * Safety contract (never relaxed by a caller):
 *   - the gateway itself, the desktop (Xorg/Wayland compositor, browsers) and
 *     anything under an active reservation are NEVER cleared;
 *   - "other" processes are listed only; stopping one needs an explicit
 *     per-process confirm (`confirmPids`);
 *   - a benchmark / GPU test window (reservation file or a recognisable
 *     bench process) reserves the whole GPU: we report who and until when
 *     instead of fighting it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import {
  gpuInfo,
  ollamaLoaded,
  ollamaUnload,
  realDeps,
  systemdStop,
  type GpuInfo,
  type RuntimeDeps,
} from "./drivers.js";
import { DEFAULT_OLLAMA_URL } from "./registry.js";

const log = createSubsystemLogger("gpu-clear");

export type GpuHolderKind =
  | "infinibot-runtime"
  | "ollama"
  | "comfyui"
  | "voice-stt"
  | "voice-tts"
  | "gateway"
  | "desktop"
  | "other";

export const GPU_KIND_LABEL: Record<GpuHolderKind, string> = {
  "infinibot-runtime": "InfiniBot runtime",
  ollama: "Ollama model",
  comfyui: "ComfyUI",
  "voice-stt": "Voice STT",
  "voice-tts": "Voice TTS",
  gateway: "InfiniBot gateway",
  desktop: "Desktop",
  other: "Other",
};

export type GpuReservation = {
  owner: string;
  reason?: string;
  /** epoch ms; the reservation is ignored after this (and when its pid is gone). */
  until?: number;
  /** Owner process; a reservation whose pid is dead is stale. */
  pid?: number;
  /** Reserve the whole GPU (default for a test window). */
  all?: boolean;
  /** Reserve specific holders instead. */
  pids?: number[];
  runtimeIds?: string[];
};

export type GpuHolder = {
  /** Stable target key accepted by `gpu.clear({targets})`. */
  key: string;
  pid: number;
  name: string;
  label: string;
  kind: GpuHolderKind;
  kindLabel: string;
  mb: number;
  /** Never clearable (gateway / desktop). */
  protected: boolean;
  protectedReason?: string;
  /** Held by a reservation or a busy runtime. */
  locked: boolean;
  lockedBy?: string;
  lockedUntil?: number;
  /** Can be stopped with no extra confirmation. */
  clearable: boolean;
  /** Listed, but stopping needs an explicit per-process confirm. */
  needsConfirm: boolean;
  runtimeId?: string;
  unit?: string;
  models?: string[];
  /** Safe for `autoClearGpu`: an idle Ollama model or a lazily restarted voice service. */
  autoEligible: boolean;
};

export type ProcInfo = { pid: number; ppid: number; args: string };

export type ProcessFacts = {
  pid: number;
  /** nvidia-smi process_name. */
  name: string;
  mb: number;
  args: string;
  /** systemd unit from /proc/<pid>/cgroup, e.g. `chatterbox-tts.service`. */
  unit?: string;
  ancestors: number[];
};

export type RuntimeFact = {
  runtimeId: string;
  label: string;
  unit?: string;
  busy: boolean;
  /** A registry Ollama runtime: its busy flag locks every Ollama holder. */
  ollama?: boolean;
};

const COMPOSITOR_RE =
  /(^|\/)(Xorg|Xwayland|Xvfb|Hyprland|hyprland|sway|wayfire|niri|weston|mutter|gnome-shell|gnome-session|kwin_wayland|kwin_x11|plasmashell|cosmic-comp|gdm|sddm|lightdm|picom|xfwm4|cinnamon|budgie|labwc)(\s|$)/;
const BROWSER_RE =
  /(^|\/)(chrome|chromium|google-chrome|brave|brave-browser|firefox|electron|infinibot-desktop|Hyprland)(\s|$)/i;
const GATEWAY_RE = /infinibot-gateway|infinibot[-_ ]?gateway|\/dist\/index\.(m?js)\b.*gateway/i;
const BENCH_RE = /(basalt-bench|\bbench-[a-z]+\b|scripts\/window\.sh|gpu-test-window|vllm bench)/i;

export function unitFromCgroup(cgroup: string): string | undefined {
  const segs = cgroup.trim().split("\n")[0]?.split("/") ?? [];
  const svc = segs.filter((x) => x.endsWith(".service") && !x.startsWith("user@"));
  return svc[svc.length - 1];
}

/** Pure: classify one GPU process. `reservations` come from the reservation dir + bench detection. */
export function classifyHolder(
  p: ProcessFacts,
  ctx: {
    gatewayPid?: number;
    runtimes?: Map<string, RuntimeFact>;
    runtimeByPid?: Map<number, RuntimeFact>;
    ollamaModels?: string[];
    ollamaBusy?: boolean;
    reservations?: GpuReservation[];
  } = {},
): GpuHolder {
  const hay = `${p.name} ${p.args}`;
  const base =
    (p.args.split(/\s+/)[0] ?? p.name).split("/").pop() || p.name.split("/").pop() || p.name;
  let kind: GpuHolderKind = "other";
  let label = base;
  let runtimeId: string | undefined;
  let models: string[] | undefined;
  let protectedReason: string | undefined;

  const rt = ctx.runtimeByPid?.get(p.pid) ?? (p.unit ? ctx.runtimes?.get(p.unit) : undefined);
  if (p.pid === ctx.gatewayPid || p.pid === process.pid || GATEWAY_RE.test(hay)) {
    kind = "gateway";
    label = "InfiniBot gateway";
    protectedReason = "The gateway itself is never stopped from here.";
  } else if (COMPOSITOR_RE.test(hay) || BROWSER_RE.test(hay)) {
    kind = "desktop";
    label = `${base} (desktop)`;
    protectedReason = "Desktop and compositor processes are never touched.";
  } else if (/\bollama\b/i.test(hay)) {
    kind = "ollama";
    models = ctx.ollamaModels?.length ? ctx.ollamaModels : undefined;
    label = models?.length ? models.join(", ") : "Ollama model";
  } else if (/ComfyUI|comfyui/i.test(hay)) {
    kind = "comfyui";
    label = "ComfyUI";
  } else if (/stt-gpu|speaches|faster[-_]whisper|whisper[-_]server/i.test(hay)) {
    kind = "voice-stt";
    label = "Voice speech-to-text";
  } else if (
    /chatterbox[^\s]*server\.py|chatterbox-tts|kokoro|tts[-_]server/i.test(hay) ||
    p.unit === "chatterbox-tts.service"
  ) {
    kind = "voice-tts";
    label = "Voice text-to-speech (Chatterbox)";
  } else if (rt) {
    kind = "infinibot-runtime";
    label = rt.label;
    runtimeId = rt.runtimeId;
  }

  const isProtected = kind === "gateway" || kind === "desktop";
  let lockedBy: string | undefined;
  let lockedUntil: number | undefined;
  for (const r of ctx.reservations ?? []) {
    const hit =
      r.all === true ||
      (r.pids ?? []).includes(p.pid) ||
      (r.pid !== undefined && p.ancestors.includes(r.pid)) ||
      (runtimeId !== undefined && (r.runtimeIds ?? []).includes(runtimeId));
    if (hit) {
      lockedBy = r.owner;
      lockedUntil = r.until;
      break;
    }
  }
  if (!lockedBy && BENCH_RE.test(p.args)) lockedBy = "a benchmark / test run";
  if (!lockedBy && kind === "infinibot-runtime" && rt?.busy) lockedBy = "an active run";
  if (!lockedBy && kind === "ollama" && ctx.ollamaBusy) lockedBy = "an active Ollama run";
  const locked = lockedBy !== undefined;
  const needsConfirm = kind === "other";
  const clearable = !isProtected && !locked && !needsConfirm;
  return {
    key: `${kind}:${p.pid}`,
    pid: p.pid,
    name: p.name.split("/").pop() || p.name,
    label,
    kind,
    kindLabel: GPU_KIND_LABEL[kind],
    mb: p.mb,
    protected: isProtected,
    ...(protectedReason ? { protectedReason } : {}),
    locked,
    ...(lockedBy ? { lockedBy } : {}),
    ...(lockedUntil ? { lockedUntil } : {}),
    clearable,
    needsConfirm,
    ...(runtimeId ? { runtimeId } : {}),
    ...(p.unit ? { unit: p.unit } : {}),
    ...(models ? { models } : {}),
    autoEligible: clearable && (kind === "ollama" || kind === "voice-stt" || kind === "voice-tts"),
  };
}

const PRIORITY: Record<GpuHolderKind, number> = {
  ollama: 0,
  "voice-stt": 1,
  "voice-tts": 1,
  comfyui: 2,
  "infinibot-runtime": 3,
  other: 9,
  desktop: 99,
  gateway: 99,
};

export type SelectResult = {
  /** Holders to stop, in order. */
  picked: GpuHolder[];
  /** Requested/needed holders refused, with the reason (safe-filter output). */
  skipped: Array<{ key: string; label: string; reason: string }>;
  freesMb: number;
  /** True when `picked` covers the shortfall (always true for explicit targets). */
  enough: boolean;
};

/**
 * Pure safe-target filter + minimal selection.
 *   explicit targets → exactly those, minus anything protected / locked / unconfirmed;
 *   otherwise → the smallest set (idle Ollama first, then voice, ComfyUI, then
 *   registry runtimes) whose VRAM covers `shortfallMb`. Never the runtime being started.
 */
export function selectClearTargets(
  holders: GpuHolder[],
  opts: {
    shortfallMb?: number;
    targets?: string[];
    confirmPids?: number[];
    /** Registry runtime being started: never stopped to make room for itself. */
    keepRuntimeId?: string;
    /** Automatic mode: only `autoEligible` holders. */
    autoOnly?: boolean;
    /** Allow stopping other registry runtimes in minimal mode (default false: the swap does that). */
    includeRuntimes?: boolean;
  } = {},
): SelectResult {
  const skipped: SelectResult["skipped"] = [];
  const refuse = (h: GpuHolder): string | null => {
    if (h.protected) return h.protectedReason ?? "Protected process.";
    if (h.locked) {
      const until = h.lockedUntil
        ? ` until ~${new Date(h.lockedUntil).toISOString().slice(11, 16)} UTC`
        : "";
      return `GPU is reserved by ${h.lockedBy}${until}.`;
    }
    if (h.kind === "infinibot-runtime" && h.runtimeId && h.runtimeId === opts.keepRuntimeId)
      return "This is the runtime being started.";
    if (h.needsConfirm && !(opts.confirmPids ?? []).includes(h.pid))
      return "Unknown process: confirm it explicitly to stop it.";
    if (opts.autoOnly && !h.autoEligible) return "Not eligible for automatic clearing.";
    return null;
  };

  if (opts.targets?.length) {
    const picked: GpuHolder[] = [];
    for (const key of opts.targets) {
      const h = holders.find((x) => x.key === key || String(x.pid) === key);
      if (!h) {
        skipped.push({ key, label: key, reason: "Not on the GPU any more." });
        continue;
      }
      const why = refuse(h);
      if (why) skipped.push({ key: h.key, label: h.label, reason: why });
      else if (!picked.includes(h)) picked.push(h);
    }
    const freesMb = picked.reduce((n, h) => n + h.mb, 0);
    return { picked, skipped, freesMb, enough: true };
  }

  const need = Math.max(0, opts.shortfallMb ?? 0);
  for (const h of holders) {
    const why = refuse(h);
    if (why && (h.protected || h.locked)) skipped.push({ key: h.key, label: h.label, reason: why });
  }
  const pool = holders
    .filter((h) => !refuse(h) && h.mb > 0)
    .filter((h) => h.kind !== "other")
    .filter((h) => opts.includeRuntimes || h.kind !== "infinibot-runtime")
    .sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || b.mb - a.mb);
  const picked: GpuHolder[] = [];
  let sum = 0;
  for (const h of pool) {
    if (sum >= need) break;
    picked.push(h);
    sum += h.mb;
  }
  // Drop anything not needed (largest-priority-first trimming keeps the cheap-to-lose ones).
  for (const h of [...picked].reverse()) {
    if (sum - h.mb >= need && picked.length > 1) {
      picked.splice(picked.indexOf(h), 1);
      sum -= h.mb;
    }
  }
  if (need === 0) return { picked: [], skipped, freesMb: 0, enough: true };
  return { picked, skipped, freesMb: sum, enough: sum >= need };
}

// ── reservations ───────────────────────────────────────────────────────────

export function reservationsDir(): string {
  return path.join(resolveStateDir(), "gpu-reservations");
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Live reservations (stale ones — dead owner pid, or past `until` — are ignored). */
export function readReservations(now = Date.now(), dir = reservationsDir()): GpuReservation[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: GpuReservation[] = [];
  for (const f of files) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as GpuReservation;
      if (!r || typeof r.owner !== "string") continue;
      if (r.until && r.until < now) continue;
      if (r.pid !== undefined && !pidAlive(r.pid)) continue;
      out.push({ ...r, all: r.all ?? (!r.pids?.length && !r.runtimeIds?.length) });
    } catch {
      /* ignore a half-written file */
    }
  }
  return out;
}

/** Write a reservation (a GPU test window calls this; delete the file when done). */
export function reserveGpu(id: string, r: GpuReservation, dir = reservationsDir()): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id.replace(/[^a-z0-9._-]/gi, "_")}.json`);
  fs.writeFileSync(file, JSON.stringify(r, null, 2));
  return file;
}

// ── snapshot ───────────────────────────────────────────────────────────────

export type GpuSnapshot = {
  gpu: GpuInfo | null;
  holders: GpuHolder[];
  reservations: GpuReservation[];
  /** Whole GPU is reserved: nothing may be cleared. */
  reserved: { owner: string; reason?: string; until?: number } | null;
  checkedAt: number;
};

function parsePs(stdout: string): Map<number, ProcInfo> {
  const m = new Map<number, ProcInfo>();
  for (const line of stdout.split("\n")) {
    const mm = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (mm) m.set(Number(mm[1]), { pid: Number(mm[1]), ppid: Number(mm[2]), args: mm[3] ?? "" });
  }
  return m;
}

function ancestorsOf(pid: number, ps: Map<number, ProcInfo>): number[] {
  const out: number[] = [];
  let cur = ps.get(pid)?.ppid;
  while (cur && cur > 1 && out.length < 32 && !out.includes(cur)) {
    out.push(cur);
    cur = ps.get(cur)?.ppid;
  }
  return out;
}

export type SnapshotSources = {
  deps?: RuntimeDeps;
  gpuIndex?: number;
  ollamaUrl?: string;
  runtimes?: RuntimeFact[];
  reservations?: GpuReservation[];
  readCgroup?: (pid: number) => string;
  gatewayPid?: number;
  now?: number;
};

export async function snapshotGpu(src: SnapshotSources = {}): Promise<GpuSnapshot> {
  const deps = src.deps ?? realDeps();
  const now = src.now ?? deps.now();
  const smi = await deps.exec(
    "nvidia-smi",
    ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"],
    { timeoutMs: 6000 },
  );
  const apps: Array<{ pid: number; name: string; mb: number }> = [];
  if (smi.code === 0) {
    for (const line of smi.stdout.split("\n")) {
      const parts = line.split(",").map((s) => s.trim());
      if (parts.length < 3) continue;
      const pid = Number.parseInt(parts[0] ?? "", 10);
      const mb = Number.parseInt(parts[parts.length - 1] ?? "", 10);
      if (Number.isFinite(pid)) apps.push({ pid, name: parts.slice(1, -1).join(","), mb: mb || 0 });
    }
  }
  const [gpu, psOut, ollama] = await Promise.all([
    gpuInfo(deps, src.gpuIndex ?? 0).catch(() => null),
    deps.exec("ps", ["-eo", "pid=,ppid=,args="], { timeoutMs: 4000 }).catch(() => null),
    ollamaLoaded(deps, src.ollamaUrl ?? process.env.OLLAMA_HOST_URL ?? DEFAULT_OLLAMA_URL).catch(
      () => null,
    ),
  ]);
  const ps = parsePs(psOut?.stdout ?? "");
  const readCg =
    src.readCgroup ??
    ((pid: number) => {
      try {
        return fs.readFileSync(`/proc/${pid}/cgroup`, "utf8");
      } catch {
        return "";
      }
    });
  const runtimes = new Map<string, RuntimeFact>();
  for (const r of src.runtimes ?? []) if (r.unit) runtimes.set(r.unit, r);

  // Bench detection even with no reservation file: any bench process reserves the GPU.
  const reservations = [...(src.reservations ?? readReservations(now))];
  for (const p of ps.values()) {
    if (BENCH_RE.test(p.args) && !/grep|vitest/.test(p.args) && p.pid !== process.pid) {
      if (!reservations.some((r) => r.pid === p.pid))
        reservations.push({
          owner: "a GPU benchmark / test window",
          reason: p.args.slice(0, 80),
          pid: p.pid,
          all: true,
        });
      break;
    }
  }

  const ollamaModels = (ollama ?? []).map((m) => m.name);
  const holders = apps
    .map((a) =>
      classifyHolder(
        {
          pid: a.pid,
          name: a.name,
          mb: a.mb,
          args: ps.get(a.pid)?.args ?? a.name,
          unit: unitFromCgroup(readCg(a.pid)),
          ancestors: ancestorsOf(a.pid, ps),
        },
        {
          gatewayPid: src.gatewayPid ?? process.pid,
          runtimes,
          ollamaModels,
          ollamaBusy: (src.runtimes ?? []).some((r) => r.ollama && r.busy),
          reservations,
        },
      ),
    )
    .sort((x, y) => y.mb - x.mb);
  const whole = reservations.find((r) => r.all);
  return {
    gpu,
    holders,
    reservations,
    reserved: whole ? { owner: whole.owner, reason: whole.reason, until: whole.until } : null,
    checkedAt: now,
  };
}

// ── clearing ───────────────────────────────────────────────────────────────

export type ClearedItem = {
  key: string;
  label: string;
  kind: GpuHolderKind;
  mb: number;
  how: string;
  ok: boolean;
  error?: string;
};

export type ClearResult = {
  ok: boolean;
  cleared: ClearedItem[];
  skipped: SelectResult["skipped"];
  freeMbBefore: number | null;
  freeMbAfter: number | null;
  reserved?: GpuSnapshot["reserved"];
  message: string;
};

function clearedMarkerFile(): string {
  return path.join(resolveStateDir(), "gpu-cleared.json");
}

/** Voice services stopped by Clear GPU: restarted lazily on next voice use. */
export function readClearedUnits(): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(clearedMarkerFile(), "utf8")) as { units?: string[] };
    return Array.isArray(j.units) ? j.units : [];
  } catch {
    return [];
  }
}

function writeClearedUnits(units: string[]): void {
  try {
    fs.mkdirSync(path.dirname(clearedMarkerFile()), { recursive: true });
    fs.writeFileSync(clearedMarkerFile(), JSON.stringify({ units, at: Date.now() }));
  } catch {
    /* best effort */
  }
}

/** Start a voice unit Clear GPU stopped (no-op when it wasn't). Returns true when started. */
export async function restoreClearedVoiceUnit(
  matcher: RegExp,
  deps: RuntimeDeps = realDeps(),
): Promise<boolean> {
  const units = readClearedUnits();
  const hit = units.filter((u) => matcher.test(u));
  if (!hit.length) return false;
  for (const u of hit) await deps.exec("systemctl", ["--user", "start", u], { timeoutMs: 20_000 });
  writeClearedUnits(units.filter((u) => !hit.includes(u)));
  return true;
}

export type ClearOptions = {
  targets?: string[];
  confirmPids?: number[];
  minFreeMb?: number;
  /** Shortfall computed by the caller (need - free - what a swap reclaims itself). */
  shortfallMb?: number;
  keepRuntimeId?: string;
  autoOnly?: boolean;
  deps?: RuntimeDeps;
  gpuIndex?: number;
  /** Stop a registry runtime through the manager (normal stop). */
  stopRuntime?: (runtimeId: string) => Promise<void>;
  runtimes?: RuntimeFact[];
  snapshot?: GpuSnapshot;
  ollamaUrl?: string;
  comfyUrl?: string;
  /** Wait for the driver to hand memory back. */
  settleMs?: number;
};

async function comfyFree(deps: RuntimeDeps, base: string): Promise<boolean> {
  try {
    const res = await deps.fetch(`${base.replace(/\/$/, "")}/free`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function clearGpu(opts: ClearOptions = {}): Promise<ClearResult> {
  const deps = opts.deps ?? realDeps();
  const snap =
    opts.snapshot ??
    (await snapshotGpu({
      deps,
      gpuIndex: opts.gpuIndex,
      ollamaUrl: opts.ollamaUrl,
      runtimes: opts.runtimes,
    }));
  const freeBefore = snap.gpu?.freeMb ?? null;
  if (snap.reserved) {
    const until = snap.reserved.until
      ? ` until ~${new Date(snap.reserved.until).toISOString().slice(11, 16)} UTC`
      : "";
    return {
      ok: false,
      cleared: [],
      skipped: [],
      freeMbBefore: freeBefore,
      freeMbAfter: freeBefore,
      reserved: snap.reserved,
      message: `GPU is reserved by ${snap.reserved.owner}${until}. Nothing was stopped.`,
    };
  }
  let shortfall = opts.shortfallMb;
  if (shortfall === undefined && opts.minFreeMb !== undefined && freeBefore !== null)
    shortfall = Math.max(0, opts.minFreeMb - freeBefore);
  const sel = selectClearTargets(snap.holders, {
    shortfallMb: shortfall,
    targets: opts.targets,
    confirmPids: opts.confirmPids,
    keepRuntimeId: opts.keepRuntimeId,
    autoOnly: opts.autoOnly,
  });

  const cleared: ClearedItem[] = [];
  const stoppedUnits = new Set(readClearedUnits());
  let ollamaDone = false;
  for (const h of sel.picked) {
    const item: ClearedItem = {
      key: h.key,
      label: h.label,
      kind: h.kind,
      mb: h.mb,
      how: "",
      ok: false,
    };
    try {
      switch (h.kind) {
        case "ollama": {
          if (!ollamaDone) {
            ollamaDone = true;
            const base = opts.ollamaUrl ?? process.env.OLLAMA_HOST_URL ?? DEFAULT_OLLAMA_URL;
            const loaded = (await ollamaLoaded(deps, base)) ?? [];
            for (const m of loaded) await ollamaUnload(deps, base, m.name);
            item.how = `unloaded ${loaded.map((m) => m.name).join(", ") || "all models"} (keep_alive=0)`;
          } else item.how = "unloaded with the other Ollama models";
          item.ok = true;
          break;
        }
        case "infinibot-runtime": {
          if (!h.runtimeId || !opts.stopRuntime) throw new Error("no runtime manager");
          await opts.stopRuntime(h.runtimeId);
          item.how = "stopped through the runtime manager";
          item.ok = true;
          break;
        }
        case "voice-stt":
        case "voice-tts": {
          if (!h.unit) throw new Error("service unit not found");
          const r = await systemdStop(deps, h.unit);
          if (r.code !== 0) throw new Error(r.stderr.trim() || `systemctl stop ${h.unit} failed`);
          stoppedUnits.add(h.unit);
          item.how = `stopped ${h.unit}; restarts on the next voice use`;
          item.ok = true;
          break;
        }
        case "comfyui": {
          const base = opts.comfyUrl ?? process.env.COMFYUI_URL ?? "http://127.0.0.1:8188";
          const freed = await comfyFree(deps, base);
          if (freed) {
            item.how = "unloaded models through ComfyUI /free";
            item.ok = true;
          } else if (h.unit) {
            const r = await systemdStop(deps, h.unit);
            item.how = `ComfyUI API unreachable; stopped ${h.unit}`;
            item.ok = r.code === 0;
            if (!item.ok) item.error = r.stderr.trim();
          } else {
            item.error = "ComfyUI did not answer /free and has no service to stop.";
          }
          break;
        }
        case "other": {
          // Only reached with an explicit per-process confirm (selectClearTargets).
          process.kill(h.pid, "SIGTERM");
          item.how = `sent SIGTERM to pid ${h.pid}`;
          item.ok = true;
          break;
        }
        default:
          throw new Error("protected");
      }
    } catch (err) {
      item.ok = false;
      item.error = err instanceof Error ? err.message : String(err);
    }
    cleared.push(item);
  }
  if (stoppedUnits.size) writeClearedUnits([...stoppedUnits]);

  // Let the driver hand the memory back, then measure.
  let freeAfter: number | null = freeBefore;
  if (cleared.some((c) => c.ok)) {
    const deadline = deps.now() + (opts.settleMs ?? 8000);
    for (;;) {
      await deps.sleep(500);
      const g = await gpuInfo(deps, opts.gpuIndex ?? 0).catch(() => null);
      freeAfter = g?.freeMb ?? freeAfter;
      const target = opts.minFreeMb ?? (freeBefore ?? 0) + (shortfall ?? 0);
      if ((g && g.freeMb >= target && shortfall !== undefined) || deps.now() >= deadline) break;
    }
  }
  const okItems = cleared.filter((c) => c.ok);
  const message = okItems.length
    ? `Freed ${okItems.map((c) => c.label).join(", ")}${freeAfter !== null && freeBefore !== null ? ` (${freeBefore} to ${freeAfter} MiB free)` : ""}.`
    : sel.skipped.length
      ? `Nothing was stopped: ${sel.skipped.map((s) => `${s.label}: ${s.reason}`).join(" ")}`
      : "Nothing on the GPU needed clearing.";
  log.info(`gpu.clear: ${message}`);
  return {
    ok: cleared.length === 0 ? sel.enough : okItems.length > 0 && cleared.every((c) => c.ok),
    cleared,
    skipped: sel.skipped,
    freeMbBefore: freeBefore,
    freeMbAfter: freeAfter,
    message,
  };
}

export function gpuClearStatePathForTest(): string {
  return path.join(os.tmpdir(), "gpu-clear");
}
