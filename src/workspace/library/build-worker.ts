/**
 * Compiles the Workspace Library for one app. Runs as a child process
 * (`node build-worker.js` with a JSON job on stdin) so Tailwind and esbuild never
 * run on the gateway's event loop.
 *
 * Everything is read from the UI Forge checkout (kit, registry, toolchain); the
 * result is three self-contained files with no dependency on the user's stack:
 *
 *   library.js   React + only the components that were inserted
 *   library.css  Tailwind output scoped to `.ib-lib`, so it cannot touch the app
 *   fonts/ kit/  the active style pack's fonts and the kit's bundled pictures
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { recolourCss, toHex, type Rgb, type Swatches } from "./recolour.js";

export type BuildJob = {
  forgeRoot: string;
  /** Output folder; only files this build owns are replaced. */
  outDir: string;
  /** ib-library/src of the app ("" for previews that only use registry sources). */
  srcDir: string;
  /** Extra virtual sources, keyed by file name (previews, motion board). */
  virtual?: Record<string, string>;
  /** Entry module source. Imports sections as `ib-src/<file>`. */
  entry: string;
  theme: { id: string; mode?: string; brand?: string | null };
  /** The app's own CSS: also write `theme.css`, which gives it the pack's look. */
  recolour?: { css: string[] };
  /** Page owns the document (preview pages): emit a full page background too. */
  standalone?: boolean;
  name?: string;
};

export type BuildResult = {
  ok: boolean;
  bytes: number;
  cssBytes: number;
  ms: number;
  error?: string;
};

type PostcssNode = {
  type: string;
  selector?: string;
  selectors?: string[];
  name?: string;
  params?: string;
  parent?: PostcssNode;
  nodes?: PostcssNode[];
  remove(): void;
};
type PostcssRoot = {
  walkRules(fn: (r: PostcssNode) => void): void;
  walkAtRules(name: string, fn: (r: PostcssNode) => void): void;
  toString(): string;
};

const THEME_SEL = /\[data-theme=['"]?([\w-]+)['"]?\]/;

/** One selector of the kit CSS, moved under the `.ib-lib` scope. */
export function scopeSelector(sel: string): string {
  const s = sel.trim();
  if (/^(from|to|[\d.]+%)$/.test(s)) return s;
  if (s.startsWith(".ib-lib") || s.startsWith("[data-ib-motion]")) return s;
  if (/^(html|body|:root|:host)(,|$)/.test(s)) return ".ib-lib";
  const tail = /^(?:html|body|:root)([.[:].*|\s+.*)$/.exec(s);
  if (tail) return `.ib-lib${tail[1]}`;
  if (s === "*") return ".ib-lib *";
  if (s.startsWith("::")) return `.ib-lib ${s}`;
  return `.ib-lib ${s}`;
}

/** Token blocks of every other theme are dropped; the active ones become `.ib-lib` defaults. */
export function pickThemeCss(root: PostcssRoot, theme: { id: string; mode?: string }): void {
  const scope = ".ib-lib, [data-ib-motion], .ib-lib-credits";
  root.walkRules((rule) => {
    const sels = rule.selectors ?? [];
    if (!sels.some((s) => s.includes("[data-theme") || s.trim() === ":root")) return;
    const ids = sels.map((s) => THEME_SEL.exec(s)?.[1]).filter(Boolean);
    const isBase = sels.some((s) => s.trim() === ":root" || s.trim() === "[data-theme]");
    const mode = /\[data-mode=['"]?(\w+)['"]?\]/.exec(rule.selector ?? "")?.[1];
    if (!isBase && !ids.includes(theme.id)) return rule.remove();
    if (mode && mode !== theme.mode) return rule.remove();
    rule.selector = scope;
  });
}

const RESET = `.ib-lib :where(a,abbr,article,aside,b,blockquote,button,code,dd,details,div,dl,dt,em,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,i,input,label,legend,li,main,nav,ol,p,pre,section,select,small,span,strong,summary,table,tbody,td,textarea,tfoot,th,thead,time,tr,ul){all:revert}
`;
const FRAME = `
.ib-lib{position:relative;isolation:isolate;display:block;width:100%;max-width:none;flex:0 0 100%;grid-column:1/-1;margin:0;padding:0;box-sizing:border-box;text-align:start;font-family:var(--font-sans);color:rgb(var(--c-ink));background-color:rgb(var(--c-canvas));line-height:1.5;font-size:16px;letter-spacing:normal;text-transform:none;overflow-x:clip;min-height:0}
.ib-lib-box{max-width:1180px;margin-inline:auto;padding:clamp(48px,7vw,104px) clamp(18px,4vw,40px)}
.ib-lib-bleed{width:100%}
.ib-lib-credits{box-sizing:border-box;width:100%;padding:14px 22px;font:12px/1.6 system-ui,sans-serif;color:rgb(var(--c-ink-muted));background:rgb(var(--c-canvas));flex:0 0 100%;grid-column:1/-1}
.ib-lib-credits summary{cursor:pointer}.ib-lib-credits ul{margin:8px 0 0;padding:0;list-style:none;display:grid;gap:2px}.ib-lib-credits a{color:inherit}
`;

function hexTriplet(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}
function inkOn(hex: string): string {
  const [r, g, b] = hexTriplet(hex).split(" ").map(Number) as [number, number, number];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "12 12 14" : "255 255 255";
}
export function brandCss(brand: string | null | undefined): string {
  if (!brand || !/^#[0-9a-f]{6}$/i.test(brand)) return "";
  return `.ib-lib, [data-ib-motion]{--c-brand:${hexTriplet(brand)};--c-brand-ink:${inkOn(brand)}}\n`;
}

/** Colours and fonts of the active theme, read back from its compiled token block. */
export function activeTokens(css: string): {
  swatches: Swatches;
  brandInk: string;
  fonts: { sans: string; display: string };
} {
  const last = (name: string) =>
    [...css.matchAll(new RegExp(`--${name}:\\s*([^;}]+)`, "g"))].pop()?.[1]?.trim();
  const swatches: Swatches = {};
  for (const k of [
    "canvas",
    "surface",
    "ink",
    "ink-muted",
    "line",
    "brand",
    "brand-2",
    "accent",
    "brand-ink",
  ]) {
    const v = last(`c-${k}`)?.split(/\s+/).map(Number);
    if (v?.length === 3 && v.every((n) => !Number.isNaN(n))) swatches[k] = toHex(v as Rgb);
  }
  return {
    swatches,
    brandInk: swatches["brand-ink"] ?? "#ffffff",
    fonts: {
      sans: last("font-sans") ?? "system-ui, sans-serif",
      display: last("font-display") ?? "system-ui, sans-serif",
    },
  };
}

/** Latin files of the fonts the active pack uses, copied next to the CSS. */
function fontsCss(req: NodeJS.Require, css: string, outDir: string): string {
  const wanted = new Set(
    [...css.matchAll(/--font-(?:sans|display|serif|mono):\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!),
  );
  let out = "";
  const dir = path.join(outDir, "fonts");
  fs.rmSync(dir, { recursive: true, force: true });
  for (const family of wanted) {
    const slug = family
      .replace(/ Variable$/, "")
      .toLowerCase()
      .replace(/\s+/g, "-");
    const pkg = family.endsWith(" Variable")
      ? `@fontsource-variable/${slug}`
      : `@fontsource/${slug}`;
    let cssFile: string;
    try {
      cssFile = req.resolve(`${pkg}/index.css`);
    } catch {
      continue;
    }
    const sheet = fs.readFileSync(cssFile, "utf8");
    for (const m of sheet.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]+\})/g)) {
      if (!/-latin-/.test(m[1]!) || /-latin-ext-/.test(m[1]!)) continue;
      const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(m[2]!)?.[1];
      if (!file) continue;
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(path.dirname(cssFile), "files", file), path.join(dir, file));
      out += `${m[2]!.replace(/src:[^;]+;/, `src: url(./fonts/${file}) format('woff2');`)}\n`;
    }
  }
  return out;
}

export async function buildLibrary(job: BuildJob): Promise<BuildResult> {
  const t0 = Date.now();
  const tpl = path.join(job.forgeRoot, "kit", "template");
  const sandbox = path.join(job.forgeRoot, "registry", "sandbox");
  const req = createRequire(path.join(tpl, "package.json"));
  // pnpm keeps esbuild under vite; resolve it from there.
  const viteReq = createRequire(req.resolve("vite/package.json"));
  const esbuild = viteReq("esbuild") as {
    build(o: Record<string, unknown>): Promise<{
      outputFiles: Array<{ path: string; text: string }>;
      metafile: { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> };
    }>;
  };
  const postcss = req("postcss") as ((plugins: unknown[]) => {
    process(css: string, o: { from: string }): Promise<{ root: PostcssRoot; css: string }>;
  }) & { parse(css: string): PostcssRoot };
  const tailwind = req("tailwindcss") as (cfg: unknown) => unknown;
  const { adaptSource } = (await import(
    pathToFileURL(path.join(job.forgeRoot, "src", "theme-adapter.mjs")).href
  )) as { adaptSource(code: string): string };

  const exts = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", "/index.tsx", "/index.ts"];
  const find = (base: string) =>
    exts.map((e) => base + e).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  const single = (name: string) => path.dirname(req.resolve(`${name}/package.json`));
  const sources = new Map<string, string>();
  const keep = (file: string, code: string) => {
    sources.set(file, code);
    return code;
  };

  const plugin = {
    name: "ib-library",
    setup(b: {
      onResolve(
        o: { filter: RegExp },
        fn: (a: { path: string; importer: string }) => unknown,
      ): void;
      onLoad(o: { filter: RegExp; namespace?: string }, fn: (a: { path: string }) => unknown): void;
    }) {
      b.onResolve({ filter: /^ib-src\// }, (a) => {
        const rel = a.path.slice(7);
        if (job.virtual?.[rel] !== undefined) return { path: rel, namespace: "ib-virtual" };
        const file = path.resolve(job.srcDir, rel);
        if (!file.startsWith(path.resolve(job.srcDir) + path.sep))
          return { errors: [{ text: "bad path" }] };
        return { path: file };
      });
      b.onLoad({ filter: /.*/, namespace: "ib-virtual" }, (a) => ({
        contents: keep(`virtual:${a.path}`, job.virtual![a.path]!),
        loader: "tsx",
        resolveDir: tpl,
      }));
      b.onResolve({ filter: /^@\// }, (a) => {
        const rel = a.path.slice(2);
        const bases = [
          ...(job.srcDir && rel.startsWith("vendor/") ? [path.join(job.srcDir, rel)] : []),
          path.join(tpl, "src", rel),
          path.join(sandbox, "src", rel),
        ];
        for (const base of bases) {
          const f = find(base);
          if (f) return { path: f };
        }
        return { errors: [{ text: `Library file not found: ${a.path}` }] };
      });
      // One React for the kit and every community component.
      b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, (a) => ({ path: req.resolve(a.path) }));
      b.onResolve({ filter: /^(framer-motion|motion)(\/react)?$/ }, () => ({
        path: path.join(single("framer-motion"), "dist/es/index.mjs"),
      }));
      b.onLoad({ filter: /\.(tsx|ts|jsx)$/ }, (a) => {
        if (a.path.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
        const raw = fs.readFileSync(a.path, "utf8");
        const vendor =
          a.path.includes(`${path.sep}vendor${path.sep}`) ||
          a.path.startsWith(path.resolve(job.srcDir || "/nonexistent"));
        return {
          contents: keep(a.path, vendor ? adaptSource(raw) : raw),
          loader: a.path.endsWith(".ts") ? "ts" : "tsx",
        };
      });
    },
  };

  const built = await esbuild.build({
    stdin: {
      contents: job.entry,
      resolveDir: tpl,
      loader: "tsx",
      sourcefile: "ib-library-entry.tsx",
    },
    bundle: true,
    write: false,
    metafile: true,
    minify: true,
    format: "iife",
    target: ["es2020"],
    jsx: "automatic",
    outdir: "/ib-out",
    entryNames: "library",
    legalComments: "none",
    logLevel: "silent",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.BASE_URL": "BASE",
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
    },
    banner: {
      js: 'var BASE=(function(){var s=document.currentScript;return s&&s.src?s.src.replace(/[^/]*([?#].*)?$/,""):""})();',
    },
    nodePaths: [path.join(tpl, "node_modules"), path.join(sandbox, "node_modules")],
    loader: {
      ".woff2": "dataurl",
      ".png": "dataurl",
      ".svg": "dataurl",
      ".webp": "dataurl",
      ".jpg": "dataurl",
      ".css": "css",
    },
    plugins: [plugin],
  });
  const js = built.outputFiles.find((f) => f.path.endsWith(".js"))!.text;
  const bundledCss = built.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "";
  const used = new Set(
    Object.values(built.metafile.outputs).flatMap((o) =>
      Object.entries(o.inputs)
        .filter(([, v]) => v.bytesInOutput > 0)
        .map(([k]) => k.replace(/^ib-virtual:/, "virtual:")),
    ),
  );
  const usedBase = new Set([...used].map((u) => path.resolve(u)));
  const content = [...sources]
    .filter(([f]) => used.has(f) || usedBase.has(f))
    .map(([, raw]) => ({ raw, extension: "tsx" }));
  content.push({ raw: job.entry, extension: "tsx" });

  const cfg = (
    (await import(pathToFileURL(path.join(tpl, "tailwind.config.js")).href)) as { default: object }
  ).default;
  const kit = path.join(tpl, "src", "kit");
  const themeSrc = (f: string) =>
    fs.readFileSync(path.join(kit, f), "utf8").replace(/^@import[^;]+;.*$/gm, "");
  const run = await postcss([tailwind({ ...cfg, content })]).process(
    `${themeSrc("theme.css")}\n${themeSrc("packs.css")}`,
    { from: path.join(kit, "theme.css") },
  );
  const root = run.root;
  pickThemeCss(root, job.theme);
  root.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && (rule.parent.name ?? "").endsWith("keyframes")) return;
    if ((rule.selector ?? "").startsWith(".ib-lib")) return;
    rule.selector = (rule.selectors ?? []).map(scopeSelector).join(",");
  });
  const themed = root.toString();
  fs.mkdirSync(job.outDir, { recursive: true });
  const fonts = fontsCss(req, themed, job.outDir);
  // The kit's page rule paints every section with the full canvas picture; sections sit on a flat canvas instead.
  const page = job.standalone
    ? "html,body{margin:0;min-height:100%;background:rgb(var(--c-canvas))}.ib-lib{min-height:100vh}\n"
    : ".ib-lib{background-image:none;min-height:0}\n";
  const rootVars = job.standalone
    ? themed.replace(/\.ib-lib, \[data-ib-motion\], \.ib-lib-credits/g, ":root")
    : "";
  const css = `/* InfiniBot Library. Generated: edit ib-library/src instead. */\n${fonts}${RESET}${job.standalone ? pickRootVars(rootVars) : ""}${themed}\n${bundledCss}\n${FRAME}${page}${brandCss(job.theme.brand)}`;

  const name = job.name ?? "library";
  fs.writeFileSync(path.join(job.outDir, `${name}.js`), js);
  fs.writeFileSync(path.join(job.outDir, `${name}.css`), css);
  const themeFile = path.join(job.outDir, "theme.css");
  if (job.recolour) {
    const t = activeTokens(`${themed}\n${brandCss(job.theme.brand)}`);
    fs.writeFileSync(
      themeFile,
      `/* InfiniBot Library: the app's own look in the chosen style. Remove the theme in the Library to undo. */\n${fonts}${recolourCss(postcss.parse as never, { css: job.recolour.css, ...t })}`,
    );
  } else if (name === "library") fs.rmSync(themeFile, { force: true });
  if (/\b(portraits|renders|scenes)\/[prs]/.test(js)) {
    fs.cpSync(path.join(tpl, "public", "kit"), path.join(job.outDir, "kit"), { recursive: true });
  }
  return { ok: true, bytes: js.length, cssBytes: css.length, ms: Date.now() - t0 };
}

function pickRootVars(css: string): string {
  return [...css.matchAll(/:root\s*\{[^}]*\}/g)].map((m) => m[0]).join("\n") + "\n";
}

async function main(): Promise<void> {
  let raw = "";
  for await (const chunk of process.stdin) raw += String(chunk);
  let res: BuildResult;
  try {
    res = await buildLibrary(JSON.parse(raw) as BuildJob);
  } catch (err) {
    const e = err as {
      errors?: Array<{ text: string; location?: { file?: string; line?: number } }>;
      message?: string;
    };
    const first = e.errors?.[0];
    res = {
      ok: false,
      bytes: 0,
      cssBytes: 0,
      ms: 0,
      error: first
        ? `${first.text}${first.location?.file ? ` (${path.basename(first.location.file)}:${first.location.line})` : ""}`
        : String(e.message ?? err).slice(0, 600),
    };
  }
  process.stdout.write(`\nIB_LIBRARY_RESULT ${JSON.stringify(res)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
  process.exit(0);
}
