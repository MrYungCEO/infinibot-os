import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendStorageAudit,
  canGrantOnPeer,
  discoverRepos,
  isInsideRoots,
  readStorageAudit,
} from "./federation-storage.js";

describe("isInsideRoots", () => {
  const roots = [{ path: "C:\\Users\\me\\code" }, { path: "/home/me/repos/" }];
  it("accepts paths inside a shared root (any separator, case-insensitive)", () => {
    expect(isInsideRoots("C:\\Users\\me\\code\\app", roots)).toBe(true);
    expect(isInsideRoots("c:/users/me/code", roots)).toBe(true);
    expect(isInsideRoots("/home/me/repos/x/y", roots)).toBe(true);
    expect(isInsideRoots("/state/files/p", [], "/state/files")).toBe(true);
  });
  it("rejects siblings, parents and traversal", () => {
    expect(isInsideRoots("C:\\Users\\me\\codex", roots)).toBe(false);
    expect(isInsideRoots("C:\\Users\\me", roots)).toBe(false);
    expect(isInsideRoots("/home/me/repos/../secrets", roots)).toBe(false);
    expect(isInsideRoots("/etc", roots)).toBe(false);
  });
});

describe("canGrantOnPeer", () => {
  const paired = [
    { satelliteId: "sat-a", nodeId: "node_a" },
    { satelliteId: "sat-b", nodeId: "node_b", revokedAt: 5 },
  ] as never;
  it("only lets the satellite's own window grant folders on that satellite", () => {
    expect(canGrantOnPeer("node_a", { federationSatelliteId: "sat-a" } as never, paired)).toBe(
      true,
    );
    expect(canGrantOnPeer("node_a", { federationSatelliteId: "sat-x" } as never, paired)).toBe(
      false,
    );
    expect(canGrantOnPeer("node_a", { connect: {} } as never, paired)).toBe(false);
    expect(canGrantOnPeer("node_b", { federationSatelliteId: "sat-b" } as never, paired)).toBe(
      false,
    );
  });
  it("lets local clients grant locally but not a satellite window", () => {
    expect(canGrantOnPeer("local", { connect: {} } as never, paired)).toBe(true);
    expect(canGrantOnPeer("local", { federationSatelliteId: "sat-a" } as never, paired)).toBe(
      false,
    );
  });
});

describe("discoverRepos + audit", () => {
  it("finds repos only under the roots and records audit entries", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fedstore-"));
    fs.mkdirSync(path.join(dir, "root", "app", ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "root", "group", "lib", ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "root", "node_modules", "pkg", ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "outside", ".git"), { recursive: true });
    const repos = discoverRepos([{ path: path.join(dir, "root") }])
      .map((r) => r.name)
      .sort();
    expect(repos).toEqual(["app", "lib"]);

    const file = path.join(dir, "audit.jsonl");
    appendStorageAudit(
      { ts: 1, peerId: "node_a", method: "files.write", path: "/x", ok: true, actor: "t" },
      file,
    );
    appendStorageAudit(
      {
        ts: 2,
        peerId: "node_a",
        method: "git.commit",
        path: "/x",
        ok: false,
        error: "no",
        actor: "t",
      },
      file,
    );
    const entries = readStorageAudit(10, file);
    expect(entries.map((e) => e.method)).toEqual(["git.commit", "files.write"]);
  });
});

import { unsafeGitArg } from "./federation-storage.js";
describe("unsafeGitArg", () => {
  it("allows plain refs/files and blocks shell metacharacters", () => {
    expect(
      unsafeGitArg({ cwd: "C:\\a b\\(x)", files: ["src/a.ts", "."], branch: "feat/x-1" }),
    ).toBeNull();
    expect(unsafeGitArg({ message: "fix: edit from TEST_LAPTOP (federation)" })).toBeNull();
    expect(unsafeGitArg({ files: ["a; rm -rf /"] })).toMatch(/files/);
    expect(unsafeGitArg({ branch: "$(id)" })).toMatch(/branch/);
    expect(unsafeGitArg({ message: "x `id`" })).toMatch(/commit message/);
    expect(unsafeGitArg({ message: "x $(id)" })).toMatch(/commit message/);
  });
});

describe("discoverRepos includes the main files folder", () => {
  it("finds a repo two levels inside the InfiniBot files folder", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "fedstorage-main-"));
    fs.mkdirSync(path.join(base, "fed-parity-1213", "demo-repo", ".git"), { recursive: true });
    const repos = discoverRepos([{ path: base, name: "InfiniBot files" }]);
    expect(repos.map((r) => path.basename(r.path))).toContain("demo-repo");
    fs.rmSync(base, { recursive: true, force: true });
  });
});
