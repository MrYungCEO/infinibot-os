/**
 * Version-drift guard (CI): a plugin's version has ONE source of truth, its
 * infinibot.plugin.json. The packer, the marketplace registry and the update
 * engine read the manifest; package.json only mirrors it.
 *
 * Why: InfiniTrade shipped for a month with package.json 2026.11.1 but a
 * manifest still saying 2026.9.28, so installs compared the wrong numbers and
 * never saw the update. `pnpm plugins:sync` now mirrors manifest versions; this
 * test fails the build when they disagree again.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { isValidSemver } from "./packages/semver.js";

const EXT = path.resolve(__dirname, "../../extensions");

type Row = {
  dir: string;
  manifest?: string;
  pkg?: string;
  firstParty: boolean;
  changelog?: string;
};

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function rows(): Row[] {
  const out: Row[] = [];
  for (const dir of fs.readdirSync(EXT).sort()) {
    const m = readJson(path.join(EXT, dir, "infinibot.plugin.json"));
    if (!m) continue;
    const pkg = readJson(path.join(EXT, dir, "package.json"));
    const changelogFile = path.join(EXT, dir, "CHANGELOG.md");
    out.push({
      dir,
      manifest: typeof m.version === "string" ? m.version : undefined,
      pkg: typeof pkg?.version === "string" ? pkg.version : undefined,
      firstParty: m.manifestVersion === 2 && Boolean(m.listing),
      changelog: fs.existsSync(changelogFile) ? fs.readFileSync(changelogFile, "utf8") : undefined,
    });
  }
  return out;
}

describe("plugin version drift guard", () => {
  const all = rows();

  it("finds the first-party plugins", () => {
    expect(all.filter((r) => r.firstParty).length).toBeGreaterThan(5);
  });

  it("every first-party plugin declares a valid semver version in its manifest", () => {
    const bad = all.filter((r) => r.firstParty && !(r.manifest && isValidSemver(r.manifest)));
    expect(bad.map((r) => `${r.dir}: ${r.manifest ?? "(missing)"}`)).toEqual([]);
  });

  it("package.json mirrors the manifest version (run `pnpm plugins:sync` to fix)", () => {
    const drift = all.filter((r) => r.manifest && r.pkg && r.pkg !== r.manifest);
    expect(
      drift.map((r) => `${r.dir}: infinibot.plugin.json ${r.manifest} ≠ package.json ${r.pkg}`),
    ).toEqual([]);
  });

  it("a first-party CHANGELOG.md has an entry for the version it ships", () => {
    const missing = all.filter(
      (r) => r.firstParty && r.manifest && r.changelog && !r.changelog.includes(r.manifest),
    );
    expect(missing.map((r) => `${r.dir}: no CHANGELOG entry for ${r.manifest}`)).toEqual([]);
  });
});
