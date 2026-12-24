/** Finds the images in an app's source: which ones are missing, and where each one is written. */
import fs from "node:fs";
import path from "node:path";

import { assetBase, read, walk, type LibraryProject, type SourceEdit } from "./project.js";

export type AppImage = {
  /** Stable within one scan: file + position. */
  id: string;
  file: string;
  src: string;
  alt: string;
  /** Why it counts as missing, or null when the picture is fine. */
  missing: "empty" | "placeholder" | "not-found" | null;
  /** A good first search, taken from the alt text or the nearest heading. */
  query: string;
  start: number;
  end: number;
};

const PLACEHOLDER =
  /(placehold\.(co|it|jp)|via\.placeholder\.com|placeholder\.com|picsum\.photos|placekitten|dummyimage|loremflickr|lorempixel|source\.unsplash\.com|fakeimg\.pl|placeimg|\/placeholder[.\-_/]|placeholder\.(svg|png|jpe?g|webp))/i;
const STOP = new Set(
  "a an the of for and or to in on at with your our my we you is are it its this that image photo picture placeholder img logo icon hero banner".split(
    " ",
  ),
);

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(
    `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*["'\`]([^"'\`{}]*)["'\`]\\s*\\})`,
    "i",
  ).exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};
const plain = (s: string) =>
  s
    .replace(/<[^>]+>|\{[^}]*\}/g, " ")
    .replace(/&\w+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function toQuery(text: string): string {
  const words = plain(text)
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const kept = words.filter((w) => !STOP.has(w.toLowerCase()));
  return (kept.length ? kept : words).slice(0, 6).join(" ").toLowerCase();
}

function localMissing(p: LibraryProject, file: string, src: string): boolean {
  const clean = decodeURIComponent(src.split(/[?#]/)[0] ?? "");
  if (!clean) return false;
  if (clean.startsWith("/")) {
    const roots = p.mode === "static" ? [p.app] : [path.join(p.app, "public")];
    return !roots.some((r) => fs.existsSync(path.join(r, clean)));
  }
  // Relative paths only mean "next to this file" in plain HTML.
  return /\.html?$/i.test(file) && !fs.existsSync(path.resolve(path.dirname(file), clean));
}

export function scanSource(p: LibraryProject, file: string, source: string): AppImage[] {
  const out: AppImage[] = [];
  const rel = path.relative(p.app, file).split(path.sep).join("/");
  const title = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] ?? "");
  for (const m of source.matchAll(/<(?:img|Image)\b(?:[^>"'{]|"[^"]*"|'[^']*'|\{[^{}]*\})*>/g)) {
    const tag = m[0];
    const src = attr(tag, "src");
    // A value from code (src={item.photo}) has no single place to change.
    if (src === null && /\ssrc\s*=/.test(tag)) continue;
    const value = (src ?? "").trim();
    let missing: AppImage["missing"] = null;
    if (!value || value === "#" || value === "about:blank") missing = "empty";
    else if (PLACEHOLDER.test(value)) missing = "placeholder";
    else if (!/^(https?:)?\/\/|^data:|^blob:/i.test(value) && localMissing(p, file, value))
      missing = "not-found";
    const alt = attr(tag, "alt") ?? "";
    const before = source.slice(0, m.index);
    const headings = [...before.matchAll(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/gi)];
    const after = /<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(source.slice(m.index, m.index + 700));
    const lastHeading = headings[headings.length - 1];
    // Cards usually put the picture above its heading.
    const near = after ? after[1]! : (lastHeading?.[1] ?? "");
    out.push({
      id: `${rel}:${m.index}`,
      file: rel,
      src: value,
      alt,
      missing,
      query: toQuery(alt) || toQuery(near) || toQuery(title) || "abstract texture",
      start: m.index,
      end: m.index + tag.length,
    });
  }
  return out;
}

export function scanImages(p: LibraryProject): AppImage[] {
  const files = walk(p.app, /\.(html?|jsx|tsx|astro|vue|svelte)$/i, 6, 300);
  return files.flatMap((f) => {
    const s = read(f);
    return s.length > 800_000 ? [] : scanSource(p, f, s);
  });
}

/** Grow the replaced text to the left until it occurs once, so the edit (and its undo) is exact. */
export function uniqueEdit(
  source: string,
  start: number,
  end: number,
  replacement: string,
): { before: string; after: string } {
  let from = start;
  for (;;) {
    const before = source.slice(from, end);
    const first = source.indexOf(before);
    if (first === source.lastIndexOf(before) || from === 0)
      return { before, after: source.slice(from, start) + replacement };
    from = Math.max(0, from - 40);
  }
}

function setAttr(tag: string, name: string, value: string): string {
  const safe = value.replace(/"/g, "&quot;");
  const re = new RegExp(`(\\s${name}\\s*=\\s*)(?:"[^"]*"|'[^']*'|\\{[^{}]*\\})`, "i");
  return re.test(tag)
    ? tag.replace(re, (_m, a: string) => `${a}"${safe}"`)
    : tag.replace(/^<(\w+)/, (_m, t: string) => `<${t} ${name}="${safe}"`);
}

/** Edits that point images at files in ib-library/media. Later edits account for earlier ones in the same file. */
export function imageEdits(
  p: LibraryProject,
  picks: Array<{ id: string; media: string; alt: string }>,
): SourceEdit[] {
  const byFile = new Map<string, typeof picks>();
  for (const k of picks) {
    const file = k.id.slice(0, k.id.lastIndexOf(":"));
    byFile.set(file, [...(byFile.get(file) ?? []), k]);
  }
  const edits: SourceEdit[] = [];
  for (const [rel, list] of byFile) {
    const file = path.join(p.app, rel);
    let source = read(file);
    const found = scanSource(p, file, source);
    // Last one first: positions of the earlier ones stay valid.
    for (const k of list.sort(
      (a, b) => Number(b.id.split(":").pop()) - Number(a.id.split(":").pop()),
    )) {
      const img = found.find((i) => i.id === k.id);
      if (!img) throw new Error(`${rel} changed in the meantime. Scan again.`);
      let tag = source.slice(img.start, img.end);
      tag = setAttr(tag, "src", `${assetBase(p, file)}media/${k.media}`).replace(
        /\ssrcset\s*=\s*(?:"[^"]*"|'[^']*')/i,
        "",
      );
      if (!img.alt && k.alt) tag = setAttr(tag, "alt", k.alt);
      const e = uniqueEdit(source, img.start, img.end, tag);
      edits.push({ file: rel, ...e });
      source = source.slice(0, img.end - e.before.length) + e.after + source.slice(img.end);
    }
  }
  return edits;
}
