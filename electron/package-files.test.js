import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Every local module the packaged shell requires must be in build.files, or the
// installed app dies at launch with "Cannot find module" (2026.11.6 candidate:
// ./gpu-mode was required by main.js but never packaged).
const here = path.dirname(fileURLToPath(import.meta.url));
const files = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).build.files;
const packaged = (rel) =>
  files.some((f) => f === rel || (f.endsWith('/**/*') && rel.startsWith(f.slice(0, -4))));

function localRequires(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = fs.readFileSync(path.join(here, file), 'utf8');
  for (const m of src.matchAll(/require\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)) {
    let rel = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
    if (!rel.endsWith('.js') && fs.existsSync(path.join(here, `${rel}.js`))) rel = `${rel}.js`;
    else if (fs.existsSync(path.join(here, rel, 'index.js'))) rel = `${rel}/index.js`;
    if (fs.existsSync(path.join(here, rel))) localRequires(rel, seen);
  }
  return seen;
}

describe('desktop package files', () => {
  it('packages every local module main.js and preload.js load', () => {
    const needed = [...localRequires('main.js'), ...localRequires('preload.js')];
    expect(needed.filter((f) => !packaged(f))).toEqual([]);
  });
});
