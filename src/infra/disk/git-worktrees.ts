/**
 * Small, synchronous git helpers for the disk janitor + run worktree tracking.
 *
 * Every call has a timeout and a scrubbed env (no inherited GIT_DIR /
 * GIT_WORK_TREE, which would silently point git at the wrong repo when the
 * caller itself runs inside a git hook or worktree).
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

export type GitRunner = (args: string[], opts?: { cwd?: string; timeoutMs?: number }) => string;

export const runGitSync: GitRunner = (args, opts = {}) => {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[k];
  return execFileSync("git", args, {
    cwd: opts.cwd,
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 20_000,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 64 * 1024 * 1024,
  });
};

export interface WorktreeEntry {
  path: string;
  head?: string;
  /** Short branch name ("feat/x"); undefined when detached. */
  branch?: string;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  bare: boolean;
  /** First entry of `git worktree list` = the main checkout. */
  isMain: boolean;
}

export function parseWorktreePorcelain(out: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let cur: WorktreeEntry | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = {
        path: line.slice("worktree ".length).trim(),
        detached: false,
        locked: false,
        prunable: false,
        bare: false,
        isMain: entries.length === 0,
      };
      entries.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("HEAD ")) cur.head = line.slice(5).trim();
    else if (line.startsWith("branch "))
      cur.branch = line
        .slice(7)
        .trim()
        .replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.detached = true;
    else if (line === "bare") cur.bare = true;
    else if (line === "locked" || line.startsWith("locked ")) cur.locked = true;
    else if (line === "prunable" || line.startsWith("prunable ")) cur.prunable = true;
  }
  return entries;
}

export function listWorktrees(repo: string, git: GitRunner = runGitSync): WorktreeEntry[] {
  return parseWorktreePorcelain(git(["worktree", "list", "--porcelain"], { cwd: repo }));
}

/** Absolute git common dir for `dir` (shared by a repo and all its worktrees), or null. */
export function gitCommonDir(dir: string, git: GitRunner = runGitSync): string | null {
  try {
    const out = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: dir,
      timeoutMs: 5000,
    }).trim();
    return out ? path.resolve(out) : null;
  } catch {
    return null;
  }
}

/** Main checkout of the repo `dir` belongs to (first `git worktree list` entry). */
export function mainWorktreeOf(dir: string, git: GitRunner = runGitSync): string | null {
  try {
    return listWorktrees(dir, git)[0]?.path ?? null;
  } catch {
    return null;
  }
}

/** Uncommitted tracked changes or untracked (non-ignored) files. */
export function isDirty(wt: string, git: GitRunner = runGitSync): boolean {
  const out = git(
    ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"],
    {
      cwd: wt,
      timeoutMs: 60_000,
    },
  );
  return out.trim().length > 0;
}

/** Commits on HEAD that no origin ref contains (unpushed work). */
export function unpushedCount(wt: string, git: GitRunner = runGitSync): number {
  const out = git(["rev-list", "--count", "HEAD", "--not", "--remotes=origin"], {
    cwd: wt,
    timeoutMs: 30_000,
  }).trim();
  const n = Number.parseInt(out, 10);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

export function remoteBranchExists(
  repo: string,
  branch: string,
  git: GitRunner = runGitSync,
): boolean {
  try {
    git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], {
      cwd: repo,
      timeoutMs: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

export function isMergedInto(wt: string, ref: string, git: GitRunner = runGitSync): boolean {
  try {
    git(["merge-base", "--is-ancestor", "HEAD", ref], { cwd: wt, timeoutMs: 30_000 });
    return true;
  } catch {
    return false;
  }
}

export function localBranchExists(
  repo: string,
  branch: string,
  git: GitRunner = runGitSync,
): boolean {
  try {
    git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
      cwd: repo,
      timeoutMs: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

export function isGitIgnored(wt: string, rel: string, git: GitRunner = runGitSync): boolean {
  try {
    git(["check-ignore", "-q", "--no-index", rel], { cwd: wt, timeoutMs: 5000 });
    return true;
  } catch {
    return false;
  }
}
