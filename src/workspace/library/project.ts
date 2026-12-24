/**
 * The Library's footprint inside one Workspace app.
 *
 *   <app>/ib-library/library.json   what was added (theme, sections, motion, photos)
 *   <app>/ib-library/src/           editable source of every added section
 *   <public>/ib-library/            compiled files the pages load, plus photos
 *
 * The app's own files get one marked block that loads the compiled files, and
 * nothing else changes, so the Library works for plain HTML as well as for
 * framework apps, and everything can be undone.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import type { WorkspaceFrameworkKind } from "../types.js";
import { LIBRARY_RUNTIME } from "./runtime-source.js";
import { emptyManifest, type LibraryManifest } from "./types.js";

export type LibraryProject = {
  directoryId: string;
  /** App folder (where index.html or package.json lives). */
  app: string;
  kind: WorkspaceFrameworkKind;
  mode: "static" | "html" | "next" | "astro";
  /** <app>/ib-library */
  src: string;
  /** <public>/ib-library */
  out: string;
  /** How pages address the output folder ("" for static: relative per page). */
  base: string;
};

export type SupportCheck = { ok: true; project: LibraryProject } | { ok: false; reason: string };

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".git",
  "ib-library",
  "coverage",
  "vendor",
  ".astro",
  ".vercel",
  ".netlify",
  ".turbo",
]);

export function resolveLibraryProject(
  directoryId: string,
  app: string,
  kind: WorkspaceFrameworkKind,
): SupportCheck {
  const make = (mode: LibraryProject["mode"], publicDir: string, base: string): SupportCheck => ({
    ok: true,
    project: {
      directoryId,
      app,
      kind,
      mode,
      src: path.join(app, "ib-library"),
      out: path.join(publicDir, "ib-library"),
      base,
    },
  });
  if (kind === "static") return make("static", app, "");
  if (kind === "vite" || kind === "react-scripts")
    return make("html", path.join(app, "public"), "/ib-library/");
  if (kind === "next") return make("next", path.join(app, "public"), "/ib-library/");
  if (kind === "astro") return make("astro", path.join(app, "public"), "/ib-library/");
  return {
    ok: false,
    reason:
      kind === "unknown"
        ? "This folder has no web page yet. Ask the agent to create one, then come back."
        : `Adding with one click works for HTML, Vite, React, Next.js and Astro apps. This is a ${kind} app, so ask the agent to add it.`,
  };
}

// ── files ────────────────────────────────────────────────────────────

export function walk(dir: string, match: RegExp, depth: number, max = 400): string[] {
  const out: string[] = [];
  const visit = (d: string, left: number) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      if (out.length >= max) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) {
        if (left > 0 && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) visit(f, left - 1);
      } else if (e.isFile() && match.test(e.name)) out.push(f);
    }
  };
  visit(dir, depth);
  return out;
}

/** Files that decide what a page shows: the loader block goes in here. */
export function entryFiles(p: LibraryProject): string[] {
  if (p.mode === "static") return walk(p.app, /\.html?$/i, 2, 80);
  if (p.mode === "html") {
    return ["index.html", path.join("public", "index.html")]
      .map((f) => path.join(p.app, f))
      .filter((f) => fs.existsSync(f))
      .slice(0, 1);
  }
  if (p.mode === "next") {
    const app = ["app", "src/app"].flatMap((d) =>
      ["tsx", "jsx", "js"].map((x) => path.join(p.app, d, `layout.${x}`)),
    );
    return app.filter((f) => fs.existsSync(f)).slice(0, 1);
  }
  return [...walk(path.join(p.app, "src"), /\.astro$/i, 4)].filter((f) =>
    /<\/body>|<\/head>/i.test(read(f)),
  );
}

export function read(f: string): string {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
}

function writeAtomic(f: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.ib-tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, f);
}

export function writeIfChanged(f: string, data: string): boolean {
  if (read(f) === data && fs.existsSync(f)) return false;
  writeAtomic(f, data);
  return true;
}

// ── loader block ─────────────────────────────────────────────────────

const HTML_BLOCK = /[ \t]*<!-- ib-library -->[\s\S]*?<!-- \/ib-library -->\n?/g;
const JSX_BLOCK = /[ \t]*\{\/\* ib-library \*\/\}[\s\S]*?\{\/\* \/ib-library \*\/\}\n?/g;

export function stripEntry(source: string): string {
  return source.replace(HTML_BLOCK, "").replace(JSX_BLOCK, "");
}

export function pageOf(p: LibraryProject, file: string): string {
  const rel = path.relative(p.app, file).split(path.sep).join("/");
  return `/${rel}`.replace(/index\.html?$/i, "").replace(/(.)\/+$/, "$1") || "/";
}

/**
 * How a page addresses ib-library/. Pages next to the folder use a relative path
 * (works from disk and under any preview prefix); sub-folder pages use an
 * absolute one, because the preview proxy sets <base> to the app root.
 */
export function assetBase(p: LibraryProject, file: string): string {
  if (p.mode !== "static") return p.base;
  return path.dirname(file) === p.app ? "ib-library/" : "/ib-library/";
}

export function injectEntry(
  p: LibraryProject,
  file: string,
  source: string,
  opts: { theme: boolean; stamp: string },
): string {
  const clean = stripEntry(source);
  const base = assetBase(p, file);
  const css = (opts.theme ? ["theme.css", "library.css"] : ["library.css"]).map(
    (f) => `${base}${f}?v=${opts.stamp}`,
  );
  const js = `${base}library.js?v=${opts.stamp}`;
  if (p.mode === "next") {
    const at = clean.lastIndexOf("</body>");
    if (at < 0)
      throw new Error("Could not find </body> in the Next.js layout. Ask the agent to add it.");
    const block = `{/* ib-library */}\n${css.map((c) => `        <link rel="stylesheet" href="${c}" />`).join("\n")}\n        <script defer data-ib-library="" src="${js}" />\n        {/* /ib-library */}\n      `;
    return clean.slice(0, at) + block + clean.slice(at);
  }
  const page = p.mode === "static" ? ` data-ib-page="${pageOf(p, file)}"` : "";
  const inline = p.mode === "astro" ? " is:inline" : "";
  const block = `<!-- ib-library -->\n${css.map((c) => `<link rel="stylesheet" href="${c}">`).join("\n")}\n<script${inline} defer data-ib-library${page} src="${js}"></script>\n<!-- /ib-library -->\n`;
  // Last in <head>, after the app's own styles.
  const head = /<\/head>/i.exec(clean);
  if (head) return clean.slice(0, head.index) + block + clean.slice(head.index);
  const body = /<body[^>]*>/i.exec(clean);
  if (body)
    return (
      clean.slice(0, body.index + body[0].length) +
      `\n${block}` +
      clean.slice(body.index + body[0].length)
    );
  return block + clean;
}

// ── manifest ─────────────────────────────────────────────────────────

export function manifestFile(p: LibraryProject): string {
  return path.join(p.src, "library.json");
}

export function readManifest(p: LibraryProject): LibraryManifest {
  const raw = read(manifestFile(p));
  if (!raw) return emptyManifest();
  try {
    return { ...emptyManifest(), ...(JSON.parse(raw) as LibraryManifest) };
  } catch {
    throw new Error(
      "ib-library/library.json is not valid JSON. Fix it or delete it, then try again.",
    );
  }
}

export function needsRuntime(m: LibraryManifest): boolean {
  return Boolean(
    m.theme ||
    m.items.length ||
    m.motions.length ||
    m.swaps.length ||
    m.credits.some((c) => c.required),
  );
}

export function newId(prefix: string): string {
  return `${prefix}-${randomBytes(3).toString("hex")}`;
}

// ── the app's own CSS ────────────────────────────────────────────────

/** Stylesheets (and <style> blocks) that make up the app's own look. */
export function projectCss(p: LibraryProject): string[] {
  const files = walk(p.app, /\.(css|scss)$/i, 5, 60).filter(
    (f) => !f.includes(`${path.sep}ib-library${path.sep}`),
  );
  const out = files
    .filter((f) => fs.statSync(f).size < 600_000)
    .map((f) => read(f).replace(/@(tailwind|import|apply|use|forward)[^;]*;/g, ""));
  for (const f of walk(p.app, /\.(html?|astro|vue)$/i, 3, 80))
    for (const m of stripEntry(read(f)).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi))
      out.push(m[1]!);
  return out;
}

// ── entry module ─────────────────────────────────────────────────────

export function entryModule(m: LibraryManifest): string {
  const items = m.items;
  return `${items.map((it, i) => `import S${i} from ${JSON.stringify(`ib-src/${it.file}`)};`).join("\n")}
import { BY_ID as ENT } from '@/kit/motion/entrance/pick.mjs';
const COMPONENTS = {${items.map((it, i) => `${JSON.stringify(it.id)}: S${i}`).join(", ")}};
const THEME = ${JSON.stringify(m.theme ? { id: m.theme.id } : null)};
const MANIFEST = ${JSON.stringify({ items, motions: m.motions, swaps: m.swaps, credits: m.credits })};
${LIBRARY_RUNTIME}`;
}

// ── history ──────────────────────────────────────────────────────────

export type SourceEdit = { file: string; before: string; after: string };
export type HistoryEntry = {
  id: string;
  label: string;
  at: number;
  manifest: LibraryManifest;
  /** Section sources as they were (null = did not exist). */
  files: Record<string, string | null>;
  /** Exact replacements made in the app's own files. */
  edits: SourceEdit[];
};
const MAX_HISTORY = 30;

function historyFile(directoryId: string): string {
  return path.join(
    resolveStateDir(),
    "workspace-library",
    "history",
    `${directoryId.replace(/[^\w.-]/g, "_")}.json`,
  );
}
export function readHistory(directoryId: string): HistoryEntry[] {
  try {
    return JSON.parse(fs.readFileSync(historyFile(directoryId), "utf8")) as HistoryEntry[];
  } catch {
    return [];
  }
}
export function writeHistory(directoryId: string, list: HistoryEntry[]): void {
  writeAtomic(historyFile(directoryId), JSON.stringify(list.slice(-MAX_HISTORY)));
}

/** Replace `from` with `to` when it occurs exactly once. */
export function replaceOnce(file: string, from: string, to: string): boolean {
  const s = read(file);
  const i = s.indexOf(from);
  if (i < 0 || s.indexOf(from, i + 1) >= 0) return false;
  writeAtomic(file, s.slice(0, i) + to + s.slice(i + from.length));
  return true;
}

/** A path from the client, kept inside `root`. */
export function inside(root: string, rel: string): string {
  const f = path.resolve(root, rel);
  if (f !== path.resolve(root) && !f.startsWith(path.resolve(root) + path.sep))
    throw new Error("Path is outside the app");
  return f;
}
