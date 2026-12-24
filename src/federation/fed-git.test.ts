import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkpoint,
  FedGitError,
  importBundle,
  isSecretPath,
  mergeBack,
  prepareTaskWorktree,
  safeRemoveWorktree,
  strandedCommits,
  taskBranchName,
  worktreeStatus,
} from "./fed-git.js";

const g = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();

let root: string;
let remote: string;
let baseSha: string;

function seed(): void {
  const seedDir = path.join(root, "seed");
  fs.mkdirSync(seedDir);
  g(seedDir, "init", "-q", "-b", "main");
  g(seedDir, "config", "user.email", "t@t");
  g(seedDir, "config", "user.name", "t");
  fs.writeFileSync(path.join(seedDir, "app.txt"), "line1\nline2\nline3\n");
  g(seedDir, "add", ".");
  g(seedDir, "commit", "-qm", "base");
  baseSha = g(seedDir, "rev-parse", "HEAD");
  remote = path.join(root, "remote.git");
  g(root, "clone", "-q", "--bare", seedDir, remote);
}

function device(name: string) {
  return {
    repoDir: path.join(root, name, "repo"),
    worktreeRoot: path.join(root, name, "work"),
    deviceId: name,
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fedgit-"));
  seed();
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("fed-git", () => {
  it("names branches per task+device and validates them", () => {
    expect(taskBranchName("T 1/../x", "Laptop A")).toBe("fed/t-1-.-x/laptop-a");
    expect(isSecretPath(".env")).toBe(true);
    expect(isSecretPath("cfg/.env.local")).toBe(true);
    expect(isSecretPath(".env.example")).toBe(false);
    expect(isSecretPath("keys/server.pem")).toBe(true);
    expect(isSecretPath("src/app.ts")).toBe(false);
  });

  it("checkpoints push to the per-device branch, never including secrets", async () => {
    const a = device("devA");
    const wt = await prepareTaskWorktree({
      ...a,
      source: { remoteUrl: remote },
      baseSha,
      taskId: "t1",
    });
    expect(wt.branch).toBe("fed/t1/deva");
    expect(wt.startSha).toBe(baseSha);
    fs.writeFileSync(path.join(wt.worktree, "a.txt"), "hello\n");
    fs.writeFileSync(path.join(wt.worktree, ".env"), "SECRET=1\n");
    fs.writeFileSync(path.join(wt.worktree, "id_rsa"), "key\n");
    const cp = await checkpoint({
      worktree: wt.worktree,
      message: "step 1",
      taskId: "t1",
      deviceId: "devA",
      transport: "push",
      baseSha,
    });
    expect(cp.committed).toBe(true);
    expect(cp.pushed).toBe(true);
    const files = g(remote, "ls-tree", "-r", "--name-only", "refs/heads/fed/t1/deva");
    expect(files.split("\n")).toContain("a.txt");
    expect(files).not.toContain(".env");
    expect(files).not.toContain("id_rsa");
    expect(g(remote, "log", "-1", "--format=%B", "refs/heads/fed/t1/deva")).toContain(
      "Fed-Task: t1",
    );
  });

  it("refuses to remove dirty or unpushed worktrees", async () => {
    const a = device("devA");
    const wt = await prepareTaskWorktree({
      ...a,
      source: { remoteUrl: remote },
      baseSha,
      taskId: "t2",
    });
    fs.writeFileSync(path.join(wt.worktree, "b.txt"), "x\n");
    await expect(
      safeRemoveWorktree({ repoDir: a.repoDir, worktree: wt.worktree, baseSha }),
    ).rejects.toMatchObject({ code: "DIRTY" });
    g(wt.worktree, "add", ".");
    g(wt.worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "local only");
    await expect(
      safeRemoveWorktree({ repoDir: a.repoDir, worktree: wt.worktree, baseSha }),
    ).rejects.toMatchObject({ code: "UNPUSHED" });
    const st = await worktreeStatus(wt.worktree, { baseSha });
    expect(st.unpushed).toBe(1);
    await checkpoint({
      worktree: wt.worktree,
      message: "flush",
      taskId: "t2",
      deviceId: "devA",
      transport: "push",
      baseSha,
    });
    await safeRemoveWorktree({ repoDir: a.repoDir, worktree: wt.worktree, baseSha });
    expect(fs.existsSync(wt.worktree)).toBe(false);
  });

  it("resumes on another device from the last pushed checkpoint and surfaces stranded commits", async () => {
    const a = device("devA");
    const b = device("devB");
    const wa = await prepareTaskWorktree({
      ...a,
      source: { remoteUrl: remote },
      baseSha,
      taskId: "t3",
    });
    fs.writeFileSync(path.join(wa.worktree, "s1.txt"), "1\n");
    const cp1 = await checkpoint({
      worktree: wa.worktree,
      message: "s1",
      taskId: "t3",
      deviceId: "devA",
      transport: "push",
      baseSha,
    });
    // devA keeps working but dies before pushing s2.
    fs.writeFileSync(path.join(wa.worktree, "s2.txt"), "2\n");
    g(wa.worktree, "add", ".");
    g(wa.worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "s2 unpushed");

    const wb = await prepareTaskWorktree({
      ...b,
      source: { remoteUrl: remote },
      baseSha,
      taskId: "t3",
      resumeFromBranch: wa.branch,
    });
    expect(wb.startSha).toBe(cp1.sha);
    expect(wb.resumedFrom).toBe("fed/t3/deva");
    expect(fs.existsSync(path.join(wb.worktree, "s1.txt"))).toBe(true);
    fs.writeFileSync(path.join(wb.worktree, "s3.txt"), "3\n");
    await checkpoint({
      worktree: wb.worktree,
      message: "s3",
      taskId: "t3",
      deviceId: "devB",
      transport: "push",
      baseSha,
    });

    // devA comes back: its own branch fast-forwards (never force), and the
    // stranded commit is detectable relative to devB's resumed branch.
    const back = await checkpoint({
      worktree: wa.worktree,
      message: "flush",
      taskId: "t3",
      deviceId: "devA",
      transport: "push",
      baseSha,
    });
    expect(back.pushed).toBe(true);
    g(a.repoDir, "fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*");
    const stranded = await strandedCommits({
      repoDir: a.repoDir,
      branchRef: "refs/remotes/origin/fed/t3/deva",
      resumedRef: "refs/remotes/origin/fed/t3/devb",
    });
    expect(stranded.length).toBe(1);

    // Merge-back of both keeps every commit.
    const master = device("master");
    fs.mkdirSync(master.repoDir, { recursive: true });
    g(root, "clone", "-q", remote, master.repoDir);
    const res = await mergeBack({
      repoDir: master.repoDir,
      useRemote: true,
      targetBranch: "main",
      branches: ["fed/t3/devb", "fed/t3/deva"],
      push: true,
      scratchDir: path.join(root, "scratch"),
    });
    expect(res.ok).toBe(true);
    expect(res.verified.every((v) => v.contained)).toBe(true);
    const tree = g(remote, "ls-tree", "-r", "--name-only", "main");
    for (const f of ["s1.txt", "s2.txt", "s3.txt"]) expect(tree).toContain(f);
  });

  it("surfaces merge conflicts without resolving or pushing", async () => {
    const a = device("devA");
    const b = device("devB");
    const wa = await prepareTaskWorktree({
      ...a,
      source: { remoteUrl: remote },
      baseSha,
      taskId: "c1",
    });
    const wb = await prepareTaskWorktree({
      ...b,
      source: { remoteUrl: remote },
      baseSha,
      taskId: "c2",
    });
    fs.writeFileSync(path.join(wa.worktree, "app.txt"), "line1\nA-EDIT\nline3\n");
    fs.writeFileSync(path.join(wb.worktree, "app.txt"), "line1\nB-EDIT\nline3\n");
    await checkpoint({
      worktree: wa.worktree,
      message: "a",
      taskId: "c1",
      deviceId: "devA",
      transport: "push",
      baseSha,
    });
    await checkpoint({
      worktree: wb.worktree,
      message: "b",
      taskId: "c2",
      deviceId: "devB",
      transport: "push",
      baseSha,
    });
    const master = device("master");
    g(root, "clone", "-q", remote, master.repoDir);
    const mainBefore = g(remote, "rev-parse", "main");
    const res = await mergeBack({
      repoDir: master.repoDir,
      useRemote: true,
      targetBranch: "main",
      branches: [wa.branch, wb.branch],
      push: true,
      scratchDir: path.join(root, "scratch"),
    });
    expect(res.ok).toBe(false);
    expect(res.merged).toEqual([wa.branch]);
    expect(res.conflicts).toEqual([{ branch: wb.branch, files: ["app.txt"] }]);
    expect(res.pushed).toBe(false);
    expect(g(remote, "rev-parse", "main")).toBe(mainBefore);
    // both task branches are intact on the remote
    expect(g(remote, "show", `${wb.branch}:app.txt`)).toContain("B-EDIT");
  });

  it("bundle transport works without a shared remote and rejects non-fast-forward imports", async () => {
    const master = device("master");
    g(root, "clone", "-q", remote, master.repoDir);
    // Device seeded from a bundle of main only.
    const seedBundle = path.join(root, "seed.bundle");
    g(master.repoDir, "bundle", "create", "-q", seedBundle, "main");
    const d = device("devC");
    const wt = await prepareTaskWorktree({
      ...d,
      source: { bundleB64: fs.readFileSync(seedBundle).toString("base64") },
      baseSha,
      taskId: "b1",
    });
    fs.writeFileSync(path.join(wt.worktree, "c.txt"), "c\n");
    const cp = await checkpoint({
      worktree: wt.worktree,
      message: "c",
      taskId: "b1",
      deviceId: "devC",
      transport: "bundle",
      baseSha,
    });
    expect(cp.transport).toBe("bundle");
    expect(cp.bundleB64).toBeTruthy();
    const head = await importBundle({
      repoDir: master.repoDir,
      bundleB64: cp.bundleB64!,
      branch: wt.branch,
    });
    expect(head).toBe(cp.sha);
    // Rewrite history on the device (amend) → import must be rejected, not forced.
    g(
      wt.worktree,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "--amend",
      "-qm",
      "rewritten",
    );
    const cp2 = await checkpoint({
      worktree: wt.worktree,
      message: "x",
      taskId: "b1",
      deviceId: "devC",
      transport: "bundle",
      baseSha,
    });
    await expect(
      importBundle({ repoDir: master.repoDir, bundleB64: cp2.bundleB64!, branch: wt.branch }),
    ).rejects.toBeInstanceOf(FedGitError);
    expect(g(master.repoDir, "rev-parse", `refs/heads/${wt.branch}`)).toBe(cp.sha);
  });

  it("rejects a resume branch that does not descend from base", async () => {
    const a = device("devA");
    const other = path.join(root, "other");
    fs.mkdirSync(other);
    g(other, "init", "-q");
    fs.writeFileSync(path.join(other, "z"), "z");
    g(other, "add", ".");
    g(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "unrelated");
    g(other, "push", "-q", remote, "HEAD:refs/heads/fed/r1/evil");
    await expect(
      prepareTaskWorktree({
        ...a,
        source: { remoteUrl: remote },
        baseSha,
        taskId: "r1",
        resumeFromBranch: "fed/r1/evil",
      }),
    ).rejects.toMatchObject({ code: "RESUME_NOT_DESCENDANT" });
  });
});
