/**
 * One-click "Download & set up": files from the maker's repo (sha256 checked),
 * the engine wired to serve them, context/offload sized for the card, and the
 * model registered as an InfiniBot provider (optionally the default).
 */
import { resolveSharedDir } from "../config/paths.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseConfigJson5,
  readConfigFileSnapshot,
  resolveConfigPath,
  validateConfigObjectWithPlugins,
  writeConfigFile,
} from "../config/config.js";
import type { InfinibotConfig } from "../config/types.infinibot.js";
import type { CatalogModel, CatalogQuant, HubEngineId } from "./catalog.js";
import { downloadVerified, resolveRemote, type Progress } from "./download.js";
import { BASALT_DEFAULT_PORT, binFor, enginesRoot, realRun, type Run } from "./engines.js";
import { isBlackwell } from "./hardware.js";
import type { Hardware } from "./hardware.js";
import { fitOf, kvMb } from "./picks.js";

export const MIN_FREE_DISK_MB = 30 * 1024;
const CONTEXTS = [131072, 65536, 32768, 16384, 8192];

export function modelsDir(): string {
  return process.env.INFINIBOT_MODELS_DIR ?? path.join(resolveSharedDir(), "models");
}

/** Largest context that fits on the card, and experts-on-CPU layers when an MoE spills. */
export function autoConfigure(
  model: CatalogModel,
  quant: CatalogQuant,
  vramMb: number,
  ramMb: number,
): { contextLength: number; cpuMoeLayers: number; fit: ReturnType<typeof fitOf> } {
  const weights = (quant.gpuBytes ?? quant.bytes) / 1048576;
  const budget = vramMb - 1500;
  for (const ctx of CONTEXTS) {
    if (ctx > model.contextMax) continue;
    if (weights + kvMb(model, ctx) <= budget)
      return { contextLength: ctx, cpuMoeLayers: 0, fit: "fits" };
  }
  const ctx = Math.min(32768, model.contextMax);
  const fit = fitOf(model, quant, vramMb, ramMb, ctx);
  if (fit !== "offload") return { contextLength: 8192, cpuMoeLayers: 0, fit };
  // Spill whole layers of experts: ~40 layers for the 35B MoE family.
  const layers = 40;
  const perLayer = weights / layers;
  const over = weights + kvMb(model, ctx) - budget;
  return {
    contextLength: ctx,
    cpuMoeLayers: Math.min(layers, Math.ceil(over / perLayer) + 1),
    fit,
  };
}

export function slugOf(model: CatalogModel, quant: CatalogQuant): string {
  return `${model.id}-${quant.id}`.toLowerCase().replace(/[^a-z0-9.-]+/g, "-");
}

export type SetupRequest = {
  modelId: string;
  quantId: string;
  engine: HubEngineId;
  setDefault?: boolean;
  /** Use files already on disk (a folder holding the quant's files) instead of downloading. */
  existingDir?: string;
};

export type SetupResult = {
  runtimeId?: string;
  provider: string;
  modelRef: string;
  baseUrl: string;
  files: Array<{ path: string; sha256?: string; reused: boolean }>;
  contextLength: number;
  cpuMoeLayers: number;
  unit?: string;
  setDefault: boolean;
};

export type SetupProgress = { step: string; file?: string; done?: number; total?: number };

type Deps = { fetch: typeof fetch; run: Run; home: string };

// ── config ──────────────────────────────────────────────────────────────────

async function patchConfig(mutate: (c: InfinibotConfig) => void): Promise<void> {
  const snap = await readConfigFileSnapshot();
  const parsed = parseConfigJson5(snap.raw ?? "{}");
  const cfg = (
    parsed.ok && parsed.parsed && typeof parsed.parsed === "object" ? parsed.parsed : {}
  ) as InfinibotConfig;
  const file = resolveConfigPath();
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-localmodels-${Date.now()}`);
  mutate(cfg);
  const v = validateConfigObjectWithPlugins(cfg);
  if (!v.ok)
    throw new Error(
      `config rejected: ${v.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
    );
  await writeConfigFile(cfg);
}

type ProviderModel = { id: string; name: string; contextWindow: number; reasoning: boolean };

export async function registerProvider(opts: {
  provider: string;
  baseUrl: string;
  model: ProviderModel & { maxTokens?: number; input?: string[] };
  runtime?: {
    id: string;
    label: string;
    unit: string;
    engine: "llamacpp" | "strata" | "basalt";
    vramMb: number;
  };
  setDefault?: boolean;
}): Promise<void> {
  await patchConfig((cfg) => {
    const c = cfg as Record<string, any>;
    c.models ??= {};
    c.models.providers ??= {};
    const existing = c.models.providers[opts.provider];
    const models = (existing?.models ?? []).filter((m: { id: string }) => m.id !== opts.model.id);
    c.models.providers[opts.provider] = {
      baseUrl: opts.baseUrl,
      apiKey: existing?.apiKey ?? "none",
      api: "openai-completions",
      models: [
        ...models,
        {
          id: opts.model.id,
          name: opts.model.name,
          api: "openai-completions",
          reasoning: opts.model.reasoning,
          input: opts.model.input ?? ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: opts.model.contextWindow,
          maxTokens: opts.model.maxTokens ?? 8192,
        },
      ],
    };
    const ref = `${opts.provider}/${opts.model.id}`;
    c.agents ??= {};
    c.agents.defaults ??= {};
    c.agents.defaults.models ??= {};
    c.agents.defaults.models[ref] ??= {};
    if (opts.runtime) {
      c.localRuntimes ??= {};
      c.localRuntimes.runtimes ??= {};
      c.localRuntimes.runtimes[opts.runtime.id] = {
        label: opts.runtime.label,
        kind: "systemd",
        unit: opts.runtime.unit,
        baseUrl: opts.baseUrl,
        providers: [opts.provider],
        models: [opts.model.id],
        engine: opts.runtime.engine,
        vramMb: opts.runtime.vramMb,
        startupTimeoutSec: 900,
        etaSec: 90,
        idleStopMinutes: 30,
        startAtBoot: false,
      };
    }
    if (opts.setDefault) {
      const cur = c.agents.defaults.model;
      const prev = typeof cur === "string" ? cur : cur?.primary;
      const fallbacks = (typeof cur === "object" && cur?.fallbacks) || [];
      c.agents.defaults.model = {
        ...(typeof cur === "object" ? cur : {}),
        primary: ref,
        fallbacks:
          prev && prev !== ref
            ? [prev, ...fallbacks.filter((f: string) => f !== prev && f !== ref)]
            : fallbacks,
      };
    }
  });
}

// ── systemd units (Linux) ───────────────────────────────────────────────────

function usedPorts(home: string): Set<number> {
  const dir = path.join(home, ".config", "systemd", "user");
  const out = new Set<number>();
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".service")) continue;
      for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/--port[ =](\d+)/g))
        out.add(Number(m[1]));
    }
  } catch {
    /* none */
  }
  return out;
}

/** Re-running setup for the same unit keeps its port. */
function unitPort(home: string, unit: string): number | undefined {
  try {
    const m = /--port[ =](\d+)/.exec(
      fs.readFileSync(path.join(home, ".config", "systemd", "user", unit), "utf8"),
    );
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

export function pickPort(home: string, from = 8100): number {
  const used = usedPorts(home);
  for (let p = from; p < from + 100; p++) if (!used.has(p)) return p;
  throw new Error("no free port in 8100-8199");
}

const LLAMA_WRAPPER = `#!/bin/bash
# InfiniBot Local Models: llama-server for one model. Env (unit + InfiniBot settings drop-in):
# MODEL PORT ALIAS CTX CTK CTV NCMOE MTP MTP_N_MAX EXTRA_ARGS LLAMA_SERVER
set -euo pipefail
CTX=\${CTX:-32768}; CTK=\${CTK:-q8_0}; CTV=\${CTV:-q8_0}
ARGS=(-m "$MODEL" --host 127.0.0.1 --port "$PORT" --alias "$ALIAS" -c "$CTX" -ngl 99 -fa on
  -ctk "$CTK" -ctv "$CTV" --parallel 1 --jinja --reasoning-format deepseek --cache-prompt --metrics --no-webui)
[ -n "\${NCMOE:-}" ] && [ "\${NCMOE}" != "0" ] && ARGS+=(--n-cpu-moe "$NCMOE")
if [ "\${MTP:-auto}" != "off" ] && [ -n "\${MTP_GGUF:-}" ]; then ARGS+=(--spec-type draft-mtp --spec-draft-n-max "\${MTP_N_MAX:-2}"); fi
# shellcheck disable=SC2206
[ -n "\${EXTRA_ARGS:-}" ] && ARGS+=($EXTRA_ARGS)
exec "$LLAMA_SERVER" "\${ARGS[@]}"
`;

function writeUnit(
  home: string,
  unit: string,
  description: string,
  env: Record<string, string>,
  exec: string,
  extra: { unit?: string[]; service?: string[] } = {},
): void {
  const dir = path.join(home, ".config", "systemd", "user");
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    "[Unit]",
    `Description=${description}`,
    "After=network-online.target",
    "# Written by InfiniBot Local Models. Started/stopped by InfiniBot's local-runtime manager.",
    ...(extra.unit ?? []),
    "",
    "[Service]",
    "Type=simple",
    ...Object.entries(env).map(([k, v]) => `Environment="${k}=${v}"`),
    `ExecStart=${exec}`,
    "Restart=on-failure",
    "RestartSec=10",
    // Strata and llama-server exit 130 on SIGINT: a clean stop, not a failure.
    "SuccessExitStatus=130 143",
    "TimeoutStartSec=900",
    "KillSignal=SIGINT",
    ...(extra.service ?? []),
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ];
  fs.writeFileSync(path.join(dir, unit), lines.join("\n"));
}

// ── files ───────────────────────────────────────────────────────────────────

function checkDisk(hw: Hardware, needBytes: number): void {
  const needMb = needBytes / 1048576;
  if (hw.disk.freeMb - needMb < MIN_FREE_DISK_MB) {
    throw new Error(
      `Not enough disk: ${Math.round(hw.disk.freeMb / 1024)} GB free, the model needs ${Math.round(needMb / 1024)} GB and ${MIN_FREE_DISK_MB / 1024} GB must stay free.`,
    );
  }
}

async function fetchFiles(
  model: CatalogModel,
  quant: CatalogQuant,
  hw: Hardware,
  deps: Deps,
  onProgress: (p: SetupProgress) => void,
  existingDir?: string,
): Promise<Array<{ path: string; sha256?: string; reused: boolean }>> {
  if (existingDir) {
    return quant.files.map((f) => {
      const p = path.join(existingDir, path.basename(f.path));
      if (!fs.existsSync(p)) throw new Error(`missing ${p}`);
      return { path: p, reused: true };
    });
  }
  const dir = path.join(modelsDir(), model.id, quant.id);
  const have = quant.files.reduce((s, f) => {
    const p = path.join(dir, path.basename(f.path));
    return s + (fs.existsSync(p) ? fs.statSync(p).size : 0);
  }, 0);
  checkDisk(hw, Math.max(0, quant.bytes - have));
  const out = [];
  for (const f of quant.files) {
    onProgress({ step: "checksum", file: f.path });
    const remote = await resolveRemote(f, deps.fetch);
    const r = await downloadVerified(remote, path.join(dir, path.basename(f.path)), {
      fetch: deps.fetch,
      onProgress: (p: Progress) =>
        onProgress({ step: p.phase, file: f.path, done: p.done, total: p.total }),
    });
    out.push(r);
  }
  return out;
}

// ── per engine ──────────────────────────────────────────────────────────────

export async function setupModel(
  model: CatalogModel,
  quant: CatalogQuant,
  req: SetupRequest,
  hw: Hardware,
  onProgress: (p: SetupProgress) => void,
  deps: Deps = { fetch, run: realRun, home: os.homedir() },
): Promise<SetupResult> {
  const support = model.engines[req.engine];
  if (!support?.supported)
    throw new Error(`${req.engine} can't run ${model.name}: ${support?.reason ?? "unsupported"}`);
  const bin = await binFor(req.engine, deps.run);
  if (!bin) throw new Error(`${req.engine} is not installed. Install it first.`);
  const vramMb = hw.primary?.vramMb ?? 0;
  const auto = autoConfigure(model, quant, vramMb, hw.ramMb);
  const slug = slugOf(model, quant);
  const reasoning = model.family.startsWith("qwen");

  if (req.engine === "ollama") {
    if (support.tag && !req.existingDir) {
      onProgress({ step: "pull", file: support.tag });
      const res = await deps.fetch("http://127.0.0.1:11434/api/pull", {
        method: "POST",
        body: JSON.stringify({ model: support.tag, stream: true }),
      });
      if (!res.ok || !res.body) throw new Error(`ollama pull ${support.tag}: HTTP ${res.status}`);
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += Buffer.from(chunk).toString("utf8");
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as {
            status?: string;
            completed?: number;
            total?: number;
            error?: string;
          };
          if (ev.error) throw new Error(`ollama pull: ${ev.error}`);
          onProgress({ step: ev.status ?? "pull", done: ev.completed, total: ev.total });
        }
      }
      // Ollama checks every layer's sha256 digest itself during pull.
      return {
        provider: "ollama",
        modelRef: `ollama/${support.tag}`,
        baseUrl: "http://127.0.0.1:11434",
        files: [],
        contextLength: auto.contextLength,
        cpuMoeLayers: 0,
        setDefault: false,
      };
    }
    const files = await fetchFiles(model, quant, hw, deps, onProgress, req.existingDir);
    const name = `${slug}`;
    const modelfile = path.join(path.dirname(files[0].path), "Modelfile");
    fs.writeFileSync(modelfile, `FROM ${files[0].path}\nPARAMETER num_ctx ${auto.contextLength}\n`);
    onProgress({ step: "create", file: name });
    const r = await deps.run(bin, ["create", name, "-f", modelfile], { timeoutMs: 1_800_000 });
    if (r.code !== 0)
      throw new Error(`ollama create: ${(r.stderr || r.stdout).trim().slice(-300)}`);
    return {
      provider: "ollama",
      modelRef: `ollama/${name}:latest`,
      baseUrl: "http://127.0.0.1:11434",
      files,
      contextLength: auto.contextLength,
      cpuMoeLayers: 0,
      setDefault: false,
    };
  }

  if (req.engine === "lmstudio") {
    const files = await fetchFiles(model, quant, hw, deps, onProgress, req.existingDir);
    // LM Studio reads <models>/<publisher>/<repo>/<file>; hard-link so no second copy is stored.
    const repo = quant.files[0].repo;
    const lmDir = path.join(deps.home, ".lmstudio", "models", ...repo.split("/"));
    fs.mkdirSync(lmDir, { recursive: true });
    for (const f of files) {
      const dest = path.join(lmDir, path.basename(f.path));
      if (!fs.existsSync(dest)) {
        try {
          fs.linkSync(f.path, dest);
        } catch {
          fs.copyFileSync(f.path, dest);
        }
      }
    }
    const identifier = slug;
    onProgress({ step: "load", file: identifier });
    await deps.run(bin, ["server", "start"], { timeoutMs: 60_000 });
    const key = `${repo}/${path.basename(files[0].path)}`;
    const r = await deps.run(
      bin,
      [
        "load",
        key,
        "--identifier",
        identifier,
        "--context-length",
        String(auto.contextLength),
        "--gpu",
        "max",
        "-y",
      ],
      { timeoutMs: 600_000 },
    );
    if (r.code !== 0) throw new Error(`lms load: ${(r.stderr || r.stdout).trim().slice(-300)}`);
    const baseUrl = "http://127.0.0.1:1234/v1";
    await registerProvider({
      provider: "lmstudio",
      baseUrl,
      model: {
        id: identifier,
        name: `${model.name} ${quant.label} (LM Studio)`,
        contextWindow: auto.contextLength,
        reasoning,
      },
      setDefault: req.setDefault,
    });
    return {
      provider: "lmstudio",
      modelRef: `lmstudio/${identifier}`,
      baseUrl,
      files,
      contextLength: auto.contextLength,
      cpuMoeLayers: 0,
      setDefault: Boolean(req.setDefault),
    };
  }

  if (process.platform !== "linux") {
    throw new Error(
      `${req.engine} setup runs as a background service on Linux. On ${process.platform}, use Ollama or LM Studio for now.`,
    );
  }

  if (req.engine === "basalt") return setupBasalt(model, quant, req, hw, onProgress, deps, bin);

  if (req.engine === "strata") {
    if (support.quants && !support.quants.includes(quant.id))
      throw new Error(`Strata has no ${quant.id} build of ${model.name}`);
    const unit = `strata-${slug}.service`;
    const port = unitPort(deps.home, unit) ?? pickPort(deps.home, 8094);
    const files = req.existingDir
      ? await fetchFiles(model, quant, hw, deps, onProgress, req.existingDir)
      : [];
    const ggufDir = files.length ? path.dirname(files[0].path) : "";
    const env: Record<string, string> = {
      STRATA: bin,
      STRATA_FAMILY: support.family ?? model.id,
      STRATA_MODEL: quant.id,
      PORT: String(port),
      STRATA_CONTEXT: String(Math.min(auto.contextLength, 65536)),
      ...(ggufDir ? { STRATA_GGUF_DIR: ggufDir } : {}),
    };
    if (!ggufDir) {
      // No local files: Strata downloads them from its own source (official repos) on first setup.
      onProgress({ step: "strata-download", file: `${env.STRATA_FAMILY} ${quant.id}` });
      const r = await deps.run(
        bin,
        [
          "install",
          "--family",
          env.STRATA_FAMILY,
          "--model",
          quant.id,
          "--context",
          env.STRATA_CONTEXT,
          "--vision",
          "no",
          "--port",
          String(port),
          "--host",
          "127.0.0.1",
          "--no-browser",
          "--no-start",
          "--yes",
        ],
        { timeoutMs: 6 * 3_600_000 },
      );
      if (r.code !== 0)
        throw new Error(`strata install: ${(r.stderr || r.stdout).trim().slice(-400)}`);
    }
    const script = writeStrataWrapper(deps.home);
    writeUnit(
      deps.home,
      unit,
      `Strata ${model.name} ${quant.id} on :${port}`,
      env,
      `/bin/bash -lc 'exec ${script} # --host 127.0.0.1 --port ${port}'`,
    );
    await deps.run("systemctl", ["--user", "daemon-reload"]);
    const provider = `strata-${model.id}`.replace(/[^a-z0-9-]+/g, "-");
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    const modelIdOnServer = `${support.family ?? model.id}-${quant.id}`.toLowerCase();
    await registerProvider({
      provider,
      baseUrl,
      model: {
        id: modelIdOnServer,
        name: `${model.name} ${quant.label} (Strata)`,
        contextWindow: Number(env.STRATA_CONTEXT),
        reasoning,
      },
      runtime: {
        id: `strata-${slug}`,
        label: `Strata ${model.name} ${quant.label}`,
        unit,
        engine: "strata",
        vramMb: Math.min(vramMb - 1000, 30000),
      },
      setDefault: req.setDefault,
    });
    return {
      runtimeId: `strata-${slug}`,
      provider,
      modelRef: `${provider}/${modelIdOnServer}`,
      baseUrl,
      files,
      contextLength: Number(env.STRATA_CONTEXT),
      cpuMoeLayers: 0,
      unit,
      setDefault: Boolean(req.setDefault),
    };
  }

  // llama.cpp
  const files = await fetchFiles(model, quant, hw, deps, onProgress, req.existingDir);
  const unit = `ib-llamacpp-${slug}.service`;
  const port = unitPort(deps.home, unit) ?? pickPort(deps.home);
  const wrapper = path.join(enginesRoot(), "serve-llamacpp.sh");
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.writeFileSync(wrapper, LLAMA_WRAPPER, { mode: 0o755 });
  const env: Record<string, string> = {
    LLAMA_SERVER: bin,
    MODEL: files[0].path,
    PORT: String(port),
    ALIAS: slug,
    CTX: String(auto.contextLength),
    ...(auto.cpuMoeLayers ? { NCMOE: String(auto.cpuMoeLayers) } : {}),
  };
  writeUnit(
    deps.home,
    unit,
    `llama.cpp ${model.name} ${quant.id} on :${port}`,
    env,
    `/bin/bash -lc 'exec ${wrapper} # --host 127.0.0.1 --port ${port}'`,
  );
  await deps.run("systemctl", ["--user", "daemon-reload"]);
  const provider = `llamacpp-${slug}`.replace(/\./g, "-");
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const vramNeed = Math.round(
    Math.min(vramMb - 500, quant.bytes / 1048576 + kvMb(model, auto.contextLength) + 1500),
  );
  await registerProvider({
    provider,
    baseUrl,
    model: {
      id: slug,
      name: `${model.name} ${quant.label} (llama.cpp)`,
      contextWindow: auto.contextLength,
      reasoning,
    },
    runtime: {
      id: provider,
      label: `llama.cpp ${model.name} ${quant.label}`,
      unit,
      engine: "llamacpp",
      vramMb: vramNeed,
    },
    setDefault: req.setDefault,
  });
  return {
    runtimeId: provider,
    provider,
    modelRef: `${provider}/${slug}`,
    baseUrl,
    files,
    contextLength: auto.contextLength,
    cpuMoeLayers: auto.cpuMoeLayers,
    unit,
    setDefault: Boolean(req.setDefault),
  };
}

const STRATA_WRAPPER = `#!/bin/bash
# InfiniBot Local Models: Strata for one model. Env: STRATA STRATA_FAMILY STRATA_MODEL PORT
# STRATA_GGUF_DIR (own files) STRATA_CONTEXT STRATA_KV STRATA_THINKING STRATA_EFFORT.
# Settings changes rewrite the run config (strata install --no-start), then serve in the foreground.
set -euo pipefail
CTX=\${STRATA_CONTEXT:-65536}; KV=\${STRATA_KV:-int8}; THINK=\${STRATA_THINKING:-on}; EFFORT=\${STRATA_EFFORT:-high}
ID=$(echo "\${STRATA_FAMILY}-\${STRATA_MODEL}" | tr 'A-Z' 'a-z')
CONFIG=$HOME/.local/share/strata/install/strata-\${ID}.json
STAMP=$HOME/.local/share/strata/install/.infinibot-\${ID}.stamp
WANT="ctx=$CTX kv=$KV think=$THINK effort=$EFFORT"
if [ ! -f "$CONFIG" ] || [ "$(cat "$STAMP" 2>/dev/null)" != "$WANT" ]; then
  GG=(); [ -n "\${STRATA_GGUF_DIR:-}" ] && GG=(--gguf-dir "$STRATA_GGUF_DIR")
  "$STRATA" install --family "$STRATA_FAMILY" --model "$STRATA_MODEL" "\${GG[@]}" --context "$CTX" --kv "$KV" \\
    --vision no --thinking "$THINK" --effort "$EFFORT" --host 127.0.0.1 --port "$PORT" --no-browser --no-start --yes
  echo "$WANT" > "$STAMP"
fi
exec "$STRATA" serve --profile "$CONFIG" --host 127.0.0.1 --port "$PORT" --parallel 1 --shutdown-timeout 20
`;

function writeStrataWrapper(_home: string): string {
  const p = path.join(enginesRoot(), "serve-strata.sh");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, STRATA_WRAPPER, { mode: 0o755 });
  return p;
}

// ── Basalt ──────────────────────────────────────────────────────────────────

/**
 * Basalt defaults for Qwen4-35B-A3B on one card (Basalt's model doc + the
 * settings measured at ~700 tok/s on an RTX 5090): int8 KV, the full 262K
 * context, vision on demand, sampling temp 0.4 / top-k 64 / top-p 0.95 / min-p 0.01.
 */
export const BASALT_DEFAULTS = {
  contextLength: 262144,
  kv: "int8",
  vision: "dynamic",
  maxRunning: 8,
  temperature: 0.4,
  topK: 64,
  topP: 0.95,
  minP: 0.01,
} as const;

/** `--ple-io ram` locks the ~10.7 GB n-gram table in RAM: only with 64 GB or more. */
/**
 * GiB of experts Basalt may pin in page-locked RAM. Left on auto it takes most of the RAM free
 * at start, which the kernel cannot reclaim, so the machine OOMs when other programs grow.
 */
export function basaltResidentGib(ramMb: number): number {
  const gb = ramMb / 1024;
  if (gb <= 64) return 4;
  if (gb <= 128) return 12;
  return 24;
}

/** systemd memory guard: Basalt is killed alone (and stops retrying) before the machine runs out. */
export function basaltUnitGuards(ramMb: number): { unit: string[]; service: string[] } {
  const maxGib = Math.min(basaltResidentGib(ramMb) + 14, Math.floor((ramMb / 1024) * 0.6));
  return {
    unit: ["StartLimitIntervalSec=600", "StartLimitBurst=3"],
    service: [`MemoryMax=${maxGib}G`, "OOMScoreAdjust=500"],
  };
}

/** VRAM the local-runtime scheduler needs free before starting Basalt. */
export function basaltVramMb(quant: CatalogQuant, cardMb: number): number {
  const need = Math.round((quant.gpuBytes ?? quant.bytes) / 1048576) + 1536;
  return cardMb > 0 ? Math.min(need, cardMb - 500) : need;
}

export function basaltPleIo(ramMb: number): "ram" | "direct" {
  return ramMb >= 63 * 1024 ? "ram" : "direct";
}

const BASALT_WRAPPER = `#!/bin/bash
# InfiniBot Local Models: Basalt serving one pack. Env (unit + InfiniBot settings drop-in):
# BASALT PACK PORT ALIAS BASALT_CONTEXT BASALT_KV BASALT_PLE_IO BASALT_VISION BASALT_MAX_RUNNING
# BASALT_SPEC BASALT_EFFORT BASALT_TEMP BASALT_TOP_K BASALT_TOP_P BASALT_MIN_P
# The run config is rewritten from the env at every start, then served in the foreground.
set -euo pipefail
ROOT=$(cd "$(dirname "$BASALT")/.." && pwd)
for d in "$ROOT"/.venv/lib/python3*/site-packages/nvidia/cu13/lib; do
  [ -d "$d" ] && export LD_LIBRARY_PATH="$d\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
done
CONF_DIR=\${BASALT_CONF_DIR:-$HOME/.infinibot/engines/basalt-run}
mkdir -p "$CONF_DIR"
CONFIG="$CONF_DIR/basalt-\${ALIAS}.json"
E=""; [ -n "\${BASALT_EFFORT:-}" ] && [ "\${BASALT_EFFORT}" != "default" ] && E=", \\"reasoning-effort\\": \\"\${BASALT_EFFORT}\\""
S=""; [ -n "\${BASALT_SPEC:-}" ] && S=", \\"spec\\": \${BASALT_SPEC}"
R=""; [ -n "\${BASALT_RESIDENT_GIB:-}" ] && R=", \\"resident-budget-gib\\": \${BASALT_RESIDENT_GIB}"
cat > "$CONFIG.tmp" <<JSON
{
  "version": 2,
  "models": [{
    "model": "$PACK", "alias": "$ALIAS", "gpu": "0",
    "kv": "\${BASALT_KV:-int8}", "max-context": \${BASALT_CONTEXT:-262144},
    "max-running": \${BASALT_MAX_RUNNING:-8}, "vision": "\${BASALT_VISION:-dynamic}",
    "ple-io": "\${BASALT_PLE_IO:-direct}",
    "temperature": \${BASALT_TEMP:-0.4}, "top-k": \${BASALT_TOP_K:-64},
    "top-p": \${BASALT_TOP_P:-0.95}, "min-p": \${BASALT_MIN_P:-0.01}$E$S$R
  }],
  "server": { "host": "127.0.0.1", "port": $PORT }
}
JSON
mv "$CONFIG.tmp" "$CONFIG"
PY=(); [ -x "$ROOT/.venv/bin/python" ] && PY=(--python "$ROOT/.venv/bin/python")
exec "$BASALT" serve --config "$CONFIG" "\${PY[@]}"
`;

export function writeBasaltWrapper(): string {
  const p = path.join(enginesRoot(), "serve-basalt.sh");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, BASALT_WRAPPER, { mode: 0o755 });
  return p;
}

/** The model name Basalt reports (its alias) and InfiniBot's provider id for it. */
export function basaltIds(
  model: CatalogModel,
  quant: CatalogQuant,
): {
  alias: string;
  provider: string;
} {
  return {
    alias: slugOf(model, quant),
    provider: `basalt-${model.family}`.replace(/[^a-z0-9-]+/g, "-"),
  };
}

async function setupBasalt(
  model: CatalogModel,
  quant: CatalogQuant,
  req: SetupRequest,
  hw: Hardware,
  onProgress: (p: SetupProgress) => void,
  deps: Deps,
  bin: string,
): Promise<SetupResult> {
  const support = model.engines.basalt;
  if (support.quants && !support.quants.includes(quant.id))
    throw new Error(
      `Basalt runs ${model.name} from its own pack (${support.quants.join(", ")}), not ${quant.id}`,
    );
  if (!isBlackwell(hw.primary))
    throw new Error(
      `Basalt needs an NVIDIA Blackwell card (RTX 50xx, compute 12.x); this machine has ${hw.primary?.name ?? "no NVIDIA GPU"}.`,
    );
  const files = await fetchFiles(model, quant, hw, deps, onProgress, req.existingDir);
  const { alias, provider } = basaltIds(model, quant);
  const unit = `ib-basalt-${slugOf(model, quant)}.service`;
  const port = unitPort(deps.home, unit) ?? pickPort(deps.home, BASALT_DEFAULT_PORT);
  const ctx = Math.min(BASALT_DEFAULTS.contextLength, model.contextMax);
  const env: Record<string, string> = {
    BASALT: bin,
    PACK: files[0].path,
    PORT: String(port),
    ALIAS: alias,
    BASALT_CONTEXT: String(ctx),
    BASALT_KV: BASALT_DEFAULTS.kv,
    BASALT_PLE_IO: basaltPleIo(hw.ramMb),
    BASALT_VISION: BASALT_DEFAULTS.vision,
    BASALT_MAX_RUNNING: String(BASALT_DEFAULTS.maxRunning),
    BASALT_RESIDENT_GIB: String(basaltResidentGib(hw.ramMb)),
  };
  const script = writeBasaltWrapper();
  writeUnit(
    deps.home,
    unit,
    `Basalt ${model.name} ${quant.id} on :${port}`,
    env,
    `/bin/bash -lc 'exec ${script} # --host 127.0.0.1 --port ${port}'`,
    basaltUnitGuards(hw.ramMb),
  );
  await deps.run("systemctl", ["--user", "daemon-reload"]);
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  await registerProvider({
    provider,
    baseUrl,
    model: {
      id: alias,
      name: `${model.name} ${quant.label} (Basalt)`,
      contextWindow: ctx,
      reasoning: true,
      maxTokens: 32768,
      input: model.tags.includes("vision") ? ["text", "image"] : ["text"],
    },
    runtime: {
      id: `basalt-${slugOf(model, quant)}`,
      label: `Basalt ${model.name} ${quant.label}`,
      unit,
      engine: "basalt",
      // What the scheduler must find free: the pack's GPU share + headroom. Basalt sizes its expert
      // cache and KV to whatever is left, so claiming the whole card blocked starts beside TTS etc.
      vramMb: basaltVramMb(quant, hw.primary?.vramMb ?? 0),
    },
    setDefault: req.setDefault,
  });
  return {
    runtimeId: `basalt-${slugOf(model, quant)}`,
    provider,
    modelRef: `${provider}/${alias}`,
    baseUrl,
    files,
    contextLength: ctx,
    cpuMoeLayers: 0,
    unit,
    setDefault: Boolean(req.setDefault),
  };
}
