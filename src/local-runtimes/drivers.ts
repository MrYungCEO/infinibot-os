import { execFile } from "node:child_process";

/** Side-effect seams, injected so the swap state machine is testable without a GPU. */
export type ExecResult = { code: number; stdout: string; stderr: string };

export type RuntimeDeps = {
  exec: (cmd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<ExecResult>;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export type GpuInfo = { name: string; totalMb: number; usedMb: number; freeMb: number };

export type OllamaLoaded = {
  name: string;
  sizeVramMb: number;
  sizeMb?: number;
  contextLength?: number;
  expiresAt?: string;
};

export type SystemdScope = "user" | "system";

/** `--no-ask-password` so a missing permission fails at once instead of prompting. */
function scopeArg(scope: SystemdScope): string {
  return scope === "user" ? "--user" : "--no-ask-password";
}

function userBusEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // `systemctl --user` needs the user bus; the gateway can be spawned with a scrubbed env.
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid !== undefined) {
    env.XDG_RUNTIME_DIR ||= `/run/user/${uid}`;
    env.DBUS_SESSION_BUS_ADDRESS ||= `unix:path=/run/user/${uid}/bus`;
  }
  return env;
}

export function realDeps(): RuntimeDeps {
  return {
    exec: (cmd, args, opts) =>
      new Promise((resolve) => {
        execFile(
          cmd,
          args,
          { timeout: opts?.timeoutMs ?? 120_000, env: userBusEnv(), maxBuffer: 1024 * 1024 },
          (err, stdout, stderr) => {
            const code =
              err && typeof (err as { code?: unknown }).code === "number"
                ? (err as { code: number }).code
                : err
                  ? 1
                  : 0;
            resolve({
              code,
              stdout: String(stdout ?? ""),
              stderr: String(stderr ?? err?.message ?? ""),
            });
          },
        );
      }),
    fetch: (...args) => fetch(...args),
    now: () => Date.now(),
    // Not unref()d: an awaited swap must keep a CLI process alive.
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

export async function httpOk(deps: RuntimeDeps, url: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await deps.fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function systemdActiveState(deps: RuntimeDeps, unit: string): Promise<string> {
  const r = await deps.exec("systemctl", ["--user", "is-active", unit], { timeoutMs: 10_000 });
  return r.stdout.trim().split("\n")[0] || (r.code === 0 ? "active" : "unknown");
}

/** SubState — "auto-restart" while Restart=on-failure is crash-looping the unit. */
export async function systemdSubState(deps: RuntimeDeps, unit: string): Promise<string> {
  const r = await deps.exec("systemctl", ["--user", "show", "-p", "SubState", "--value", unit], {
    timeoutMs: 10_000,
  });
  return r.stdout.trim();
}

export async function systemdStart(deps: RuntimeDeps, unit: string): Promise<ExecResult> {
  // --no-block: Type=simple returns at once anyway; health polling decides readiness.
  return deps.exec("systemctl", ["--user", "start", "--no-block", unit], { timeoutMs: 30_000 });
}

export async function systemdStop(deps: RuntimeDeps, unit: string): Promise<ExecResult> {
  // Blocks until the process has exited (and released its VRAM).
  return deps.exec("systemctl", ["--user", "stop", unit], { timeoutMs: 150_000 });
}

export async function systemdJournalTail(
  deps: RuntimeDeps,
  unit: string,
  lines = 6,
): Promise<string> {
  const r = await deps.exec(
    "journalctl",
    ["--user", "-u", unit, "-n", String(lines), "--no-pager", "-o", "cat"],
    { timeoutMs: 10_000 },
  );
  return r.code === 0 ? r.stdout.trim() : "";
}

/** The most telling line of a crashed unit's recent log (the exception, not the traceback frames). */
export async function systemdLastError(deps: RuntimeDeps, unit: string): Promise<string> {
  const tail = await systemdJournalTail(deps, unit, 80);
  const lines = tail
    .split("\n")
    .map((l) => l.replace(/^\([^)]*\)\s*/, "").trim())
    .filter(Boolean);
  const hit = [...lines]
    .reverse()
    .find((l) => /(Error|Exception)\b.*:|out of memory|CUDA error/i.test(l));
  return (hit ?? lines.at(-1) ?? "").slice(0, 240);
}

export async function ollamaLoaded(
  deps: RuntimeDeps,
  base: string,
): Promise<OllamaLoaded[] | null> {
  try {
    const res = await deps.fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      models?: Array<{
        name?: string;
        model?: string;
        size?: number;
        size_vram?: number;
        context_length?: number;
        expires_at?: string;
      }>;
    };
    return (body.models ?? []).map((m) => ({
      name: String(m.name ?? m.model ?? ""),
      sizeVramMb: Math.round((m.size_vram ?? 0) / (1024 * 1024)),
      sizeMb: Math.round((m.size ?? 0) / (1024 * 1024)),
      contextLength: m.context_length,
      expiresAt: m.expires_at,
    }));
  } catch {
    return null;
  }
}

async function ollamaGenerate(
  deps: RuntimeDeps,
  base: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<void> {
  const res = await deps.fetch(`${base}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, stream: false }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`ollama ${res.status}: ${text.slice(0, 200)}`);
  }
  await res.text().catch(() => "");
}

/** Unload one model (`keep_alive: 0`) — the API form of `ollama stop <model>`. */
export function ollamaUnload(deps: RuntimeDeps, base: string, model: string): Promise<void> {
  return ollamaGenerate(deps, base, { model, keep_alive: 0 }, 60_000);
}

/** Load a model into VRAM without generating (empty prompt). */
export function ollamaLoad(
  deps: RuntimeDeps,
  base: string,
  model: string,
  opts: { keepAlive?: string; timeoutMs: number; options?: Record<string, unknown> },
): Promise<void> {
  return ollamaGenerate(
    deps,
    base,
    {
      model,
      ...(opts.keepAlive ? { keep_alive: opts.keepAlive } : {}),
      // Same load profile as chat: a preload at other values would just reload.
      ...(opts.options && Object.keys(opts.options).length ? { options: opts.options } : {}),
    },
    opts.timeoutMs,
  );
}

/** Scoped service control, for Ollama (often a system unit). */
export async function serviceActiveState(
  deps: RuntimeDeps,
  unit: string,
  scope: SystemdScope,
): Promise<string> {
  const r = await deps.exec("systemctl", [scopeArg(scope), "is-active", unit], {
    timeoutMs: 10_000,
  });
  return r.stdout.trim().split("\n")[0] || "unknown";
}

export function serviceAction(
  deps: RuntimeDeps,
  action: "start" | "stop",
  unit: string,
  scope: SystemdScope,
): Promise<ExecResult> {
  return deps.exec("systemctl", [scopeArg(scope), action, unit], { timeoutMs: 150_000 });
}

/** May this process stop a service without a password? Read-only: stops nothing. */
export async function canControlService(
  deps: RuntimeDeps,
  unit: string,
  scope: SystemdScope,
): Promise<boolean> {
  if (scope === "user") return true;
  const r = await deps.exec(
    "pkcheck",
    [
      "--action-id",
      "org.freedesktop.systemd1.manage-units",
      "--process",
      String(process.pid),
      "--detail",
      "unit",
      unit,
      "--detail",
      "verb",
      "stop",
    ],
    { timeoutMs: 10_000 },
  );
  return r.code === 0;
}

/** PIDs in a unit's cgroup (the server and every worker or runner it spawned). */
export async function unitPids(
  deps: RuntimeDeps,
  unit: string,
  scope: SystemdScope,
): Promise<number[]> {
  const cg = await deps.exec(
    "systemctl",
    [scopeArg(scope), "show", "-p", "ControlGroup", "--value", unit],
    { timeoutMs: 10_000 },
  );
  const path = cg.stdout.trim();
  if (cg.code !== 0 || !path) return [];
  const procs = await deps.exec("cat", [`/sys/fs/cgroup${path}/cgroup.procs`], {
    timeoutMs: 5_000,
  });
  if (procs.code !== 0) return [];
  return procs.stdout
    .split("\n")
    .map((l) => Number.parseInt(l, 10))
    .filter((n) => Number.isFinite(n));
}

/** pid → MiB of every GPU compute process; null when nvidia-smi can't say. */
export async function gpuProcesses(deps: RuntimeDeps): Promise<Map<number, number> | null> {
  const r = await deps.exec(
    "nvidia-smi",
    ["--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
    { timeoutMs: 10_000 },
  );
  if (r.code !== 0) return null;
  const out = new Map<number, number>();
  for (const line of r.stdout.trim().split("\n")) {
    const [pid, mem] = line.split(",").map((x) => Number.parseInt(x.trim(), 10));
    if (Number.isFinite(pid)) out.set(pid as number, Number.isFinite(mem) ? (mem as number) : 0);
  }
  return out;
}

/** Ids the server says it is serving; null when the health body isn't a model list. */
export async function servedModels(deps: RuntimeDeps, url: string): Promise<string[] | null> {
  try {
    const res = await deps.fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    return Array.isArray(body.data) ? body.data.map((m) => String(m.id ?? "")) : null;
  } catch {
    return null;
  }
}

export async function gpuInfo(deps: RuntimeDeps, index = 0): Promise<GpuInfo | null> {
  const r = await deps.exec(
    "nvidia-smi",
    [
      `--id=${index}`,
      "--query-gpu=name,memory.total,memory.used,memory.free",
      "--format=csv,noheader,nounits",
    ],
    { timeoutMs: 10_000 },
  );
  if (r.code !== 0) return null;
  const parts =
    r.stdout
      .trim()
      .split("\n")[0]
      ?.split(",")
      .map((s) => s.trim()) ?? [];
  if (parts.length < 4) return null;
  const [name, total, used, free] = parts;
  const n = (s: string | undefined) => Number.parseInt(s ?? "", 10);
  if (![total, used, free].every((v) => Number.isFinite(n(v)))) return null;
  return { name: name ?? "GPU", totalMb: n(total), usedMb: n(used), freeMb: n(free) };
}
