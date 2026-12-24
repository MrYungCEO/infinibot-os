/**
 * Mesh map customization — client + shared store.
 *
 * Talks to the gateway contract (office3d/types.ts OFFICE_RPC):
 *   mesh.customization.get / save, office.asset.upload / generate,
 *   event "mesh.customization.changed".
 *
 * Graceful fallback while the gateway side isn't deployed (or offline): the
 * customization lives in localStorage, uploads become downscaled data: URLs and
 * FlyPic generation goes straight through the FlyPic plugin's own RPCs
 * (flypic.generate + flypic.job.get). Once the gateway answers, it is the source
 * of truth and the local copy is only a cache.
 *
 * One module-level store, so every mounted map (mesh page, dashboard band, HUD
 * backdrop) and the Customize panel stay in sync.
 */
import { OFFICE_RPC } from "../office3d/types.js";
import {
  emptyCustomization,
  mergeCustomization,
  normalizeCustomization,
  type MeshCustomizationPatch,
  type MeshMapCustomization,
} from "./mesh-customization.js";
import { CharacterResolver } from "./cli-characters.js";

/**
 * The one resolver every renderer (2D map, 3D world, 3D office, editor) reads
 * CLI agent characters from. Follows the store; `version` bumps on change.
 */
export const characterResolver = new CharacterResolver();

export const MESH_CUSTOMIZATION_EVENT = "mesh.customization.changed";
export const MESH_CUSTOMIZATION_STORAGE_KEY = "infinibot.mesh.customization.v1";

export type AssetKind = "agent-image" | "background" | "decoration";

export interface RpcClient {
  request<T = unknown>(method: string, params?: unknown, opts?: unknown): Promise<T>;
  subscribe?: (handler: (evt: { event?: string; payload?: unknown }) => void) => () => void;
}

type Listener = (c: MeshMapCustomization) => void;

const UNKNOWN_METHOD = /unknown method|method not found|not implemented|no handler/i;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? ""));
export const isUnknownMethod = (e: unknown) => UNKNOWN_METHOD.test(errText(e));

function readLocal(): MeshMapCustomization {
  try {
    const raw = localStorage.getItem(MESH_CUSTOMIZATION_STORAGE_KEY);
    return raw ? normalizeCustomization(JSON.parse(raw)) : emptyCustomization();
  } catch {
    return emptyCustomization();
  }
}

function writeLocal(c: MeshMapCustomization): boolean {
  try {
    localStorage.setItem(MESH_CUSTOMIZATION_STORAGE_KEY, JSON.stringify(c));
    return true;
  } catch {
    return false; // quota (large data: URLs) or storage blocked
  }
}

class MeshCustomizationStore {
  private value: MeshMapCustomization = (() => {
    const v = readLocal();
    characterResolver.set(v.cliCharacters);
    return v;
  })();
  private listeners = new Set<Listener>();
  /** null = not probed yet; false = gateway lacks mesh.customization.* (local mode). */
  gatewayBacked: boolean | null = null;
  private client: RpcClient | null = null;
  private unsubEvent: (() => void) | null = null;
  private loading: Promise<MeshMapCustomization> | null = null;
  private storageHooked = false;

  get(): MeshMapCustomization {
    return this.value;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    this.hookStorage();
    return () => this.listeners.delete(fn);
  }

  /** Replace the value (from gateway/event/storage) and notify. */
  set(next: MeshMapCustomization): void {
    this.value = next;
    characterResolver.set(next.cliCharacters);
    writeLocal(next);
    for (const fn of [...this.listeners]) {
      try {
        fn(next);
      } catch (err) {
        console.warn("[mesh-customization] listener failed", err);
      }
    }
  }

  /** Attach a gateway client: load once and follow mesh.customization.changed. */
  attach(client: RpcClient | null | undefined): Promise<MeshMapCustomization> {
    if (!client) return Promise.resolve(this.value);
    if (client !== this.client) {
      this.client = client;
      this.unsubEvent?.();
      this.unsubEvent =
        typeof client.subscribe === "function"
          ? client.subscribe((evt) => {
              if (evt?.event !== MESH_CUSTOMIZATION_EVENT) return;
              const p = evt.payload as { customization?: unknown } | undefined;
              if (p && p.customization) this.set(normalizeCustomization(p.customization));
              else void this.reload();
            })
          : null;
      this.loading = null;
    }
    return (this.loading ??= this.reload());
  }

  async reload(): Promise<MeshMapCustomization> {
    const client = this.client;
    if (!client) return this.value;
    try {
      const res = await client.request<unknown>(OFFICE_RPC.meshGet, {});
      this.gatewayBacked = true;
      const next = normalizeCustomization((res as { customization?: unknown })?.customization ?? res);
      this.set(next);
    } catch (err) {
      if (isUnknownMethod(err)) this.gatewayBacked = false;
      else console.warn("[mesh-customization] get failed — using the local copy", err);
    }
    return this.value;
  }

  /** Save a patch: gateway when available, else local. Optimistic either way. */
  async save(patch: MeshCustomizationPatch): Promise<MeshMapCustomization> {
    const prev = this.value;
    const optimistic = mergeCustomization(prev, { updatedBy: "user", ...patch });
    this.set(optimistic);
    const client = this.client;
    if (!client || this.gatewayBacked === false) return optimistic;
    try {
      const res = await client.request<unknown>(OFFICE_RPC.meshSave, { patch: { updatedBy: "user", ...patch } });
      this.gatewayBacked = true;
      const next = normalizeCustomization((res as { customization?: unknown })?.customization ?? res);
      // A gateway that echoes nothing useful keeps the optimistic value.
      if (next.updatedAt) this.set(next);
      return this.value;
    } catch (err) {
      if (isUnknownMethod(err)) {
        this.gatewayBacked = false;
        return optimistic;
      }
      this.set(prev);
      throw err;
    }
  }

  private hookStorage(): void {
    if (this.storageHooked || typeof window === "undefined") return;
    this.storageHooked = true;
    window.addEventListener("storage", (e) => {
      if (e.key !== MESH_CUSTOMIZATION_STORAGE_KEY || this.gatewayBacked) return;
      this.value = readLocal();
      characterResolver.set(this.value.cliCharacters);
      for (const fn of [...this.listeners]) fn(this.value);
    });
  }

  /** Test hook. */
  _reset(): void {
    this.value = emptyCustomization();
    characterResolver.set(null);
    this.listeners.clear();
    this.unsubEvent?.();
    this.unsubEvent = null;
    this.client = null;
    this.loading = null;
    this.gatewayBacked = null;
  }
}

export const meshCustomizationStore = new MeshCustomizationStore();

// ── Assets ──────────────────────────────────────────────────────────────────

const MAX_EDGE: Record<AssetKind, number> = { "agent-image": 512, background: 2048, decoration: 768 };

/** Downscale an image file to a data: URL (keeps alpha via PNG/WebP). */
export async function fileToDataUrl(file: Blob, maxEdge: number): Promise<string> {
  const src = URL.createObjectURL(file);
  try {
    const img = await loadImage(src);
    const k = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    const webp = canvas.toDataURL("image/webp", 0.9);
    return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(src);
  }
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image failed to load"));
    img.src = src;
  });
}

function blobToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}

/** Upload an image: gateway asset store when present, else an inline data: URL. */
export async function uploadMeshAsset(
  client: RpcClient | null,
  kind: AssetKind,
  file: File,
  agentId?: string,
): Promise<string> {
  if (!/^image\//.test(file.type)) throw new Error("Choose an image file (PNG, JPG, WebP or GIF).");
  if (file.size > 25 * 1024 * 1024) throw new Error("That image is over 25 MB.");
  if (client) {
    try {
      const dataBase64 = await blobToBase64(file);
      const res = await client.request<{ url?: string }>(OFFICE_RPC.assetUpload, {
        kind,
        agentId,
        filename: file.name || `${kind}.png`,
        dataBase64,
        mime: file.type,
      });
      if (res?.url) return res.url;
    } catch (err) {
      if (!isUnknownMethod(err)) throw err;
    }
  }
  return fileToDataUrl(file, MAX_EDGE[kind]);
}

export const STYLE_CHIPS: readonly { id: string; label: string; hint: string }[] = [
  { id: "pixel", label: "Pixel art", hint: "crisp 32-bit pixel art, clean outlines" },
  { id: "anime", label: "Anime", hint: "anime cel shading, vibrant" },
  { id: "3d", label: "3D render", hint: "stylised 3D render, soft studio light" },
  { id: "neon", label: "Neon", hint: "neon cyberpunk glow, dark background" },
  { id: "photo", label: "Photoreal", hint: "photorealistic, cinematic lighting" },
  { id: "lux", label: "Black & gold", hint: "luxury black and gold, premium" },
];

/** Prompt wording per asset kind so a short user prompt produces usable art. */
export function buildGeneratePrompt(kind: AssetKind, prompt: string, style?: string, agentName?: string): string {
  const chip = STYLE_CHIPS.find((s) => s.id === style);
  const styleText = chip ? `, ${chip.hint}` : "";
  const p = prompt.trim();
  switch (kind) {
    case "agent-image":
      return `Character portrait of ${agentName ? `${agentName}, ` : ""}${p}${styleText}. Centered head-and-shoulders, facing the viewer, plain dark backdrop, no text.`;
    case "background":
      return `Wide top-down backdrop for an isometric map: ${p}${styleText}. Atmospheric, low detail in the centre, no text, no characters.`;
    default:
      return `Single isolated decoration prop: ${p}${styleText}. Centered on a plain background, no text.`;
  }
}

export interface GenerateResult {
  url: string;
  flypicJobId?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Generate an image with FlyPic. Gateway office.asset.generate first (it also
 * stores the asset); else the FlyPic plugin directly (generate + poll the job).
 */
export async function generateMeshAsset(
  client: RpcClient | null,
  opts: { kind: AssetKind; prompt: string; style?: string; agentId?: string; agentName?: string; signal?: AbortSignal },
): Promise<GenerateResult> {
  if (!client) throw new Error("Connect to your gateway to generate with FlyPic.");
  const prompt = buildGeneratePrompt(opts.kind, opts.prompt, opts.style, opts.agentName);
  try {
    const res = await client.request<{ url?: string; flypicJobId?: string }>(
      OFFICE_RPC.assetGenerate,
      { kind: opts.kind, agentId: opts.agentId, prompt, style: opts.style },
      { timeoutMs: 240_000 },
    );
    if (res?.url) return { url: res.url, flypicJobId: res.flypicJobId };
  } catch (err) {
    if (!isUnknownMethod(err)) throw err;
  }
  const aspectRatio = opts.kind === "background" ? "16:9" : "1:1";
  type Job = { id?: string; jobId?: string; status?: string; error?: string; outputs?: { url?: string }[] };
  const started = await client.request<{ job?: Job }>("flypic.generate", { kind: "image", prompt, aspectRatio });
  let job = started?.job;
  const jobId = job?.id ?? job?.jobId;
  if (!jobId) throw new Error("FlyPic didn't start a job — is FlyPic connected (Plugins › FlyPic)?");
  const deadline = Date.now() + 240_000;
  while (job && !["succeeded", "failed", "cancelled"].includes(String(job.status))) {
    if (opts.signal?.aborted) throw new Error("Cancelled");
    if (Date.now() > deadline) throw new Error("FlyPic is taking too long — check the FlyPic feed in a minute.");
    await sleep(2500);
    job = (await client.request<{ job?: Job }>("flypic.job.get", { jobId }))?.job ?? job;
  }
  const url = job?.outputs?.find((o) => o?.url)?.url;
  if (job?.status !== "succeeded" || !url) throw new Error(job?.error || "FlyPic generation failed.");
  return { url, flypicJobId: jobId };
}

export interface FlypicFeedItem {
  id: string;
  url: string;
  thumbnailUrl?: string;
  prompt?: string;
}

/** Recent FlyPic images (for the picker's "recent" strip). Empty when not connected. */
export async function recentFlypicImages(client: RpcClient | null, limit = 12): Promise<FlypicFeedItem[]> {
  if (!client) return [];
  try {
    const res = await client.request<{ items?: Array<Record<string, unknown>> }>("flypic.feed.list", {
      mediaType: "image",
      limit,
    });
    return (res?.items ?? [])
      .map((i) => ({
        id: String(i.id ?? i.url ?? ""),
        url: String(i.url ?? ""),
        thumbnailUrl: typeof i.thumbnailUrl === "string" ? i.thumbnailUrl : typeof i.thumbUrl === "string" ? i.thumbUrl : undefined,
        prompt: typeof i.prompt === "string" ? i.prompt : undefined,
      }))
      .filter((i) => i.url);
  } catch {
    return [];
  }
}
