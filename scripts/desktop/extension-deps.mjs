// Runtime npm dependencies of bundled first-party extensions that the desktop
// bundle must install next to the root dependencies.
//
// stage-bundle.mjs writes a production package.json from the ROOT
// package.json and runs `npm install --omit=dev` on it. An extension that
// declares its own dependency (extensions/<id>/package.json "dependencies")
// gets it from pnpm in the repo (hoisted into the repo's node_modules), so it
// works from source and on the live gateway but is silently missing from the
// installer.
//
// Opt-in list: only extensions whose deps are pure JS / small and that the
// desktop app must run. Add an id here when a bundled plugin needs a dep.

import fs from "node:fs";
import path from "node:path";

export const DESKTOP_EXTENSIONS_WITH_DEPS = [];

/**
 * @param {string} root repo root
 * @param {string[]} ids extension ids
 * @param {Record<string,string>} rootDeps root package.json dependencies
 * @returns {{ deps: Record<string,string>, conflicts: string[], byExtension: Record<string,string[]> }}
 */
export function collectExtensionDeps(root, ids = DESKTOP_EXTENSIONS_WITH_DEPS, rootDeps = {}) {
  const deps = {};
  const conflicts = [];
  const byExtension = {};
  for (const id of ids) {
    const file = path.join(root, "extensions", id, "package.json");
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    byExtension[id] = [];
    for (const [name, spec] of Object.entries(pkg.dependencies || {})) {
      if (String(spec).startsWith("workspace:") || name === "infinibot") continue;
      byExtension[id].push(name);
      if (rootDeps[name]) {
        if (rootDeps[name] !== spec) conflicts.push(`${id}: ${name}@${spec} vs root ${rootDeps[name]} (root wins)`);
        continue;
      }
      if (deps[name] && deps[name] !== spec) conflicts.push(`${id}: ${name}@${spec} vs ${deps[name]}`);
      deps[name] ??= spec;
    }
  }
  return { deps, conflicts, byExtension };
}

/** Names from byExtension that do not resolve from <out>/node_modules. */
export function missingInstalled(out, byExtension) {
  const missing = [];
  for (const [id, names] of Object.entries(byExtension)) {
    for (const name of names) {
      const local = path.join(out, "extensions", id, "node_modules", name, "package.json");
      const hoisted = path.join(out, "node_modules", name, "package.json");
      if (!fs.existsSync(local) && !fs.existsSync(hoisted)) missing.push(`${id} → ${name}`);
    }
  }
  return missing;
}
