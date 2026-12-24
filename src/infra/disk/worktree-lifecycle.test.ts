import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runDiskJanitor, type JanitorReport } from "./janitor.js";
import {
  evaluateWorktree,
  recordWorktreesAtEnd,
  recordWorktreesAtSpawn,
  recreateRunWorktrees,
  scanFileForPaths,
  type WorktreeFacts,
} from "./worktree-lifecycle.js";

const HOUR = 3_600_000;

function g(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } as NodeJS.ProcessEnv,
    },
  );
}

describe("evaluateWorktree (pure rules)", () => {
  const now = 1_000 * HOUR;
  const policy = { enabled: true, graceMs: 24 * HOUR, stripAfterMs: 12 * HOUR, now };
  const base = (over: Partial<WorktreeFacts> = {}): WorktreeFacts => ({
    wt: {
      path: "/x/IB-feat",
      branch: "feat/a",
      head: "abc",
      detached: false,
      locked: false,
      prunable: false,
      bare: false,
      isMain: false,
    },
    inUsePids: [],
    dirty: false,
    unpushed: 0,
    remoteBranch: true,
    mergedMain: false,
    owners: [
      { runId: "coder-a", alive: false, endedAt: now - 48 * HOUR, verified: true, created: true },
    ],
    scratch: false,
    lastActivityMs: now - 48 * HOUR,
    ...over,
  });

  it("removes a clean, pushed tree of a VERIFIED run after the grace period", () => {
    expect(evaluateWorktree(base(), policy).action).toBe("remove");
  });
  it("removes a clean tree merged into origin/main even without a verdict", () => {
    const f = base({
      mergedMain: true,
      remoteBranch: false,
      owners: [
        { runId: "r", alive: false, endedAt: now - 30 * HOUR, verified: false, created: false },
      ],
    });
    expect(evaluateWorktree(f, policy).action).toBe("remove");
  });
  it("never removes a dirty tree (strips build output only)", () => {
    const d = evaluateWorktree(base({ dirty: true }), policy);
    expect(d.action).toBe("strip");
    expect(d.reasons.join(" ")).toMatch(/dirty/);
  });
  it("never removes a tree with unpushed commits", () => {
    const d = evaluateWorktree(base({ unpushed: 2, mergedMain: true }), policy);
    expect(d.action).not.toBe("remove");
    expect(d.reasons.join(" ")).toMatch(/2 unpushed/);
  });
  it("keeps a tree whose git status failed", () => {
    expect(evaluateWorktree(base({ dirty: null }), policy).action).not.toBe("remove");
  });
  it("never touches a tree a process uses (not even build output)", () => {
    const d = evaluateWorktree(base({ inUsePids: [4242] }), policy);
    expect(d).toMatchObject({ action: "keep" });
    expect(d.reasons[0]).toMatch(/in use by pid 4242/);
  });
  it("never touches a tree of a run that is still alive", () => {
    const f = base({
      owners: [{ runId: "coder-live", alive: true, verified: false, created: true }],
    });
    expect(evaluateWorktree(f, policy).action).toBe("keep");
  });
  it("never touches the main checkout, protected paths or locked trees", () => {
    expect(evaluateWorktree(base({ wt: { ...base().wt, isMain: true } }), policy).action).toBe(
      "keep",
    );
    expect(evaluateWorktree(base({ protectedReason: "live deploy folder" }), policy).action).toBe(
      "keep",
    );
    expect(evaluateWorktree(base({ wt: { ...base().wt, locked: true } }), policy).action).toBe(
      "keep",
    );
  });
  it("respects the grace period", () => {
    const f = base({
      owners: [
        { runId: "coder-a", alive: false, endedAt: now - 2 * HOUR, verified: true, created: true },
      ],
      lastActivityMs: now - 2 * HOUR,
    });
    const d = evaluateWorktree(f, policy);
    expect(d.action).toBe("keep");
    expect(d.reasons.join(" ")).toMatch(/grace/);
  });
  it("needs the branch on origin when not merged", () => {
    expect(evaluateWorktree(base({ remoteBranch: false }), policy).action).toBe("strip");
  });
  it("a verdict only counts for the run that created the tree", () => {
    const f = base({
      owners: [
        { runId: "reader", alive: false, endedAt: now - 48 * HOUR, verified: true, created: false },
      ],
    });
    expect(evaluateWorktree(f, policy).action).toBe("strip");
  });
  it("keeps trees no coder run used", () => {
    expect(evaluateWorktree(base({ owners: [], mergedMain: true }), policy).action).toBe("keep");
  });
  it("disabled removal still strips idle build output", () => {
    expect(evaluateWorktree(base(), { ...policy, enabled: false }).action).toBe("strip");
  });
});

describe("disk janitor on real git worktrees", () => {
  let root: string;
  let repo: string;
  let stateDir: string;
  let tmpDir: string;
  const wt = (n: string) => path.join(root, n);
  const now = Date.now() + 72 * HOUR; // every tree is idle > grace…
  const ended = now - 48 * HOUR;

  function addRun(runId: string, worktreePath: string, endedAt = ended) {
    const dir = path.join(stateDir, "subagents", "durable", runId);
    mkdirSync(dir, { recursive: true });
    const head = g(worktreePath, "rev-parse", "HEAD").trim();
    let branch: string | undefined;
    try {
      branch = g(worktreePath, "symbolic-ref", "--short", "HEAD").trim();
    } catch {
      branch = undefined;
    }
    writeFileSync(
      path.join(dir, "meta.json"),
      JSON.stringify({
        runId,
        cwd: repo,
        repoRoot: repo,
        tmuxSession: `infinibot_spawn_${runId}`,
        worktreesAtStart: [repo],
        endedAt,
        worktreesCreated: [{ path: worktreePath, repo, branch, head, recordedAt: endedAt }],
      }),
    );
    writeFileSync(path.join(dir, "stdout.log"), `working in ${worktreePath}\n`);
    writeFileSync(path.join(dir, "exit.code"), "0");
  }

  function mkWorktree(name: string, opts: { commit?: boolean; push?: boolean } = {}) {
    g(repo, "worktree", "add", "-q", "-b", `feat/${name}`, wt(name), "main");
    if (opts.commit) {
      writeFileSync(path.join(wt(name), `${name}.txt`), name);
      g(wt(name), "add", ".");
      g(wt(name), "commit", "-qm", name);
    }
    if (opts.push) g(wt(name), "push", "-q", "origin", `feat/${name}`);
  }

  let dry: JanitorReport;
  let real: JanitorReport;
  const verdicts = new Map<string, string>();

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "disk-janitor-test-"));
    stateDir = path.join(root, "state");
    tmpDir = path.join(root, "tmp");
    mkdirSync(tmpDir, { recursive: true });
    g(root, "init", "-q", "--bare", "-b", "main", "origin.git");
    repo = path.join(root, "main");
    g(root, "init", "-q", "-b", "main", "main");
    writeFileSync(path.join(repo, ".gitignore"), "dist/\nnode_modules/\n");
    writeFileSync(path.join(repo, "README.md"), "x");
    g(repo, "add", ".");
    g(repo, "commit", "-qm", "init");
    g(repo, "remote", "add", "origin", path.join(root, "origin.git"));
    g(repo, "push", "-q", "-u", "origin", "main");

    mkWorktree("verified", { commit: true, push: true });
    mkWorktree("merged", { push: true }); // == main → merged
    // Ignored build output must not stop `git worktree remove` (no --force).
    mkdirSync(path.join(wt("merged"), "node_modules", "pkg"), { recursive: true });
    writeFileSync(path.join(wt("merged"), "node_modules", "pkg", "index.js"), "x");
    mkWorktree("dirty", { commit: true, push: true });
    writeFileSync(path.join(wt("dirty"), "untracked-work.txt"), "wip");
    mkWorktree("unpushed", { commit: true });
    mkdirSync(path.join(wt("unpushed"), "dist"), { recursive: true });
    writeFileSync(path.join(wt("unpushed"), "dist", "bundle.js"), "x".repeat(10_000));
    mkWorktree("inuse", { commit: true, push: true });
    mkWorktree("recent", { commit: true, push: true });
    mkWorktree("alive", { commit: true, push: true });
    mkWorktree("unverified", { commit: true, push: true });
    g(repo, "worktree", "add", "-q", "-b", "feat/live", wt("live-release"), "main");
    mkWorktree("unowned", { push: true });
    // "linked" is otherwise removable, but "linker" borrows its node_modules.
    mkWorktree("linked", { commit: true, push: true });
    mkdirSync(path.join(wt("linked"), "node_modules"), { recursive: true });
    mkWorktree("linker", { commit: true });
    symlinkSync(path.join(wt("linked"), "node_modules"), path.join(wt("linker"), "node_modules"));

    for (const n of [
      "verified",
      "merged",
      "dirty",
      "unpushed",
      "inuse",
      "alive",
      "unverified",
      "live-release",
      "linked",
    ]) {
      addRun(`coder-${n}`, wt(n));
      verdicts.set(`coder-${n}`, n === "unverified" ? "unverified" : "verified");
    }
    addRun("coder-recent", wt("recent"), now - 2 * HOUR);
    verdicts.set("coder-recent", "verified");

    const opts = {
      stateDir,
      tmpDir,
      now,
      steps: ["worktrees"] as const,
      repos: [repo],
      verdicts,
      aliveSessions: new Set(["infinibot_spawn_coder-alive"]),
      procs: [{ pid: 4242, cwd: path.join(wt("inuse"), "src"), cmdline: "node build.js" }],
    };
    dry = await runDiskJanitor({ ...opts, steps: [...opts.steps], dryRun: true });
    real = await runDiskJanitor({ ...opts, steps: [...opts.steps], dryRun: false });
  }, 120_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const action = (r: JanitorReport, n: string) => r.items.find((i) => i.path === wt(n))?.action;

  it("dry run touches nothing and reports what would go", () => {
    expect(action(dry, "verified")).toBe("would-remove");
    expect(action(dry, "merged")).toBe("would-remove");
    expect(action(dry, "unpushed")).toBe("would-strip");
    expect(existsSync(path.join(root, "state", "disk-janitor", "last-dry-run.json"))).toBe(true);
    // …and the real run found every tree still in place.
    expect(action(real, "verified")).toBe("removed");
  });

  it("removes only the safe trees", () => {
    expect(existsSync(wt("verified"))).toBe(false);
    expect(existsSync(wt("merged"))).toBe(false);
    // branches are never deleted
    expect(g(repo, "branch", "--list", "feat/verified").trim()).toContain("feat/verified");
  });

  it("never removes dirty / unpushed / in-use / alive / unverified / protected / unowned / recent trees", () => {
    for (const n of [
      "dirty",
      "unpushed",
      "inuse",
      "alive",
      "unverified",
      "live-release",
      "unowned",
      "recent",
    ]) {
      expect(existsSync(wt(n)), n).toBe(true);
      expect(action(real, n), n).not.toBe("removed");
    }
    expect(existsSync(path.join(wt("dirty"), "untracked-work.txt"))).toBe(true);
    expect(real.items.find((i) => i.path === wt("inuse"))?.reasons?.[0]).toMatch(
      /in use by pid 4242/,
    );
    expect(real.items.find((i) => i.path === wt("live-release"))?.reasons?.[0]).toMatch(
      /protected/,
    );
  });

  it("keeps a tree whose node_modules another tree symlinks to", () => {
    expect(existsSync(path.join(wt("linked"), "node_modules"))).toBe(true);
    expect(real.items.find((i) => i.path === wt("linked"))?.reasons?.[0]).toMatch(
      /symlinked from .*linker/,
    );
  });

  it("strips git-ignored build output from a kept idle tree, keeping its commits", () => {
    expect(action(real, "unpushed")).toBe("stripped");
    expect(existsSync(path.join(wt("unpushed"), "dist"))).toBe(false);
    expect(existsSync(path.join(wt("unpushed"), "unpushed.txt"))).toBe(true);
  });

  it("writes the janitor logs and the removal manifest", () => {
    const runs = readFileSync(path.join(stateDir, "disk-janitor", "runs.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(runs.length).toBe(2);
    const manifest = readFileSync(
      path.join(stateDir, "disk-janitor", "removed-worktrees.jsonl"),
      "utf8",
    );
    expect(manifest).toContain(wt("verified"));
    expect(manifest).toContain("feat/verified");
  });

  it("a respawn recreates the removed worktree from its branch", () => {
    const res = recreateRunWorktrees("coder-verified", { stateDir });
    expect(res).toEqual([{ path: wt("verified"), ok: true, how: "branch feat/verified" }]);
    expect(readFileSync(path.join(wt("verified"), "verified.txt"), "utf8")).toBe("verified");
  });

  it("recreates from origin when the local branch is gone too", () => {
    g(repo, "worktree", "remove", wt("verified"));
    g(repo, "branch", "-D", "feat/verified");
    g(repo, "fetch", "-q", "origin");
    const res = recreateRunWorktrees("coder-verified", { stateDir });
    expect(res[0]).toMatchObject({ ok: true, how: "origin/feat/verified" });
  });

  it("records the worktree a run creates (spawn snapshot + end diff + transcript)", async () => {
    const dir = path.join(stateDir, "subagents", "durable", "coder-new");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ runId: "coder-new", cwd: repo }));
    recordWorktreesAtSpawn(dir, repo);
    g(repo, "worktree", "add", "-q", "-b", "feat/new", wt("IB-new"), "main");
    g(repo, "worktree", "add", "-q", "-b", "feat/other", wt("IB-other"), "main"); // concurrent run's
    writeFileSync(path.join(dir, "stdout.log"), `{"cmd":"cd ${wt("IB-new")} && pnpm install"}\n`);
    const rec = await recordWorktreesAtEnd("coder-new", { stateDir });
    expect(rec.map((r) => r.path)).toEqual([wt("IB-new")]);
    const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"));
    expect(meta.worktreesCreated[0]).toMatchObject({
      path: wt("IB-new"),
      branch: "feat/new",
      repo,
    });
    expect(typeof meta.endedAt).toBe("number");
  });
});

describe("scanFileForPaths", () => {
  it("matches whole path segments only, across chunk boundaries", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "scan-"));
    const f = path.join(dir, "log");
    writeFileSync(f, `${"x".repeat(9 * 1024 * 1024 - 10)}/d/IB-foo/src and /d/IB-foo-bar`);
    const found = await scanFileForPaths(f, ["/d/IB-foo", "/d/IB-fo", "/d/IB-baz"]);
    expect([...found]).toEqual(["/d/IB-foo"]);
    rmSync(dir, { recursive: true, force: true });
  });
});
