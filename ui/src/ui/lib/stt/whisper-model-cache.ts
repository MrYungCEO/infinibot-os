/**
 * Is the on-device Whisper model already downloaded?
 *
 * transformers.js stores every fetched model file in Cache Storage under
 * "transformers-cache" (keyed by the Hugging Face resolve URL), so a second
 * visit loads from disk with no network. These helpers read that cache to show
 * "Downloaded · 41 MB" vs "Downloads once (~41 MB)" and to clear it.
 */
import { WHISPER_MODELS, type WhisperSize } from "./stt-engines.js";

export const TRANSFORMERS_CACHE = "transformers-cache";

type CacheLike = { keys(): Promise<ReadonlyArray<{ url: string }>>; delete(req: { url: string } | string): Promise<boolean> };
type CachesLike = { open(name: string): Promise<CacheLike> };

export interface ModelCacheStatus {
  size: WhisperSize;
  modelId: string;
  /** At least one .onnx weight file and the config are cached. */
  cached: boolean;
  files: number;
}

function cachesApi(c?: CachesLike | null): CachesLike | null {
  if (c) return c;
  const g = globalThis as { caches?: CachesLike };
  return g.caches ?? null;
}

/** Cached files that belong to one model id (URL contains "/<modelId>/"). */
export function filesForModel(urls: readonly string[], modelId: string): string[] {
  const needle = `/${modelId}/`;
  return urls.filter((u) => u.includes(needle));
}

export function isModelComplete(files: readonly string[]): boolean {
  const hasWeights = files.some((u) => /\.onnx(\?|$)/.test(u) && /encoder/.test(u)) && files.some((u) => /\.onnx(\?|$)/.test(u) && /decoder/.test(u));
  const hasConfig = files.some((u) => /config\.json(\?|$)/.test(u));
  return hasWeights && hasConfig;
}

export async function whisperCacheStatus(size: WhisperSize, c?: CachesLike | null): Promise<ModelCacheStatus> {
  const modelId = WHISPER_MODELS[size].id;
  const api = cachesApi(c);
  if (!api) return { size, modelId, cached: false, files: 0 };
  try {
    const cache = await api.open(TRANSFORMERS_CACHE);
    const files = filesForModel((await cache.keys()).map((r) => r.url), modelId);
    return { size, modelId, cached: isModelComplete(files), files: files.length };
  } catch {
    return { size, modelId, cached: false, files: 0 };
  }
}

/** Remove one model's files from the cache (Settings › "Remove download"). */
export async function clearWhisperCache(size: WhisperSize, c?: CachesLike | null): Promise<number> {
  const api = cachesApi(c);
  if (!api) return 0;
  const cache = await api.open(TRANSFORMERS_CACHE);
  const files = filesForModel((await cache.keys()).map((r) => r.url), WHISPER_MODELS[size].id);
  let n = 0;
  for (const u of files) if (await cache.delete(u)) n++;
  return n;
}

/**
 * Overall download progress from transformers.js progress events. Each file
 * reports {file, loaded, total}; the model is several files, so the bar is the
 * byte sum over every file seen so far.
 */
export class DownloadProgress {
  private files = new Map<string, { loaded: number; total: number }>();

  update(ev: { status?: string; file?: string; loaded?: number; total?: number }): void {
    if (!ev.file) return;
    if (ev.status === "progress" || ev.status === "download" || ev.status === "initiate") {
      const prev = this.files.get(ev.file) ?? { loaded: 0, total: 0 };
      this.files.set(ev.file, {
        loaded: typeof ev.loaded === "number" ? ev.loaded : prev.loaded,
        total: typeof ev.total === "number" && ev.total > 0 ? ev.total : prev.total,
      });
    } else if (ev.status === "done") {
      const prev = this.files.get(ev.file);
      if (prev) this.files.set(ev.file, { loaded: prev.total || prev.loaded, total: prev.total || prev.loaded });
    }
  }

  get loadedBytes(): number {
    let n = 0;
    for (const f of this.files.values()) n += f.loaded;
    return n;
  }

  get totalBytes(): number {
    let n = 0;
    for (const f of this.files.values()) n += f.total;
    return n;
  }

  /** 0..1, or null before any file reported a size. */
  get fraction(): number | null {
    const t = this.totalBytes;
    return t > 0 ? Math.min(1, this.loadedBytes / t) : null;
  }
}
