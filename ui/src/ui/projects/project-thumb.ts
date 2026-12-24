/**
 * Project thumbnails in the control UI — one place every surface goes through
 * (Projects cards, project header, workspace switcher + header, project
 * pickers). Never blank: explicit thumbnail → cover (covers.* store) → legacy
 * Notion cover → generated obsidian+gold brand cover (src/projects/thumbnail.ts,
 * the same generator the gateway uses).
 *
 * Writes:
 *   upload      → covers.upload (+ kanban.projects.thumbnail set)
 *   link        → covers.setLink (+ set)
 *   regenerate  → kanban.projects.thumbnail generate (server: live-URL screenshot
 *                 or a new cover); on a gateway that predates that RPC the UI
 *                 renders the next cover variant itself and uploads it.
 *   reset       → covers.clear (+ clear) → back to the generated default
 */
import { html, type TemplateResult } from "lit";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";

import {
  PROJECT_COVER_ICONS,
  buildProjectCoverSvg,
  pickProjectIcon,
  projectCoverDataUrl,
  resolveProjectThumbnail,
  type ProjectThumbInput,
} from "../../../../src/projects/thumbnail.js";
import type { AppViewState } from "../app-view-state";
import { coverPathSrc, invalidateCover, peekCover, primeCover, type ObjectCover } from "../components/object-cover";
import type { GatewayBrowserClient } from "../gateway";

export type ThumbProject = ProjectThumbInput & { id: string; name: string; productUrl?: string; notionId?: string };

type Host = Pick<AppViewState, "requestUpdate"> | { requestUpdate?: () => void };

/**
 * The id covers are stored under. A project can arrive as a local row
 * (`row_…`, the gateway's local fallback list) or as its Notion page — both
 * carry the Notion id, so covers key on that and stay attached either way.
 */
export function coverKey(p: { id: string; notionId?: string | null }): string {
  return (p.notionId && p.notionId.trim()) || p.id;
}

/** Per-project generated-cover variant ("Regenerate" bumps it). */
const variants = new Map<string, number>();
const generated = new Map<string, string>();

function generatedSrc(p: ThumbProject, title = true): string {
  const v = variants.get(p.id) ?? 0;
  const key = `${p.id}|${p.name}|${p.status ?? ""}|${p.customIcon ?? ""}|${v}|${title ? 1 : 0}`;
  let src = generated.get(key);
  if (!src) {
    src = projectCoverDataUrl(p, { variant: v, title });
    generated.set(key, src);
    if (generated.size > 400) generated.clear();
  }
  return src;
}

export interface ThumbState {
  src: string;
  /** True for a generated brand cover, including one saved via "Regenerate". */
  generated?: boolean;
  source: "upload" | "link" | "screenshot" | "generated" | "cover";
  /** True while an uploaded image is still being fetched (the generated cover shows meanwhile). */
  pending: boolean;
  positionY: number;
}

/** What a project shows right now (always a usable <img> src). */
export function projectThumbState(host: Host, client: GatewayBrowserClient | null | undefined, p: ThumbProject, coverTitle = true): ThumbState {
  const key = coverKey(p);
  let cover: ObjectCover | null = p.id ? peekCover(host as AppViewState, client ?? undefined, "project", key) : null;
  // Covers saved before keys were canonical may sit under the raw id.
  if (!cover && key !== p.id && p.id) cover = peekCover(host as AppViewState, client ?? undefined, "project", p.id);
  const variant = variants.get(p.id) ?? 0;
  // The covers store is written by every UI action, so it's the freshest source;
  // the project's own `thumbnail` (set server-side) is next.
  const r = cover
    ? resolveProjectThumbnail({ ...p, thumbnail: undefined }, cover, { variant })
    : resolveProjectThumbnail(p, null, { variant });
  if (r.source === "generated") return { src: generatedSrc(p, coverTitle), source: "generated", generated: true, pending: false, positionY: 50 };
  const savedGenerated = /^generated-cover\./.test(cover?.name ?? "");
  if (/^live-screenshot\./.test(cover?.name ?? "")) r.source = "screenshot";
  if (!r.isPath) return { src: r.src, source: r.source, generated: savedGenerated, pending: false, positionY: cover?.positionY ?? 50 };
  const data = coverPathSrc(host as AppViewState, client ?? undefined, r.src);
  return data
    ? { src: data, source: r.source, generated: savedGenerated, pending: false, positionY: cover?.positionY ?? 50 }
    : { src: generatedSrc(p, coverTitle), source: r.source, generated: savedGenerated, pending: true, positionY: 50 };
}

export interface ProjectThumbOpts {
  /** CSS width (default 100%). */
  width?: string;
  /** CSS height (default: 16:9 from width via aspect-ratio). */
  height?: string;
  radius?: string;
  className?: string;
  /** Adds the subtle bottom scrim used on cards. */
  scrim?: boolean;
  /** Tiny sizes (switchers, pickers): a generated cover zooms onto its icon tile so it stays legible. */
  mini?: boolean;
  /** Print the name on a generated cover (default true; cards that show the title below pass false). */
  coverTitle?: boolean;
}

/** `<img>`-based thumbnail. 16:9, object-fit cover, never blank. */
export function renderProjectThumb(
  host: Host,
  client: GatewayBrowserClient | null | undefined,
  p: ThumbProject,
  opts: ProjectThumbOpts = {},
): TemplateResult {
  const t = projectThumbState(host, client, p, opts.coverTitle !== false);
  const size = `width:${opts.width ?? "100%"};${opts.height ? `height:${opts.height};` : "aspect-ratio:16/9;"}`;
  if (opts.mini && t.source === "generated") {
    // Too small for the full cover: the same icon on the same obsidian+gold ground.
    const icon = PROJECT_COVER_ICONS[pickProjectIcon(p)] ?? PROJECT_COVER_ICONS.layers!;
    return html`<span
      class="ib-pthumb ib-pthumb--mini ${opts.className ?? ""}"
      data-thumb-source="generated"
      data-project-thumb=${p.id}
      style="position:relative;display:inline-grid;place-items:center;flex:0 0 auto;${size}border-radius:${opts.radius ?? "6px"};background:radial-gradient(120% 140% at 80% -10%, rgba(233,200,115,.42) 0%, transparent 60%), linear-gradient(135deg,#1a150c,#0b0a0c);box-shadow:inset 0 0 0 1px rgba(233,200,115,.38);"
    ><svg viewBox="0 0 24 24" style="width:58%;height:58%;max-height:72%;" fill="none" stroke="#ecd08a" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${unsafeSVG(icon)}</svg></span>`;
  }
  return html`<span
    class="ib-pthumb ${opts.className ?? ""}"
    data-thumb-source=${t.source}
    data-project-thumb=${p.id}
    style="position:relative;display:block;overflow:hidden;flex:0 0 auto;${size}border-radius:${opts.radius ?? "10px"};background:#0b0a09;"
  ><img
      src=${t.src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable="false"
      style="width:100%;height:100%;object-fit:cover;object-position:50% ${t.positionY}%;display:block;"
    />${opts.scrim
      ? html`<span aria-hidden="true" style="position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,rgba(0,0,0,0) 46%,rgba(0,0,0,.42) 100%);"></span>`
      : ""}</span>`;
}

// ═══════════════════════════════════════════════════════════════════
// Writes
// ═══════════════════════════════════════════════════════════════════

function rerender(host: Host) {
  host.requestUpdate?.();
}

/** Best effort: mirror onto the project's `thumbnail` field (needs the thumbnail RPC). */
async function mirrorThumbnail(client: GatewayBrowserClient, id: string, action: "set" | "clear", thumbnail?: string, source?: string) {
  try {
    await client.request("kanban.projects.thumbnail", { id, action, ...(thumbnail ? { thumbnail, source } : {}) });
  } catch {
    /* gateway predates the RPC — the covers store still carries it */
  }
}

function blobToBase64(blob: Blob): Promise<{ base64: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const dataUrl = String(r.result);
      resolve({ base64: dataUrl.slice(dataUrl.indexOf(",") + 1), dataUrl });
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function uploadBlob(client: GatewayBrowserClient, id: string, blob: Blob, name: string, source: string) {
  const { base64, dataUrl } = await blobToBase64(blob);
  const res = (await client.request("covers.upload", {
    objectType: "project",
    objectId: id,
    name,
    content: base64,
    mimeType: blob.type || "image/png",
  })) as { cover?: ObjectCover };
  if (res?.cover) primeCover("project", id, res.cover, dataUrl);
  if (res?.cover?.path) await mirrorThumbnail(client, id, "set", res.cover.path, source);
  return res?.cover ?? null;
}

export async function uploadProjectThumbnail(host: Host, client: GatewayBrowserClient, p: ThumbProject, file: File): Promise<void> {
  if (!file.type.startsWith("image/")) throw new Error("Pick an image file (PNG, JPG, WebP, GIF or SVG)");
  await uploadBlob(client, coverKey(p), file, file.name || "thumbnail.png", "upload");
  rerender(host);
}

export async function linkProjectThumbnail(host: Host, client: GatewayBrowserClient, p: ThumbProject, url: string): Promise<void> {
  const v = url.trim();
  if (!/^https?:\/\//i.test(v)) throw new Error("Use an http(s) image URL");
  const res = (await client.request("covers.setLink", { objectType: "project", objectId: coverKey(p), url: v })) as { cover?: ObjectCover };
  if (res?.cover) primeCover("project", coverKey(p), res.cover);
  await mirrorThumbnail(client, p.id, "set", v, "link");
  rerender(host);
}

export async function resetProjectThumbnail(host: Host, client: GatewayBrowserClient, p: ThumbProject): Promise<void> {
  try {
    await client.request("covers.clear", { objectType: "project", objectId: coverKey(p) });
    if (coverKey(p) !== p.id) await client.request("covers.clear", { objectType: "project", objectId: p.id }).catch(() => {});
  } catch {
    /* nothing to clear */
  }
  primeCover("project", coverKey(p), null);
  primeCover("project", p.id, null);
  await mirrorThumbnail(client, p.id, "clear");
  rerender(host);
}

/** Rasterise the generated SVG cover to a PNG (crisp everywhere, incl. Notion/Telegram). */
async function rasteriseCover(p: ThumbProject, variant: number): Promise<Blob> {
  const svg = buildProjectCoverSvg(p, { variant });
  const blob = new Blob([svg], { type: "image/svg+xml" });
  try {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = "async";
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error("cover render failed"));
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 540;
      canvas.getContext("2d")!.drawImage(img, 0, 0, 960, 540);
      const png = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (png) return png;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    /* fall through to the SVG itself */
  }
  return blob;
}

export interface RegenerateResult {
  source: "screenshot" | "generated";
  note?: string;
}

/**
 * Regenerate. mode "auto" screenshots the live URL when the project has one
 * (server RPC), else makes a new cover; "cover" always makes a new cover;
 * "screenshot" only screenshots.
 */
export async function regenerateProjectThumbnail(
  host: Host,
  client: GatewayBrowserClient,
  p: ThumbProject,
  mode: "auto" | "cover" | "screenshot" = "auto",
  devUrl?: string | null,
): Promise<RegenerateResult> {
  const wantsShot = mode !== "cover" && Boolean(p.productUrl || devUrl);
  if (wantsShot || mode === "screenshot") {
    try {
      const res = (await client.request("kanban.projects.thumbnail", {
        id: p.id,
        action: "generate",
        mode: mode === "screenshot" ? "screenshot" : "auto",
        ...(devUrl ? { devUrl } : {}),
      })) as { thumbnail?: string; thumbnailSource?: "screenshot" | "generated"; screenshotError?: string };
      invalidateCover("project", coverKey(p));
      rerender(host);
      return { source: res?.thumbnailSource ?? "generated", note: res?.screenshotError };
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      if (mode === "screenshot") {
        throw new Error(/unknown method|not found|INVALID_REQUEST.*method/i.test(msg)
          ? "Live screenshots arrive with the next gateway restart"
          : msg);
      }
      // auto: fall back to a fresh cover below
    }
  }
  const next = (variants.get(p.id) ?? 0) + 1;
  variants.set(p.id, next);
  const png = await rasteriseCover(p, next);
  await uploadBlob(client, coverKey(p), png, png.type === "image/png" ? "generated-cover.png" : "generated-cover.svg", "generated");
  rerender(host);
  return { source: "generated" };
}
