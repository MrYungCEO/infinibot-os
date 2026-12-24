/**
 * office.asset.generate — FlyPic image generation for office/mesh assets.
 *
 * Reuses the FlyPic plugin's own `flypic_generate_image` / `flypic_wait_job`
 * tools, resolved through the same policy pipeline as the MCP bridge
 * (resolveAgentToolsForSession → main's tool policy, see
 * agent-tools.flypic-policy.test.ts). If FlyPic is disabled or main's
 * allowlist drops it, generation is refused with a clear message instead of
 * bypassing the policy with a private client.
 */

import type { OfficeAssetKind, OfficeGenerateStyle } from "./schema.js";
import { MAX_ASSET_BYTES, OfficeStoreError, type OfficeStore } from "./store.js";

export type ToolRunner = (toolName: string, args: Record<string, unknown>) => Promise<unknown>;

export const STYLE_PRESETS: Record<
  OfficeGenerateStyle,
  { label: string; suffix: string; aspectRatio: string }
> = {
  "3d-avatar": {
    label: "3D avatar",
    suffix:
      "stylized 3D rendered character avatar, full body, front three-quarter view, soft studio lighting, clean plain background, high detail, game-ready character art",
    aspectRatio: "1:1",
  },
  "pixel-sprite": {
    label: "Pixel sprite",
    suffix:
      "pixel art game sprite, crisp 32-bit pixel style, full body character, limited palette, plain solid background, centered",
    aspectRatio: "1:1",
  },
  portrait: {
    label: "Portrait",
    suffix:
      "professional head-and-shoulders portrait, cinematic lighting, shallow depth of field, centered, premium",
    aspectRatio: "1:1",
  },
  "background-scene": {
    label: "Background scene",
    suffix:
      "wide cinematic environment background, no people, no text, rich atmosphere, ultra detailed, 16:9 backdrop",
    aspectRatio: "16:9",
  },
  "isometric-room": {
    label: "Isometric room",
    suffix:
      "isometric 3D room diorama, 45-degree isometric view, clean edges, soft global illumination, no text",
    aspectRatio: "1:1",
  },
};

const DEFAULT_STYLE: Record<OfficeAssetKind, OfficeGenerateStyle> = {
  "agent-image": "3d-avatar",
  background: "background-scene",
  decoration: "isometric-room",
};

export function buildGeneratePrompt(prompt: string, style: OfficeGenerateStyle): string {
  return `${prompt.trim()}. ${STYLE_PRESETS[style].suffix}`;
}

/** Tool results are AgentToolResult ({details} or a JSON text block) — get the payload. */
export function toolPayload(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object") return {};
  const r = result as { details?: unknown; content?: Array<{ type?: string; text?: string }> };
  if (r.details && typeof r.details === "object") return r.details as Record<string, unknown>;
  const text = r.content?.find((c) => c.type === "text")?.text;
  if (text) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
  }
  return result as Record<string, unknown>;
}

function firstUrl(p: Record<string, unknown>): string | null {
  const urls = Array.isArray(p.urls) ? p.urls : [];
  const u = urls.find((x) => typeof x === "string" && /^https?:\/\//i.test(x));
  if (typeof u === "string") return u;
  const outputs = Array.isArray(p.outputs) ? (p.outputs as Array<{ url?: unknown }>) : [];
  const o = outputs.find(
    (x) => typeof x?.url === "string" && /^https?:\/\//i.test(x.url as string),
  );
  return o ? (o.url as string) : null;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Download an image with a hard size cap (content-length + streamed byte count). */
export async function downloadImage(
  url: string,
  fetcher: Fetcher = fetch,
  timeoutMs = 60_000,
): Promise<Buffer> {
  if (!/^https?:\/\//i.test(url))
    throw new OfficeStoreError("FlyPic returned a non-http result url");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { signal: ac.signal, redirect: "follow" });
    if (!res.ok)
      throw new OfficeStoreError(`downloading the generated image failed: HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > MAX_ASSET_BYTES) throw new OfficeStoreError("generated image is larger than 15 MB");
    if (!res.body) return Buffer.from(await res.arrayBuffer());
    const chunks: Buffer[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ASSET_BYTES) {
        await reader.cancel().catch(() => {});
        throw new OfficeStoreError("generated image is larger than 15 MB");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
  }
}

const OUT_OF_CREDIT =
  /\b402\b|payment required|credit balance|insufficient (credit|funds|balance)|not[_ ]enough[_ ]credits?|out of credits?|top up/i;

/** True when a FlyPic/provider error means the provider account has no credit left. */
export function isOutOfCredit(message: string): boolean {
  return OUT_OF_CREDIT.test(message);
}

/** Out-of-credit (HTTP 402) gets one clear, actionable message; everything else keeps its reason. */
export function creditAwareError(reason: string, force402 = false): OfficeStoreError {
  if (force402 || isOutOfCredit(reason)) {
    return new OfficeStoreError(
      `FlyPic is out of credit — the image provider rejected the request (402). Top up the FlyPic provider account (Higgsfield / OpenRouter) or pick another model in FlyPic, then try again. You can still upload an image instead. [${reason.slice(0, 200)}]`,
    );
  }
  return new OfficeStoreError(`FlyPic: ${reason}`);
}

export async function generateOfficeAsset(params: {
  store: OfficeStore;
  runTool: ToolRunner;
  kind: OfficeAssetKind;
  prompt: string;
  style?: OfficeGenerateStyle;
  model?: string;
  fetcher?: Fetcher;
  waitSeconds?: number;
}): Promise<{
  url: string;
  flypicJobId: string;
  sourceUrl: string;
  style: OfficeGenerateStyle;
  model?: string;
}> {
  const prompt = params.prompt.trim();
  if (!prompt) throw new OfficeStoreError("prompt required");
  const style = params.style ?? DEFAULT_STYLE[params.kind];
  const waitSeconds = params.waitSeconds ?? 240;
  const genArgs: Record<string, unknown> = {
    prompt: buildGeneratePrompt(prompt, style),
    aspectRatio: STYLE_PRESETS[style].aspectRatio,
    wait: true,
    waitSeconds,
    ...(params.model ? { model: params.model } : {}),
  };
  let out: Record<string, unknown>;
  try {
    out = toolPayload(await params.runTool("flypic_generate_image", genArgs));
  } catch (err) {
    throw creditAwareError(err instanceof Error ? err.message : String(err));
  }
  const jobId = String(out.jobId ?? out.id ?? "");
  if (out.ok === false && !jobId) {
    const reason = String(out.error ?? out.message ?? out.code ?? "FlyPic refused the generation");
    const setup = typeof out.setupUrl === "string" ? ` (set up: ${out.setupUrl})` : "";
    throw creditAwareError(`${reason}${setup}`, out.status === 402 || out.code === 402);
  }
  // Still queued after the tool's own wait → one more explicit wait.
  if ((out.status === "queued" || out.status === "running") && jobId) {
    out = toolPayload(
      await params.runTool("flypic_wait_job", { jobId, timeoutSeconds: waitSeconds }),
    );
  }
  if (out.status !== "succeeded" && out.status !== undefined) {
    const reason = String(out.error ?? `job ${String(out.status)}`);
    if (isOutOfCredit(reason)) throw creditAwareError(reason);
    throw new OfficeStoreError(`FlyPic generation did not finish: ${reason}`);
  }
  const sourceUrl = firstUrl(out);
  if (!sourceUrl) throw new OfficeStoreError("FlyPic finished without an image url");
  const data = await downloadImage(sourceUrl, params.fetcher);
  const saved = params.store.saveAsset({ kind: params.kind, data });
  return {
    url: saved.url,
    flypicJobId: jobId,
    sourceUrl,
    style,
    ...(typeof out.model === "string" ? { model: out.model } : {}),
  };
}

/** Default runner: the FlyPic tools exactly as main's tool policy exposes them. */
export async function defaultFlypicToolRunner(
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { resolveAgentToolsForSession } = await import("../gateway/server-methods/agent-tools.js");
  const { tools } = resolveAgentToolsForSession({});
  const tool = tools.find((t) => t.name === toolName);
  if (!tool || typeof tool.execute !== "function") {
    throw new OfficeStoreError(
      `${toolName} is not available: enable the FlyPic plugin and allow its tools for the main agent`,
    );
  }
  return await tool.execute(`office-${Date.now()}`, args);
}
