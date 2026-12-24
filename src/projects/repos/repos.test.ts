import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browseDirectories, rememberRecentRepo, readRecentRepos } from "./browse.js";
import { inspectRepo, redactRemote, remoteSlug } from "./git-info.js";
import {
  closeAllRepoWatchers,
  extractImports,
  isSecretFileName,
  isSecureExcluded,
  readRepoFile,
  resolveImport,
  scanRepoGraph,
} from "./graph-scan.js";

let tmp: string;
let repo: string;

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
    stdio: "ignore",
  });
}

function write(rel: string, body: string) {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ib-project-repos-"));
  repo = path.join(tmp, "demo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  write("src/index.ts", 'import { a } from "./lib/a.js";\nexport * from "./lib/b";\n');
  write("src/lib/a.ts", 'import "../util";\nexport const a = 1;\n');
  write("src/lib/b.ts", "export const b = 2;\n");
  write("src/util/index.ts", "export {};\n");
  write("py/pkg/__init__.py", "");
  write("py/pkg/mod.py", "from . import helpers\nimport os\n");
  write("py/pkg/helpers.py", "x = 1\n");
  write("node_modules/dep/index.js", "module.exports = 1;\n");
  write("dist/out.js", "1\n");
  write("vault.ibsec", "sealed\n");
  write("README.md", "# demo\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", "https://user:secret@github.com/acme/demo.git");
  write("src/lib/b.ts", "export const b = 3;\n");
});

afterAll(() => {
  closeAllRepoWatchers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("git-info", () => {
  it("inspects a repo: branch, remote (redacted), last commit, dirty", async () => {
    const info = await inspectRepo(path.join(repo, "src"), { fresh: true });
    expect(info.isRepo).toBe(true);
    expect(info.root).toBe(fs.realpathSync(repo));
    expect(info.branch).toBe("main");
    expect(info.remote).toBe("https://github.com/acme/demo.git");
    expect(info.remoteSlug).toBe("acme/demo");
    expect(info.lastCommit?.subject).toBe("init");
    expect(info.dirty).toBe(true);
    expect(info.dirtyCount).toBe(1);
  });

  it("rejects non-repos and missing paths", async () => {
    expect((await inspectRepo(tmp, { fresh: true })).isRepo).toBe(false);
    expect((await inspectRepo(path.join(tmp, "nope"))).error).toMatch(/does not exist/);
  });

  it("parses remotes", () => {
    expect(remoteSlug("git@github.com:me/app.git")).toBe("me/app");
    expect(redactRemote("https://tok@github.com/me/app")).toBe("https://github.com/me/app");
  });
});

describe("browse", () => {
  it("lists sub-directories and flags repos", async () => {
    const res = await browseDirectories({ path: tmp });
    expect(res.entries.map((e) => e.name)).toEqual(["demo"]);
    expect(res.entries[0].isRepo).toBe(true);
    expect(res.entries[0].repo?.branch).toBe("main");
  });

  it("remembers recents", () => {
    const state = path.join(tmp, "state");
    rememberRecentRepo(state, repo);
    rememberRecentRepo(state, repo);
    expect(readRecentRepos(state)).toEqual([repo]);
  });
});

describe("graph-scan", () => {
  it("extracts and resolves TS/JS and Python imports", () => {
    const files = new Set(["src/lib/a.ts", "src/util/index.ts", "py/pkg/helpers.py"]);
    expect(extractImports('import x from "./a.js"; require("y")', "ts")).toEqual(["./a.js", "y"]);
    expect(resolveImport("src/index.ts", "./lib/a.js", "ts", files)).toBe("src/lib/a.ts");
    expect(resolveImport("src/lib/a.ts", "../util", "ts", files)).toBe("src/util/index.ts");
    expect(resolveImport("src/index.ts", "react", "ts", files)).toBeNull();
    expect(resolveImport("py/pkg/mod.py", ".helpers", "py", files)).toBe("py/pkg/helpers.py");
  });

  it("scans files, skips ignored + secure paths, adds import edges and heat", async () => {
    const g = await scanRepoGraph(repo, { fresh: true });
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(ids.has("src/index.ts")).toBe(true);
    expect(ids.has("py/pkg/mod.py")).toBe(true);
    expect([...ids].some((i) => i.startsWith("node_modules") || i.startsWith("dist"))).toBe(false);
    expect(ids.has("vault.ibsec")).toBe(false);
    const imports = g.edges.filter((e) => e.kind === "import");
    expect(imports).toContainEqual(
      expect.objectContaining({ source: "src/index.ts", target: "src/lib/a.ts" }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ source: "src/index.ts", target: "src/lib/b.ts" }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ source: "py/pkg/mod.py", target: "py/pkg/helpers.py" }),
    );
    const idx = g.nodes.find((n) => n.id === "src/index.ts");
    expect(idx?.lang).toBe("ts");
    expect(idx?.commits).toBe(1);
    expect(g.stats.files).toBe(8); // vault.ibsec excluded
  });

  it("collapses directories under a tight node budget and expands on request", async () => {
    const tight = await scanRepoGraph(repo, { fresh: true, maxNodes: 100 });
    expect(tight.nodes.length).toBeLessThanOrEqual(100);
    const opened = await scanRepoGraph(repo, { fresh: true, expand: ["src/lib"] });
    expect(opened.nodes.find((n) => n.id === "src/lib")?.expanded).toBe(true);
  });

  it("reads files but refuses traversal, .git and secure files", async () => {
    const f = await readRepoFile(repo, "src/index.ts");
    expect(f.content).toContain("./lib/a.js");
    expect(f.lang).toBe("ts");
    await expect(readRepoFile(repo, "../outside")).rejects.toThrow();
    await expect(readRepoFile(repo, ".git/config")).rejects.toThrow();
    await expect(readRepoFile(repo, "vault.ibsec")).rejects.toThrow(/secure/);
    expect(isSecureExcluded("/x/y.ibsec")).toBe(true);
    write(".env.local", "SECRET=1\n");
    await expect(readRepoFile(repo, ".env.local")).rejects.toThrow(/secrets/);
    expect(isSecretFileName(".env.example")).toBe(false);
    expect(isSecretFileName("server.pem")).toBe(true);
  });
});
