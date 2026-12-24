// electron-builder 24's multiUser.nsh asks Windows for the per-user Programs
// folder and then copies NSIS_MAX_STRLEN characters out of the short string it
// gets back. Reading that far past a heap block crashes the installer whenever
// the next page isn't mapped: exit 0xC0000005, System.dll+0x1581, nothing
// installed. On real Windows runners it hit 29 of 120 first installs of the
// 2026.12.14 and 2026.12.17 installers.
// (Updates skip the block: the folder is already in the registry.)
//
// The result was never used either: `System::Store L` puts $0 back to
// "$LocalAppData\Programs". Dropping the block keeps the same install folder.
// Upstream fixed the read in a later major; remove this file when we upgrade.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const BLOCK =
  /^ {6}System::Store S\n(?:.*\n)*?.*SHGetKnownFolderPath(?:.*\n)*?.*'\*\$2\(&w\$\{NSIS_MAX_STRLEN\} \.s\)'\n(?:.*\n)*?^ {6}System::Store L\n/m;

function patchTemplate(source) {
  if (!source.includes("SHGetKnownFolderPath")) return source; // already patched
  const out = source.replace(BLOCK, "");
  if (out === source || /SHGetKnownFolderPath|System::Store/.test(out)) {
    throw new Error("patch-nsis-template: multiUser.nsh changed; re-check the per-user folder lookup");
  }
  return out;
}

function templatePath() {
  return path.join(path.dirname(require.resolve("app-builder-lib/package.json")), "templates/nsis/multiUser.nsh");
}

function patchInstalledTemplate(file = templatePath()) {
  const source = fs.readFileSync(file, "utf8");
  const out = patchTemplate(source);
  if (out === source) return false;
  // Write beside and rename: node_modules files can be hard links to a shared store.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, file);
  return true;
}

module.exports = { patchTemplate, patchInstalledTemplate, templatePath };
