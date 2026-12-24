#!/usr/bin/env node
// Check (and complete) the electron-updater feeds before a desktop release is
// published:  node scripts/desktop/verify-update-feed.mjs <artifact-dir> <version>
//
// For latest.yml and latest-linux.yml: every `files[].url` must exist in the
// artifact dir and its sha512 must match the file byte for byte (a stale feed
// = "sha512 checksum mismatch" on every client), the top-level path/sha512
// must match too, and `version` must be <version>. Missing `size:` lines are
// added (electron-builder omits them for NSIS without a blockmap; the updater
// uses them for progress and to sanity-check the download).
// Exit 1 on any mismatch. No dependencies.
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const [dir, version] = process.argv.slice(2);
if (!dir || !version) {
  console.error("usage: verify-update-feed.mjs <artifact-dir> <version>");
  process.exit(2);
}
const sha512 = (f) => createHash("sha512").update(readFileSync(f)).digest("base64");
const unq = (v) => v.trim().replace(/^['"]|['"]$/g, "");
let failed = false;
const fail = (m) => { console.error(`FAIL ${m}`); failed = true; };

for (const feed of ["latest.yml", "latest-linux.yml"]) {
  const fp = join(dir, feed);
  if (!existsSync(fp)) { fail(`${feed} missing`); continue; }
  const lines = readFileSync(fp, "utf8").split(/\r?\n/);
  const out = [];
  let top = { path: null, sha512: null };
  let ver = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    out.push(line);
    let m;
    if ((m = /^version:\s*(.+)$/.exec(line))) ver = unq(m[1]);
    else if ((m = /^path:\s*(.+)$/.exec(line))) top.path = unq(m[1]);
    else if ((m = /^sha512:\s*(.+)$/.exec(line))) top.sha512 = unq(m[1]);
    else if ((m = /^(\s*)- url:\s*(.+)$/.exec(line))) {
      const indent = `${m[1]}  `;
      const name = unq(m[2]);
      const block = [];
      while (i + 1 < lines.length && lines[i + 1].startsWith(indent)) block.push(lines[++i]);
      const file = join(dir, name);
      const shaLine = block.find((l) => /^\s*sha512:/.test(l));
      if (!existsSync(file)) fail(`${feed}: ${name} not in ${dir}`);
      else {
        const want = shaLine ? unq(shaLine.split("sha512:")[1]) : null;
        const got = sha512(file);
        if (want !== got) fail(`${feed}: ${name} sha512 ${want} != file ${got}`);
        else console.log(`ok   ${feed}: ${name} sha512 matches`);
        const size = statSync(file).size;
        const sizeLine = block.find((l) => /^\s*size:/.test(l));
        if (!sizeLine) {
          block.push(`${indent}size: ${size}`);
          console.log(`add  ${feed}: ${name} size ${size}`);
        } else if (Number(sizeLine.split("size:")[1]) !== size) {
          fail(`${feed}: ${name} size ${sizeLine.trim()} != file ${size}`);
        }
      }
      out.push(...block);
    }
  }
  if (ver !== version) fail(`${feed}: version ${ver} != ${version}`);
  if (top.path) {
    const file = join(dir, top.path);
    if (!existsSync(file)) fail(`${feed}: path ${top.path} not in ${dir}`);
    else if (top.sha512 !== sha512(file)) fail(`${feed}: top-level sha512 does not match ${top.path}`);
  }
  if (!failed) writeFileSync(fp, out.join("\n"));
}
if (failed) process.exit(1);
console.log("update feeds OK");
