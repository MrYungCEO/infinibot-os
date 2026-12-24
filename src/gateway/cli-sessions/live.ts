/**
 * Which CLI sessions are open right now: Claude Code's own live-session
 * files (`~/.claude/sessions/<pid>.json`, written by every running claude),
 * plus a /proc scan of running codex / gemini / grok / opencode processes
 * (session ids on their command line, store files they hold open, cwd).
 * Linux-only for the /proc part; elsewhere only the Claude files count.
 */

import fs from "node:fs";
import path from "node:path";

import type { CliStoreRoots } from "./stores.js";
import type { CliChatBackend } from "./types.js";

export type ClaudeLive = {
  pid: number;
  sessionId: string;
  cwd?: string;
  status?: string;
  tmux?: string;
  name?: string;
  kind?: string;
};

export type LiveProcesses = {
  claude: Map<string, ClaudeLive>;
  /** Session ids (from argv) per backend. */
  ids: Map<CliChatBackend, Set<string>>;
  /** Store files held open, per backend. */
  files: Map<CliChatBackend, Set<string>>;
  /** Working folders of running CLI processes (for "recent + same folder" matches). */
  cwds: Map<CliChatBackend, Set<string>>;
};

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readClaudeLive(roots: CliStoreRoots): Map<string, ClaudeLive> {
  const out = new Map<string, ClaudeLive>();
  const dir = path.join(roots.claude, "sessions");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, n), "utf-8")) as Record<string, unknown>;
      const pid = Number(o.pid);
      const sessionId = typeof o.sessionId === "string" ? o.sessionId : "";
      if (!sessionId || !Number.isFinite(pid) || !alive(pid)) continue;
      out.set(sessionId, {
        pid,
        sessionId,
        cwd: typeof o.cwd === "string" ? o.cwd : undefined,
        status: typeof o.status === "string" ? o.status : undefined,
        tmux: typeof o.tmux === "string" ? o.tmux : undefined,
        name: typeof o.name === "string" ? o.name : undefined,
        kind: typeof o.kind === "string" ? o.kind : undefined,
      });
    } catch {
      /* half-written / unreadable */
    }
  }
  return out;
}

const BIN_BACKEND: Record<string, CliChatBackend> = {
  codex: "codex",
  gemini: "gemini",
  grok: "grok",
  opencode: "opencode",
};

/** Backend a process command line belongs to (argv0, or the script node runs). */
export function backendOfArgv(argv: string[]): CliChatBackend | null {
  for (const a of argv.slice(0, 2)) {
    const base = path.basename(a).replace(/\.(js|mjs|cjs|exe)$/i, "");
    if (BIN_BACKEND[base]) return BIN_BACKEND[base];
  }
  return null;
}

/** Session ids passed on a CLI's command line (`resume <id>`, `--resume <id>`, `-r <id>`, `--session <id>`, `-s <id>`). */
export function sessionIdsFromArgv(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length - 1; i++) {
    if (/^(resume|--resume|-r|--session|-s|--session-id)$/.test(argv[i])) {
      const v = argv[i + 1];
      if (v && !v.startsWith("-") && /^[\w-]{6,}$/.test(v)) out.push(v);
    }
  }
  return out;
}

export function scanLiveProcesses(roots: CliStoreRoots): LiveProcesses {
  const res: LiveProcesses = {
    claude: readClaudeLive(roots),
    ids: new Map(),
    files: new Map(),
    cwds: new Map(),
  };
  if (process.platform !== "linux") return res;
  const storeDirs = [roots.codex, roots.gemini, roots.grok, roots.opencode];
  let pids: string[] = [];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return res;
  }
  const add = (m: Map<CliChatBackend, Set<string>>, b: CliChatBackend, v: string) => {
    let set = m.get(b);
    if (!set) m.set(b, (set = new Set()));
    set.add(v);
  };
  for (const pid of pids) {
    let argv: string[];
    try {
      argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0").filter(Boolean);
    } catch {
      continue;
    }
    const backend = backendOfArgv(argv);
    if (!backend) continue;
    for (const id of sessionIdsFromArgv(argv)) add(res.ids, backend, id);
    try {
      add(res.cwds, backend, fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch {
      /* gone / not ours */
    }
    let fds: string[] = [];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      let target: string;
      try {
        target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue;
      }
      if (storeDirs.some((d) => target.startsWith(d + path.sep))) add(res.files, backend, target);
    }
  }
  return res;
}
