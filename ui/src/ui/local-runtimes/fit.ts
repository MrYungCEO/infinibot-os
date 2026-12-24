/**
 * VRAM-fit maths for the settings panel and the hub: weights + KV cache +
 * compute headroom against the detected card. Estimates only; labelled so.
 */
export type HubModelLite = {
  id: string;
  name: string;
  moe: boolean;
  activeB: number;
  paramsB: number;
  contextMax: number;
  kvBytesPerToken: number;
  quants: Array<{ id: string; label: string; bytes: number; gpuBytes?: number }>;
  localFiles?: Record<string, string | null>;
  engines?: { ollama?: { tag?: string } };
};

export const OVERHEAD_MB = 1500;

export function kvFactor(type: string | undefined): number {
  if (type === "q8_0" || type === "int8" || type === "k8v8") return 0.53;
  if (type === "k8v4") return 0.41;
  if (type === "q4_0") return 0.28;
  return 1;
}

export function kvMbFor(m: Pick<HubModelLite, "kvBytesPerToken">, ctx: number, kv?: string): number {
  return Math.round((m.kvBytesPerToken * ctx * kvFactor(kv)) / 1048576);
}

export type FitReading = { needMb: number; vramMb: number; weightsMb: number; kvMb: number; state: "ok" | "tight" | "over"; spill: boolean };

export function fitReading(weightsMb: number, m: Pick<HubModelLite, "kvBytesPerToken" | "moe">, ctx: number, kv: string | undefined, vramMb: number, cpuMoeLayers = 0): FitReading {
  // Experts moved to the CPU leave the card: ~1/40 of the weights per layer on the 35B MoE.
  const offloaded = m.moe && cpuMoeLayers > 0 ? (weightsMb / 40) * cpuMoeLayers : 0;
  const kvMb = kvMbFor(m, ctx, kv);
  const needMb = Math.round(weightsMb - offloaded + kvMb + OVERHEAD_MB);
  const ratio = vramMb ? needMb / vramMb : 0;
  return { needMb, vramMb, weightsMb, kvMb, state: ratio > 1 ? "over" : ratio > 0.92 ? "tight" : "ok", spill: m.moe && weightsMb + kvMb > vramMb };
}

/** Catalog model for a runtime's model id (longest id prefix wins; Ollama tags too). */
export function matchCatalog<T extends HubModelLite>(models: T[], modelId: string): { model: T; quantId?: string } | null {
  const l = modelId.toLowerCase().replace(/:latest$/, "");
  let best: { model: T; quantId?: string } | null = null;
  for (const m of models) {
    const tag = m.engines?.ollama?.tag;
    if (tag && (l === tag || l === `${tag}`)) return { model: m };
    if (l === m.id || l.startsWith(`${m.id}-`)) {
      if (best && best.model.id.length >= m.id.length) continue;
      const rest = l.slice(m.id.length + 1);
      const q = m.quants.find((x) => x.id.toLowerCase() === rest || x.id.toLowerCase().replace(/^ud-/, "") === rest);
      best = { model: m, ...(q ? { quantId: q.id } : {}) };
    }
  }
  return best;
}

/** Weights for a match: the named quant, else one with files on disk, else the middle quant. */
export function weightsMbOf(m: HubModelLite, quantId?: string): number {
  const q =
    m.quants.find((x) => x.id === quantId) ??
    m.quants.find((x) => m.localFiles?.[x.id]) ??
    m.quants[Math.floor((m.quants.length - 1) / 2)];
  return Math.round((q.gpuBytes ?? q.bytes) / 1048576);
}
