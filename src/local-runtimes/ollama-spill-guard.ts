/**
 * Keep a local model fully on the GPU when GPU memory is shared.
 *
 * Ollama decides at load time how many layers fit, from the GPU memory that
 * is free right then. On this host, other GPU work (STT/TTS, ComfyUI, other
 * agents) moved Ollama's "available" between 21.7 and 24.3 GiB within an hour
 * (2026-11-04). The same 65536 context loaded 66/66 layers at 24.3 and 59/66
 * at 21.7, and decode fell from ~78 to ~16-40 tok/s.
 *
 * After each turn we read /api/ps. If the model is partly in system RAM at
 * the shipped context, later requests step num_ctx down by 8k until it fits.
 * Each step reloads once. After HOLD_MS the full size is tried again. A context
 * the owner saved themselves is never changed; it is only reported.
 */

export type SpillRecord = { at: number; numCtx: number; vramShare: number };

const HOLD_MS = 20 * 60_000;
const STEP = 8_192;
const FLOOR = 32_768;
const spills = new Map<string, SpillRecord>();

const key = (model: string, numCtx: number) => `${model.replace(/:latest$/, "")}@${numCtx}`;

export function stepDownContext(numCtx: number): number {
  return Math.max(FLOOR, numCtx - STEP);
}

/** num_ctx to send: the configured value, stepped down past recent spills. */
export function effectiveNumCtx(
  model: string,
  numCtx: number,
  opts: { pinned?: boolean; now?: number } = {},
): number {
  if (opts.pinned) return numCtx;
  const now = opts.now ?? Date.now();
  let ctx = numCtx;
  for (let i = 0; i < 8; i++) {
    const s = spills.get(key(model, ctx));
    if (!s || now - s.at > HOLD_MS || ctx <= FLOOR) break;
    ctx = stepDownContext(ctx);
  }
  return ctx;
}

export function recordSpill(model: string, numCtx: number, vramShare: number, now = Date.now()) {
  spills.set(key(model, numCtx), { at: now, numCtx, vramShare });
}

export function clearSpills(): void {
  spills.clear();
}

type PsModel = {
  name?: string;
  model?: string;
  size?: number;
  size_vram?: number;
  context_length?: number;
};

/** Share of the loaded model held in VRAM (1 = fully on the GPU), or null if not loaded. */
export async function readVramShare(
  baseUrl: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ share: number; contextLength?: number } | null> {
  try {
    const res = await fetchImpl(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { models?: PsModel[] };
    const want = model.replace(/:latest$/, "");
    const m = (data.models ?? []).find(
      (x) => (x.name ?? x.model ?? "").replace(/:latest$/, "") === want,
    );
    if (!m?.size || m.size_vram === undefined) return null;
    return { share: m.size_vram / m.size, contextLength: m.context_length };
  } catch {
    return null;
  }
}
