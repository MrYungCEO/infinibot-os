/**
 * Images a CLI brain generated during a chat turn → InfiniBot media → the
 * assistant message (as `MEDIA: <path>` lines, the same format the reply
 * pipeline / webchat mirror use, so every chat surface can render them).
 *
 * Where the files come from:
 *   Grok Build   tool_call_update rawOutput {type:"ImageGen"|"ImageEdit", path}
 *                (verified on 1.0.70: ~/.grok/sessions/<cwd>/<sid>/images/N.jpg)
 *   Codex        image items in `exec --json` (saved_path / savedPath) when
 *                present, else new files under
 *                $CODEX_HOME/generated_images/<thread_id>/ (where the built-in
 *                image_gen tool saves; exec-<id>.png)
 *
 * Files are COPIED into ~/.infinibot/media/cli-images/ before the turn ends:
 * Grok runs with a per-run GROK_HOME that is deleted after the turn, and
 * the chat must not depend on the CLI's own folders.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { saveMediaBuffer } from "../../media/store.js";
import { codexHomeDir, type CodexFiles } from "./codex-account.js";

export const CLI_IMAGE_SUBDIR = "cli-images";
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function imagePathFrom(v: unknown): string | null {
  return typeof v === "string" && v.trim() && IMAGE_EXT_RE.test(v.trim()) ? v.trim() : null;
}

/**
 * Image file paths named by one parsed CLI stream event (any dialect).
 * Pure: recognises Grok's ImageGen/ImageEdit tool output and Codex image
 * items; ignores everything else (a read_file of a .png is NOT an output).
 */
export function cliEventImagePaths(ev: Record<string, unknown>): string[] {
  const out: string[] = [];
  // Grok Build: {"type":"tool_call_update","status":"completed","rawOutput":{"type":"ImageGen","path":…}}
  if (ev.type === "tool_call_update" && isRecord(ev.rawOutput)) {
    const kind = String(ev.rawOutput.type ?? "");
    if (/^Image(?:Gen|Edit)/i.test(kind)) {
      const p = imagePathFrom(ev.rawOutput.path);
      if (p) out.push(p);
      if (Array.isArray(ev.rawOutput.paths))
        for (const x of ev.rawOutput.paths) {
          const q = imagePathFrom(x);
          if (q) out.push(q);
        }
    }
  }
  // Codex exec --json: {"type":"item.completed","item":{"type":"image_generation"…,"saved_path":…}}
  if (ev.type === "item.completed" && isRecord(ev.item)) {
    const item = ev.item;
    const kind = `${String(item.type ?? "")} ${String(item.kind ?? "")}`;
    if (/image_?gen|imagegen|image_generation/i.test(kind)) {
      for (const key of ["saved_path", "savedPath", "path"]) {
        const p = imagePathFrom(item[key]);
        if (p) out.push(p);
      }
    }
  }
  return out;
}

/** Collects image paths from a CLI's stdout lines (feed every line). */
export class CliImageCollector {
  readonly paths: string[] = [];
  feedLine(line: string): void {
    const t = line.trim();
    if (!t.startsWith("{") || !/image/i.test(t)) return;
    try {
      const ev = JSON.parse(t) as unknown;
      if (isRecord(ev)) this.add(cliEventImagePaths(ev));
    } catch {
      /* not JSON */
    }
  }
  add(paths: string[]): void {
    for (const p of paths) if (!this.paths.includes(p)) this.paths.push(p);
  }
}

/** New image files Codex saved for `threadId` since `sinceMs` ($CODEX_HOME/generated_images/<thread>/). */
export async function codexGeneratedImages(params: {
  threadId: string | null | undefined;
  sinceMs: number;
  files?: CodexFiles;
}): Promise<string[]> {
  const id = params.threadId?.trim();
  if (!id || /[/\\]|\.\./.test(id)) return [];
  const dir = path.join(codexHomeDir(params.files), "generated_images", id);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const found: Array<{ p: string; t: number }> = [];
  for (const n of names) {
    if (!IMAGE_EXT_RE.test(n)) continue;
    const p = path.join(dir, n);
    const st = await fs.stat(p).catch(() => null);
    // 2 s slack: coarse filesystem mtimes.
    if (st?.isFile() && st.mtimeMs >= params.sinceMs - 2000) found.push({ p, t: st.mtimeMs });
  }
  return found.sort((a, b) => a.t - b.t).map((f) => f.p);
}

export type AttachedCliImage = { source: string; path: string; contentType?: string };

/**
 * Copy generated images into InfiniBot's media store. Missing / unreadable /
 * oversized files are skipped (logged by the caller via `onSkip`).
 */
export async function importCliImages(
  sources: string[],
  opts?: {
    onSkip?: (source: string, reason: string) => void;
    /** Test seam. */
    save?: typeof saveMediaBuffer;
  },
): Promise<AttachedCliImage[]> {
  const save = opts?.save ?? saveMediaBuffer;
  const out: AttachedCliImage[] = [];
  const seen = new Set<string>();
  for (const src of sources) {
    let real = src;
    try {
      real = await fs.realpath(src);
    } catch {
      /* keep src */
    }
    if (seen.has(real)) continue;
    seen.add(real);
    try {
      const buf = await fs.readFile(real);
      const ext = path.extname(real).toLowerCase();
      const mime =
        ext === ".png"
          ? "image/png"
          : ext === ".webp"
            ? "image/webp"
            : ext === ".gif"
              ? "image/gif"
              : "image/jpeg";
      const saved = await save(buf, mime, CLI_IMAGE_SUBDIR, MAX_IMAGE_BYTES, path.basename(real));
      out.push({ source: src, path: saved.path, contentType: saved.contentType ?? mime });
    } catch (err) {
      opts?.onSkip?.(src, String((err as Error)?.message ?? err));
    }
  }
  return out;
}

/** Reply text + one `MEDIA:` line per image (skips ones already in the text). */
export function appendMediaLines(text: string, paths: string[]): string {
  const lines = paths.filter((p) => !text.includes(`MEDIA: ${p}`)).map((p) => `MEDIA: ${p}`);
  if (!lines.length) return text;
  const body = text.replace(/\s+$/, "");
  return body ? `${body}\n\n${lines.join("\n")}` : lines.join("\n");
}

/**
 * Remove the CLI's own mentions of the source paths (the CLI may print
 * "saved to /home/…/.grok/sessions/…/1.jpg"; the attached copy replaces it).
 */
export function scrubSourcePaths(text: string, sources: string[]): string {
  let out = text;
  for (const s of sources) {
    if (!s) continue;
    out = out.split(`\`${s}\``).join("the attached image");
    out = out.split(s).join("the attached image");
  }
  return out;
}

/**
 * One call for a finished turn: gather (stream paths + Codex folder scan),
 * import, and return the reply text with MEDIA lines.
 */
export async function attachCliTurnImages(params: {
  text: string;
  streamPaths: string[];
  codex?: { threadId: string | null | undefined; sinceMs: number; files?: CodexFiles };
  onSkip?: (source: string, reason: string) => void;
  save?: typeof saveMediaBuffer;
}): Promise<{ text: string; images: AttachedCliImage[] }> {
  const sources = [...params.streamPaths];
  if (params.codex) {
    for (const p of await codexGeneratedImages(params.codex))
      if (!sources.includes(p)) sources.push(p);
  }
  if (!sources.length) return { text: params.text, images: [] };
  const images = await importCliImages(sources, { onSkip: params.onSkip, save: params.save });
  if (!images.length) return { text: params.text, images };
  const scrubbed = scrubSourcePaths(
    params.text,
    images.map((i) => i.source),
  );
  return {
    text: appendMediaLines(
      scrubbed,
      images.map((i) => i.path),
    ),
    images,
  };
}
