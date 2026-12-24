/**
 * "Best for your card": fit, published speed lookup and the three picks.
 * Ranking uses only catalog facts (size, quality tier, published numbers).
 */
import type {
  Catalog,
  CatalogModel,
  CatalogQuant,
  HubEngineId,
  PublishedSpeed,
} from "./catalog.js";

export type Fit = "fits" | "offload" | "no";

/** Headroom for the compute buffers + a short context, MB. */
const OVERHEAD_MB = 1500;

export function kvMb(model: CatalogModel, context: number, kvFactor = 0.53): number {
  return Math.round((model.kvBytesPerToken * context * kvFactor) / 1048576);
}

/**
 * fits: weights + KV for `context` fit in VRAM. offload: an MoE model whose
 * experts can sit in RAM (the rest still fits). no: neither.
 */
export function fitOf(
  model: CatalogModel,
  quant: CatalogQuant,
  vramMb: number,
  ramMb: number,
  context = 32768,
): Fit {
  const weights = (quant.gpuBytes ?? quant.bytes) / 1048576;
  const need = weights + kvMb(model, context) + OVERHEAD_MB;
  if (need <= vramMb) return "fits";
  if (model.moe) {
    // Attention + shared weights ~ (active / total) of the file stay on the GPU.
    const gpuPart = weights * Math.min(1, (model.activeB * 2.2) / model.paramsB);
    if (gpuPart + kvMb(model, context) + OVERHEAD_MB <= vramMb && weights - gpuPart < ramMb * 0.8) {
      return "offload";
    }
  }
  return "no";
}

/** Published numbers for this card class: exact class first, then the nearest smaller one. */
export function publishedFor(
  model: CatalogModel,
  vramClassGb: number,
  engine?: HubEngineId,
): PublishedSpeed[] {
  const rows = model.published.filter((p) => !engine || p.engine === engine);
  const exact = rows.filter((p) => p.vramGb === vramClassGb);
  if (exact.length) return exact;
  const lower = rows.filter((p) => p.vramGb < vramClassGb).sort((a, b) => b.vramGb - a.vramGb);
  return lower.length ? lower.filter((p) => p.vramGb === lower[0].vramGb) : [];
}

export type Candidate = {
  modelId: string;
  quantId: string;
  engine: HubEngineId;
  fit: Fit;
  qualityTier: number;
  publishedTps: number | null;
  bytes: number;
};

export function candidatesFor(
  catalog: Catalog,
  hw: { vramMb: number; ramMb: number; vramClassGb: number; blackwell?: boolean },
  opts?: { variant?: "normal" | "uncensored" | "all"; engines?: HubEngineId[] },
): Candidate[] {
  const out: Candidate[] = [];
  const variant = opts?.variant ?? "normal";
  for (const m of catalog.models) {
    if (variant !== "all" && m.variant !== variant) continue;
    for (const q of m.quants) {
      const fit = fitOf(m, q, hw.vramMb, hw.ramMb);
      if (fit === "no") continue;
      for (const e of opts?.engines ??
        (["basalt", "strata", "llamacpp", "ollama", "lmstudio"] as HubEngineId[])) {
        const s = m.engines[e];
        if (!s?.supported) continue;
        // A Basalt pack runs only on Basalt, and Basalt runs only its packs.
        if ((q.format === "basalt") !== (e === "basalt")) continue;
        if (s.requires === "blackwell" && !hw.blackwell) continue;
        if (s.quants && !s.quants.includes(q.id)) continue;
        // A number published for another quant doesn't describe this one. Numbers
        // without a catalog quant (null, "Ultra pack") only cover quants no bigger
        // than the largest quant that has its own published number.
        const known = new Set(m.quants.map((x) => x.id));
        const named = m.quants.filter((x) => m.published.some((p) => p.quant === x.id));
        const cap = named.length ? Math.max(...named.map((x) => x.bytes)) : Infinity;
        const pub = publishedFor(m, hw.vramClassGb, e).filter((p) =>
          p.quant && known.has(p.quant) ? p.quant === q.id : q.bytes <= cap,
        );
        const tps = pub.length ? Math.max(...pub.map((p) => p.tps)) : null;
        out.push({
          modelId: m.id,
          quantId: q.id,
          engine: e,
          fit,
          qualityTier: q.qualityTier + m.qualityTier,
          publishedTps: tps,
          bytes: q.bytes,
        });
      }
    }
  }
  return out;
}

export type Picks = {
  top: Candidate | null;
  fastest: Candidate | null;
  smartest: Candidate | null;
};

/**
 * The engine a card should run by default: Basalt on a Blackwell card with
 * 24 GB or more (every Qwen4 expert on the card, ~700 tok/s on a 5090);
 * Strata's compact pack on 8 GB cards (laptop RTX 4060 / 5060), where it
 * streams experts from RAM fastest. Else no preference.
 */
export function preferredEngine(hw: { vramMb: number; blackwell?: boolean }): HubEngineId | null {
  if (hw.blackwell && hw.vramMb >= 23.25 * 1024) return "basalt";
  if (hw.vramMb > 0 && hw.vramMb < 11 * 1024) return "strata";
  return null;
}

export function pickBest(
  cands: Candidate[],
  vramMb = Infinity,
  prefer: HubEngineId | null = null,
): Picks {
  if (!cands.length) return { top: null, fastest: null, smartest: null };
  const smartest = [...cands].sort(
    (a, b) => b.qualityTier - a.qualityTier || (b.publishedTps ?? 0) - (a.publishedTps ?? 0),
  )[0];
  const withSpeed = cands.filter((c) => c.publishedTps !== null);
  const fastest = withSpeed.length
    ? [...withSpeed].sort(
        (a, b) => (b.publishedTps ?? 0) - (a.publishedTps ?? 0) || b.qualityTier - a.qualityTier,
      )[0]
    : null;
  // Top pick: fully on the GPU, or an MoE spill that stays quick: a published
  // speed >= 60 tok/s on this card class, or a modest spill (<= 1.25x VRAM).
  const pool = cands.filter(
    (c) =>
      c.fit === "fits" ||
      (c.fit === "offload" && ((c.publishedTps ?? 0) >= 60 || c.bytes / 1048576 <= vramMb * 1.25)),
  );
  // The card's preferred engine wins the top pick when it can run something here.
  const preferred = prefer ? pool.filter((c) => c.engine === prefer) : [];
  const topPool = preferred.length ? preferred : pool.length ? pool : cands;
  const top =
    [...topPool].sort(
      (a, b) => b.qualityTier - a.qualityTier || (b.publishedTps ?? 0) - (a.publishedTps ?? 0),
    )[0] ?? null;
  // Fastest repeats the top pick? Show the next-fastest different option instead.
  const same = (a: Candidate | null, b: Candidate | null) =>
    Boolean(a && b && a.modelId === b.modelId && a.quantId === b.quantId && a.engine === b.engine);
  const altFastest = same(fastest, top)
    ? ([...withSpeed]
        .filter((c) => !same(c, top))
        .sort(
          (a, b) => (b.publishedTps ?? 0) - (a.publishedTps ?? 0) || b.qualityTier - a.qualityTier,
        )[0] ?? fastest)
    : fastest;
  return { top, fastest: altFastest, smartest };
}
