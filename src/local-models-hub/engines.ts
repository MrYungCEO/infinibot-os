/**
 * Engine adapters for the Local Models hub: detect, one-click install from the
 * engine's own GitHub releases (sha256 digest checked), and health.
 * llama.cpp: ggml-org prebuilt for the card (CUDA / Vulkan / Metal).
 * Strata: Niko1221 Control package, then `strata update` pulls the engine from
 *   Strata's signed feed (the package checks the signature itself).
 * Basalt: jesdga95/basalt release archive (NVIDIA Blackwell only), plus a
 *   private Python venv for its server and the CUDA 13 runtime wheels.
 * Ollama: ollama/ollama release archive. LM Studio: their own installer only.
 */
import { resolveSharedDir } from "../config/paths.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HubEngineId } from "./catalog.js";
import type { Hardware } from "./hardware.js";

export type EngineInfo = {
  id: HubEngineId;
  label: string;
  installed: boolean;
  binPath?: string;
  version?: string;
  running: boolean;
  baseUrl: string;
  canInstall: boolean;
  installNote: string;
  installUrl?: string;
  platforms: NodeJS.Platform[];
};

export type Run = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number; cwd?: string },
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const realRun: Run = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: opts?.timeoutMs ?? 20_000, cwd: opts?.cwd, windowsHide: true, maxBuffer: 8 << 20 },
      (err, stdout, stderr) =>
        resolve({
          code: err ? ((err as { code?: number }).code ?? 1) : 0,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        }),
    );
  });

export const LABELS: Record<HubEngineId, string> = {
  llamacpp: "llama.cpp",
  strata: "Strata",
  basalt: "Basalt",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

const EXE = process.platform === "win32" ? ".exe" : "";

export function enginesRoot(): string {
  return path.join(resolveSharedDir(), "engines");
}

function firstExisting(list: Array<string | undefined>): string | undefined {
  return list.find((p) => p && fs.existsSync(p));
}

async function which(run: Run, name: string): Promise<string | undefined> {
  const r = await run(process.platform === "win32" ? "where" : "which", [name], {
    timeoutMs: 4000,
  });
  const p = r.stdout.split(/\r?\n/)[0]?.trim();
  return r.code === 0 && p ? p : undefined;
}

export async function binFor(id: HubEngineId, run: Run = realRun): Promise<string | undefined> {
  const home = os.homedir();
  const root = enginesRoot();
  switch (id) {
    case "llamacpp": {
      const found = [
        process.env.INFINIBOT_LLAMA_SERVER,
        path.join(root, "llamacpp", `llama-server${EXE}`),
        serveKitLlamaServer(home),
        path.join(home, ".local", "bin", "llama-server"),
        await which(run, "llama-server"),
      ].filter((p): p is string => Boolean(p && fs.existsSync(p)));
      // A GPU build ships its ggml backend library beside the server; prefer it over a CPU-only one.
      return found.find(hasGpuBackend) ?? found[0];
    }
    case "strata":
      return (
        firstExisting([
          process.env.INFINIBOT_STRATA,
          path.join(root, "strata", "bin", process.platform === "win32" ? "strata.cmd" : "strata"),
          path.join(home, "models", "engines", "strata", "bin", "strata"),
        ]) ?? (await which(run, "strata"))
      );
    case "basalt":
      return firstExisting([
        process.env.INFINIBOT_BASALT,
        path.join(root, "basalt", "bin", `basalt${EXE}`),
      ]);
    case "ollama":
      return (
        firstExisting([path.join(root, "ollama", "bin", `ollama${EXE}`)]) ??
        (await which(run, "ollama"))
      );
    case "lmstudio":
      return (
        firstExisting([
          path.join(home, ".lmstudio", "bin", `lms${EXE}`),
          path.join(home, ".local", "bin", "lms"),
        ]) ?? (await which(run, "lms"))
      );
  }
}

/** The serve kit's CUDA build (~/models/serve/serve-common.sh LLAMA_BUILD_CUDA default), if any. */
function serveKitLlamaServer(home: string): string | undefined {
  try {
    const text = fs.readFileSync(path.join(home, "models", "serve", "serve-common.sh"), "utf8");
    return /LLAMA_BUILD_CUDA=\$\{LLAMA_BUILD_CUDA:-([^}]+)\}/.exec(text)?.[1];
  } catch {
    return undefined;
  }
}

export function hasGpuBackend(bin: string): boolean {
  try {
    const dir = path.dirname(fs.realpathSync(bin));
    return fs.readdirSync(dir).some((f) => /ggml-(cuda|vulkan|metal|hip|sycl)/i.test(f));
  } catch {
    return false;
  }
}

const BASE: Record<HubEngineId, string> = {
  llamacpp: "http://127.0.0.1:8092/v1",
  strata: "http://127.0.0.1:8094/v1",
  basalt: "http://127.0.0.1:8095/v1",
  ollama: "http://127.0.0.1:11434",
  lmstudio: "http://127.0.0.1:1234/v1",
};

/** Basalt answers /health while it loads; it is ready once `loaded` is true. */
async function basaltLoaded(url: string, f: typeof fetch): Promise<boolean> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    const d = (await r.json().catch(() => ({}))) as { loaded?: boolean; status?: string };
    return d.loaded !== false;
  } catch {
    return false;
  }
}

/** The port of the Basalt unit the hub wrote, else the default. */
async function basaltBaseUrl(): Promise<string> {
  try {
    const dir = path.join(os.homedir(), ".config", "systemd", "user");
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("ib-basalt-") || !f.endsWith(".service")) continue;
      const m = /--port[ =](\d+)/.exec(fs.readFileSync(path.join(dir, f), "utf8"));
      if (m) return `http://127.0.0.1:${m[1]}/v1`;
    }
  } catch {
    /* no units */
  }
  return BASE.basalt;
}

async function up(url: string, f: typeof fetch): Promise<boolean> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

export const BASALT_DEFAULT_PORT = 8095;

/** The installed Basalt release, from the folder the installer writes (bin/basalt needs CUDA libs to run). */
function basaltVersion(bin: string): string | undefined {
  try {
    const v = fs.readFileSync(path.join(path.dirname(bin), "..", "VERSION"), "utf8").trim();
    return v.replace(/^v/, "") || undefined;
  } catch {
    return undefined;
  }
}

async function versionOf(id: HubEngineId, bin: string, run: Run): Promise<string | undefined> {
  if (id === "basalt") return basaltVersion(bin);
  const args = id === "llamacpp" ? ["--version"] : id === "lmstudio" ? ["version"] : ["--version"];
  const r = await run(bin, args, { timeoutMs: 8000 });
  const text = `${r.stdout}\n${r.stderr}`;
  const m = text.match(/(?:version[:\s]+|v)(\d+[\w.\-]*)/i) ?? text.match(/\b(\d+\.\d+\.\d+)\b/);
  return m?.[1];
}

export async function detectEngines(opts?: {
  run?: Run;
  fetch?: typeof fetch;
}): Promise<EngineInfo[]> {
  const run = opts?.run ?? realRun;
  const f = opts?.fetch ?? fetch;
  const ids: HubEngineId[] = ["llamacpp", "strata", "basalt", "ollama", "lmstudio"];
  return Promise.all(
    ids.map(async (id) => {
      const bin = await binFor(id, run);
      const base = id === "basalt" ? await basaltBaseUrl() : BASE[id];
      const probe =
        id === "ollama"
          ? `${BASE.ollama}/api/version`
          : id === "basalt"
            ? `${base.replace(/\/v1$/, "")}/health`
            : `${BASE[id]}/models`;
      const plan = installPlanNote(id);
      return {
        id,
        label: LABELS[id],
        installed: Boolean(bin),
        ...(bin ? { binPath: bin, version: await versionOf(id, bin, run) } : {}),
        running: id === "basalt" ? await basaltLoaded(probe, f) : await up(probe, f),
        baseUrl: base,
        ...plan,
      };
    }),
  );
}

function installPlanNote(
  id: HubEngineId,
): Pick<EngineInfo, "canInstall" | "installNote" | "installUrl" | "platforms"> {
  switch (id) {
    case "llamacpp":
      return {
        canInstall: true,
        installNote:
          "Prebuilt llama-server from ggml-org/llama.cpp releases, matched to your card.",
        platforms: ["linux", "win32", "darwin"],
      };
    case "strata":
      return {
        canInstall: process.platform !== "darwin",
        installNote:
          "Strata Control from Niko1221/Strata, then the engine for your card from Strata's signed feed. NVIDIA, AMD and Intel on Linux and Windows.",
        platforms: ["linux", "win32"],
      };
    case "basalt":
      return {
        canInstall: process.platform === "linux" || process.platform === "win32",
        installNote:
          "Basalt from jesdga95/basalt releases (sha256 checked), its Python server in a private venv and the CUDA 13 runtime. NVIDIA Blackwell cards only (RTX 50xx, sm_120/121).",
        installUrl: "https://github.com/jesdga95/basalt",
        platforms: ["linux", "win32"],
      };
    case "ollama":
      return {
        canInstall: true,
        installNote: "Ollama from its GitHub releases into InfiniBot's engines folder.",
        platforms: ["linux", "win32", "darwin"],
      };
    case "lmstudio":
      return {
        canInstall: false,
        installNote:
          "LM Studio ships its own installer. Install it, then press Refresh: InfiniBot finds its lms CLI and server.",
        installUrl: "https://lmstudio.ai/download",
        platforms: ["linux", "win32", "darwin"],
      };
  }
}

export type ReleaseAsset = {
  name: string;
  size: number;
  digest?: string;
  browser_download_url: string;
};

/** The asset for this machine, or null. Pure so it is testable. */
export function pickAsset(
  id: Exclude<HubEngineId, "lmstudio">,
  assets: ReleaseAsset[],
  hw: Pick<Hardware, "platform" | "arch"> & { vendor?: string },
): ReleaseAsset[] | null {
  const find = (re: RegExp) => assets.find((a) => re.test(a.name));
  const nv = hw.vendor === "nvidia";
  const x64 = hw.arch === "x64";
  if (id === "llamacpp") {
    if (hw.platform === "linux") {
      const a = find(
        nv && x64
          ? /^llama-b\d+-bin-ubuntu-cuda-13\.\d+-x64\.tar\.gz$/
          : x64
            ? /^llama-b\d+-bin-ubuntu-vulkan-x64\.tar\.gz$/
            : /^llama-b\d+-bin-ubuntu-arm64\.tar\.gz$/,
      );
      return a ? [a] : null;
    }
    if (hw.platform === "win32") {
      if (nv && x64) {
        const a = find(/^llama-b\d+-bin-win-cuda-13\.\d+-x64\.zip$/);
        const rt = find(/^cudart-llama-bin-win-cuda-13\.\d+-x64\.zip$/);
        return a && rt ? [a, rt] : null;
      }
      const a = find(/^llama-b\d+-bin-win-vulkan-x64\.zip$/);
      return a ? [a] : null;
    }
    if (hw.platform === "darwin") {
      const a = find(
        hw.arch === "arm64"
          ? /^llama-b\d+-bin-macos-arm64\.tar\.gz$/
          : /^llama-b\d+-bin-macos-x64\.tar\.gz$/,
      );
      return a ? [a] : null;
    }
    return null;
  }
  if (id === "basalt") {
    const arch = hw.arch === "arm64" ? "arm64" : hw.arch === "x64" ? "x64" : null;
    if (!nv || !arch || (hw.platform !== "linux" && hw.platform !== "win32")) return null;
    const re =
      hw.platform === "linux"
        ? new RegExp(`^basalt-v[\\d.]+-linux-${arch}\\.tar\\.gz$`)
        : new RegExp(`^basalt-v[\\d.]+-windows-${arch}\\.zip$`);
    const a = find(re);
    return a ? [a] : null;
  }
  if (id === "ollama") {
    const re =
      hw.platform === "linux"
        ? x64
          ? /^ollama-linux-amd64\.tar\.zst$/
          : /^ollama-linux-arm64\.tar\.zst$/
        : hw.platform === "win32"
          ? x64
            ? /^ollama-windows-amd64\.zip$/
            : /^ollama-windows-arm64\.zip$/
          : /^ollama-darwin\.tgz$/;
    const a = find(re);
    return a ? [a] : null;
  }
  // strata: the Control package (CLI + private Python); the engine comes from the signed feed.
  const re =
    hw.platform === "linux"
      ? x64
        ? /^strata-control-[\d.]+-linux-x86_64\.tar\.gz$/
        : /^strata-control-[\d.]+-linux-aarch64\.tar\.gz$/
      : hw.platform === "win32"
        ? /^strata-control-[\d.]+-windows-x86_64\.zip$/
        : /^strata-control-[\d.]+-macos-arm64\.tar\.gz$/;
  const a = find(re);
  return a ? [a] : null;
}

const RELEASE_REPO: Record<Exclude<HubEngineId, "lmstudio">, string> = {
  llamacpp: "ggml-org/llama.cpp",
  ollama: "ollama/ollama",
  strata: "Niko1221/Strata",
  basalt: "jesdga95/basalt",
};

async function releaseAssets(
  id: Exclude<HubEngineId, "lmstudio">,
  f: typeof fetch,
): Promise<ReleaseAsset[]> {
  // llama.cpp's "latest" can be an asset-less tag: take the newest release that has binaries.
  const res = await f(`https://api.github.com/repos/${RELEASE_REPO[id]}/releases?per_page=5`, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub releases ${RELEASE_REPO[id]}: HTTP ${res.status}`);
  const list = (await res.json()) as Array<{
    draft: boolean;
    prerelease: boolean;
    assets: ReleaseAsset[];
  }>;
  const rel =
    list.find((r) => !r.draft && !r.prerelease && r.assets.length >= (id === "basalt" ? 2 : 4)) ??
    list[0];
  return rel?.assets ?? [];
}

async function fetchVerified(
  a: ReleaseAsset,
  dest: string,
  f: typeof fetch,
  onBytes?: (n: number) => void,
): Promise<void> {
  const want = a.digest?.startsWith("sha256:") ? a.digest.slice(7) : null;
  if (!want) throw new Error(`${a.name} has no published sha256 digest; not installing`);
  const res = await f(a.browser_download_url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`${a.name}: HTTP ${res.status}`);
  const h = createHash("sha256");
  const out = fs.createWriteStream(dest);
  let n = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    h.update(chunk);
    if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    n += chunk.byteLength;
    onBytes?.(n);
  }
  await new Promise<void>((r) => out.end(() => r()));
  const got = h.digest("hex");
  if (got !== want) {
    fs.rmSync(dest, { force: true });
    throw new Error(`${a.name}: sha256 mismatch (expected ${want}, got ${got})`);
  }
}

async function extract(archive: string, into: string, run: Run): Promise<void> {
  fs.mkdirSync(into, { recursive: true });
  const args = archive.endsWith(".tar.zst")
    ? ["--zstd", "-xf", archive, "-C", into]
    : ["-xf", archive, "-C", into];
  const r = await run("tar", args, { timeoutMs: 600_000 });
  if (r.code !== 0) throw new Error(`extract ${path.basename(archive)}: ${r.stderr.trim()}`);
}

/** Move the folder holding `name` up to `root` (archives nest a versioned folder). */
function flattenTo(root: string, name: string): string | undefined {
  const stack = [root];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name === name) return p;
      if (e.isDirectory()) stack.push(p);
    }
  }
  return undefined;
}

export type InstallProgress = {
  phase: "download" | "extract" | "engine" | "done";
  bytes?: number;
  total?: number;
  note?: string;
};

export async function installEngine(
  id: HubEngineId,
  hw: Hardware,
  opts?: { fetch?: typeof fetch; run?: Run; onProgress?: (p: InstallProgress) => void },
): Promise<EngineInfo> {
  if (id === "lmstudio")
    throw new Error("LM Studio installs with its own installer: https://lmstudio.ai/download");
  const f = opts?.fetch ?? fetch;
  const run = opts?.run ?? realRun;
  const assets = pickAsset(id, await releaseAssets(id, f), {
    platform: hw.platform,
    arch: hw.arch,
    vendor: hw.primary?.vendor,
  });
  if (!assets) throw new Error(`No ${LABELS[id]} build for ${hw.platform}/${hw.arch}`);
  const total = assets.reduce((s, a) => s + a.size, 0);
  const target = path.join(enginesRoot(), id);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ib-engine-${id}-`));
  try {
    let base = 0;
    for (const a of assets) {
      const file = path.join(tmp, a.name);
      await fetchVerified(a, file, f, (n) =>
        opts?.onProgress?.({ phase: "download", bytes: base + n, total }),
      );
      base += a.size;
      opts?.onProgress?.({ phase: "extract", note: a.name });
      await extract(file, path.join(tmp, "x"), run);
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const x = path.join(tmp, "x");
    if (id === "llamacpp") {
      const server = flattenTo(x, `llama-server${EXE}`);
      if (!server) throw new Error("llama-server not found in the archive");
      fs.cpSync(path.dirname(server), target, { recursive: true });
      // Windows: the CUDA runtime zip unpacks beside, copy its DLLs next to the server.
      for (const e of fs.readdirSync(x))
        if (e.endsWith(".dll")) fs.copyFileSync(path.join(x, e), path.join(target, e));
    } else if (id === "ollama") {
      fs.cpSync(x, target, { recursive: true });
    } else if (id === "basalt") {
      const server = flattenTo(x, `basalt${EXE}`);
      if (!server) throw new Error("bin/basalt not found in the Basalt archive");
      // <archive>/bin/basalt → the archive's top folder holds serve/, tools/, data/, requirements.txt.
      fs.cpSync(path.dirname(path.dirname(server)), target, { recursive: true });
      const ver = /basalt-(v[\d.]+)-/.exec(assets[0].name)?.[1] ?? "";
      fs.writeFileSync(path.join(target, "VERSION"), `${ver}\n`);
      opts?.onProgress?.({ phase: "engine", note: "Basalt's Python server + CUDA 13 runtime" });
      await setupBasaltVenv(target, run);
    } else {
      fs.cpSync(x, target, { recursive: true });
      const launcher = flattenTo(target, process.platform === "win32" ? "strata.cmd" : "strata");
      if (!launcher) throw new Error("strata launcher not found in the Control package");
      fs.mkdirSync(path.join(target, "bin"), { recursive: true });
      const binLink = path.join(target, "bin", path.basename(launcher));
      if (launcher !== binLink) {
        fs.rmSync(binLink, { force: true });
        fs.symlinkSync(launcher, binLink);
      }
      opts?.onProgress?.({
        phase: "engine",
        note: "Engine for your card from Strata's signed feed",
      });
      const r = await run(binLink, ["update", "--yes"], { timeoutMs: 3_600_000 });
      if (r.code !== 0)
        throw new Error(`strata update: ${(r.stderr || r.stdout).trim().slice(-400)}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  opts?.onProgress?.({ phase: "done" });
  return (await detectEngines({ run, fetch: f })).find((e) => e.id === id)!;
}

/**
 * CUDA 13 runtime wheels Basalt's archive links against (libcudart.so.13, libcublas*.so.13).
 * Pinned to CUDA 13.0's runtime + cuBLAS 13.1 (the 0.7.3 archives build with CUDA 13.0.2): newer
 * 13.x minors can need a newer driver than Basalt's R580 minimum.
 */
export const BASALT_CUDA_WHEELS = [
  "nvidia-cuda-runtime==13.0.*",
  "nvidia-cublas==13.1.*",
  // cuBLAS depends on nvrtc unpinned; left alone pip takes the newest (13.5+), too new for R580.
  "nvidia-cuda-nvrtc==13.0.*",
];

async function findPython312(run: Run): Promise<string> {
  const names = process.platform === "win32" ? ["py"] : ["python3.13", "python3.12", "python3"];
  for (const n of names) {
    const args = n === "py" ? ["-3.12", "--version"] : ["--version"];
    const r = await run(n, args, { timeoutMs: 8000 });
    const m = /Python 3\.(\d+)/.exec(`${r.stdout}${r.stderr}`);
    if (r.code === 0 && m && Number(m[1]) >= 12) return n;
  }
  throw new Error(
    "Basalt's server needs Python 3.12 or newer. Install it, then install Basalt again.",
  );
}

/** `<basalt>/.venv` with the server's requirements and the CUDA 13 runtime, as Basalt's docs set it up. */
export async function setupBasaltVenv(target: string, run: Run = realRun): Promise<void> {
  const py = await findPython312(run);
  const venv = path.join(target, ".venv");
  const mk = await run(py, [...(py === "py" ? ["-3.12"] : []), "-m", "venv", venv], {
    timeoutMs: 300_000,
  });
  if (mk.code !== 0) throw new Error(`python venv: ${(mk.stderr || mk.stdout).trim().slice(-300)}`);
  const pip = path.join(venv, process.platform === "win32" ? "Scripts" : "bin", `pip${EXE}`);
  const req = await run(
    pip,
    [
      "install",
      "--disable-pip-version-check",
      "-r",
      path.join(target, "requirements.txt"),
      ...BASALT_CUDA_WHEELS,
    ],
    { timeoutMs: 1_800_000 },
  );
  if (req.code !== 0)
    throw new Error(`pip install: ${(req.stderr || req.stdout).trim().slice(-400)}`);
}

/** Folders holding the CUDA 13 runtime for Basalt: its venv's wheels first. */
export function basaltLibDirs(root: string): string[] {
  const out: string[] = [];
  const venvLib = path.join(root, ".venv", "lib");
  try {
    for (const py of fs.readdirSync(venvLib)) {
      const d = path.join(venvLib, py, "site-packages", "nvidia", "cu13", "lib");
      if (fs.existsSync(d)) out.push(d);
    }
  } catch {
    /* no venv */
  }
  const win = path.join(root, ".venv", "Lib", "site-packages", "nvidia", "cu13", "bin");
  if (fs.existsSync(win)) out.push(win);
  return out;
}
