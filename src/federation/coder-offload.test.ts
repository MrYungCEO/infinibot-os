import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_OFFLOAD,
  fedBackend,
  fetchResultBranch,
  inspectRepo,
  localLoad,
  readOffloadSettings,
  writeOffloadSettings,
} from "./coder-offload.js";
import { coderCommand } from "./work-runner.js";
import { rankNodes, type SchedNode, type WorkSpec } from "./work-scheduler.js";

let tmp: string;
let prevState: string | undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coder-offload-"));
  prevState = process.env.INFINIBOT_STATE_DIR;
  process.env.INFINIBOT_STATE_DIR = path.join(tmp, "state");
});
afterEach(() => {
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("offload settings", () => {
  it("defaults to when-busy and persists changes", () => {
    expect(readOffloadSettings()).toEqual(DEFAULT_OFFLOAD);
    const next = writeOffloadSettings({ mode: "prefer-satellite", busyLocalCoders: 2 });
    expect(next.mode).toBe("prefer-satellite");
    expect(readOffloadSettings()).toMatchObject({ mode: "prefer-satellite", busyLocalCoders: 2 });
  });
  it("rejects unknown modes and clamps numbers", () => {
    expect(() => writeOffloadSettings({ mode: "always" as never })).toThrow(/mode must be/);
    expect(writeOffloadSettings({ busyLoadPerCore: -3 }).busyLoadPerCore).toBe(0.05);
  });
});

describe("localLoad", () => {
  it("is busy when running coders reach the threshold", () => {
    const s = { ...DEFAULT_OFFLOAD, busyLoadPerCore: 999, busyMinFreeMemMB: 0, busyLocalCoders: 3 };
    expect(localLoad(s, 2).busy).toBe(false);
    const l = localLoad(s, 3);
    expect(l.busy).toBe(true);
    expect(l.reasons.join()).toMatch(/3 coders running/);
  });
});

describe("fedBackend", () => {
  it("maps tool backends; grok has no satellite runner", () => {
    expect(fedBackend("claude-code")).toBe("claude");
    expect(fedBackend("codex")).toBe("codex");
    expect(fedBackend("grok")).toBeNull();
  });
});

describe("coderCommand autoApprove", () => {
  it("claude: bypassPermissions only when asked", () => {
    expect(coderCommand({ kind: "coder", backend: "claude", prompt: "x" }).args).toContain(
      "acceptEdits",
    );
    expect(
      coderCommand({ kind: "coder", backend: "claude", prompt: "x", autoApprove: true }).args,
    ).toContain("bypassPermissions");
  });
});

describe("rankNodes needGit", () => {
  const node: SchedNode = {
    nodeId: "n1",
    nodeName: "lap",
    online: true,
    report: {
      ready: ["coder.claude"],
      cpu: { loadPct: 10 },
      memory: { usedPct: 10, freeMB: 9000 },
      gpus: [],
    } as never,
  };
  const spec: WorkSpec = {
    title: "t",
    repo: {},
    baseSha: "",
    targetBranch: "",
    requires: [],
    run: { kind: "command", cmd: "" },
  };
  it("requires git for repo work, not for agent placement", () => {
    expect(rankNodes(spec, [node], new Map())[0].eligible).toBe(false);
    expect(rankNodes(spec, [node], new Map(), 2, [], false)[0].eligible).toBe(true);
  });
});

describe("inspectRepo + fetchResultBranch", () => {
  it("needs HEAD on the remote, reports dirty, fetches fed/ branches", async () => {
    const remote = path.join(tmp, "remote.git");
    const work = path.join(tmp, "work");
    git(tmp, "init", "-q", "--bare", "-b", "main", remote);
    git(tmp, "clone", "-q", remote, work);
    fs.writeFileSync(path.join(work, "a.txt"), "1\n");
    git(work, "add", ".");
    git(work, "commit", "-qm", "base");
    // local commit not pushed yet
    let info = await inspectRepo(work, true);
    expect(info.ok).toBe(false);
    expect(info.reason).toMatch(/not pushed/);
    git(work, "push", "-q", "origin", "main");
    expect((await inspectRepo(work)).reason).toMatch(/local path/);
    info = await inspectRepo(work, true);
    expect(info).toMatchObject({ ok: true, branch: "main", remoteName: "origin", dirty: false });
    fs.writeFileSync(path.join(work, "a.txt"), "2\n");
    expect((await inspectRepo(work, true)).dirty).toBe(true);

    // a satellite pushes fed/<task>/<device>
    const sat = path.join(tmp, "sat");
    git(tmp, "clone", "-q", remote, sat);
    git(sat, "checkout", "-qb", "fed/fedw-1/lap");
    fs.writeFileSync(path.join(sat, "b.txt"), "sat\n");
    git(sat, "add", ".");
    git(sat, "commit", "-qm", "sat work");
    git(sat, "push", "-q", "origin", "fed/fedw-1/lap");
    const head = git(sat, "rev-parse", "HEAD");
    const r = await fetchResultBranch(work, "origin", "fed/fedw-1/lap");
    expect(r).toMatchObject({ ok: true, ref: "origin/fed/fedw-1/lap", sha: head });
    // fetch only: the working tree and branch are untouched
    expect(git(work, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(fs.readFileSync(path.join(work, "a.txt"), "utf8")).toBe("2\n");
    expect((await fetchResultBranch(work, "origin", "main")).ok).toBe(false);
  });
});
