import {
  assetName,
  base64ToBytes,
  basename,
  bytesToBase64,
  collectionRows,
  createLimiter,
  createLru,
  crumbs,
  dirname,
  extOf,
  formatBytes,
  isInside,
  joinPath,
  kindOf,
  parseTags,
  planTransfer,
  pruneSelected,
  renameParams,
  scopeIds,
  secureRow,
  secureVisible,
  sortItems,
  toggleSelected,
  uniqueName,
  uploadProgress,
  uploadSummary,
  utf8Decode,
  validateName,
  visibleItems,
} from '../screens/files/files-model';
import { langOf, tokenizeLine, tokenizeText } from '../screens/files/highlight';

const f = (name, extra = {}) => ({ name, path: extra.path ?? name, isDirectory: false, size: 10, modified: 1, ...extra });
const d = (name, extra = {}) => ({ name, path: extra.path ?? name, isDirectory: true, size: 0, modified: 1, ...extra });

describe('kinds + paths', () => {
  it('classifies by extension', () => {
    expect(kindOf(f('a.PNG'))).toBe('image');
    expect(kindOf(f('clip.mov'))).toBe('video');
    expect(kindOf(f('doc.pdf'))).toBe('pdf');
    expect(kindOf(f('notes.md'))).toBe('markdown');
    expect(kindOf(f('main.tsx'))).toBe('code');
    expect(kindOf(f('Makefile'))).toBe('code');
    expect(kindOf(f('deck.pptx'))).toBe('office');
    expect(kindOf(f('noext'))).toBe('file');
    expect(kindOf(d('folder.png'))).toBe('folder');
    expect(extOf('a/b/c.tar.GZ')).toBe('gz');
  });

  it('joins, splits and builds breadcrumbs', () => {
    expect(joinPath('', 'a')).toBe('a');
    expect(joinPath('a/b/', 'c.txt')).toBe('a/b/c.txt');
    expect(joinPath('/', 'x')).toBe('/x');
    expect(dirname('a/b/c.txt')).toBe('a/b');
    expect(dirname('c.txt')).toBe('');
    expect(dirname('/home/x')).toBe('/home');
    expect(basename('a/b/c.txt')).toBe('c.txt');
    expect(crumbs('a/b')).toEqual([
      { label: 'Files', path: '' },
      { label: 'a', path: 'a' },
      { label: 'b', path: 'a/b' },
    ]);
    expect(crumbs('/home/me/Proj/src', { rootPath: '/home/me/Proj', label: 'Proj' })).toEqual([
      { label: 'Proj', path: '/home/me/Proj' },
      { label: 'src', path: '/home/me/Proj/src' },
    ]);
  });

  it('validates names', () => {
    expect(validateName('')).toMatch(/name/);
    expect(validateName('a/b')).toMatch(/can’t contain/);
    expect(validateName('..')).toMatch(/reserved/);
    expect(validateName('.env')).toMatch(/Hidden/);
    expect(validateName('Report.pdf', ['report.PDF'])).toMatch(/already/);
    expect(validateName('Fine name.txt', ['other'])).toBeNull();
  });

  it('renames in place', () => {
    expect(renameParams(f('a.txt', { path: 'x/y/a.txt' }), ' b.txt ')).toEqual({ oldPath: 'x/y/a.txt', newPath: 'x/y/b.txt' });
  });
});

describe('copy / move planning', () => {
  it('moves, never overwrites, and refuses a folder into itself', () => {
    const items = [f('a.txt', { path: 'src/a.txt' }), d('src', { path: 'src' }), f('b.txt', { path: 'dst/b.txt' }), f('c.txt', { path: 'src/c.txt' })];
    const { ops, skipped } = planTransfer(items, 'src/inner', 'move', ['c.txt']);
    expect(ops).toEqual([{ method: 'files.rename', params: { oldPath: 'src/a.txt', newPath: 'src/inner/a.txt' }, item: items[0] }, { method: 'files.rename', params: { oldPath: 'dst/b.txt', newPath: 'src/inner/b.txt' }, item: items[2] }]);
    expect(skipped.map((s) => s.item.name)).toEqual(['src', 'c.txt']);
    expect(isInside('src/inner', 'src')).toBe(true);
    expect(isInside('srcx', 'src')).toBe(false);
  });

  it('copies with unique names', () => {
    const items = [f('a.txt', { path: 'x/a.txt' }), f('a.txt', { path: 'y/a.txt' })];
    const { ops } = planTransfer(items, 'x', 'copy', ['a.txt']);
    expect(ops.map((o) => o.params.dest)).toEqual(['x/a copy.txt', 'x/a copy 2.txt']);
    expect(uniqueName('dir.v2', new Set(['dir.v2']), true)).toBe('dir.v2 copy');
  });
});

describe('sort / filter / selection', () => {
  const items = [f('b.png', { size: 5, modified: 30 }), d('zeta'), f('a.md', { size: 50, modified: 10 }), d('alpha'), f('c.mp4', { size: 1, modified: 20 })];
  it('keeps folders first', () => {
    expect(sortItems(items, 'name').map((i) => i.name)).toEqual(['alpha', 'zeta', 'a.md', 'b.png', 'c.mp4']);
    expect(sortItems(items, 'size', 'desc').map((i) => i.name)).toEqual(['zeta', 'alpha', 'a.md', 'b.png', 'c.mp4']);
    expect(sortItems(items, 'modified', 'desc').slice(2).map((i) => i.name)).toEqual(['b.png', 'c.mp4', 'a.md']);
  });
  it('filters by kind and name', () => {
    expect(visibleItems(items, { filter: 'image' }).map((i) => i.name)).toEqual(['b.png']);
    expect(visibleItems(items, { filter: 'doc' }).map((i) => i.name)).toEqual(['a.md']);
    expect(visibleItems(items, { filter: 'folder' }).length).toBe(2);
    expect(visibleItems(items, { query: 'A' }).map((i) => i.name)).toEqual(['alpha', 'zeta', 'a.md']);
  });
  it('toggles and prunes selection', () => {
    let s = toggleSelected(new Set(), 'a.md');
    s = toggleSelected(s, 'zeta');
    s = toggleSelected(s, 'zeta');
    expect([...s]).toEqual(['a.md']);
    const s2 = pruneSelected(new Set(['a.md', 'gone']), items);
    expect([...s2]).toEqual(['a.md']);
    const same = new Set(['a.md']);
    expect(pruneSelected(same, items)).toBe(same);
  });
});

describe('formatting + uploads', () => {
  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(-1)).toBe('');
  });
  it('names picker assets', () => {
    expect(assetName({ fileName: 'IMG_1.HEIC' })).toBe('IMG_1.HEIC');
    expect(assetName({ uri: 'file:///x/y/photo.jpg?x=1' })).toBe('photo.jpg');
    expect(assetName({ uri: 'blob:abc', mimeType: 'image/jpeg', type: 'image' }, Date.UTC(2026, 10, 6, 12, 0, 0))).toBe('image-20261106-120000.jpg');
    expect(assetName({ name: 'bad/na:me.pdf' })).toBe('bad_na_me.pdf');
  });
  it('tracks batch progress', () => {
    const batch = { items: [{ name: 'a', size: 100, state: 'done' }, { name: 'b', size: 100, state: 'sending' }, { name: 'c', size: 200, state: 'queued' }] };
    expect(uploadProgress(batch)).toBeCloseTo((100 + 60) / 400);
    expect(uploadSummary(batch)).toBe('Uploading 2 of 3 · b');
    expect(uploadSummary({ items: [{ state: 'done' }, { state: 'failed' }] })).toBe('Uploaded 1, 1 failed');
    expect(uploadProgress({ items: [] })).toBe(0);
  });
  it('round-trips base64 and utf-8', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 255, 65]);
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    expect([...base64ToBytes(Buffer.from(bytes).toString('base64'))]).toEqual([...bytes]);
    expect([...base64ToBytes('data:text/plain;base64,aGk=')]).toEqual([104, 105]);
    expect(utf8Decode(new Uint8Array(Buffer.from('héllo — ✓', 'utf-8')))).toBe('héllo — ✓');
  });
});

describe('memory caches', () => {
  it('evicts least recently used', () => {
    const c = createLru(2);
    c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3);
    expect(c.has('a')).toBe(true);
    expect(c.has('b')).toBe(false);
    expect(c.size).toBe(2);
  });
  it('limits concurrency', async () => {
    const run = createLimiter(2);
    let active = 0;
    let peak = 0;
    const job = () => run(async () => { active += 1; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active -= 1; return 1; });
    const res = await Promise.all([job(), job(), job(), job(), job()]);
    expect(res).toEqual([1, 1, 1, 1, 1]);
    expect(peak).toBe(2);
  });
});

describe('secure organisation', () => {
  const cols = [{ id: 'c1', name: 'Tax', parentId: null }, { id: 'c2', name: '2025', parentId: 'c1' }, { id: 'c3', name: 'Ids', parentId: null }, { id: 'c4', name: 'Deep', parentId: 'c2' }];
  const rows = [
    secureRow({ id: 's1', name: 'w2.pdf', collectionId: 'c2', tags: ['IRS'], createdAt: 3 }),
    secureRow({ id: 's2', name: 'passport.jpg', displayName: 'Passport', collectionId: 'c3', createdAt: 2 }),
    secureRow({ id: 's3', name: 'loose.txt', createdAt: 1, notes: 'keep' }),
  ];
  it('orders collections parent-first with depth', () => {
    expect(collectionRows(cols).map((c) => `${c.depth}:${c.name}`)).toEqual(['0:Ids', '0:Tax', '1:2025', '2:Deep']);
  });
  it('scopes include nested collections', () => {
    expect([...scopeIds('c1', cols)].sort()).toEqual(['c1', 'c2', 'c4']);
    expect(scopeIds('all', cols)).toBeNull();
  });
  it('filters by scope / tag / query', () => {
    expect(secureVisible(rows, { scope: 'c1', collections: cols }).map((r) => r.id)).toEqual(['s1']);
    expect(secureVisible(rows, { scope: 'root', collections: cols }).map((r) => r.id)).toEqual(['s3']);
    expect(secureVisible(rows, { tag: 'irs' }).map((r) => r.id)).toEqual(['s1']);
    expect(secureVisible(rows, { query: 'passport' }).map((r) => r.id)).toEqual(['s2']);
    expect(secureVisible(rows, { query: 'keep' }).map((r) => r.id)).toEqual(['s3']);
    expect(secureVisible(rows, {}).map((r) => r.id)).toEqual(['s1', 's2', 's3']);
  });
  it('parses tags', () => {
    expect(parseTags('#irs, Tax,  tax\nid')).toEqual(['irs', 'Tax', 'id']);
  });
});

describe('syntax highlight', () => {
  it('tokenizes js', () => {
    const { tokens } = tokenizeLine('const a = "x"; // hi', 'js');
    expect(tokens[0]).toEqual({ t: 'kw', v: 'const' });
    expect(tokens.find((t) => t.t === 'str').v).toBe('"x"');
    expect(tokens[tokens.length - 1]).toEqual({ t: 'com', v: '// hi' });
  });
  it('carries block comments across lines', () => {
    const r = tokenizeText('a /* one\ntwo */ b', 'js');
    expect(r.lines[0][r.lines[0].length - 1]).toEqual({ t: 'com', v: '/* one' });
    expect(r.lines[1][0]).toEqual({ t: 'com', v: 'two */' });
  });
  it('marks json keys and python comments', () => {
    expect(tokenizeLine('  "k": "v"', 'json').tokens.map((t) => t.t)).toEqual(['tx', 'key', 'pun', 'tx', 'str']);
    expect(tokenizeLine('x = 1  # note', 'py').tokens.map((t) => t.t)).toContain('com');
    expect(langOf('TSX')).toBe('js');
    expect(langOf('zzz')).toBeNull();
  });
  it('caps huge files', () => {
    const r = tokenizeText('x\n'.repeat(20), 'js', 5);
    expect(r.capped).toBe(true);
    expect(r.lines.length).toBe(5);
  });
});
