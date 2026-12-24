/**
 * Local Models hub state: what the card is, which engines exist, every
 * catalog model × quant × engine with its fit, published numbers for the
 * card class, files already on disk, and measured speeds. Long work (engine
 * installs, downloads) runs as jobs the UI polls.
 */
import { resolveSharedDir } from "../config/paths.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../config/config.js";
import { HUB_ENGINES, loadCatalog, type CatalogModel, type HubEngineId } from "./catalog.js";
import { detectEngines, installEngine, type EngineInfo } from "./engines.js";
import { detectHardware, isBlackwell, type Hardware } from "./hardware.js";
import {
  candidatesFor,
  fitOf,
  pickBest,
  preferredEngine,
  publishedFor,
  type Fit,
  type Picks,
} from "./picks.js";
import { modelsDir, setupModel, type SetupResult } from "./setup.js";

// ── measured speeds ─────────────────────────────────────────────────────────

export type Measured = {
  modelId: string;
  quantId?: string;
  engine: HubEngineId;
  provider: string;
  tps: number;
  prefillTps?: number;
  /** Total tok/s with `concurrency` requests at once (Basalt's continuous batching). */
  aggregateTps?: number;
  concurrency?: number;
  at: number;
  note?: string;
};

function measuredPath(): string {
  return path.join(resolveSharedDir(), "local-models", "measured.json");
}

export function readMeasured(): Measured[] {
  try {
    const l = JSON.parse(fs.readFileSync(measuredPath(), "utf8"));
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
}

function writeMeasured(m: Measured): void {
  const list = readMeasured().filter(
    (x) => !(x.provider === m.provider && x.modelId === m.modelId && x.engine === m.engine),
  );
  fs.mkdirSync(path.dirname(measuredPath()), { recursive: true });
  fs.writeFileSync(measuredPath(), JSON.stringify([...list, m], null, 2));
}

const BENCH_PROMPT =
  "Write a production-quality Python 3 class `TTLCache` implementing an LRU cache with per-entry time-to-live, O(1) get/put, a max size and thread safety.";

/** One fixed coding prompt, thinking off, 400 tokens; reads the engine's own timings when it has them. */
export async function benchProvider(opts: {
  provider: string;
  model: string;
  modelId: string;
  engine: HubEngineId;
  f?: typeof fetch;
}): Promise<Measured> {
  const cfg = loadConfig() as { models?: { providers?: Record<string, { baseUrl?: string }> } };
  const base =
    cfg.models?.providers?.[opts.provider]?.baseUrl?.replace(/\/$/, "") ??
    (opts.provider === "ollama" ? "http://127.0.0.1:11434/v1" : "");
  if (!base) throw new Error(`unknown provider ${opts.provider}`);
  const url = `${base.endsWith("/v1") ? base : `${base}/v1`}/chat/completions`;
  // Warm-up: the first call loads the model; don't time the load.
  await (opts.f ?? fetch)(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: opts.model,
      messages: [{ role: "user", content: "Hi" }],
      max_tokens: 1,
      stream: false,
    }),
    signal: AbortSignal.timeout(900_000),
  }).catch(() => undefined);
  const basalt = opts.engine === "basalt";
  const benchBody = (i = 0) =>
    JSON.stringify({
      model: opts.model,
      messages: [{ role: "user", content: BENCH_PROMPT }],
      max_tokens: 400,
      temperature: 0.7,
      seed: 42 + i,
      // Basalt reads reasoning_effort ("none" = thinking off); llama.cpp/vLLM the template switch.
      ...(basalt
        ? { reasoning_effort: "none" }
        : { chat_template_kwargs: { enable_thinking: false } }),
      stream: false,
    });
  type BenchReply = {
    usage?: { completion_tokens?: number };
    timings?: { predicted_per_second?: number; prompt_per_second?: number };
  };
  const one = async (i = 0): Promise<BenchReply> => {
    const res = await (opts.f ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: benchBody(i),
      signal: AbortSignal.timeout(600_000),
    });
    if (!res.ok) throw new Error(`bench: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as BenchReply;
  };
  const t0 = Date.now();
  const d = await one();
  const wall = (Date.now() - t0) / 1000;
  // Basalt batches requests: also time 8 at once (its --max-running default in the hub).
  let aggregate: { tps: number; n: number } | undefined;
  if (basalt) {
    const n = 8;
    const t1 = Date.now();
    const all = await Promise.all(Array.from({ length: n }, (_, i) => one(i + 1)));
    const secs = (Date.now() - t1) / 1000;
    const toks = all.reduce((s, r) => s + (r.usage?.completion_tokens ?? 0), 0);
    if (toks > 0) aggregate = { tps: Math.round((toks / secs) * 10) / 10, n };
  }
  const tps =
    d.timings?.predicted_per_second ??
    (d.usage?.completion_tokens ? d.usage.completion_tokens / wall : 0);
  if (!tps) throw new Error("bench: no tokens returned");
  const m: Measured = {
    modelId: opts.modelId,
    engine: opts.engine,
    provider: opts.provider,
    tps: Math.round(tps * 10) / 10,
    ...(d.timings?.prompt_per_second
      ? { prefillTps: Math.round(d.timings.prompt_per_second) }
      : {}),
    ...(aggregate ? { aggregateTps: aggregate.tps, concurrency: aggregate.n } : {}),
    at: Date.now(),
    note: d.timings ? "engine timings" : "wall clock after warm-up, incl. prompt",
  };
  writeMeasured(m);
  return m;
}

// ── local files + configured runtimes ───────────────────────────────────────

function candidateDirs(model: CatalogModel, quantId: string): string[] {
  const extra = (process.env.INFINIBOT_EXTRA_MODEL_DIRS ?? "/media/user/765A21435A21018B/ai-models")
    .split(path.delimiter)
    .filter(Boolean);
  const roots = [modelsDir(), ...extra];
  const basaltPack = model.quants.find((q) => q.id === quantId)?.format === "basalt";
  return roots.flatMap((r) => [
    path.join(r, model.id, quantId),
    path.join(r, model.id),
    path.join(r, model.id.replace(/\./g, ""), quantId),
    // Basalt's own layout: <root>/basalt/models/<Pack>.basalt (its README's --local-dir models).
    ...(basaltPack ? [path.join(r, "basalt", "models"), path.join(r, "basalt")] : []),
  ]);
}

export function findLocalFiles(model: CatalogModel, quantId: string): string | null {
  const q = model.quants.find((x) => x.id === quantId);
  if (!q) return null;
  for (const d of candidateDirs(model, quantId)) {
    if (q.files.every((f) => fs.existsSync(path.join(d, path.basename(f.path))))) return d;
  }
  return null;
}

type Configured = {
  engine: HubEngineId;
  provider: string;
  modelRef: string;
  runtimeId?: string;
  quantId?: string;
};

export function configuredFor(model: CatalogModel): Configured[] {
  const cfg = loadConfig() as {
    models?: { providers?: Record<string, { models?: Array<{ id: string }> }> };
    localRuntimes?: {
      runtimes?: Record<
        string,
        { unit?: string; engine?: string; providers?: string[]; models?: string[] }
      >;
    };
  };
  const out: Configured[] = [];
  const quantIds = model.quants.map((q) => q.id.toLowerCase());
  const matchQuant = (id: string): string | undefined | false => {
    const l = id.toLowerCase();
    if (l === model.id) return undefined;
    const rest = l.startsWith(`${model.id}-`) ? l.slice(model.id.length + 1) : null;
    if (rest === null) return false;
    const q = model.quants.find(
      (x) => x.id.toLowerCase() === rest || x.id.toLowerCase().replace(/^ud-/, "") === rest,
    );
    return q ? q.id : quantIds.includes(rest) ? rest : false;
  };
  for (const [rid, r] of Object.entries(cfg.localRuntimes?.runtimes ?? {})) {
    for (const m of r.models ?? []) {
      const q = matchQuant(m);
      if (q === false) continue;
      const unit = r.unit ?? "";
      const engine: HubEngineId =
        r.engine === "basalt" || unit.startsWith("ib-basalt")
          ? "basalt"
          : r.engine === "strata" || unit.startsWith("strata")
            ? "strata"
            : "llamacpp";
      const provider = r.providers?.[0] ?? rid;
      out.push({
        engine,
        provider,
        modelRef: `${provider}/${m}`,
        runtimeId: rid,
        ...(q ? { quantId: q } : {}),
      });
    }
  }
  for (const [pid, p] of Object.entries(cfg.models?.providers ?? {})) {
    if (pid !== "lmstudio") continue;
    for (const m of p.models ?? [])
      if (m.id.startsWith(model.id))
        out.push({ engine: "lmstudio", provider: pid, modelRef: `${pid}/${m.id}` });
  }
  return out;
}

async function ollamaTags(f: typeof fetch = fetch): Promise<string[]> {
  try {
    const r = await f("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1500) });
    const d = (await r.json()) as { models?: Array<{ name: string }> };
    return (d.models ?? []).map((m) => m.name);
  } catch {
    return [];
  }
}

// ── hub view ────────────────────────────────────────────────────────────────

export type HubModelView = CatalogModel & {
  fits: Record<string, Fit>;
  localFiles: Record<string, string | null>;
  publishedForCard: ReturnType<typeof publishedFor>;
  configured: Configured[];
  measured: Measured[];
  compat: Record<HubEngineId, { ok: boolean; reason?: string; installed: boolean }>;
};

export type HubView = {
  hardware: Hardware;
  engines: EngineInfo[];
  catalogUpdated: string;
  sources: ReturnType<typeof loadCatalog>["sources"];
  models: HubModelView[];
  picks: { normal: Picks; uncensored: Picks };
  /** Engine recommended for this card (Basalt on Blackwell ≥ 24 GB, Strata on 8 GB). */
  preferredEngine: HubEngineId | null;
  jobs: Job[];
};

export async function hubView(): Promise<HubView> {
  const catalog = loadCatalog();
  const [hardware, engines, tags] = await Promise.all([
    detectHardware({ modelsDir: modelsDir() }),
    detectEngines(),
    ollamaTags(),
  ]);
  const vramMb = hardware.primary?.vramMb ?? 0;
  const blackwell = isBlackwell(hardware.primary);
  const measured = readMeasured();
  const installed = new Map(engines.map((e) => [e.id, e.installed]));
  const models: HubModelView[] = catalog.models.map((m) => {
    const fits: Record<string, Fit> = {};
    const localFiles: Record<string, string | null> = {};
    for (const q of m.quants) {
      fits[q.id] = vramMb ? fitOf(m, q, vramMb, hardware.ramMb) : "no";
      localFiles[q.id] = findLocalFiles(m, q.id);
    }
    const compat = Object.fromEntries(
      HUB_ENGINES.map((e) => {
        const s = m.engines[e];
        const cardOk = s.requires !== "blackwell" || blackwell;
        const ok =
          s.supported &&
          cardOk &&
          (hardware.platform === "linux" || e === "ollama" || e === "lmstudio");
        return [
          e,
          {
            ok,
            ...(s.supported
              ? ok
                ? {}
                : !cardOk
                  ? {
                      reason: `Basalt needs an NVIDIA Blackwell card (RTX 50xx); this is ${hardware.primary?.name ?? "no NVIDIA GPU"}`,
                    }
                  : { reason: "Runs as a Linux service for now" }
              : { reason: s.reason }),
            installed: Boolean(installed.get(e)),
          },
        ];
      }),
    ) as HubModelView["compat"];
    const configured = configuredFor(m);
    const tag = m.engines.ollama.tag;
    if (tag && tags.some((t) => t === tag || t === `${tag}:latest`))
      configured.push({ engine: "ollama", provider: "ollama", modelRef: `ollama/${tag}` });
    return {
      ...m,
      fits,
      localFiles,
      publishedForCard: publishedFor(m, hardware.vramClassGb),
      configured,
      measured: measured.filter((x) => x.modelId === m.id),
      compat,
    };
  });
  const hw = { vramMb, ramMb: hardware.ramMb, vramClassGb: hardware.vramClassGb, blackwell };
  const prefer = preferredEngine(hw);
  return {
    hardware,
    engines,
    catalogUpdated: catalog.updated,
    sources: catalog.sources,
    models,
    preferredEngine: prefer,
    picks: {
      normal: pickBest(candidatesFor(catalog, hw, { variant: "normal" }), vramMb, prefer),
      uncensored: pickBest(candidatesFor(catalog, hw, { variant: "uncensored" }), vramMb, prefer),
    },
    jobs: listJobs(),
  };
}

// ── jobs ────────────────────────────────────────────────────────────────────

export type Job = {
  id: string;
  kind: "install" | "setup" | "bench";
  title: string;
  state: "running" | "done" | "error";
  step?: string;
  done?: number;
  total?: number;
  error?: string;
  result?: unknown;
  startedAt: number;
  endedAt?: number;
};

const jobs = new Map<string, Job>();

export function listJobs(): Job[] {
  const cutoff = Date.now() - 30 * 60_000;
  return [...jobs.values()]
    .filter((j) => j.state === "running" || (j.endedAt ?? 0) > cutoff)
    .sort((a, b) => b.startedAt - a.startedAt);
}

function runJob(kind: Job["kind"], title: string, work: (j: Job) => Promise<unknown>): Job {
  const busy = [...jobs.values()].find((j) => j.state === "running" && j.title === title);
  if (busy) return busy;
  const j: Job = { id: randomUUID(), kind, title, state: "running", startedAt: Date.now() };
  jobs.set(j.id, j);
  void work(j).then(
    (result) => Object.assign(j, { state: "done", result, endedAt: Date.now() }),
    (err) =>
      Object.assign(j, {
        state: "error",
        error: String((err as Error)?.message ?? err),
        endedAt: Date.now(),
      }),
  );
  return j;
}

export function startInstallJob(engine: HubEngineId): Job {
  return runJob("install", `Install ${engine}`, async (j) => {
    const hw = await detectHardware({ fresh: true, modelsDir: modelsDir() });
    return installEngine(engine, hw, {
      onProgress: (p) => Object.assign(j, { step: p.phase, done: p.bytes, total: p.total }),
    });
  });
}

export function startSetupJob(req: {
  modelId: string;
  quantId: string;
  engine: HubEngineId;
  setDefault?: boolean;
  useLocalFiles?: boolean;
}): Job {
  const catalog = loadCatalog();
  const model = catalog.models.find((m) => m.id === req.modelId);
  const quant = model?.quants.find((q) => q.id === req.quantId);
  if (!model || !quant) throw new Error(`unknown model ${req.modelId}/${req.quantId}`);
  return runJob(
    "setup",
    `${model.name} ${quant.label} on ${req.engine}`,
    async (j): Promise<SetupResult> => {
      const hw = await detectHardware({ fresh: true, modelsDir: modelsDir() });
      const existingDir =
        req.useLocalFiles !== false ? (findLocalFiles(model, quant.id) ?? undefined) : undefined;
      return setupModel(model, quant, { ...req, existingDir }, hw, (p) =>
        Object.assign(j, { step: p.step, done: p.done, total: p.total }),
      );
    },
  );
}

export function startBenchJob(req: {
  provider: string;
  model: string;
  modelId: string;
  engine: HubEngineId;
}): Job {
  return runJob("bench", `Speed test ${req.provider}/${req.model}`, async (j) => {
    j.step = "generating 400 tokens";
    return benchProvider(req);
  });
}
