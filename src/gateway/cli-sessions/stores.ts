/**
 * Where each coding CLI keeps its sessions, and cheap per-file readers.
 * Everything here is READ-ONLY: files are opened "r", SQLite databases with
 * `readonly: true`; nothing is ever written to a CLI's store.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { CliChatBackend } from "./types.js";

export type CliStoreRoots = {
  /** ~/.claude (CLAUDE_CONFIG_DIR) */
  claude: string;
  /** ~/.codex (CODEX_HOME) */
  codex: string;
  /** ~/.gemini */
  gemini: string;
  /** ~/.grok (GROK_HOME) */
  grok: string;
  /** ~/.local/share/opencode (XDG_DATA_HOME/opencode) */
  opencode: string;
};

export function resolveCliStoreRoots(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): CliStoreRoots {
  const pick = (v: string | undefined, fallback: string) => (v && v.trim() ? v.trim() : fallback);
  return {
    claude: pick(env.CLAUDE_CONFIG_DIR, path.join(home, ".claude")),
    codex: pick(env.CODEX_HOME, path.join(home, ".codex")),
    gemini: path.join(pick(env.GEMINI_CLI_HOME, home), ".gemini"),
    grok: pick(env.GROK_HOME, path.join(home, ".grok")),
    opencode: path.join(pick(env.XDG_DATA_HOME, path.join(home, ".local", "share")), "opencode"),
  };
}

export type StoreFile = {
  backend: CliChatBackend;
  file: string;
  size: number;
  mtimeMs: number;
  dir: string;
};

function statFile(file: string): fs.Stats | null {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function readdir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Top-level `<project>/<uuid>.jsonl` (subagent sidechains live deeper and are skipped, like /resume). */
export function listClaudeFiles(roots: CliStoreRoots): StoreFile[] {
  const base = path.join(roots.claude, "projects");
  const out: StoreFile[] = [];
  for (const d of readdir(base)) {
    if (!d.isDirectory()) continue;
    const dir = path.join(base, d.name);
    for (const f of readdir(dir)) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      if (!UUIDISH.test(f.name.slice(0, -6))) continue;
      const file = path.join(dir, f.name);
      const st = statFile(file);
      if (st && st.size > 0)
        out.push({ backend: "claude-code", file, size: st.size, mtimeMs: st.mtimeMs, dir });
    }
  }
  return out;
}

/** `sessions/YYYY/MM/DD/rollout-*.jsonl` */
export function listCodexFiles(roots: CliStoreRoots): StoreFile[] {
  const base = path.join(roots.codex, "sessions");
  const out: StoreFile[] = [];
  const walk = (dir: string, depth: number) => {
    for (const d of readdir(dir)) {
      const p = path.join(dir, d.name);
      if (d.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (d.isFile() && d.name.startsWith("rollout-") && d.name.endsWith(".jsonl")) {
        const st = statFile(p);
        if (st && st.size > 0)
          out.push({ backend: "codex", file: p, size: st.size, mtimeMs: st.mtimeMs, dir });
      }
    }
  };
  walk(base, 0);
  return out;
}

/** Codex session id from a rollout file name (`rollout-<date>-<uuid>.jsonl`). */
export function codexIdFromFile(file: string): string | undefined {
  const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(
    path.basename(file),
  );
  return m?.[1];
}

/** `~/.codex/session_index.jsonl`: thread names set by /rename or auto-titling. */
export function readCodexTitles(roots: CliStoreRoots): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const raw = fs.readFileSync(path.join(roots.codex, "session_index.jsonl"), "utf-8");
    for (const line of raw.split("\n")) {
      try {
        const o = JSON.parse(line) as { id?: string; thread_name?: string };
        if (o.id && o.thread_name) out.set(o.id, o.thread_name);
      } catch {
        /* skip */
      }
    }
  } catch {
    /* none */
  }
  return out;
}

/** `tmp/<project>/chats/session-*.json(l)` */
export function listGeminiFiles(roots: CliStoreRoots): StoreFile[] {
  const base = path.join(roots.gemini, "tmp");
  const out: StoreFile[] = [];
  for (const d of readdir(base)) {
    if (!d.isDirectory() || d.name === "bin") continue;
    const dir = path.join(base, d.name, "chats");
    for (const f of readdir(dir)) {
      if (!f.isFile() || !/^session-.*\.jsonl?$/.test(f.name)) continue;
      const file = path.join(dir, f.name);
      const st = statFile(file);
      if (st && st.size > 0)
        out.push({ backend: "gemini", file, size: st.size, mtimeMs: st.mtimeMs, dir });
    }
  }
  return out;
}

/**
 * Gemini project folder → cwd: `.project_root` file, the `projects.json`
 * slug map, or a sha256(cwd) hash dir matched against known folders.
 */
export function geminiProjectCwd(
  roots: CliStoreRoots,
  projectDir: string,
  knownCwds: Iterable<string>,
): string | undefined {
  try {
    const p = fs.readFileSync(path.join(projectDir, ".project_root"), "utf-8").trim();
    if (p) return p;
  } catch {
    /* fall through */
  }
  const name = path.basename(projectDir);
  let projects: Record<string, string> = {};
  try {
    projects =
      (
        JSON.parse(fs.readFileSync(path.join(roots.gemini, "projects.json"), "utf-8")) as {
          projects?: Record<string, string>;
        }
      ).projects ?? {};
  } catch {
    /* none */
  }
  for (const [cwd, slug] of Object.entries(projects)) if (slug === name) return cwd;
  if (/^[0-9a-f]{64}$/.test(name)) {
    for (const cwd of [...Object.keys(projects), ...knownCwds]) {
      if (createHash("sha256").update(cwd).digest("hex") === name) return cwd;
    }
  }
  return undefined;
}

/** `sessions/<encoded-cwd>/<id>/updates.jsonl` (+ summary.json). */
export function listGrokSessionDirs(
  roots: CliStoreRoots,
): Array<{ dir: string; id: string; cwd?: string; mtimeMs: number; size: number }> {
  const base = path.join(roots.grok, "sessions");
  const out: Array<{ dir: string; id: string; cwd?: string; mtimeMs: number; size: number }> = [];
  for (const g of readdir(base)) {
    if (!g.isDirectory()) continue;
    const groupDir = path.join(base, g.name);
    let cwd: string | undefined;
    try {
      cwd = fs.readFileSync(path.join(groupDir, ".cwd"), "utf-8").trim() || undefined;
    } catch {
      try {
        const decoded = decodeURIComponent(g.name);
        if (decoded.startsWith("/") || /^[A-Za-z]:[\\/]/.test(decoded)) cwd = decoded;
      } catch {
        /* undecodable */
      }
    }
    for (const s of readdir(groupDir)) {
      if (!s.isDirectory()) continue;
      const dir = path.join(groupDir, s.name);
      const upd = statFile(path.join(dir, "updates.jsonl"));
      const sum = statFile(path.join(dir, "summary.json"));
      if (!upd && !sum) continue;
      out.push({
        dir,
        id: s.name,
        cwd,
        mtimeMs: Math.max(upd?.mtimeMs ?? 0, sum?.mtimeMs ?? 0),
        size: upd?.size ?? 0,
      });
    }
  }
  return out;
}

export function opencodeDbPath(roots: CliStoreRoots): string {
  return path.join(roots.opencode, "opencode.db");
}

/** Read `len` bytes at `start` (clamped) as utf-8. */
export function readRange(file: string, start: number, len: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, len));
    const n = fs.readSync(fd, buf, 0, buf.length, Math.max(0, start));
    return buf.subarray(0, n).toString("utf-8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Feed complete lines from `file` (from byte `start`) to `onLine`, stopping
 * early when it returns true or after `maxBytes`. Returns the byte offset just
 * past the last complete line consumed.
 */
export function forEachLine(
  file: string,
  start: number,
  onLine: (line: string) => boolean | void,
  maxBytes = Number.POSITIVE_INFINITY,
): number {
  const fd = fs.openSync(file, "r");
  // Start small (most early exits need only the first lines), grow to 1 MiB.
  let CHUNK = 64 << 10;
  let buf = Buffer.alloc(CHUNK);
  let pos = start;
  let consumed = start;
  let carry: Buffer[] = [];
  let carryLen = 0;
  try {
    while (pos - start < maxBytes) {
      const n = fs.readSync(fd, buf, 0, CHUNK, pos);
      if (n <= 0) break;
      pos += n;
      let from = 0;
      for (;;) {
        const nl = buf.indexOf(10, from);
        if (nl === -1 || nl >= n) break;
        const piece = buf.subarray(from, nl);
        const lineBuf = carryLen ? Buffer.concat([...carry, piece]) : piece;
        consumed += carryLen + piece.length + 1;
        carry = [];
        carryLen = 0;
        from = nl + 1;
        if (onLine(lineBuf.toString("utf-8")) === true) return consumed;
      }
      if (from < n) {
        carry.push(Buffer.from(buf.subarray(from, n)));
        carryLen += n - from;
      }
      if (CHUNK < 1 << 20) {
        CHUNK *= 4;
        buf = Buffer.alloc(CHUNK);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return consumed;
}

/** Last `bytes` of a file as whole lines (the partial first line dropped). */
export function tailLines(file: string, size: number, bytes: number): string[] {
  const start = Math.max(0, size - bytes);
  const raw = readRange(file, start, size - start);
  const lines = raw.split("\n");
  if (start > 0) lines.shift();
  return lines;
}
