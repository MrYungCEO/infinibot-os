import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { authorizeGatewayMethod } from "../server-methods.js";
import {
  branchOf,
  durableFacts,
  modelFromLauncher,
  terminalLiveHandlers,
} from "./terminal-live.js";

describe("terminal.live", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "terminal-live-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("needs the same admin scope as the other terminal methods", () => {
    const client = (scopes: string[]) =>
      ({ connId: "c", connect: { role: "operator", scopes } }) as never;
    for (const method of [...Object.keys(terminalLiveHandlers), "terminal.peek"]) {
      expect(
        authorizeGatewayMethod(method, client(["operator.read", "operator.write"])),
      ).not.toBeNull();
      expect(authorizeGatewayMethod(method, client(["operator.admin"]))).toBeNull();
    }
  });

  it("reads a run's facts from its folder, never its environment", () => {
    writeFileSync(
      path.join(dir, "meta.json"),
      JSON.stringify({ command: "/bin/codex", cwd: "/w", startedAt: 5 }),
    );
    writeFileSync(path.join(dir, "accept.json"), JSON.stringify({ label: "Fix it" }));
    writeFileSync(
      path.join(dir, "launch.sh"),
      "export API_KEY='sk-secret'\n'/bin/codex' 'exec' '-m' 'gpt-5.6-sol' 'do it' > x\n",
    );
    writeFileSync(path.join(dir, "exit.code"), "");
    const facts = durableFacts("k1", dir);
    expect(facts).toMatchObject({
      backend: "codex",
      cwd: "/w",
      label: "Fix it",
      model: "gpt-5.6-sol",
      exitCode: null,
    });
    expect(JSON.stringify(facts)).not.toContain("secret");
    writeFileSync(path.join(dir, "exit.code"), "3");
    expect(durableFacts("k1", dir).exitCode).toBe(3);
    expect(modelFromLauncher("'claude' '-p' 'hi'")).toBeUndefined();
  });

  it("finds the branch in a checkout, a worktree and a subfolder", () => {
    const repo = path.join(dir, "repo");
    const tree = path.join(dir, "tree");
    mkdirSync(path.join(repo, ".git/worktrees/t"), { recursive: true });
    mkdirSync(path.join(repo, "src/deep"), { recursive: true });
    mkdirSync(tree);
    writeFileSync(path.join(repo, ".git/HEAD"), "ref: refs/heads/feat/a\n");
    writeFileSync(path.join(repo, ".git/worktrees/t/HEAD"), "ref: refs/heads/fix/b\n");
    writeFileSync(path.join(tree, ".git"), `gitdir: ${path.join(repo, ".git/worktrees/t")}\n`);
    expect([branchOf(repo), branchOf(path.join(repo, "src/deep")), branchOf(tree)]).toEqual([
      "feat/a",
      "feat/a",
      "fix/b",
    ]);
  });
});
