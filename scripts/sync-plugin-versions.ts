import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type PackageJson = {
  name?: string;
  version?: string;
};

const root = resolve(".");
const rootPackagePath = resolve("package.json");
const rootPackage = JSON.parse(readFileSync(rootPackagePath, "utf8")) as PackageJson;
const targetVersion = rootPackage.version;

if (!targetVersion) {
  throw new Error("Root package.json missing version.");
}

const extensionsDir = resolve("extensions");
const dirs = readdirSync(extensionsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());

const updated: string[] = [];
const changelogged: string[] = [];
const skipped: string[] = [];

function ensureChangelogEntry(changelogPath: string, version: string): boolean {
  if (!existsSync(changelogPath)) return false;
  const content = readFileSync(changelogPath, "utf8");
  if (content.includes(`## ${version}`)) return false;
  const entry = `## ${version}\n\n### Changes\n- Version alignment with core InfiniBot release numbers.\n\n`;
  if (content.startsWith("# Changelog\n\n")) {
    const next = content.replace("# Changelog\n\n", `# Changelog\n\n${entry}`);
    writeFileSync(changelogPath, next);
    return true;
  }
  const next = `# Changelog\n\n${entry}${content.trimStart()}`;
  writeFileSync(changelogPath, `${next}\n`);
  return true;
}

/**
 * A plugin that declares its own version in infinibot.plugin.json (every
 * first-party marketplace plugin) is versioned there and ONLY there: the
 * packer, the registry and the update engine all read the manifest. Its
 * package.json mirrors that version; it never follows the host release
 * number (that drift hid updates: package.json 2026.11.1 vs manifest 2026.9.28).
 */
function manifestVersion(dirName: string): string | undefined {
  try {
    const m = JSON.parse(readFileSync(join(extensionsDir, dirName, "infinibot.plugin.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof m.version === "string" && m.version.trim() ? m.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

for (const dir of dirs) {
  const packagePath = join(extensionsDir, dir.name, "package.json");
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(readFileSync(packagePath, "utf8")) as PackageJson;
  } catch {
    continue;
  }

  if (!pkg.name) {
    skipped.push(dir.name);
    continue;
  }

  const own = manifestVersion(dir.name);
  const want = own ?? targetVersion;
  const changelogPath = join(extensionsDir, dir.name, "CHANGELOG.md");
  if (!own && ensureChangelogEntry(changelogPath, targetVersion)) {
    changelogged.push(pkg.name);
  }

  if (pkg.version === want) {
    skipped.push(pkg.name);
    continue;
  }

  pkg.version = want;
  writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
  updated.push(pkg.name);
}

console.log(
  `Synced plugin versions to ${targetVersion}. Updated: ${updated.length}. Changelogged: ${changelogged.length}. Skipped: ${skipped.length}.`
);
