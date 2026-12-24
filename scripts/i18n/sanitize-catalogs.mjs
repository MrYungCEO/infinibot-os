#!/usr/bin/env node
/** Remove machine data from every shipped catalog + the harvest file (see privacy.mjs). */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isUnsafeCatalogString, sanitizeEntries } from "./privacy.mjs";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let total = 0;
for (const dir of ["ui/public/i18n", "site/static/i18n"]) {
  const d = path.join(repo, dir);
  if (!fs.existsSync(d)) continue;
  for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".json"))) {
    const p = path.join(d, f);
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    const { entries, dropped } = sanitizeEntries(j.entries);
    total += dropped;
    j.entries = entries;
    j.count = Object.keys(entries).length;
    fs.writeFileSync(p, JSON.stringify(j) + "\n");
    console.log(`${dir}/${f}: dropped ${dropped}`);
  }
}
for (const f of ["ui/i18n/harvested-strings.json"]) {
  const p = path.join(repo, f);
  const list = JSON.parse(fs.readFileSync(p, "utf8"));
  const keep = list.filter((s) => !isUnsafeCatalogString(s));
  total += list.length - keep.length;
  fs.writeFileSync(p, JSON.stringify(keep, null, 1) + "\n");
  console.log(`${f}: dropped ${list.length - keep.length}`);
}
for (const f of ["ui/i18n/source-strings.json", "site/i18n/source-strings.json"]) {
  const p = path.join(repo, f);
  const j = JSON.parse(fs.readFileSync(p, "utf8"));
  const keep = j.strings.filter((s) => !isUnsafeCatalogString(s));
  total += j.strings.length - keep.length;
  j.strings = keep;
  j.count = keep.length;
  fs.writeFileSync(p, JSON.stringify(j, null, 1) + "\n");
  console.log(`${f}: dropped ${j.count === keep.length ? "" : ""}`);
}
console.log(`total dropped: ${total}`);
