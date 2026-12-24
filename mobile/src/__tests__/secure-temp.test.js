/**
 * The secure temp-file wipe, against a real directory on disk through a tiny
 * adapter with the expo-file-system (SDK 54+) File / Directory shape.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import { SECURE_TMP_DIR, listSecureTemp, wipeSecureTemp, withSecureTempFile } from '../secure/secure-temp';

function makeFs(cacheDir) {
  const resolve = (parent, name) => path.join(parent instanceof Directory ? parent.path : String(parent), name);
  class File {
    constructor(parent, name) { this.path = resolve(parent, name); this.name = name; }
    get uri() { return `file://${this.path}`; }
    get exists() { return fs.existsSync(this.path) && fs.statSync(this.path).isFile(); }
    get size() { return fs.statSync(this.path).size; }
    create() { fs.writeFileSync(this.path, ''); }
    writeSync(bytes) { fs.writeFileSync(this.path, Buffer.from(bytes)); }
    delete() { fs.unlinkSync(this.path); }
  }
  class Directory {
    constructor(parent, name) { this.path = resolve(parent, name); this.name = name; }
    get exists() { return fs.existsSync(this.path); }
    create() { fs.mkdirSync(this.path, { recursive: true }); }
    list() {
      return fs.readdirSync(this.path).map((n) => (fs.statSync(path.join(this.path, n)).isDirectory() ? new Directory(this, n) : new File(this, n)));
    }
    delete() { fs.rmSync(this.path, { recursive: true, force: true }); }
  }
  return { File, Directory, Paths: { cache: cacheDir } };
}

let cache;
let FS;
beforeEach(() => {
  cache = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-secure-temp-'));
  FS = makeFs(cache);
});
afterEach(() => fs.rmSync(cache, { recursive: true, force: true }));

const SECRET = 'TOP-SECRET-PLAINTEXT-4821';
const scanForSecret = (dir) => {
  const hits = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (fs.readFileSync(p).includes(SECRET)) hits.push(p);
    }
  };
  walk(dir);
  return hits;
};

describe('secure temp files', () => {
  it('the file exists only while it is being shared, then is wiped', async () => {
    const bytes = new Uint8Array(Buffer.from(`hello ${SECRET}`));
    let seenUri = null;
    let existedDuringShare = false;
    const out = await withSecureTempFile(FS, 'tax/return?.pdf', bytes, async (uri) => {
      seenUri = uri;
      const p = uri.replace('file://', '');
      existedDuringShare = fs.readFileSync(p, 'utf8').includes(SECRET);
      return 'shared';
    });
    expect(out).toBe('shared');
    expect(existedDuringShare).toBe(true);
    expect(seenUri).toContain(`${SECURE_TMP_DIR}/tax_return_.pdf`);
    expect(fs.existsSync(path.join(cache, SECURE_TMP_DIR))).toBe(false);
    expect(listSecureTemp(FS)).toEqual([]);
    expect(scanForSecret(cache)).toEqual([]);
    expect([...bytes].every((b) => b === 0)).toBe(true); // the JS copy is zeroed too
  });

  it('wipes even when the share throws', async () => {
    await expect(withSecureTempFile(FS, 'a.txt', new Uint8Array(Buffer.from(SECRET)), async () => {
      throw new Error('share cancelled');
    })).rejects.toThrow('share cancelled');
    expect(listSecureTemp(FS)).toEqual([]);
    expect(scanForSecret(cache)).toEqual([]);
  });

  it('sweeps leftovers from a crash (files and nested dirs) but nothing else in the cache', () => {
    const dir = path.join(cache, SECURE_TMP_DIR);
    fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'left.pdf'), SECRET);
    fs.writeFileSync(path.join(dir, 'nested', 'deep.txt'), SECRET);
    fs.writeFileSync(path.join(cache, 'unrelated.bin'), 'keep me');
    expect(listSecureTemp(FS).sort()).toEqual(['left.pdf', 'nested']);
    expect(wipeSecureTemp(FS)).toBe(2);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readFileSync(path.join(cache, 'unrelated.bin'), 'utf8')).toBe('keep me');
    expect(wipeSecureTemp(FS)).toBe(0);
  });

  it('is a no-op without a filesystem (web)', () => {
    expect(wipeSecureTemp(null)).toBe(0);
    expect(listSecureTemp({})).toEqual([]);
  });
});
