/**
 * Gateway side of project thumbnails: produce + persist one for a project.
 *
 *   generateProjectThumbnail(project, { mode })
 *     mode "auto"       → screenshot the live URL (productUrl / dev server) when
 *                         reachable, else the generated brand cover
 *     mode "screenshot" → screenshot only (error when there is no URL)
 *     mode "cover"      → generated brand cover only (variant bumps per call)
 *
 * The image is written to <state>/files/covers/project/<id>/… and recorded on
 * BOTH the covers store (so every covers.* surface shows it) and the project's
 * local meta (`thumbnail` + `thumbnailSource`), which kanban.projects.list
 * returns on each project.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join as pathJoin } from "node:path";

import { resolveStateDir } from "../config/paths.js";
import { getCoversStore } from "../covers/store.js";
import { resolveChromePath } from "../reports/renderer.js";
import { getKanbanStore } from "../tasks/store.js";
import {
  buildProjectCoverSvg,
  pickProjectPreviewUrl,
  type ProjectThumbInput,
} from "./thumbnail.js";

export type ThumbnailMode = "auto" | "screenshot" | "cover";

export interface GenerateThumbnailResult {
  thumbnail: string;
  thumbnailSource: "screenshot" | "generated";
  previewUrl: string | null;
  screenshotError?: string;
}

const SHOT_W = 1280;
const SHOT_H = 720;

/** Headless-Chrome screenshot of `url` (PNG buffer). Throws on failure. */
export async function screenshotUrl(url: string, timeoutMs = 25_000): Promise<Buffer> {
  const chromePath = resolveChromePath();
  if (!chromePath) throw new Error("No Chrome binary found for screenshots");
  const mod = await import("puppeteer-core");
  const puppeteer = ((mod as { default?: unknown }).default ?? mod) as {
    launch: (opts: unknown) => Promise<{
      newPage: () => Promise<{
        setViewport: (v: {
          width: number;
          height: number;
          deviceScaleFactor?: number;
        }) => Promise<void>;
        goto: (u: string, o?: { waitUntil?: string; timeout?: number }) => Promise<unknown>;
        screenshot: (o: { type: string }) => Promise<Uint8Array>;
      }>;
      close: () => Promise<void>;
    }>;
  };
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars", "--mute-audio"],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: SHOT_W, height: SHOT_H, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: "networkidle2", timeout: timeoutMs });
    await new Promise((r) => setTimeout(r, 900));
    return Buffer.from(await page.screenshot({ type: "png" }));
  } finally {
    await browser.close().catch(() => {});
  }
}

function persist(
  projectId: string,
  buf: Buffer,
  ext: ".png" | ".svg",
  mimeType: string,
  source: "screenshot" | "generated",
  name: string,
) {
  const idSeg = projectId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const dir = pathJoin(resolveStateDir(), "files", "covers", "project", idSeg);
  mkdirSync(dir, { recursive: true });
  const file = `${sha256}${ext}`;
  writeFileSync(pathJoin(dir, file), buf);
  const relativePath = `covers/project/${idSeg}/${file}`;
  getCoversStore().setUpload({
    objectType: "project",
    objectId: projectId,
    path: relativePath,
    name,
    mimeType,
    size: buf.length,
    sha256,
  });
  getKanbanStore().setProjectMeta(projectId, { thumbnail: relativePath, thumbnailSource: source });
  return relativePath;
}

const variants = new Map<string, number>();

export async function generateProjectThumbnail(
  project: ProjectThumbInput & { id: string; productUrl?: string | null },
  opts: {
    mode?: ThumbnailMode;
    devUrl?: string | null;
    screenshot?: (url: string) => Promise<Buffer>;
  } = {},
): Promise<GenerateThumbnailResult> {
  const mode = opts.mode ?? "auto";
  const previewUrl = pickProjectPreviewUrl({ productUrl: project.productUrl, devUrl: opts.devUrl });
  let screenshotError: string | undefined;
  if (mode !== "cover") {
    if (previewUrl) {
      try {
        const png = await (opts.screenshot ?? screenshotUrl)(previewUrl);
        const thumbnail = persist(
          project.id,
          png,
          ".png",
          "image/png",
          "screenshot",
          "live-screenshot.png",
        );
        return { thumbnail, thumbnailSource: "screenshot", previewUrl };
      } catch (err) {
        screenshotError = (err as Error)?.message ?? String(err);
        if (mode === "screenshot")
          throw new Error(`Screenshot of ${previewUrl} failed: ${screenshotError}`);
      }
    } else if (mode === "screenshot") {
      throw new Error(
        "This project has no live URL or dev server to screenshot — add a Product URL first",
      );
    }
  }
  const variant = (variants.get(project.id) ?? 0) + (mode === "cover" ? 1 : 0);
  variants.set(project.id, variant);
  const svg = Buffer.from(buildProjectCoverSvg(project, { variant }), "utf8");
  const thumbnail = persist(
    project.id,
    svg,
    ".svg",
    "image/svg+xml",
    "generated",
    "generated-cover.svg",
  );
  return {
    thumbnail,
    thumbnailSource: "generated",
    previewUrl,
    ...(screenshotError ? { screenshotError } : {}),
  };
}
