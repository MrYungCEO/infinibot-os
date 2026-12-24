// KinglyVault Workspace: build real projects (websites, landing pages,
// portfolios, dashboards) from KinglyVault, on THIS InfiniBot.
//
// KinglyVault is only the screen. Every file stays on this machine; KV sees
// file contents only while the member has them open (they stream through the
// relay and KV scrubs them from its request rows), plus whatever the member
// explicitly exports or submits.
//
// Fences (all enforced HERE, whatever KV sends):
//  - Projects: direct sub-folders of ~/InfiniBot/projects (made on demand),
//    plus folders the owner allowed ON THIS MACHINE with
//    `relay-client.mjs allow-project-dir <dir>` (never /, home, or a system dir).
//  - Paths: realpath must stay inside the project; symlinks are never followed
//    for writes and never resolve outside the project for reads.
//  - Secrets: .env*, keys, credential/token files, .git/, .ssh/ … are never
//    listed, read, written, exported or previewed; text sent to KV is redacted.
//  - Exec: allow-listed tools only, cwd = project, scrubbed env, timeouts,
//    whole process group killed. Installs, network and deploys always wait for
//    an InfiniBot approval. Without an OS sandbox (bubblewrap), every exec that
//    is not a permission-fenced `node <file>` also waits for an approval.
//  - AI builds: a dedicated coder session per project with InfiniBot's bypass
//    flag forced OFF (file edits inside the project only, no shell, no web), and
//    a snapshot before every turn so the member can accept or reject each change.
//  - Kill switch: `relay-client.mjs workspace off` refuses every ws.* action.

import { execFile, spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CliSessionManager, CliSessionStore } from './cli-sessions.mjs';
import { chunkOf, mimeOf } from './kv-workspace.mjs';

export const WS_SCOPES = ['workspace.read', 'workspace.write', 'workspace.exec'];
export const WS_SCOPE_TEXT = {
  'workspace.read': 'Open your KinglyVault project folders: see files, search, preview the site, export a zip (never .env or key files)',
  'workspace.write': 'Edit files in your KinglyVault project folders and let the AI builder change them (you accept or undo each change)',
  'workspace.exec': 'Run build tools in a project folder (npm, node, python). Installs, internet access and deploys always ask you first',
};
const R = ['workspace.read'];
const W = ['workspace.write'];
const X = ['workspace.exec'];
export const WS_ACTIONS = {
  'ws.projects.list': R,
  'ws.projects.create': W,
  'ws.tree': R,
  'ws.read': R,
  'ws.search': R,
  'ws.export': R,
  'ws.write': W,
  'ws.mkdir': W,
  'ws.rename': W,
  'ws.delete': W,
  'ws.git': R, // status/log need read; init/commit are re-checked for write below
  'ws.snapshot.list': R,
  'ws.snapshot.diff': R,
  'ws.snapshot.create': W,
  'ws.snapshot.revert': W,
  'ws.build.history': R,
  'ws.build.send': W,
  'ws.build.stop': W,
  'ws.preview.fetch': R,
  'ws.exec': X,
  'ws.deploy': X,
};
export const WS_FEATURE = 'kv-devspace';

export const WS_LIMITS = {
  treeMaxEntries: 3000,
  treeMaxDepth: 8,
  writeMaxBytes: 1024 * 1024,
  searchMaxFileBytes: 512 * 1024,
  searchMaxHits: 200,
  exportMaxBytes: 25 * 1024 * 1024,
  exportChunkBytes: 384 * 1024,
  snapshotMaxFileBytes: 2 * 1024 * 1024,
  snapshotMaxTotalBytes: 40 * 1024 * 1024,
  snapshotMaxFiles: 3000,
  snapshotsKept: 20,
  diffMaxChars: 200_000,
  execDefaultSec: 60,
  execMaxSec: 300,
  execOutputMax: 64 * 1024,
  approvalWaitMs: 10 * 60_000,
  templateMaxFiles: 60,
};

/** Never descended into for tree / search / export / snapshots (still reachable by explicit path when not secret). */
const HEAVY_DIRS = new Set(['node_modules', '.git', '.next', '.nuxt', '.svelte-kit', '.cache', '.turbo', '.parcel-cache', '.vercel', '.netlify', '__pycache__', '.venv', 'venv', 'coverage']);
/** Hidden from KV entirely (dirs). */
const SECRET_DIRS = new Set(['.kv-template', '.git', '.ssh', '.gnupg', '.aws', '.azure', '.gcloud', '.config', '.docker', '.kube', '.infinibot', '.kv-workspace', '.netlify', '.vercel']);

/** True for names KV must never see or touch. */
export function isWsSecret(name) {
  const n = String(name || '').toLowerCase();
  if (!n) return true;
  if (SECRET_DIRS.has(n)) return true;
  if (n === '.env' || n.startsWith('.env.') || n.endsWith('.env')) return true;
  if (['.npmrc', '.yarnrc', '.yarnrc.yml', '.netrc', '.pypirc', '.git-credentials', '.htpasswd', 'auth.json', '.pgpass', '.boto', '.s3cfg'].includes(n)) return true;
  if (/^(id_rsa|id_dsa|id_ed25519|id_ecdsa)(\.|$)/.test(n)) return true;
  if (/\.(pem|key|p12|pfx|keystore|jks|kdbx|ppk|asc|gpg|tfstate|tfvars)$/.test(n)) return true;
  if (/(^|[._-])(secret|secrets|credential|credentials|token|tokens|apikey|api[_-]key|private[_-]key|service[_-]?account)([._-]|$)/.test(n)) return true;
  return false;
}

export const REDACTED = '[redacted by InfiniBot]';
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bnfp_[A-Za-z0-9]{30,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
];
const SECRET_ASSIGN = /((?:api[_-]?key|secret|password|passwd|auth[_-]?token|access[_-]?token|private[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["'])([^"'\s]{12,})(["'])/gi;

/** Replaces anything that looks like a live credential. Returns { text, redacted }. */
export function redactSecrets(text) {
  let out = String(text ?? '');
  let hit = false;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, () => {
      hit = true;
      return REDACTED;
    });
  }
  out = out.replace(SECRET_ASSIGN, (_all, a, _v, b) => {
    hit = true;
    return `${a}${REDACTED}${b}`;
  });
  return { text: out, redacted: hit };
}

const realOrNull = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const within = (root, child) => {
  if (!root || !child) return false;
  const rel = path.relative(root, child);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
};
const sha1 = (buf) => createHash('sha1').update(buf).digest('hex');
const isTextMime = (m) => m.startsWith('text/') || m === 'application/json' || m === 'image/svg+xml' || m === 'text/javascript';
const TEXT_EXT = /\.(html?|css|scss|sass|less|m?js|cjs|jsx|tsx?|json|md|markdown|txt|csv|svg|ya?ml|toml|xml|py|rb|go|rs|java|kt|swift|php|sh|vue|svelte|astro|ini|cfg|conf|gitignore|editorconfig|prettierrc|lock)$/i;
const looksText = (file) => TEXT_EXT.test(file) || isTextMime(mimeOf(file)) || !path.extname(file);

export function slugify(name) {
  const s = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60)
    .replace(/^-|-$/g, '');
  return s || `project-${Date.now().toString(36)}`;
}

/** Folders that can never be a project (the whole disk, home, system dirs). */
export function forbiddenProjectDir(dir, home = os.homedir()) {
  const d = path.resolve(dir);
  if (d === path.parse(d).root) return 'the whole disk';
  const h = path.resolve(home);
  if (d === h) return 'your whole home folder';
  if (within(d, h) && d !== h) return 'a folder that contains your home folder';
  const sys = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/root', '/run', '/sbin', '/sys', '/usr', '/var', '/opt', '/snap', '/srv', '/System', '/Library', '/Applications', 'C:\\Windows', 'C:\\Program Files'];
  if (sys.some((s) => d === s || within(s, d))) return 'a system folder';
  for (const s of ['.ssh', '.gnupg', '.aws', '.config', '.infinibot', 'Library']) if (within(path.join(h, s), d)) return 'a private settings folder';
  return null;
}

// ── policy (device-side consent) ───────────────────────────────────────

export function defaultProjectsRoot(home = os.homedir()) {
  return path.join(home, 'InfiniBot', 'projects');
}

export function createPolicyStore({ file }) {
  const load = () => {
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        enabled: p.enabled !== false,
        projectDirs: Array.isArray(p.projectDirs) ? p.projectDirs.filter((d) => typeof d === 'string' && !forbiddenProjectDir(d)) : [],
      };
    } catch {
      return { enabled: true, projectDirs: [] };
    }
  };
  const save = (p) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    load,
    setEnabled(on) {
      save({ ...load(), enabled: !!on });
    },
    allow(dir) {
      const d = path.resolve(dir);
      const why = forbiddenProjectDir(d);
      if (why) throw new Error(`Refused: ${d} is ${why}. Allow one project folder at a time.`);
      if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new Error(`${d} is not a folder.`);
      const p = load();
      if (!p.projectDirs.includes(d)) p.projectDirs.push(d);
      save(p);
      return p;
    },
    revoke(dir) {
      const d = path.resolve(dir);
      const p = load();
      p.projectDirs = p.projectDirs.filter((x) => x !== d);
      save(p);
      return p;
    },
  };
}

// ── the workspace ──────────────────────────────────────────────────────

/**
 * deps:
 *  policy        createPolicyStore(...)
 *  projectsRoot  default root (~/InfiniBot/projects)
 *  dataDir       private state (snapshots, exports, sessions) — never inside a project
 *  requestApproval({title, summary, details, risk}) → Promise<'approved'|'denied'|'expired'>
 *  emit(events)  progress to KV (optional)
 *  sessions      CliSessionManager-like (optional; built lazily)
 *  sandbox       'bwrap' | 'basic' (probe result)
 *  findBin(name) → absolute path | null
 *  netlifyToken() → string | null
 *  fetch         (deploy)
 */
export function createDevspace(deps) {
  const { policy, projectsRoot, dataDir } = deps;
  const now = deps.now || (() => Date.now());

  const assertOn = () => {
    if (!policy.load().enabled) throw new Error('KinglyVault Workspace is switched off on this InfiniBot (relay-client.mjs workspace on).');
  };

  /** All projects this InfiniBot shares with KV, as realpaths. */
  function projects() {
    fs.mkdirSync(projectsRoot, { recursive: true, mode: 0o700 });
    const out = [];
    const seen = new Set();
    const rootReal = realOrNull(projectsRoot);
    if (rootReal) {
      for (const e of fs.readdirSync(rootReal, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith('.') || isWsSecret(e.name)) continue;
        const real = realOrNull(path.join(rootReal, e.name));
        // A symlinked "project" that points outside the projects root is not a project.
        if (!real || !within(rootReal, real) || seen.has(real)) continue;
        seen.add(real);
        out.push({ path: real, name: e.name, kind: 'default' });
      }
    }
    for (const d of policy.load().projectDirs) {
      const real = realOrNull(d);
      if (!real || seen.has(real) || forbiddenProjectDir(real)) continue;
      seen.add(real);
      out.push({ path: real, name: path.basename(real), kind: 'allowed' });
    }
    return out;
  }

  /** The project a path belongs to + the checked absolute target. `mustExist` false = a new file/folder. */
  function resolve(p, { mustExist = true, allowRoot = true } = {}) {
    if (typeof p !== 'string' || !p || p.includes('\0')) throw new Error('A path is required.');
    if (!path.isAbsolute(p)) throw new Error('Paths must be absolute.');
    const abs = path.resolve(p);
    const list = projects();
    // Lexical project match first (so a missing file still finds its project).
    const proj = list
      .filter((x) => within(x.path, abs) || within(x.path, realOrNull(abs) || '\0'))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!proj) throw new Error('That folder is not shared with KinglyVault. Pick a project folder, or allow it on your InfiniBot first.');
    const rel = path.relative(proj.path, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('That path is outside the project.');
    const parts = rel.split(path.sep).filter(Boolean);
    if (parts.some((x) => x === '..' || isWsSecret(x))) throw new Error('That file is private and is never shared with KinglyVault.');
    if (!allowRoot && !parts.length) throw new Error('That is the project folder itself.');
    let real = realOrNull(abs);
    if (real) {
      if (!within(proj.path, real)) throw new Error('That path leads outside the project (symlink). Refused.');
      const realParts = path.relative(proj.path, real).split(path.sep).filter(Boolean);
      if (realParts.some((x) => isWsSecret(x))) throw new Error('That file is private and is never shared with KinglyVault.');
    } else {
      if (mustExist) throw new Error('No such file in this project.');
      // New entry: its nearest existing parent must be inside the project, and no link on the way.
      let parent = path.dirname(abs);
      while (!fs.existsSync(parent)) parent = path.dirname(parent);
      const pr = realOrNull(parent);
      if (!pr || !within(proj.path, pr)) throw new Error('That path leads outside the project (symlink). Refused.');
      real = path.join(pr, path.relative(parent, abs));
    }
    return { project: proj, abs: real, rel: path.relative(proj.path, real).split(path.sep).join('/') };
  }

  function projectOf(p) {
    const r = resolve(p);
    if (r.rel !== '') throw new Error('Pick a project folder.');
    return r.project;
  }

  /** No symlink anywhere between the project root and `abs` (writes never follow links). */
  function assertNoLinks(project, abs) {
    let cur = abs;
    while (within(project.path, cur) && cur !== project.path) {
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) throw new Error('That path is a link. KinglyVault never writes through links.');
      } catch (e) {
        if (e?.code !== 'ENOENT') throw e;
      }
      cur = path.dirname(cur);
    }
  }

  function walk(root, { maxDepth = WS_LIMITS.treeMaxDepth, max = WS_LIMITS.treeMaxEntries, skipHeavy = true } = {}) {
    const files = [];
    let count = 0;
    let truncated = false;
    const node = (dir, rel, depth) => {
      const n = { name: rel ? path.basename(dir) : path.basename(root), path: dir, isDirectory: true, type: 'directory', children: [] };
      if (depth > maxDepth) return n;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return n;
      }
      entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.isDirectory() ? -1 : 1));
      for (const e of entries) {
        if (isWsSecret(e.name)) continue;
        if (count >= max) {
          truncated = true;
          break;
        }
        const full = path.join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isSymbolicLink()) {
          const t = realOrNull(full);
          if (!t || !within(root, t)) continue; // links out of the project are invisible
        }
        let st;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        count++;
        if (st.isDirectory()) {
          const child = skipHeavy && HEAVY_DIRS.has(e.name) ? { name: e.name, path: full, isDirectory: true, type: 'directory', children: [], collapsed: true } : node(full, r, depth + 1);
          n.children.push(child);
        } else if (st.isFile()) {
          files.push({ rel: r, abs: full, size: st.size, mtimeMs: st.mtimeMs });
          n.children.push({ name: e.name, path: full, isDirectory: false, type: 'file', extension: path.extname(e.name).slice(1), size: st.size });
        }
      }
      return n;
    };
    const tree = node(root, '', 0);
    return { tree, files, truncated };
  }

  // ── files ──
  function tree(p) {
    assertOn();
    const r = resolve(p);
    if (!fs.statSync(r.abs).isDirectory()) throw new Error('That is a file, not a folder.');
    const { tree: t, truncated } = walk(r.abs);
    return { ...t, truncated, project: r.project.path };
  }

  function read(p, { offset = 0 } = {}) {
    assertOn();
    const r = resolve(p, { allowRoot: false });
    if (!fs.statSync(r.abs).isFile()) throw new Error('That is a folder, not a file.');
    const c = chunkOf(r.abs, path.basename(r.abs), { offset });
    if (c.encoding === 'utf8') {
      const red = redactSecrets(c.data);
      return { ...c, data: red.text, content: red.text, redacted: red.redacted, path: r.abs, hash: sha1(fs.readFileSync(r.abs)) };
    }
    return { ...c, path: r.abs };
  }

  function write(p, { content, encoding = 'utf8', expectHash } = {}) {
    assertOn();
    if (typeof content !== 'string') throw new Error('content is required.');
    const r = resolve(p, { mustExist: false, allowRoot: false });
    assertNoLinks(r.project, r.abs);
    if (encoding === 'utf8' && content.includes(REDACTED)) throw new Error('This file had secrets hidden from KinglyVault. Edit it on your computer instead, so they are not lost.');
    const buf = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
    if (buf.length > WS_LIMITS.writeMaxBytes) throw new Error(`That file is too big to save from KinglyVault (limit ${WS_LIMITS.writeMaxBytes / 1024 / 1024} MB).`);
    if (fs.existsSync(r.abs)) {
      if (!fs.statSync(r.abs).isFile()) throw new Error('A folder already has that name.');
      if (expectHash && sha1(fs.readFileSync(r.abs)) !== expectHash) throw new Error('This file changed on your InfiniBot since you opened it. Reload it first.');
    }
    fs.mkdirSync(path.dirname(r.abs), { recursive: true });
    const tmp = path.join(path.dirname(r.abs), `.kvw-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(tmp, buf, { flag: 'wx' });
    fs.renameSync(tmp, r.abs);
    return { path: r.abs, size: buf.length, hash: sha1(buf) };
  }

  function mkdir(p) {
    assertOn();
    const r = resolve(p, { mustExist: false, allowRoot: false });
    assertNoLinks(r.project, r.abs);
    fs.mkdirSync(r.abs, { recursive: true });
    return { path: r.abs };
  }

  function rename(from, to) {
    assertOn();
    const a = resolve(from, { allowRoot: false });
    const b = resolve(to, { mustExist: false, allowRoot: false });
    if (a.project.path !== b.project.path) throw new Error('Files can only move inside the same project.');
    if (fs.existsSync(b.abs)) throw new Error('Something already has that name.');
    assertNoLinks(a.project, a.abs);
    assertNoLinks(b.project, b.abs);
    fs.mkdirSync(path.dirname(b.abs), { recursive: true });
    fs.renameSync(a.abs, b.abs);
    return { from: a.abs, path: b.abs };
  }

  function remove(p) {
    assertOn();
    const r = resolve(p, { allowRoot: false });
    assertNoLinks(r.project, r.abs);
    fs.rmSync(r.abs, { recursive: true, force: false });
    return { deleted: r.abs };
  }

  function search(p, query, { limit = WS_LIMITS.searchMaxHits } = {}) {
    assertOn();
    const q = String(query || '').trim();
    if (q.length < 2) throw new Error('Type at least 2 letters to search.');
    const r = resolve(p);
    const { files } = walk(r.abs);
    const needle = q.toLowerCase();
    const hits = [];
    for (const f of files) {
      if (hits.length >= limit) break;
      if (f.rel.toLowerCase().includes(needle)) hits.push({ path: f.abs, rel: f.rel, line: 0, text: '(file name)' });
      if (f.size > WS_LIMITS.searchMaxFileBytes || !looksText(f.rel)) continue;
      let text;
      try {
        text = fs.readFileSync(f.abs, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && hits.length < limit; i++) {
        if (lines[i].toLowerCase().includes(needle)) hits.push({ path: f.abs, rel: f.rel, line: i + 1, text: redactSecrets(lines[i].slice(0, 240)).text });
      }
    }
    return { query: q, hits, truncated: hits.length >= limit };
  }

  // ── zip export (chunked) ──
  const exportsDir = () => path.join(dataDir, 'exports');
  async function exportZip(p, { exportId, offset = 0 } = {}) {
    assertOn();
    fs.mkdirSync(exportsDir(), { recursive: true, mode: 0o700 });
    // Old exports go after 15 minutes.
    for (const f of fs.readdirSync(exportsDir())) {
      try {
        if (now() - fs.statSync(path.join(exportsDir(), f)).mtimeMs > 15 * 60_000) fs.rmSync(path.join(exportsDir(), f));
      } catch {
        /* raced */
      }
    }
    let file;
    let name = 'project.zip';
    if (exportId) {
      if (!/^exp-[a-z0-9]{6,40}$/.test(String(exportId))) throw new Error('Unknown export.');
      file = path.join(exportsDir(), `${exportId}.zip`);
      if (!fs.existsSync(file)) throw new Error('That export expired. Export again.');
    } else {
      const proj = projectOf(p);
      name = `${proj.name}.zip`;
      const { files } = walk(proj.path, { maxDepth: 20, max: 20_000 });
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      let total = 0;
      for (const f of files) {
        total += f.size;
        if (total > WS_LIMITS.exportMaxBytes) throw new Error(`This project is too big to export from KinglyVault (over ${WS_LIMITS.exportMaxBytes / 1024 / 1024} MB without node_modules).`);
        zip.file(`${path.basename(proj.path)}/${f.rel}`, fs.readFileSync(f.abs));
      }
      const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      exportId = `exp-${now().toString(36)}${randomBytes(4).toString('hex')}`;
      file = path.join(exportsDir(), `${exportId}.zip`);
      fs.writeFileSync(file, buf, { mode: 0o600 });
    }
    const buf = fs.readFileSync(file);
    const start = Math.min(Math.max(0, Math.floor(offset) || 0), buf.length);
    const end = Math.min(buf.length, start + WS_LIMITS.exportChunkBytes);
    const done = end >= buf.length;
    if (done) fs.rmSync(file, { force: true });
    return { exportId, name, size: buf.length, offset: start, nextOffset: done ? null : end, encoding: 'base64', mime: 'application/zip', data: buf.subarray(start, end).toString('base64') };
  }

  // ── preview (static) ──
  function previewFetch(p, rel = '', offset = 0) {
    assertOn();
    const proj = projectOf(p);
    let clean = String(rel || '').split(/[?#]/)[0];
    try {
      clean = decodeURIComponent(clean);
    } catch {
      throw new Error('Bad preview path.');
    }
    clean = clean.replace(/^\/+/, '');
    if (clean.includes('\0') || clean.split('/').some((x) => x === '..')) throw new Error('Bad preview path.');
    let target = path.join(proj.path, clean);
    if (!clean || clean.endsWith('/')) target = path.join(target, 'index.html');
    let r;
    try {
      r = resolve(target);
    } catch {
      // Pretty URLs: /about → /about.html, /about/ → /about/index.html
      r = resolve(fs.existsSync(`${target}.html`) ? `${target}.html` : path.join(target, 'index.html'));
    }
    if (fs.statSync(r.abs).isDirectory()) r = resolve(path.join(r.abs, 'index.html'));
    const c = chunkOf(r.abs, path.basename(r.abs), { offset });
    return { path: r.rel, mime: c.mime, size: c.size, offset: c.offset, nextOffset: c.nextOffset, encoding: 'base64', data: c.encoding === 'utf8' ? Buffer.from(c.data, 'utf8').toString('base64') : c.data };
  }

  // ── snapshots (accept / reject AI changes) ──
  const snapRoot = (proj) => path.join(dataDir, 'snapshots', createHash('sha256').update(proj.path).digest('hex').slice(0, 16));
  function snapshotCreate(p, { label = 'Checkpoint', reason = 'manual' } = {}) {
    assertOn();
    const proj = projectOf(p);
    const id = `snap-${now().toString(36)}${randomBytes(3).toString('hex')}`;
    const dir = path.join(snapRoot(proj), id);
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true, mode: 0o700 });
    const { files } = walk(proj.path, { maxDepth: 20, max: WS_LIMITS.snapshotMaxFiles });
    const manifest = [];
    let total = 0;
    for (const f of files) {
      if (f.size > WS_LIMITS.snapshotMaxFileBytes || total + f.size > WS_LIMITS.snapshotMaxTotalBytes) {
        manifest.push({ rel: f.rel, size: f.size, hash: null, skipped: true });
        continue;
      }
      const buf = fs.readFileSync(f.abs);
      total += buf.length;
      const dest = path.join(dir, 'files', f.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf, { mode: 0o600 });
      manifest.push({ rel: f.rel, size: f.size, hash: sha1(buf) });
    }
    const meta = { id, label: String(label).slice(0, 120), reason, project: proj.path, createdAt: new Date(now()).toISOString(), files: manifest };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta), { mode: 0o600 });
    // Keep the newest N.
    const all = snapshotIds(proj);
    for (const old of all.slice(WS_LIMITS.snapshotsKept)) fs.rmSync(path.join(snapRoot(proj), old), { recursive: true, force: true });
    return { id, label: meta.label, createdAt: meta.createdAt, files: manifest.length };
  }
  function snapshotIds(proj) {
    try {
      return fs
        .readdirSync(snapRoot(proj))
        .filter((x) => /^snap-[a-z0-9]+$/.test(x))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }
  function snapMeta(proj, id) {
    if (!/^snap-[a-z0-9]{4,40}$/.test(String(id))) throw new Error('Unknown checkpoint.');
    try {
      return JSON.parse(fs.readFileSync(path.join(snapRoot(proj), id, 'meta.json'), 'utf8'));
    } catch {
      throw new Error('Unknown checkpoint.');
    }
  }
  function snapshotList(p) {
    const proj = projectOf(p);
    return {
      snapshots: snapshotIds(proj).map((id) => {
        const m = snapMeta(proj, id);
        return { id, label: m.label, reason: m.reason, createdAt: m.createdAt, files: m.files.length };
      }),
    };
  }
  /** What changed since a checkpoint: added / modified / deleted + unified diffs. */
  async function snapshotDiff(p, id) {
    assertOn();
    const proj = projectOf(p);
    const meta = snapMeta(proj, id);
    const before = new Map(meta.files.map((f) => [f.rel, f]));
    const { files } = walk(proj.path, { maxDepth: 20, max: WS_LIMITS.snapshotMaxFiles });
    const changes = [];
    const seen = new Set();
    for (const f of files) {
      seen.add(f.rel);
      const b = before.get(f.rel);
      if (!b) changes.push({ rel: f.rel, path: f.abs, status: 'added' });
      else if (b.skipped) continue;
      else if (sha1(fs.readFileSync(f.abs)) !== b.hash) changes.push({ rel: f.rel, path: f.abs, status: 'modified' });
    }
    for (const [rel, b] of before) if (!seen.has(rel) && !b.skipped) changes.push({ rel, path: path.join(proj.path, rel), status: 'deleted' });
    let budget = WS_LIMITS.diffMaxChars;
    const empty = path.join(dataDir, 'empty');
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(empty)) fs.writeFileSync(empty, '');
    for (const c of changes) {
      if (budget <= 0 || !looksText(c.rel)) continue;
      const a = c.status === 'added' ? empty : path.join(snapRoot(proj), id, 'files', c.rel);
      const b = c.status === 'deleted' ? empty : c.abs || c.path;
      const out = await run('git', ['diff', '--no-index', '--no-color', '-U3', '--', a, b], { cwd: dataDir, timeoutMs: 15_000 }).catch((e) => ({ stdout: e.stdout || '' }));
      let text = String(out.stdout || '').split('\n').slice(4).join('\n'); // drop the temp-path header lines
      text = redactSecrets(text).text.slice(0, Math.min(budget, 40_000));
      budget -= text.length;
      c.diff = text;
    }
    return { id, label: meta.label, createdAt: meta.createdAt, changes };
  }
  /** Undo (paths = only those) changes since a checkpoint. */
  function snapshotRevert(p, id, paths) {
    assertOn();
    const proj = projectOf(p);
    const meta = snapMeta(proj, id);
    const pick = Array.isArray(paths) && paths.length ? new Set(paths.map((x) => (path.isAbsolute(x) ? path.relative(proj.path, x) : x).split(path.sep).join('/'))) : null;
    const before = new Map(meta.files.map((f) => [f.rel, f]));
    const { files } = walk(proj.path, { maxDepth: 20, max: WS_LIMITS.snapshotMaxFiles });
    const reverted = [];
    for (const f of files) {
      if (pick && !pick.has(f.rel)) continue;
      if (!before.has(f.rel)) {
        const r = resolve(f.abs, { allowRoot: false });
        assertNoLinks(proj, r.abs);
        fs.rmSync(r.abs, { force: true });
        reverted.push({ rel: f.rel, action: 'removed' });
      }
    }
    for (const [rel, b] of before) {
      if (b.skipped || (pick && !pick.has(rel))) continue;
      const src = path.join(snapRoot(proj), id, 'files', rel);
      const dst = path.join(proj.path, rel);
      const cur = fs.existsSync(dst) ? sha1(fs.readFileSync(dst)) : null;
      if (cur === b.hash) continue;
      const r = resolve(dst, { mustExist: false, allowRoot: false });
      assertNoLinks(proj, r.abs);
      fs.mkdirSync(path.dirname(r.abs), { recursive: true });
      fs.copyFileSync(src, r.abs);
      reverted.push({ rel, action: cur ? 'restored' : 'recreated' });
    }
    return { id, reverted };
  }

  // ── git ──
  async function git(p, op, { message } = {}) {
    assertOn();
    const proj = projectOf(p);
    const g = (args, t = 20_000) => run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd: proj.path, timeoutMs: t, env: gitEnv() });
    const isRepo = fs.existsSync(path.join(proj.path, '.git'));
    if (op === 'status') {
      if (!isRepo) return { repo: false };
      const st = await g(['status', '--porcelain=v1', '-b']);
      const lines = st.stdout.split('\n').filter(Boolean);
      const branch = (lines[0] || '').replace(/^## /, '');
      const changes = lines.slice(1).map((l) => ({ code: l.slice(0, 2), file: l.slice(3) })).filter((c) => !c.file.split('/').some((x) => isWsSecret(x)));
      return { repo: true, branch, changes };
    }
    if (op === 'log') {
      if (!isRepo) return { repo: false, commits: [] };
      const lg = await g(['log', '-n', '20', '--pretty=format:%h%x09%an%x09%ad%x09%s', '--date=iso']).catch(() => ({ stdout: '' }));
      return { repo: true, commits: lg.stdout.split('\n').filter(Boolean).map((l) => { const [hash, author, date, subject] = l.split('\t'); return { hash, author, date, subject: redactSecrets(subject || '').text }; }) };
    }
    if (op === 'init') {
      if (isRepo) return { repo: true, already: true };
      await g(['init', '-q']);
      const ig = path.join(proj.path, '.gitignore');
      if (!fs.existsSync(ig)) fs.writeFileSync(ig, 'node_modules/\n.env\n.env.*\ndist/\n.DS_Store\n');
      return { repo: true };
    }
    if (op === 'commit') {
      if (!isRepo) throw new Error('This project is not a git repository yet. Turn on versions first.');
      const msg = String(message || '').trim().slice(0, 300) || 'Update from KinglyVault';
      await g(['add', '-A']);
      const staged = (await g(['diff', '--cached', '--name-only', '-z'])).stdout.split('\0').filter(Boolean);
      const linkOut = (f) => {
        try {
          if (!fs.lstatSync(path.join(proj.path, f)).isSymbolicLink()) return false;
          const t = realOrNull(path.join(proj.path, f));
          return !t || !within(proj.path, t);
        } catch {
          return false;
        }
      };
      // Never commit secrets (even if .gitignore misses them) or links that point outside the project.
      const bad = staged.filter((f) => f.split('/').some((x) => isWsSecret(x)) || linkOut(f));
      if (bad.length) await g(['rm', '--cached', '-q', '--', ...bad]);
      const out = await g(['-c', 'user.name=KinglyVault Workspace', '-c', 'user.email=workspace@kinglyvault.local', 'commit', '-q', '-m', msg]).catch((e) => {
        if (/nothing to commit/i.test(`${e.stdout}${e.stderr}`)) return { stdout: '', nothing: true };
        throw e;
      });
      const head = await g(['rev-parse', '--short', 'HEAD']).catch(() => ({ stdout: '' }));
      return { repo: true, committed: !out.nothing, commit: head.stdout.trim() };
    }
    throw new Error('Unknown git action.');
  }

  // ── exec ──
  async function exec(p, { command, args = [], timeoutSec = WS_LIMITS.execDefaultSec } = {}, { emit = () => {} } = {}) {
    assertOn();
    const proj = projectOf(p);
    const plan = classifyExec(command, args, proj.path);
    const sandbox = deps.sandbox || 'basic';
    // `node` is always THIS Node (its permission model is the fence); older Nodes without it need an OK.
    if (plan.bin === 'node' && !NODE_PERMISSION) plan.nodeFenced = false; // Node < 20: no permission model -> needs an OK
    const fenced = sandbox === 'bwrap' || plan.nodeFenced;
    const needsApproval = plan.risk !== 'safe' || !fenced;
    if (needsApproval) {
      const why = plan.risk === 'install' ? 'installs packages from the internet' : plan.risk === 'network' ? 'uses the internet' : plan.risk === 'deploy' ? 'publishes your project' : 'runs outside a sandbox on this computer';
      await emit([{ type: 'approval', text: `Waiting for your OK: ${plan.display} (${why})`, data: { state: 'pending' } }]);
      const outcome = await deps.requestApproval({
        title: `KinglyVault wants to run: ${plan.display}`.slice(0, 180),
        summary: `In ${proj.name}: this ${why}.`,
        details: `Folder: ${proj.path}\nCommand: ${plan.display}\nTimeout: ${Math.min(timeoutSec, WS_LIMITS.execMaxSec)} s`,
        risk: plan.risk === 'safe' ? 'medium' : 'high',
        onPending: (id) => emit([{ type: 'approval', text: 'Approve it in KinglyVault or in your InfiniBot.', data: { approvalId: id, state: 'pending' } }]),
      });
      await emit([{ type: 'approval', text: outcome === 'approved' ? 'Approved' : `Not run (${outcome})`, data: { state: outcome } }]);
      if (outcome !== 'approved') return { ran: false, approval: outcome, command: plan.display };
    }
    const bin = plan.bin === 'node' ? process.execPath : deps.findBin ? deps.findBin(plan.bin) : plan.bin;
    if (!bin) throw new Error(`${plan.bin} is not installed on this InfiniBot.`);
    const argv = plan.nodeFenced ? [NODE_PERMISSION, `--allow-fs-read=${proj.path}`, `--allow-fs-write=${proj.path}`, ...plan.args] : plan.args;
    const tmpHome = path.join(dataDir, 'exec-home', createHash('sha256').update(proj.path).digest('hex').slice(0, 12));
    fs.mkdirSync(tmpHome, { recursive: true, mode: 0o700 });
    const res = await runCapture(bin, argv, {
      cwd: proj.path,
      timeoutMs: Math.min(Math.max(5, Number(timeoutSec) || WS_LIMITS.execDefaultSec), WS_LIMITS.execMaxSec) * 1000,
      env: execEnv(bin, tmpHome),
      onOutput: (t) => void emit([{ type: 'output', text: redactSecrets(t).text.slice(-2000) }]),
    });
    return { ran: true, command: plan.display, exitCode: res.code, signal: res.signal, timedOut: res.timedOut, sandbox: fenced ? (plan.nodeFenced ? 'node-permission' : sandbox) : 'approved', output: redactSecrets(res.output).text.slice(-WS_LIMITS.execOutputMax) };
  }

  // ── deploy (member's own Netlify, always approved first) ──
  async function deploy(p, { dir = '', siteId, siteName } = {}, { emit = () => {} } = {}) {
    assertOn();
    const proj = projectOf(p);
    const root = dir ? resolve(path.join(proj.path, dir)).abs : proj.path;
    const token = deps.netlifyToken ? deps.netlifyToken() : null;
    if (!token) throw new Error('Connect Netlify in your InfiniBot first (Sites → Connect Netlify). Your token stays on your InfiniBot.');
    await emit([{ type: 'approval', text: 'Waiting for your OK to publish this site', data: { state: 'pending' } }]);
    const outcome = await deps.requestApproval({
      title: `Publish "${proj.name}" to the internet (Netlify)`,
      summary: 'KinglyVault wants to deploy this project with your Netlify account.',
      details: `Folder: ${root}\nSite: ${siteId || siteName || 'new site'}`,
      risk: 'high',
      onPending: (id) => emit([{ type: 'approval', text: 'Approve it in KinglyVault or in your InfiniBot.', data: { approvalId: id, state: 'pending' } }]),
    });
    if (outcome !== 'approved') return { deployed: false, approval: outcome };
    const { files } = walk(root, { maxDepth: 20, max: 5000 });
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    for (const f of files) zip.file(f.rel, fs.readFileSync(f.abs));
    const body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const f = deps.fetch || fetch;
    const api = 'https://api.netlify.com/api/v1';
    const auth = { Authorization: `Bearer ${token}` };
    let site = siteId;
    if (!site) {
      const created = await f(`${api}/sites`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(siteName ? { name: slugify(siteName) } : {}) });
      if (!created.ok) throw new Error(`Netlify refused to create the site (${created.status}).`);
      site = (await created.json()).id;
    }
    const d = await f(`${api}/sites/${encodeURIComponent(site)}/deploys`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/zip' }, body });
    if (!d.ok) throw new Error(`Netlify deploy failed (${d.status}).`);
    const j = await d.json();
    return { deployed: true, siteId: site, deployId: j.id, url: j.ssl_url || j.url || null, state: j.state };
  }

  // ── projects ──
  function list() {
    assertOn();
    return {
      root: projectsRoot,
      sandbox: deps.sandbox || 'basic',
      projects: projects().map((x) => ({ ...x, id: x.path, git: fs.existsSync(path.join(x.path, '.git')), template: readTemplateTag(x.path) })),
    };
  }
  function create({ name, files = [], template } = {}) {
    assertOn();
    const slug = slugify(name);
    fs.mkdirSync(projectsRoot, { recursive: true, mode: 0o700 });
    const base = path.join(realOrNull(projectsRoot), slug);
    let dir = base;
    for (let i = 2; fs.existsSync(dir); i++) dir = `${base}-${i}`;
    fs.mkdirSync(dir, { recursive: false });
    if (!Array.isArray(files)) files = [];
    if (files.length > WS_LIMITS.templateMaxFiles) throw new Error('That template has too many files.');
    const written = [];
    for (const f of files) {
      const rel = String(f?.path || '');
      if (!rel || rel.startsWith('/') || rel.split('/').some((x) => x === '..' || x === '' || isWsSecret(x))) throw new Error(`Template file "${rel}" is not allowed.`);
      written.push(write(path.join(dir, rel), { content: String(f.content ?? ''), encoding: f.encoding === 'base64' ? 'base64' : 'utf8' }).path);
    }
    if (template) fs.writeFileSync(path.join(dir, '.kv-template'), String(template).slice(0, 60));
    return { project: { id: dir, path: dir, name: path.basename(dir), kind: 'default', git: false, template: template || null }, files: written.length };
  }

  // ── AI build (dedicated coder session per project; bypass forced off) ──
  let manager = deps.sessions || null;
  function sessions() {
    if (!manager) {
      manager = new CliSessionManager({
        store: new CliSessionStore({ dir: path.join(dataDir, 'sessions') }),
        resolveFolder: (dir) => {
          try {
            return { ok: true, dir: projectOf(dir).path };
          } catch (e) {
            return { ok: false, reason: e.message };
          }
        },
        isFolderAllowed: (dir) => {
          try {
            projectOf(dir);
            return true;
          } catch {
            return false;
          }
        },
        bypass: () => false,
        spawn: (bin, args, opts) => nodeSpawn(bin, hardenCoderArgs(bin, args), opts),
        ...(deps.findBin ? { findBin: deps.findBin } : {}),
      });
    }
    return manager;
  }
  function sessionFor(proj, backend = 'claude-code') {
    const m = sessions();
    const existing = m.list({}).sessions.find((s) => s.folder === proj.path && s.backend === backend && s.origin === 'kinglyvault-workspace');
    if (existing) return existing;
    return m.create({ backend, folder: proj.path, title: `Workspace · ${proj.name}`, origin: 'kinglyvault-workspace' });
  }
  async function buildSend(p, { message, backend = 'claude-code' } = {}, { emit = () => {} } = {}) {
    assertOn();
    const proj = projectOf(p);
    const text = String(message || '').trim();
    if (!text) throw new Error('Tell the builder what you want.');
    if (!['claude-code', 'codex'].includes(backend)) throw new Error('The workspace builder runs Claude Code or Codex.');
    const snap = snapshotCreate(proj.path, { label: `Before: ${text.slice(0, 80)}`, reason: 'ai-turn' });
    await emit([{ type: 'checkpoint', text: 'Saved a checkpoint so you can undo this change', data: { snapshotId: snap.id } }]);
    const s = sessionFor(proj, backend);
    let partial = '';
    const out = await sessions().send(s.id, buildBrief(proj, text), {
      onText: (t) => {
        partial = t;
        void emit([], t);
      },
      onEvent: (label) => void emit([{ type: 'tool', text: redactSecrets(label).text }], partial || undefined),
    });
    const diff = await snapshotDiff(proj.path, snap.id);
    return { sessionId: s.id, text: redactSecrets(out.text).text, snapshotId: snap.id, changes: diff.changes.map(({ diff: _d, ...c }) => c) };
  }
  function buildHistory(p) {
    const proj = projectOf(p);
    const s = sessions().list({}).sessions.find((x) => x.folder === proj.path && x.origin === 'kinglyvault-workspace');
    if (!s) return { session: null, history: [] };
    const h = sessions().history(s.id, 120);
    let history = h.history.map((e) => ({ ...e, text: redactSecrets(unbrief(String(e.text ?? '').slice(0, 6000))).text }));
    while (history.length > 1 && JSON.stringify(history).length > 50_000) history = history.slice(1);
    return { session: h.session, history };
  }
  function buildStop(p) {
    const proj = projectOf(p);
    const s = sessions().list({}).sessions.find((x) => x.folder === proj.path && x.origin === 'kinglyvault-workspace');
    return s ? sessions().stop(s.id) : { stopped: false };
  }

  return {
    projects,
    resolve,
    list,
    create,
    tree,
    read,
    write,
    mkdir,
    rename,
    remove,
    search,
    exportZip,
    previewFetch,
    snapshotCreate,
    snapshotList,
    snapshotDiff,
    snapshotRevert,
    git,
    exec,
    deploy,
    buildSend,
    buildHistory,
    buildStop,
  };
}

function readTemplateTag(dir) {
  try {
    return fs.readFileSync(path.join(dir, '.kv-template'), 'utf8').trim().slice(0, 60) || null;
  } catch {
    return null;
  }
}

const BRIEF_MARK = '\n\n--- What the member asked for ---\n';
/** The rules every AI build turn runs under (the member's words follow). */
export function buildBrief(proj, text) {
  return [
    `You are the KinglyVault website builder working in this project folder: ${proj.path}`,
    'Rules:',
    '- Only create or edit files inside this folder. Never touch anything outside it.',
    '- Do not install packages, do not use the internet, do not deploy or publish anything.',
    '- If the project truly needs an install or a build step, finish what you can and say at the end which command the member should run (for example "npm install").',
    '- Never create or edit .env files, keys or secrets.',
    '- Keep plain static sites plain: index.html + styles.css + script.js, no build step, unless package.json already exists.',
    '- Link files with relative paths (styles.css, img/logo.png), never paths that start with "/".',
    '- Make it mobile-friendly. No emoji in the UI; use inline SVG icons.',
    '- When done, reply in 2-4 short, simple sentences: what you changed and what to look at in the preview.',
    BRIEF_MARK.trim(),
    text,
  ].join('\n');
}
function unbrief(text) {
  const i = text.indexOf(BRIEF_MARK.trim());
  return i >= 0 ? text.slice(i + BRIEF_MARK.trim().length).trim() : text;
}

/** Claude Code turns: no web, no shell (file edits only, inside the folder). */
export function hardenCoderArgs(bin, args) {
  if (!/(^|[\\/])claude(\.exe|\.cmd)?$/i.test(String(bin))) return args;
  const out = args.filter((a) => a !== '--dangerously-skip-permissions');
  if (!out.includes('--permission-mode')) out.unshift('--permission-mode', 'acceptEdits');
  out.unshift('--disallowedTools', 'Bash', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit', 'KillShell', 'BashOutput');
  return out;
}

/** This Node's permission-model flag: `--permission` (Node 22+), `--experimental-permission` (Node 20/21), or null. */
export function nodePermissionFlag(flags = process.allowedNodeEnvironmentFlags) {
  if (flags?.has?.('--permission')) return '--permission';
  if (flags?.has?.('--experimental-permission')) return '--experimental-permission';
  return null;
}
const NODE_PERMISSION = nodePermissionFlag();
const SHELLY = /[;&|`$<>(){}\n\r*?!~]/;
/** What a command would do. risk: safe | install | network | deploy. Throws on anything not allowed. */
export function classifyExec(command, args, projectDir) {
  const cmd = String(command || '').trim();
  const allowed = ['npm', 'pnpm', 'yarn', 'npx', 'node', 'python3', 'python', 'bun'];
  if (!allowed.includes(cmd)) throw new Error(`KinglyVault can run ${allowed.join(', ')} here, not "${cmd}".`);
  if (!Array.isArray(args) || args.length > 20) throw new Error('Too many arguments.');
  const a = args.map((x) => String(x));
  for (const x of a) {
    if (x.length > 200 || x.includes('\0') || SHELLY.test(x)) throw new Error(`Argument "${x.slice(0, 40)}" is not allowed.`);
    if (x.split(/[\\/=]/).some((part) => part === '..')) throw new Error('Arguments cannot point outside the project.');
    if (path.isAbsolute(x) && !within(projectDir, path.resolve(x))) throw new Error('Arguments cannot point outside the project.');
    const base = path.basename(x);
    if (isWsSecret(base)) throw new Error('That file is private.');
  }
  const display = [cmd, ...a].join(' ');
  const sub = (a[0] || '').toLowerCase();
  let risk = 'safe';
  let nodeFenced = false;
  if (cmd === 'npx') risk = /^(netlify|vercel|wrangler|surge|firebase|gh-pages)$/.test(sub) ? 'deploy' : 'install';
  else if (['npm', 'pnpm', 'yarn', 'bun'].includes(cmd)) {
    if (!a.length && cmd === 'yarn') risk = 'install';
    else if (['install', 'i', 'ci', 'add', 'update', 'up', 'upgrade', 'uninstall', 'remove', 'rm', 'un', 'dlx', 'create', 'init', 'exec', 'x', 'publish', 'login', 'link'].includes(sub)) risk = sub === 'publish' ? 'deploy' : 'install';
    else if (sub === 'run' && /^(deploy|publish|release)/i.test(a[1] || '')) risk = 'deploy';
    else if (!['run', 'test', 't', 'start', 'build'].includes(sub)) throw new Error(`"${display}" is not something KinglyVault runs. Try npm run <script>, npm test or npm install.`);
  } else if (cmd === 'node') {
    if (!a.length || a[0].startsWith('-')) throw new Error('Run a script file: node <file.js>.');
    nodeFenced = true;
  } else if (cmd === 'python3' || cmd === 'python') {
    if (sub === '-m' && /^pip/.test(a[1] || '')) risk = 'install';
    else if (!a.length || a[0].startsWith('-')) throw new Error('Run a script file: python3 <file.py>.');
  }
  return { bin: cmd, args: a, display, risk, nodeFenced };
}

function gitEnv() {
  return { PATH: process.env.PATH || '/usr/bin:/bin', HOME: os.tmpdir(), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LANG: 'C' };
}

/** Scrubbed env: no InfiniBot / cloud / API secrets from the gateway process. */
export function execEnv(bin, home) {
  const binDir = path.dirname(String(bin));
  const keep = ['LANG', 'LC_ALL', 'TZ', 'TERM'];
  const env = { PATH: [binDir, '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, TMPDIR: path.join(home, 'tmp'), npm_config_cache: path.join(home, 'npm-cache'), npm_config_update_notifier: 'false', CI: '1', NO_COLOR: '1' };
  fs.mkdirSync(env.TMPDIR, { recursive: true });
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function run(bin, args, { cwd, timeoutMs = 20_000, env } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: env || process.env, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Runs in its own process group so a timeout kills every child it started. */
export function runCapture(bin, args, { cwd, timeoutMs, env, onOutput = () => {}, spawn = nodeSpawn } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let lastEmit = 0;
    const child = spawn(bin, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const add = (c) => {
      output = `${output}${c}`.slice(-WS_LIMITS.execOutputMax * 2);
      if (Date.now() - lastEmit > 700) {
        lastEmit = Date.now();
        onOutput(output);
      }
    };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, signal: null, timedOut, output: `${output}\n${e.message}` });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      // Anything it left behind in its group goes too.
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
      resolve({ code, signal, timedOut, output: timedOut ? `${output}\n[stopped after ${Math.round(timeoutMs / 1000)} s]` : output });
    });
  });
}

/** 'bwrap' when an unprivileged bubblewrap sandbox works here, else 'basic'. */
export function probeSandbox() {
  try {
    const r = spawnSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--die-with-parent', 'true'], { timeout: 5000, stdio: 'ignore' });
    return r.status === 0 ? 'bwrap' : 'basic';
  } catch {
    return 'basic';
  }
}

/** Approvals through the gateway's unified registry (Telegram + InfiniBot UI + KV approvals panel). */
export function gatewayApprovals(gw, { waitMs = WS_LIMITS.approvalWaitMs } = {}) {
  return async ({ title, summary, details, risk, onPending }) => {
    const rec = await gw.request('approvals.request', { source: 'custom', title, summary, details, risk, options: ['approve', 'deny'], timeoutSec: Math.round(waitMs / 1000), requester: 'KinglyVault Workspace' });
    const id = rec?.id;
    if (!id) return 'denied';
    await onPending?.(id);
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const r = await gw.request('approvals.wait', { id, waitSec: 30 }).catch(() => null);
      const st = r?.status;
      if (st === 'approved') return 'approved';
      if (st === 'denied' || st === 'redirected' || st === 'expired' || st === 'cancelled') return st === 'expired' ? 'expired' : 'denied';
    }
    return 'expired';
  };
}

/** Netlify token the member connected in InfiniBot (never leaves this machine). */
export function readNetlifyToken(stateDir) {
  if (process.env.NETLIFY_AUTH_TOKEN) return process.env.NETLIFY_AUTH_TOKEN;
  for (const f of [path.join(stateDir, 'landing-pages', 'netlify.json'), path.join(stateDir, 'secrets', 'netlify.json')]) {
    try {
      const t = JSON.parse(fs.readFileSync(f, 'utf8'))?.token;
      if (t) return t;
    } catch {
      /* next */
    }
  }
  return null;
}

/** Dispatch for relay-client.mjs. `granted` re-checks write for git init/commit. */
export async function runWorkspaceAction(action, params, { space, emit = () => {}, granted = new Set() }) {
  const p = params || {};
  switch (action) {
    case 'ws.projects.list':
      return space.list();
    case 'ws.projects.create':
      return space.create({ name: p.name, files: p.files, template: p.template });
    case 'ws.tree':
      return space.tree(p.path);
    case 'ws.read':
      return space.read(p.path, { offset: Number(p.offset) || 0 });
    case 'ws.search':
      return space.search(p.path, p.query);
    case 'ws.export':
      return space.exportZip(p.path, { exportId: p.exportId, offset: Number(p.offset) || 0 });
    case 'ws.write':
      return space.write(p.path, { content: p.content, encoding: p.encoding, expectHash: p.expectHash });
    case 'ws.mkdir':
      return space.mkdir(p.path);
    case 'ws.rename':
      return space.rename(p.from, p.to);
    case 'ws.delete':
      return space.remove(p.path);
    case 'ws.git':
      if ((p.op === 'init' || p.op === 'commit') && !granted.has('workspace.write')) throw new Error('Saving versions needs the "edit files" permission.');
      return space.git(p.path, p.op, { message: p.message });
    case 'ws.snapshot.list':
      return space.snapshotList(p.path);
    case 'ws.snapshot.diff':
      return space.snapshotDiff(p.path, p.id);
    case 'ws.snapshot.create':
      return space.snapshotCreate(p.path, { label: p.label });
    case 'ws.snapshot.revert':
      return space.snapshotRevert(p.path, p.id, p.paths);
    case 'ws.build.history':
      return space.buildHistory(p.path);
    case 'ws.build.send':
      return space.buildSend(p.path, { message: p.message, backend: p.backend }, { emit });
    case 'ws.build.stop':
      return space.buildStop(p.path);
    case 'ws.preview.fetch':
      return space.previewFetch(p.path, p.file, Number(p.offset) || 0);
    case 'ws.exec':
      return space.exec(p.path, { command: p.command, args: p.args, timeoutSec: p.timeoutSec }, { emit });
    case 'ws.deploy':
      return space.deploy(p.path, { dir: p.dir, siteId: p.siteId, siteName: p.siteName }, { emit });
    default:
      throw new Error(`Unsupported action ${action}`);
  }
}
