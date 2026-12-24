/** Changes to an app's Library: every change is built first, then shown, and can be undone. */
import fs from "node:fs";
import path from "node:path";

import { runLibraryBuild } from "./builder.js";
import {
  entryFiles,
  entryModule,
  inside,
  injectEntry,
  manifestFile,
  needsRuntime,
  newId,
  projectCss,
  read,
  readHistory,
  readManifest,
  replaceOnce,
  stripEntry,
  writeHistory,
  writeIfChanged,
  type HistoryEntry,
  type LibraryProject,
  type SourceEdit,
} from "./project.js";
import { COLOUR_RE, lightness, parseColour } from "./recolour.js";
import type { LibraryManifest } from "./types.js";

const OUTPUTS = ["library.js", "library.css", "theme.css"];
/** Without a chosen style, sections use a neutral pack in the app's own light or dark. */
const DEFAULT_THEME = { id: "swiss-minimal", mode: "light" as const };

const locks = new Map<string, Promise<unknown>>();
function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(id, next);
  return next;
}

async function build(p: LibraryProject, m: LibraryManifest): Promise<void> {
  const entries = entryFiles(p);
  if (!needsRuntime(m)) {
    for (const f of entries) {
      const s = read(f);
      const clean = stripEntry(s);
      if (clean !== s) writeIfChanged(f, clean);
    }
    for (const f of OUTPUTS) fs.rmSync(path.join(p.out, f), { force: true });
    for (const d of ["fonts", "kit"])
      fs.rmSync(path.join(p.out, d), { recursive: true, force: true });
    m.entries = [];
    if (!m.credits.length) {
      fs.rmSync(p.src, { recursive: true, force: true });
      fs.rmSync(p.out, { recursive: true, force: true });
    } else writeIfChanged(manifestFile(p), `${JSON.stringify(m, null, 2)}\n`);
    return;
  }
  if (!entries.length) throw new Error("No page was found to add this to. Create a page first.");
  const css = projectCss(p);
  await runLibraryBuild({
    outDir: p.out,
    srcDir: path.join(p.src, "src"),
    entry: entryModule(m),
    theme: m.theme ?? { ...DEFAULT_THEME, mode: neutralMode(css) },
    ...(m.theme ? { recolour: { css } } : {}),
  });
  const stamp = Date.now().toString(36);
  for (const f of entries)
    writeIfChanged(f, injectEntry(p, f, read(f), { theme: Boolean(m.theme), stamp }));
  m.entries = entries.map((f) => path.relative(p.app, f).split(path.sep).join("/"));
  writeIfChanged(manifestFile(p), `${JSON.stringify(m, null, 2)}\n`);
}

export function neutralMode(css: string[]): "light" | "dark" {
  // Cheap read of the page colour: the first body / :root background in the app.
  const all = css.join("\n");
  const vars = new Map(
    [...all.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1]!, m[2]!] as const).reverse(),
  );
  const body =
    /(?:^|[},\s])(?:body|html)\b[^{}]*\{[^}]*?background(?:-color)?\s*:\s*([^;}]+)/i.exec(
      all,
    )?.[1] ?? "";
  const value = body.replace(/var\((--[\w-]+)[^)]*\)/g, (_m, n: string) => vars.get(n) ?? "");
  const c = [...value.matchAll(COLOUR_RE)]
    .map((m) => parseColour(m[0]))
    .filter(Boolean)
    .pop();
  return c && lightness(c.rgb) < 0.4 ? "dark" : "light";
}

export type Change = {
  label: string;
  /** Section sources to write, relative to ib-library/src. */
  files?: Record<string, string>;
  edits?: SourceEdit[];
  update(m: LibraryManifest): void;
};

export function applyChange(p: LibraryProject, change: Change): Promise<LibraryManifest> {
  return locked(p.directoryId, async () => {
    const before = readManifest(p);
    const next = structuredClone(before);
    change.update(next);
    const entry: HistoryEntry = {
      id: newId("h"),
      label: change.label,
      at: Date.now(),
      manifest: before,
      files: {},
      edits: [],
    };
    const srcRoot = path.join(p.src, "src");
    const restore = () => {
      for (const [rel, old] of Object.entries(entry.files)) {
        if (old === null) fs.rmSync(inside(srcRoot, rel), { force: true });
        else writeIfChanged(inside(srcRoot, rel), old);
      }
      for (const e of [...entry.edits].reverse())
        replaceOnce(inside(p.app, e.file), e.after, e.before);
    };
    try {
      for (const [rel, content] of Object.entries(change.files ?? {})) {
        const f = inside(srcRoot, rel);
        entry.files[rel] = fs.existsSync(f) ? read(f) : null;
        writeIfChanged(f, content);
      }
      for (const e of change.edits ?? []) {
        if (!replaceOnce(inside(p.app, e.file), e.before, e.after))
          throw new Error(`${e.file} changed in the meantime. Reload and try again.`);
        entry.edits.push(e);
      }
      await build(p, next);
    } catch (err) {
      restore();
      // Nothing was there before: do not leave an empty folder behind.
      if (!fs.existsSync(manifestFile(p))) {
        fs.rmSync(p.src, { recursive: true, force: true });
        if (!before.credits.length) fs.rmSync(p.out, { recursive: true, force: true });
      }
      throw err;
    }
    writeHistory(p.directoryId, [...readHistory(p.directoryId), entry]);
    return next;
  });
}

export function undoLast(
  p: LibraryProject,
): Promise<{ manifest: LibraryManifest; label: string | null; skipped: string[] }> {
  return locked(p.directoryId, async () => {
    const history = readHistory(p.directoryId);
    const last = history.pop();
    if (!last) return { manifest: readManifest(p), label: null, skipped: [] };
    const srcRoot = path.join(p.src, "src");
    for (const [rel, old] of Object.entries(last.files))
      if (old !== null) writeIfChanged(inside(srcRoot, rel), old);
    const skipped = [...last.edits]
      .reverse()
      .filter((e) => !replaceOnce(inside(p.app, e.file), e.after, e.before))
      .map((e) => e.file);
    const m = structuredClone(last.manifest);
    await build(p, m);
    for (const [rel, old] of Object.entries(last.files))
      if (old === null) fs.rmSync(inside(srcRoot, rel), { force: true });
    writeHistory(p.directoryId, history);
    return { manifest: m, label: last.label, skipped };
  });
}

/** Rebuild from ib-library/src after someone edited a section by hand (or the agent did). */
export function rebuild(p: LibraryProject): Promise<LibraryManifest> {
  return locked(p.directoryId, async () => {
    const m = readManifest(p);
    await build(p, m);
    return m;
  });
}
