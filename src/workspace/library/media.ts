/** Photos: free stock through the library, or a picture made on this machine. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { residentReady, withGpuLease } from "../../infra/gpu-broker.js";
import { pathToFileURL } from "node:url";

import { forgeRoot } from "../forge/ui-forge.js";
import { newId, type LibraryProject } from "./project.js";
import { libraryGet, libraryPreview } from "./service.js";
import type { LibraryCredit } from "./types.js";

export type MediaItem = {
  /** Library preview path, or "generated/<id>". */
  ref: string;
  title: string | null;
  creator: string | null;
  source: string;
  licence: string;
  licenceUrl: string | null;
  landing: string | null;
  w: number;
  h: number;
};
export const MEDIA_ROLES = ["hero", "card", "avatar", "bg", "product"] as const;
export type MediaRole = (typeof MEDIA_ROLES)[number];

const LICENCE_NAMES: Record<string, string> = {
  by: "CC BY",
  cc0: "CC0, free to use",
  pdm: "Public domain",
  pexels: "Pexels licence",
  unsplash: "Unsplash licence",
  pixabay: "Pixabay licence",
  generated: "Made on this machine",
};
export const licenceName = (l: string) => LICENCE_NAMES[l] ?? l.toUpperCase();

/** What was shown to the user: a photo can only be used with the licence the library reported for it. */
const seen = new Map<string, MediaItem>();
function remember(item: MediaItem): MediaItem {
  seen.delete(item.ref);
  seen.set(item.ref, item);
  if (seen.size > 600) seen.delete(seen.keys().next().value!);
  return item;
}

type RawItem = {
  gate?: unknown;
  preview: string;
  title?: string;
  creator?: string;
  source?: string;
  licence?: string;
  licenceUrl?: string;
  landing?: string;
  w?: number;
  h?: number;
};

/**
 * The library looks at every photo with the local vision model before it returns
 * them. When that model is off (another job has the graphics card) the API would
 * wait for it, so the same resolver runs here without that check instead.
 */
async function rawSearch(
  q: string,
  role: MediaRole,
  count: number,
): Promise<{ items: RawItem[]; checked: boolean }> {
  const model = await residentReady();
  if (!model || model.ready) {
    try {
      const res = await libraryGet<{ items: RawItem[] }>("/v1/media", { q, role, count }, 35_000);
      // The check can turn every photo down: then show the unchecked ones and say so.
      // Photos kept from an earlier unchecked search come back without a score.
      if (res.items.length) return { items: res.items, checked: res.items.every((i) => i.gate) };
    } catch (err) {
      if (!/too long/.test((err as Error).message)) throw err;
    }
  }
  const mod = (await import(
    pathToFileURL(path.join(forgeRoot(), "src", "media-resolver.mjs")).href
  )) as {
    CACHE: string;
    resolveMedia(o: Record<string, unknown>): Promise<{ items: Array<RawItem & { file: string }> }>;
  };
  const res = await mod.resolveMedia({ query: q, role, count, gate: false, generate: false });
  return {
    checked: false,
    items: res.items.map((i) => ({
      ...i,
      preview: `/v1/previews/media/${path.relative(mod.CACHE, i.file)}`,
    })),
  };
}

/** How many of the searched words a photo's title contains. */
export function titleMatch(title: string | undefined, q: string): number {
  const t = (title ?? "").toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2 && t.includes(w.replace(/s$/, ""))).length;
}

export async function searchMedia(
  q: string,
  role: MediaRole,
  count: number,
): Promise<{ items: MediaItem[]; checked: boolean }> {
  let res = await rawSearch(q, role, count);
  const words = q.split(/\s+/);
  // Long descriptions often match nothing (or nothing that fits): try again with the words that matter most.
  const weak =
    !res.items.length || (!res.checked && !res.items.some((i) => titleMatch(i.title, q)));
  if (weak && words.length > 2) {
    const short = words.slice(0, 2).join(" ");
    const again = await rawSearch(short, role, count);
    if (again.items.length) res = again;
  }
  // Without the vision check, photos whose title names the subject come first.
  if (!res.checked)
    res.items = [...res.items].sort((x, y) => titleMatch(y.title, q) - titleMatch(x.title, q));
  const items = res.items
    .filter((i) => i.preview)
    .map((i) =>
      remember({
        ref: i.preview,
        title: i.title?.replace(/^File:|\.(jpe?g|png|webp|tiff?)$/gi, "").trim() || null,
        // Wikimedia sometimes repeats the name ("Unknown artistUnknown artist").
        creator: i.creator?.trim().replace(/^(.{3,}?)\s*\1$/, "$1") || null,
        source: i.source ?? "stock",
        licence: i.licence ?? "unknown",
        licenceUrl: i.licenceUrl ?? null,
        landing: i.landing ?? null,
        w: i.w ?? 0,
        h: i.h ?? 0,
      }),
    );
  return { items, checked: res.checked };
}

export function generatedDir(): string {
  return path.join(resolveStateDir(), "workspace-library", "generated");
}

/** Copy a shown photo into the app and return its file name and credit. */
export async function importMedia(
  p: LibraryProject,
  ref: string,
): Promise<{ file: string; credit: LibraryCredit }> {
  const item = seen.get(ref);
  if (!item) throw new Error("Search again, then pick the photo.");
  let bytes: Buffer;
  let ext: string;
  if (ref.startsWith("generated/")) {
    bytes = fs.readFileSync(path.join(generatedDir(), path.basename(ref)));
    ext = path.extname(ref);
  } else {
    const got = await libraryPreview(ref);
    if (!got) throw new Error("This photo is no longer available. Pick another one.");
    bytes = got.body;
    ext = got.type.includes("webp") ? ".webp" : got.type.includes("png") ? ".png" : ".jpg";
  }
  const slug =
    (item.title ?? "photo")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "photo";
  const file = `${slug}-${createHash("sha1").update(bytes).digest("hex").slice(0, 8)}${ext}`;
  const dir = path.join(p.out, "media");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), bytes);
  return {
    file,
    credit: {
      file,
      title: item.title,
      creator: item.creator,
      source: item.source,
      licence: item.licence,
      licenceUrl: item.licenceUrl,
      landing: item.landing,
      required: item.licence === "by",
    },
  };
}

// ── Generate instead ─────────────────────────────────────────────────

export type GenerateJob = {
  id: string;
  prompt: string;
  status: "queued" | "preparing" | "generating" | "done" | "error";
  /** Seconds until the GPU is expected to be free, when known. */
  etaSec: number | null;
  note: string | null;
  startedAt: number;
  item: MediaItem | null;
  error: string | null;
};

const jobs = new Map<string, GenerateJob>();
export const getGenerateJob = (id: string) => jobs.get(id) ?? null;

const SIZES: Record<MediaRole, [number, number]> = {
  hero: [1344, 768],
  bg: [1344, 768],
  card: [1152, 864],
  avatar: [1024, 1024],
  product: [1024, 1024],
};
const comfyUrl = () =>
  (process.env.COMFYUI_URL?.trim() || "http://127.0.0.1:8188").replace(/\/+$/, "");

/** Krea 2 Turbo, the same graph the GPU broker's own client uses. */
export function comfyGraph(prompt: string, w: number, h: number, seed: number, prefix: string) {
  const n = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  return {
    "1": n("UNETLoader", { unet_name: "krea2_turbo_fp8.safetensors", weight_dtype: "default" }),
    "2": n("CLIPLoader", {
      clip_name: "qwen3vl_4b_fp8_scaled.safetensors",
      type: "krea2",
      device: "default",
    }),
    "3": n("VAELoader", { vae_name: "qwen_image_vae.safetensors" }),
    "4": n("CLIPTextEncode", { clip: ["2", 0], text: prompt }),
    "5": n("BasicGuider", { model: ["1", 0], conditioning: ["4", 0] }),
    "6": n("BasicScheduler", { model: ["1", 0], scheduler: "simple", steps: 8, denoise: 1 }),
    "7": n("EmptyLatentImage", { width: w, height: h, batch_size: 1 }),
    "8": n("KSamplerSelect", { sampler_name: "euler" }),
    "9": n("RandomNoise", { noise_seed: seed }),
    "10": n("SamplerCustomAdvanced", {
      noise: ["9", 0],
      guider: ["5", 0],
      sampler: ["8", 0],
      sigmas: ["6", 0],
      latent_image: ["7", 0],
    }),
    "11": n("VAEDecode", { samples: ["10", 0], vae: ["3", 0] }),
    "12": n("SaveImage", { images: ["11", 0], filename_prefix: prefix }),
  };
}

async function comfyImage(prompt: string, w: number, h: number): Promise<Buffer> {
  const base = comfyUrl();
  const seed = Math.floor(Math.random() * 2 ** 31);
  const post = await fetch(`${base}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: comfyGraph(prompt, w, h, seed, `ib_library_${Date.now()}`),
      client_id: "infinibot-library",
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!post.ok) throw new Error(`The image model refused the request (${post.status}).`);
  const { prompt_id: id } = (await post.json()) as { prompt_id: string };
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until) {
    const hist = (await (
      await fetch(`${base}/history/${id}`, { signal: AbortSignal.timeout(30_000) })
    ).json()) as Record<
      string,
      {
        status?: { status_str?: string };
        outputs?: Record<
          string,
          { images?: Array<{ filename: string; subfolder?: string; type?: string }> }
        >;
      }
    >;
    const run = hist[id];
    if (run?.status?.status_str === "error")
      throw new Error("The image model failed on this description. Try different words.");
    const img = Object.values(run?.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
    if (img) {
      const q = new URLSearchParams({
        filename: img.filename,
        subfolder: img.subfolder ?? "",
        type: img.type ?? "output",
      });
      const res = await fetch(`${base}/view?${q}`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error("The picture was made but could not be read back.");
      return Buffer.from(await res.arrayBuffer());
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("The picture took longer than 10 minutes.");
}

export function startGenerate(prompt: string, role: MediaRole): GenerateJob {
  const busy = [...jobs.values()].find((j) => !["done", "error"].includes(j.status));
  if (busy) throw new Error("A picture is already being made. Wait for it to finish.");
  const job: GenerateJob = {
    id: newId("gen"),
    prompt,
    status: "queued",
    etaSec: null,
    note: null,
    startedAt: Date.now(),
    item: null,
    error: null,
  };
  jobs.set(job.id, job);
  if (jobs.size > 30) jobs.delete(jobs.keys().next().value!);
  const [w, h] = SIZES[role];
  void withGpuLease(
    "comfyui-image",
    "workspace-library",
    async () => {
      job.status = "generating";
      job.etaSec = null;
      job.note = null;
      const png = await comfyImage(
        `${prompt}. Professional photograph, natural light, realistic detail, no text, no watermark.`,
        w,
        h,
      );
      fs.mkdirSync(generatedDir(), { recursive: true });
      let name = `${job.id}.webp`;
      let bytes = png;
      try {
        const sharp = (await import("sharp")).default;
        bytes = await sharp(png).webp({ quality: 86 }).toBuffer();
      } catch {
        name = `${job.id}.png`;
      }
      fs.writeFileSync(path.join(generatedDir(), name), bytes);
      job.item = remember({
        ref: `generated/${name}`,
        title: prompt.slice(0, 80),
        creator: null,
        source: "InfiniBot",
        licence: "generated",
        licenceUrl: null,
        landing: null,
        w,
        h,
      });
      job.status = "done";
    },
    {
      priority: "owner",
      maxSec: 900,
      maxWaitSec: 1800,
      note: "App Builder library: one picture",
      onWait: (lease) => {
        job.status = lease.status === "preparing" ? "preparing" : "queued";
        job.etaSec = lease.etaSec ?? null;
        job.note = lease.waitReason ?? null;
      },
    },
  ).catch((err: unknown) => {
    job.status = "error";
    const msg = err instanceof Error ? err.message : String(err);
    job.error = /fetch failed|ECONNREFUSED/.test(msg)
      ? "The local image model is not running on this machine."
      : msg;
  });
  return job;
}

// ── Optional provider keys ───────────────────────────────────────────

export const KEY_PROVIDERS = [
  { id: "pexels", name: "Pexels", env: "PEXELS_API_KEY", help: "https://www.pexels.com/api/" },
  {
    id: "unsplash",
    name: "Unsplash",
    env: "UNSPLASH_ACCESS_KEY",
    help: "https://unsplash.com/developers",
  },
  { id: "pixabay", name: "Pixabay", env: "PIXABAY_API_KEY", help: "https://pixabay.com/api/docs/" },
] as const;

/** Only whether a key is set; never its value. */
export function keyStatus() {
  return KEY_PROVIDERS.map((k) => ({ ...k, set: Boolean(process.env[k.env]?.trim()) }));
}
