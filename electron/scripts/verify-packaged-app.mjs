#!/usr/bin/env node
// Packaging guard for the desktop installers: checks a PACKAGED app (the
// electron-builder `linux-unpacked` / `win-unpacked` dir, or an extracted
// AppImage `squashfs-root`) for every file the app needs at runtime.
//
//   node electron/scripts/verify-packaged-app.mjs <out>/linux-unpacked [<out>/win-unpacked ...]
//
// Past releases that this would have stopped:
// - 2026.11.6 candidate 1: main.js required ./gpu-mode, but build.files never
//   listed it, so the installed app crashed at launch.
// - 2026.11.6: Infinitrade shipped without `telegram` (gramjs), so the Signal
//   Copier's Telegram login never sent a code.
//
// Checks:
// 1. app.asar (or resources/app/ when not asar'd) holds every electron/*.js in
//    the main.js + preload.js require graph and every literal build.files entry.
// 2. resources/app/dist/entry.js (the bundled gateway) and
//    resources/app/mobile-web/index.html (phone web app) exist.
// 3. Every runtime dependency of the bundled extensions in
//    DESKTOP_EXTENSIONS_WITH_DEPS resolves under resources/app.
// 4. resources/app/dist/build-info.json carries a version (and the expected
//    version and commit, when given via --version / --commit).

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const electronDir = path.resolve(here, "..");
const repoRoot = path.resolve(electronDir, "..");

/** electron/ files the shell needs: the main.js + preload.js require graph plus literal build.files entries. */
export function requiredShellFiles(dir = electronDir) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    for (const m of src.matchAll(/require\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)) {
      let rel = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
      if (!rel.endsWith(".js") && fs.existsSync(path.join(dir, `${rel}.js`))) rel = `${rel}.js`;
      else if (fs.existsSync(path.join(dir, rel, "index.js"))) rel = `${rel}/index.js`;
      if (fs.existsSync(path.join(dir, rel)) && fs.statSync(path.join(dir, rel)).isFile()) walk(rel);
    }
  };
  walk("main.js");
  walk("preload.js");
  // Files loaded by path rather than require() (launcher.js is spawned, the
  // HTML pages and their scripts are loaded by the window): every literal
  // entry in build.files must be packaged too.
  const files = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).build.files;
  for (const f of files) {
    if (!f.startsWith("!") && !/[*?{]/.test(f) && fs.existsSync(path.join(dir, f))) seen.add(f);
  }
  return [...seen].sort();
}

/** Runtime deps each opted-in bundled extension declares. */
export async function requiredExtensionDeps(root = repoRoot) {
  const { collectExtensionDeps, DESKTOP_EXTENSIONS_WITH_DEPS } = await import(
    path.join(root, "scripts", "desktop", "extension-deps.mjs")
  );
  return collectExtensionDeps(root, DESKTOP_EXTENSIONS_WITH_DEPS, {}).byExtension;
}

function defaultListAsar(asarPath) {
  const req = createRequire(path.join(electronDir, "package.json"));
  const asar = req("@electron/asar");
  return asar.listPackage(asarPath, { isPack: false }).map((p) => p.replace(/\\/g, "/").replace(/^\//, ""));
}

/**
 * @param {string} appDir packaged app dir (contains resources/)
 * @param {{ shellFiles: string[], extensionDeps: Record<string,string[]>, version?: string, commit?: string, listAsar?: (p:string)=>string[] }} opts
 * @returns {string[]} problems (empty = OK)
 */
export function checkPackagedApp(appDir, opts) {
  const problems = [];
  const resources = path.join(appDir, "resources");
  if (!fs.existsSync(resources)) return [`no resources/ dir in ${appDir}`];

  // 1. shell files
  const asarPath = path.join(resources, "app.asar");
  let shell;
  if (fs.existsSync(asarPath)) {
    shell = new Set((opts.listAsar || defaultListAsar)(asarPath));
  } else {
    shell = null;
  }
  for (const f of opts.shellFiles) {
    const ok = shell
      ? shell.has(f) || fs.existsSync(path.join(resources, "app.asar.unpacked", f))
      : fs.existsSync(path.join(resources, "app", f));
    if (!ok) problems.push(`shell file missing from the package: ${f}`);
  }

  // 2. gateway bundle
  const app = path.join(resources, "app");
  if (!fs.existsSync(path.join(app, "dist", "entry.js"))) problems.push("gateway bundle missing: resources/app/dist/entry.js");
  // Phone web app served at /mobile-web/ (src/gateway/mobile-web-static.ts);
  // missing = every phone link answered 503 (2026.11.29 and earlier).
  if (!fs.existsSync(path.join(app, "mobile-web", "index.html"))) problems.push("phone web app missing: resources/app/mobile-web/index.html (run pnpm mobile:web:build before stage-bundle)");

  // 3. extension runtime deps
  for (const [id, names] of Object.entries(opts.extensionDeps)) {
    if (!fs.existsSync(path.join(app, "extensions", id)) && !fs.existsSync(path.join(app, "dist", "extensions", id))) {
      problems.push(`bundled extension missing: ${id}`);
    }
    for (const name of names) {
      const hits = [
        path.join(app, "node_modules", name, "package.json"),
        path.join(app, "extensions", id, "node_modules", name, "package.json"),
      ];
      if (!hits.some((p) => fs.existsSync(p))) problems.push(`extension runtime dep missing: ${id} → ${name}`);
    }
  }

  // 4. build info
  const biPath = path.join(app, "dist", "build-info.json");
  if (!fs.existsSync(biPath)) problems.push("build-info missing: resources/app/dist/build-info.json");
  else {
    const bi = JSON.parse(fs.readFileSync(biPath, "utf8"));
    if (!bi.version) problems.push("build-info has no version");
    if (opts.version && bi.version !== opts.version) problems.push(`build-info version ${bi.version} != ${opts.version}`);
    if (opts.commit && !String(bi.commit || "").startsWith(opts.commit)) problems.push(`build-info commit ${bi.commit} != ${opts.commit}`);
  }
  return problems;
}

async function main(argv) {
  const dirs = [];
  let version;
  let commit;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--version") version = argv[++i];
    else if (argv[i] === "--commit") commit = argv[++i];
    else dirs.push(argv[i]);
  }
  if (!dirs.length) {
    console.error("usage: verify-packaged-app.mjs <unpacked app dir>... [--version V] [--commit SHA]");
    process.exit(2);
  }
  const shellFiles = requiredShellFiles();
  const extensionDeps = await requiredExtensionDeps();
  let bad = 0;
  for (const dir of dirs) {
    const problems = checkPackagedApp(dir, { shellFiles, extensionDeps, version, commit });
    if (problems.length) {
      bad++;
      console.error(`FAIL ${dir}`);
      for (const p of problems) console.error(`  - ${p}`);
    } else {
      console.log(
        `OK ${dir}: ${shellFiles.length} shell files, deps ${JSON.stringify(extensionDeps)}${version ? `, version ${version}` : ""}${commit ? `, commit ${commit}` : ""}`,
      );
    }
  }
  process.exit(bad ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
