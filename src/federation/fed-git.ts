/**
 * Federation git workflow (2026-12-06) — the "never lose progress" layer.
 *
 * Rules (enforced here, covered by fed-git.test.ts):
 *   - one branch + one worktree per (task, device): fed/<task>/<device>
 *   - every task records a base sha; a resume starts from the last pushed
 *     checkpoint of the previous device's branch (which must descend from base)
 *   - checkpoints = `git add` (secret files excluded) + commit + push (or bundle)
 *   - NEVER force-push, NEVER stash, NEVER reset --hard, NEVER auto-resolve
 *   - conflicts on merge-back are aborted and surfaced with the file list
 *   - a worktree is only removed when clean AND fully pushed
 *
 * All git calls use argv arrays (no shell), so refs/paths cannot inject.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[], cwd: string) => Promise<GitResult>;

export const runGit: GitRunner = (args, cwd) =>
  new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo" },
      },
      (err, stdout, stderr) => {
        const code = err
          ? typeof (err as { code?: unknown }).code === "number"
            ? (err as { code: number }).code
            : 1
          : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });

export class FedGitError extends Error {
  constructor(
    public readonly code:
      | "BAD_REF"
      | "BASE_MISSING"
      | "RESUME_NOT_DESCENDANT"
      | "WORKTREE_BRANCH_MISMATCH"
      | "DIRTY"
      | "UNPUSHED"
      | "PUSH_REJECTED"
      | "GIT_FAILED",
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FedGitError";
  }
}

/** Files that must never be committed/synced by the federation layer. */
export const SECRET_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\.[^/]*)?$/i,
  /(^|\/)infinibot\.json(\.bak.*)?$/i,
  /(^|\/)auth-profiles?\.json$/i,
  /(^|\/)credentials?(\.[^/]*)?\.json$/i,
  /(^|\/)secrets?(\.[^/]*)?\.(json|ya?ml|toml)$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /(^|\/)\.ssh\//i,
  /(^|\/)\.aws\/credentials$/i,
  /(^|\/)service-account[^/]*\.json$/i,
];

export function isSecretPath(p: string): boolean {
  const norm = p.replace(/\\/g, "/");
  if (/(^|\/)\.env\.(example|sample|template)$/i.test(norm)) return false;
  return SECRET_PATTERNS.some((re) => re.test(norm));
}

export function slugPart(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/\.{2,}/g, ".")
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, 48) || "x"
  );
}

export function taskBranchName(taskId: string, deviceId: string): string {
  return `fed/${slugPart(taskId)}/${slugPart(deviceId)}`;
}

async function must(git: GitRunner, args: string[], cwd: string): Promise<string> {
  const r = await git(args, cwd);
  if (r.code !== 0) {
    throw new FedGitError(
      "GIT_FAILED",
      `git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`,
      {
        args,
      },
    );
  }
  return r.stdout.trim();
}

export async function assertValidBranch(git: GitRunner, name: string, cwd: string): Promise<void> {
  const r = await git(["check-ref-format", "--branch", name], cwd);
  if (r.code !== 0 || name.startsWith("-"))
    throw new FedGitError("BAD_REF", `invalid branch name: ${name}`);
}

export async function isAncestor(
  git: GitRunner,
  cwd: string,
  a: string,
  b: string,
): Promise<boolean> {
  return (await git(["merge-base", "--is-ancestor", a, b], cwd)).code === 0;
}

export async function revParse(git: GitRunner, cwd: string, ref: string): Promise<string | null> {
  const r = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
  return r.code === 0 ? r.stdout.trim() : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Device-side: repo cache + worktree per task
// ─────────────────────────────────────────────────────────────────────────────

export interface RepoSource {
  /** Shared remote (git URL or path). Preferred. */
  remoteUrl?: string;
  /** Base64 git bundle carrying base..resume history (no shared remote). */
  bundleB64?: string;
}

export interface PrepareParams {
  git?: GitRunner;
  /** Device-local clone cache for this repo. */
  repoDir: string;
  /** Where task worktrees live on this device. */
  worktreeRoot: string;
  source: RepoSource;
  remoteName?: string;
  baseSha: string;
  taskId: string;
  deviceId: string;
  /** Branch (on the remote) holding the previous device's last pushed checkpoint. */
  resumeFromBranch?: string;
}

export interface PreparedWorktree {
  worktree: string;
  branch: string;
  baseSha: string;
  startSha: string;
  resumedFrom?: string;
  reused: boolean;
}

async function ensureRepo(git: GitRunner, p: PrepareParams, remote: string): Promise<void> {
  if (
    !fs.existsSync(path.join(p.repoDir, ".git")) &&
    !fs.existsSync(path.join(p.repoDir, "HEAD"))
  ) {
    fs.mkdirSync(p.repoDir, { recursive: true });
    await must(git, ["init", "-q"], p.repoDir);
  }
  if (p.source.remoteUrl) {
    const cur = await git(["remote", "get-url", remote], p.repoDir);
    if (cur.code !== 0) await must(git, ["remote", "add", remote, p.source.remoteUrl], p.repoDir);
    else if (cur.stdout.trim() !== p.source.remoteUrl)
      await must(git, ["remote", "set-url", remote, p.source.remoteUrl], p.repoDir);
    // Remote-tracking refs only (local namespace) — this never rewrites a remote.
    await must(
      git,
      ["fetch", "--quiet", "--prune", remote, `+refs/heads/*:refs/remotes/${remote}/*`],
      p.repoDir,
    );
  }
  if (p.source.bundleB64) {
    const tmp = path.join(p.repoDir, `.fed-in-${Date.now()}.bundle`);
    fs.writeFileSync(tmp, Buffer.from(p.source.bundleB64, "base64"));
    try {
      await must(git, ["bundle", "verify", tmp], p.repoDir);
      await must(
        git,
        ["fetch", "--quiet", tmp, `+refs/heads/*:refs/remotes/fed-bundle/*`],
        p.repoDir,
      );
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

export async function prepareTaskWorktree(p: PrepareParams): Promise<PreparedWorktree> {
  const git = p.git ?? runGit;
  const remote = p.remoteName ?? "origin";
  const branch = taskBranchName(p.taskId, p.deviceId);
  await ensureRepo(git, p, remote);
  await assertValidBranch(git, branch, p.repoDir);

  const base = await revParse(git, p.repoDir, p.baseSha);
  if (!base) throw new FedGitError("BASE_MISSING", `base ${p.baseSha} not present on this device`);

  let start = base;
  let resumedFrom: string | undefined;
  if (p.resumeFromBranch) {
    await assertValidBranch(git, p.resumeFromBranch, p.repoDir);
    const head =
      (await revParse(git, p.repoDir, `refs/remotes/${remote}/${p.resumeFromBranch}`)) ??
      (await revParse(git, p.repoDir, `refs/remotes/fed-bundle/${p.resumeFromBranch}`)) ??
      (await revParse(git, p.repoDir, `refs/heads/${p.resumeFromBranch}`));
    if (head) {
      if (!(await isAncestor(git, p.repoDir, base, head))) {
        throw new FedGitError(
          "RESUME_NOT_DESCENDANT",
          `${p.resumeFromBranch} does not descend from base ${base.slice(0, 10)}`,
        );
      }
      start = head;
      resumedFrom = p.resumeFromBranch;
    }
  }

  const worktree = path.join(p.worktreeRoot, slugPart(p.taskId));
  fs.mkdirSync(p.worktreeRoot, { recursive: true });

  // Same device coming back: reuse its worktree (keeps uncommitted + unpushed work).
  if (fs.existsSync(path.join(worktree, ".git"))) {
    const cur = (await git(["symbolic-ref", "--short", "HEAD"], worktree)).stdout.trim();
    if (cur !== branch) {
      throw new FedGitError(
        "WORKTREE_BRANCH_MISMATCH",
        `worktree ${worktree} is on ${cur}, expected ${branch}`,
      );
    }
    const head = await must(git, ["rev-parse", "HEAD"], worktree);
    if (start !== base && !(await isAncestor(git, worktree, start, head))) {
      // Remote progressed past this stale worktree (resumed elsewhere). Do not
      // move it — surface so stranded commits can be preserved.
      throw new FedGitError(
        "WORKTREE_BRANCH_MISMATCH",
        `stale worktree ${worktree}: ${head.slice(0, 10)} lacks resume head ${start.slice(0, 10)}`,
        { head, start },
      );
    }
    return { worktree, branch, baseSha: base, startSha: head, resumedFrom, reused: true };
  }

  const existing = await revParse(git, p.repoDir, `refs/heads/${branch}`);
  if (existing) {
    if (!(await isAncestor(git, p.repoDir, start, existing))) {
      throw new FedGitError(
        "WORKTREE_BRANCH_MISMATCH",
        `local ${branch} (${existing.slice(0, 10)}) does not contain start ${start.slice(0, 10)}`,
      );
    }
    await must(git, ["worktree", "add", "--quiet", worktree, branch], p.repoDir);
  } else {
    await must(git, ["worktree", "add", "--quiet", "-b", branch, worktree, start], p.repoDir);
  }
  await ensureSecretExcludes(git, worktree);
  return { worktree, branch, baseSha: base, startSha: start, resumedFrom, reused: false };
}

async function ensureSecretExcludes(git: GitRunner, worktree: string): Promise<void> {
  const common = (await git(["rev-parse", "--git-common-dir"], worktree)).stdout.trim();
  if (!common) return;
  const file = path.resolve(worktree, common, "info", "exclude");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (cur.includes("# infinibot-federation secrets")) return;
  fs.appendFileSync(
    file,
    `\n# infinibot-federation secrets (never synced)\n.env\n.env.*\n!.env.example\ninfinibot.json\nauth-profiles.json\n*.pem\n*.key\n`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Status / checkpoint / safe removal
// ─────────────────────────────────────────────────────────────────────────────

export interface WorktreeStatus {
  head: string;
  branch: string;
  dirtyFiles: string[];
  /** Commits on HEAD not on the remote branch (all commits since base when never pushed). */
  unpushed: number;
  remoteHead: string | null;
}

export async function worktreeStatus(
  worktree: string,
  opts: { git?: GitRunner; remoteName?: string; baseSha?: string } = {},
): Promise<WorktreeStatus> {
  const git = opts.git ?? runGit;
  const remote = opts.remoteName ?? "origin";
  const head = await must(git, ["rev-parse", "HEAD"], worktree);
  const branch = (await git(["symbolic-ref", "--short", "HEAD"], worktree)).stdout.trim();
  const st = await git(
    ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"],
    worktree,
  );
  if (st.code !== 0) throw new FedGitError("GIT_FAILED", `git status failed: ${st.stderr.trim()}`);
  const dirtyFiles = st.stdout
    .split("\0")
    .filter(Boolean)
    .map((l) => l.slice(3))
    .filter((f) => f && !/^\.fed-/.test(f));
  const remoteHead = branch
    ? await revParse(git, worktree, `refs/remotes/${remote}/${branch}`)
    : null;
  const ref = remoteHead ?? opts.baseSha;
  let unpushed = 0;
  if (ref) {
    unpushed = Number((await must(git, ["rev-list", "--count", `${ref}..HEAD`], worktree)) || 0);
  } else {
    unpushed = Number((await must(git, ["rev-list", "--count", "HEAD"], worktree)) || 0);
  }
  return { head, branch, dirtyFiles, unpushed, remoteHead };
}

export interface CheckpointResult {
  committed: boolean;
  sha: string;
  pushed: boolean;
  /** "pushed" | "bundle" | "local-only" | "rejected" */
  transport: "pushed" | "bundle" | "local-only" | "rejected";
  blockedSecrets: string[];
  bundleB64?: string;
  error?: string;
}

export async function checkpoint(params: {
  git?: GitRunner;
  worktree: string;
  message: string;
  taskId: string;
  deviceId: string;
  remoteName?: string;
  /** "push" to the shared remote; "bundle" returns base64 of base..HEAD. */
  transport: "push" | "bundle";
  baseSha?: string;
}): Promise<CheckpointResult> {
  const git = params.git ?? runGit;
  const remote = params.remoteName ?? "origin";
  const wt = params.worktree;
  const st = await worktreeStatus(wt, { git, remoteName: remote, baseSha: params.baseSha });
  const blocked = st.dirtyFiles.filter(isSecretPath);
  const toAdd = st.dirtyFiles.filter((f) => !isSecretPath(f));
  let committed = false;
  if (toAdd.length) {
    await must(git, ["add", "-A", "--", ...toAdd], wt);
    const staged = await git(["diff", "--cached", "--quiet"], wt);
    if (staged.code !== 0) {
      const ident = await git(["config", "user.email"], wt);
      const idArgs = ident.stdout.trim()
        ? []
        : [
            "-c",
            `user.name=InfiniBot ${params.deviceId}`,
            "-c",
            "user.email=federation@infinibot.local",
          ];
      await must(
        git,
        [
          ...idArgs,
          "commit",
          "-q",
          "--no-verify",
          "-m",
          `${params.message}\n\nFed-Task: ${params.taskId}\nFed-Device: ${params.deviceId}`,
        ],
        wt,
      );
      committed = true;
    }
  }
  const sha = await must(git, ["rev-parse", "HEAD"], wt);
  const branch = st.branch;

  if (params.transport === "bundle") {
    if (!params.baseSha)
      return { committed, sha, pushed: false, transport: "local-only", blockedSecrets: blocked };
    const file = path.join(wt, `.fed-out-${Date.now()}.bundle`);
    try {
      const r = await git(["bundle", "create", "-q", file, branch, `^${params.baseSha}`], wt);
      if (r.code !== 0) {
        return {
          committed,
          sha,
          pushed: false,
          transport: "local-only",
          blockedSecrets: blocked,
          error: r.stderr.trim(),
        };
      }
      const bundleB64 = fs.readFileSync(file).toString("base64");
      return {
        committed,
        sha,
        pushed: false,
        transport: "bundle",
        blockedSecrets: blocked,
        bundleB64,
      };
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  // Plain push of our own per-device branch. No --force, ever.
  const push = await git(["push", "--porcelain", remote, `HEAD:refs/heads/${branch}`], wt);
  if (push.code !== 0) {
    const rejected = /rejected|non-fast-forward|fetch first/i.test(push.stdout + push.stderr);
    return {
      committed,
      sha,
      pushed: false,
      transport: rejected ? "rejected" : "local-only",
      blockedSecrets: blocked,
      error: (push.stderr || push.stdout).trim().slice(0, 500),
    };
  }
  // Keep the remote-tracking ref in sync so status() counts unpushed correctly.
  await git(["update-ref", `refs/remotes/${remote}/${branch}`, sha], wt);
  return { committed, sha, pushed: true, transport: "pushed", blockedSecrets: blocked };
}

/** Remove a task worktree ONLY if nothing would be lost. */
export async function safeRemoveWorktree(params: {
  git?: GitRunner;
  repoDir: string;
  worktree: string;
  remoteName?: string;
  baseSha?: string;
}): Promise<void> {
  const git = params.git ?? runGit;
  if (!fs.existsSync(params.worktree)) return;
  const st = await worktreeStatus(params.worktree, {
    git,
    remoteName: params.remoteName,
    baseSha: params.baseSha,
  });
  if (st.dirtyFiles.filter((f) => !isSecretPath(f)).length) {
    throw new FedGitError(
      "DIRTY",
      `refusing to remove ${params.worktree}: ${st.dirtyFiles.length} uncommitted file(s)`,
      {
        files: st.dirtyFiles.slice(0, 20),
      },
    );
  }
  if (st.unpushed > 0) {
    throw new FedGitError(
      "UNPUSHED",
      `refusing to remove ${params.worktree}: ${st.unpushed} unpushed commit(s)`,
    );
  }
  // No --force: git itself also refuses on modified tracked files.
  await must(git, ["worktree", "remove", params.worktree], params.repoDir);
}

// ─────────────────────────────────────────────────────────────────────────────
// Master-side: import bundles, merge back, stranded-commit detection
// ─────────────────────────────────────────────────────────────────────────────

/** Fetch a device bundle into refs/heads/<branch>; non-fast-forward is rejected (no "+"). */
export async function importBundle(params: {
  git?: GitRunner;
  repoDir: string;
  bundleB64: string;
  branch: string;
}): Promise<string> {
  const git = params.git ?? runGit;
  await assertValidBranch(git, params.branch, params.repoDir);
  const file = path.join(params.repoDir, `.fed-import-${Date.now()}.bundle`);
  fs.writeFileSync(file, Buffer.from(params.bundleB64, "base64"));
  try {
    await must(git, ["bundle", "verify", "-q", file], params.repoDir);
    const r = await git(
      ["fetch", "--quiet", file, `refs/heads/${params.branch}:refs/heads/${params.branch}`],
      params.repoDir,
    );
    if (r.code !== 0) {
      throw new FedGitError(
        "PUSH_REJECTED",
        `bundle for ${params.branch} rejected (non-fast-forward?): ${r.stderr.trim()}`,
      );
    }
    return (await revParse(git, params.repoDir, `refs/heads/${params.branch}`)) ?? "";
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export interface MergeConflict {
  branch: string;
  files: string[];
}

export interface MergeBackResult {
  ok: boolean;
  mergedSha?: string;
  merged: string[];
  conflicts: MergeConflict[];
  /** Branch heads proven reachable from the merge result. */
  verified: { branch: string; head: string; contained: boolean }[];
  pushed: boolean;
  error?: string;
}

/**
 * Merge task branches into `targetBranch` in a throwaway worktree.
 * Stops at the first conflict, aborts it, and reports files — nothing is
 * auto-resolved. Pushes the target with a plain (non-force) push.
 */
export async function mergeBack(params: {
  git?: GitRunner;
  repoDir: string;
  remoteName?: string;
  /** Use the remote copy of branches (true) or local heads (false, bundle mode). */
  useRemote: boolean;
  targetBranch: string;
  branches: string[];
  push: boolean;
  scratchDir: string;
  message?: string;
}): Promise<MergeBackResult> {
  const git = params.git ?? runGit;
  const remote = params.remoteName ?? "origin";
  await assertValidBranch(git, params.targetBranch, params.repoDir);
  if (params.useRemote) {
    await must(
      git,
      ["fetch", "--quiet", remote, `+refs/heads/*:refs/remotes/${remote}/*`],
      params.repoDir,
    );
  }
  const ref = (b: string) => (params.useRemote ? `refs/remotes/${remote}/${b}` : `refs/heads/${b}`);
  const targetRef = ref(params.targetBranch);
  const targetSha = await revParse(git, params.repoDir, targetRef);
  if (!targetSha)
    return {
      ok: false,
      merged: [],
      conflicts: [],
      verified: [],
      pushed: false,
      error: `target ${params.targetBranch} not found`,
    };

  const wt = path.join(params.scratchDir, `merge-${Date.now()}`);
  fs.mkdirSync(params.scratchDir, { recursive: true });
  await must(git, ["worktree", "add", "--quiet", "--detach", wt, targetSha], params.repoDir);
  const merged: string[] = [];
  const conflicts: MergeConflict[] = [];
  const heads: { branch: string; head: string }[] = [];
  try {
    for (const b of params.branches) {
      await assertValidBranch(git, b, params.repoDir);
      const head = await revParse(git, wt, ref(b));
      if (!head) {
        conflicts.push({ branch: b, files: [] });
        continue;
      }
      heads.push({ branch: b, head });
      const r = await git(
        [
          "-c",
          "user.name=InfiniBot Federation",
          "-c",
          "user.email=federation@infinibot.local",
          "merge",
          "--no-ff",
          "--no-edit",
          "-m",
          params.message ?? `Merge ${b} (federation)`,
          head,
        ],
        wt,
      );
      if (r.code !== 0) {
        const files = (await git(["diff", "--name-only", "--diff-filter=U"], wt)).stdout
          .split("\n")
          .filter(Boolean);
        await git(["merge", "--abort"], wt);
        conflicts.push({ branch: b, files });
        break;
      }
      merged.push(b);
    }
    const mergedSha = await must(git, ["rev-parse", "HEAD"], wt);
    const verified = [];
    for (const h of heads) {
      verified.push({ ...h, contained: await isAncestor(git, wt, h.head, mergedSha) });
    }
    if (conflicts.length) {
      return {
        ok: false,
        mergedSha,
        merged,
        conflicts,
        verified,
        pushed: false,
        error: "conflict — resolve manually; nothing was auto-resolved",
      };
    }
    const allContained = verified.every((v) => v.contained);
    if (!allContained) {
      return {
        ok: false,
        mergedSha,
        merged,
        conflicts,
        verified,
        pushed: false,
        error: "verification failed: a task head is not in the merge result",
      };
    }
    let pushed = false;
    if (params.push) {
      const p = await git(
        ["push", "--porcelain", remote, `${mergedSha}:refs/heads/${params.targetBranch}`],
        wt,
      );
      if (p.code !== 0) {
        return {
          ok: false,
          mergedSha,
          merged,
          conflicts,
          verified,
          pushed: false,
          error: `target moved or push rejected (no force used): ${(p.stderr || p.stdout).trim().slice(0, 300)}`,
        };
      }
      pushed = true;
    } else {
      // Local fast-forward only.
      const cur = await revParse(git, params.repoDir, `refs/heads/${params.targetBranch}`);
      if (cur && !(await isAncestor(git, params.repoDir, cur, mergedSha))) {
        return {
          ok: false,
          mergedSha,
          merged,
          conflicts,
          verified,
          pushed: false,
          error: `${params.targetBranch} moved; re-run merge`,
        };
      }
      await must(
        git,
        ["update-ref", `refs/heads/${params.targetBranch}`, mergedSha, ...(cur ? [cur] : [])],
        params.repoDir,
      );
    }
    return { ok: true, mergedSha, merged, conflicts, verified, pushed };
  } finally {
    await git(["worktree", "remove", "--force", wt], params.repoDir); // scratch only, never task work
    await git(["worktree", "prune"], params.repoDir);
  }
}

/**
 * Commits on `branch` that are NOT contained in `resumedBranch` — work a device
 * made after its last pushed checkpoint, before it was declared lost. These are
 * surfaced (never dropped) so the operator can merge them too.
 */
export async function strandedCommits(params: {
  git?: GitRunner;
  repoDir: string;
  branchRef: string;
  resumedRef: string;
}): Promise<string[]> {
  const git = params.git ?? runGit;
  const r = await git(["rev-list", `${params.resumedRef}..${params.branchRef}`], params.repoDir);
  return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}
