/**
 * UI Forge runs as PROJECTS for App Builder's "UI Forge" mode.
 *
 * A run folder is one attempt (202612190631-atelier-nord-v7); the owner thinks in
 * sites. groupForgeProjects() folds the attempts of one site together, and the
 * helpers below resolve what a project card / preview needs from a run folder:
 * a cover screenshot, the built site and the report.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ForgeProjectRun = {
  id: string;
  title: string;
  phase: string;
  live: boolean;
  hasBuild?: boolean;
  best: { round: number; overall: number } | null;
  created?: string;
  updated?: string;
};

export type ForgeVersion = { runId: string; label: string };

export type ForgeProject = {
  key: string;
  title: string;
  /** What opens first: the live run, else the newest finished build, else the newest build. */
  coverRunId: string;
  live: boolean;
  created: string;
  updated: string;
  /** Newest first. */
  versions: ForgeVersion[];
};

const slugOf = (id: string) => id.replace(/^\d{8,14}-/, "");
const versionOf = (slug: string): number | null => {
  const m = /-v(\d+)$/.exec(slug);
  return m ? Number(m[1]) : null;
};
const baseSlug = (id: string) => slugOf(id).replace(/-v\d+$/, "") || id;

/** Drop the tagline a planner adds ("Halcyon – Boutique AI Agency" → "Halcyon"); unplanned runs only have a slug. */
export function forgeProjectTitle(run: Pick<ForgeProjectRun, "id" | "title">): string {
  const t = (run.title || "").trim();
  if (!t || t === run.id || t === slugOf(run.id)) {
    const words = baseSlug(run.id).split(/[-_]+/).filter(Boolean);
    return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || run.id;
  }
  return t.split(/\s+[–—|-]\s+|:\s+/)[0]!.trim() || t;
}

const createdOf = (r: ForgeProjectRun) => r.created ?? r.id;

export function groupForgeProjects(runs: ForgeProjectRun[]): ForgeProject[] {
  // Same slug (minus -vN) or same planned title = same project.
  const groups: ForgeProjectRun[][] = [];
  const index = new Map<string, ForgeProjectRun[]>();
  for (const r of runs) {
    const planned = r.title && r.title !== r.id && r.title !== slugOf(r.id);
    const keys = [`s:${baseSlug(r.id)}`, ...(planned ? [`t:${r.title.trim().toLowerCase()}`] : [])];
    const hits = [...new Set(keys.map((k) => index.get(k)).filter((g) => g !== undefined))];
    let group = hits[0];
    if (!group) {
      group = [];
      groups.push(group);
    }
    for (const other of hits.slice(1)) {
      group.push(...other);
      groups.splice(groups.indexOf(other), 1);
      for (const [k, g] of index) if (g === other) index.set(k, group);
    }
    group.push(r);
    for (const k of keys) index.set(k, group);
  }

  return groups
    .map((g): ForgeProject => {
      const oldest = [...g].sort(
        (a, b) => createdOf(a).localeCompare(createdOf(b)) || a.id.localeCompare(b.id),
      );
      const newest = [...oldest].reverse();
      const named = oldest.some((r) => versionOf(slugOf(r.id)) !== null);
      const seen = new Map<string, number>();
      const labels = new Map<string, string>();
      oldest.forEach((r, i) => {
        const label = `v${named ? (versionOf(slugOf(r.id)) ?? 1) : i + 1}`;
        const n = (seen.get(label) ?? 0) + 1;
        seen.set(label, n);
        labels.set(r.id, n > 1 ? `${label} (${n})` : label);
      });
      const cover =
        newest.find((r) => r.live) ??
        newest.find((r) => r.hasBuild && r.phase === "done") ??
        newest.find((r) => r.hasBuild) ??
        newest[0]!;
      const titled = newest.find((r) => r.title !== r.id && r.title !== slugOf(r.id));
      return {
        key: baseSlug(oldest[0]!.id),
        title: forgeProjectTitle(titled ?? cover),
        coverRunId: cover.id,
        live: g.some((r) => r.live),
        created: createdOf(newest[0]!),
        updated: g.reduce((m, r) => ((r.updated ?? "") > m ? r.updated! : m), ""),
        versions: newest.map((r) => ({ runId: r.id, label: labels.get(r.id)! })),
      };
    })
    .sort((a, b) => Number(b.live) - Number(a.live) || b.created.localeCompare(a.created));
}

// ── Files of one run ────────────────────────────────────────────────

const mtimeOf = (f: string): number => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

/** Realpath of `rel` under `root`, or null when it is missing, not a file, or escapes (.., absolute, symlink). */
export function fileInside(root: string, rel: string): string | null {
  try {
    const base = fs.realpathSync(root);
    const f = fs.realpathSync(path.resolve(base, rel));
    if (!f.startsWith(base + path.sep) || !fs.statSync(f).isFile()) return null;
    return f;
  } catch {
    return null;
  }
}

/** The folder that holds the run's site: the Vite build, or app/ itself when it is plain HTML. */
export function siteRoot(runDir: string): { dir: string; kind: "dist" | "static" } | null {
  const dist = path.join(runDir, "app", "dist");
  if (fs.existsSync(path.join(dist, "index.html"))) return { dir: dist, kind: "dist" };
  const app = path.join(runDir, "app");
  try {
    const page = fs.readFileSync(path.join(app, "index.html"), "utf8");
    // An unbuilt Vite app loads /src/main.tsx, which no browser can run.
    if (!/<script[^>]+src=["'][^"']+\.(tsx?|jsx)["']/i.test(page))
      return { dir: app, kind: "static" };
  } catch {
    /* no page at all */
  }
  return null;
}

/** Resolve a request path to a file of the built site. "" / "dir/" / extensionless → index.html. */
export function siteFile(runDir: string, rel: string): string | null {
  const root = siteRoot(runDir);
  if (!root) return null;
  const clean = rel.replace(/\/+$/, "");
  const file =
    (clean && clean === rel ? fileInside(root.dir, clean) : null) ??
    (clean && path.extname(clean) ? null : fileInside(root.dir, path.join(clean, "index.html")));
  if (!file) return null;
  // A plain-HTML app is served from its source folder: keep dotfiles and packages private.
  const parts = path.relative(fs.realpathSync(root.dir), file).split(path.sep);
  if (parts.some((p) => p.startsWith(".") || p === "node_modules")) return null;
  return file;
}

const LINKING_FILE = /\.(html?|m?js|css)$/i;

/**
 * Built sites link their own files from the domain root ("/kit/photo.webp"),
 * which is the gateway itself when the site is served under a path. Point links
 * to files that exist at the top of the build at `base` instead. Null = the
 * file needs no change (stream it as it is).
 */
export function rebaseSiteLinks(rootDir: string, file: string, base: string): string | null {
  if (!LINKING_FILE.test(file)) return null;
  let names: string[];
  let text: string;
  try {
    names = fs
      .readdirSync(rootDir, { withFileTypes: true })
      .filter((d) => !d.name.startsWith(".") && d.name !== "node_modules")
      .filter((d) => d.isDirectory() || path.extname(d.name))
      .map(
        (d) =>
          d.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (d.isDirectory() ? "/" : "(?![\\w/])"),
      );
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  if (!names.length) return null;
  const out = text.replace(
    new RegExp(`(^|[\\s"'\`(=,])/(?=(?:${names.join("|")}))`, "g"),
    (_m, before: string) => `${before}${base}/`,
  );
  return out === text ? null : out;
}

/** Newest desktop screenshot of the run's first page (final build, else the latest round). */
export function coverShot(runDir: string): { file: string; mtime: number } | null {
  let first = "home";
  try {
    const spec = JSON.parse(fs.readFileSync(path.join(runDir, "spec.json"), "utf8"));
    if (typeof spec?.pages?.[0]?.id === "string") first = spec.pages[0].id;
  } catch {
    /* not planned yet */
  }
  const dirs = [path.join(runDir, "final", "shots")];
  try {
    const rounds = fs
      .readdirSync(path.join(runDir, "rounds"))
      .map((d) => /^round-(\d+)$/.exec(d)?.[1])
      .filter((n) => n !== undefined)
      .sort((a, b) => Number(b) - Number(a));
    for (const n of rounds) dirs.push(path.join(runDir, "rounds", `round-${n}`, "shots"));
  } catch {
    /* no rounds yet */
  }
  for (const dir of dirs) {
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((f) => f.endsWith("-1440.png"));
    } catch {
      continue;
    }
    const name = names.includes(`${first}-1440.png`) ? `${first}-1440.png` : names.sort()[0];
    const file = name ? fileInside(runDir, path.relative(runDir, path.join(dir, name))) : null;
    if (file) return { file, mtime: mtimeOf(file) };
  }
  return null;
}

const MAX_REPORT_BYTES = 200_000;

/** runs/<id>/report.md with the home folder shortened; null until the run has written one. */
export function runReport(runDir: string): string | null {
  const file = fileInside(runDir, "report.md");
  if (!file) return null;
  return fs.readFileSync(file, "utf8").slice(0, MAX_REPORT_BYTES).replaceAll(os.homedir(), "~");
}

/**
 * The run's app folder, ready to register as a Workspace app. UI Forge links
 * node_modules to a kit checkout that may live in /tmp and be gone after a
 * reboot; point a dead link at this checkout's kit so the dev server starts.
 */
export function prepareRunApp(runDir: string, forgeRoot: string): string {
  const app = path.join(runDir, "app");
  if (!fs.existsSync(path.join(app, "index.html"))) {
    throw new Error("This build has no app folder yet");
  }
  const link = path.join(app, "node_modules");
  const kit = path.join(forgeRoot, "kit", "template", "node_modules");
  const isLink = fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  if (isLink && !fs.existsSync(link) && fs.existsSync(kit)) {
    fs.unlinkSync(link);
    fs.symlinkSync(kit, link);
  }
  return app;
}
