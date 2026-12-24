import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { gitHandlers } from "./git.js";

function call(method: string, params: Record<string, unknown>) {
  return new Promise<{ ok: boolean; payload: any; error: any }>((resolve) => {
    void (gitHandlers as any)[method]({
      params,
      respond: (ok: boolean, payload: unknown, error: unknown) => resolve({ ok, payload, error }),
    });
  });
}

describe("git.* through /bin/sh", () => {
  const repo = mkdtempSync(join(tmpdir(), "git-log-format-"));
  execSync(
    "git init -q -b main && git -c user.name=T -c user.email=t@t commit -q --allow-empty -m 'first | piped subject'",
    { cwd: repo },
  );
  writeFileSync(join(repo, "a.txt"), "a");

  it("git.log parses commits (the pipe-separated --format is quoted for the shell)", async () => {
    const res = await call("git.log", { cwd: repo, limit: 5 });
    expect(res.ok).toBe(true);
    expect(res.payload.commits).toHaveLength(1);
    expect(res.payload.commits[0]).toMatchObject({
      author: "T",
      email: "t@t",
      message: "first | piped subject",
    });
    expect(res.payload.commits[0].short).toMatch(/^[0-9a-f]{7,}$/);
  });

  it("git.branches lists local branches (%(refname:short) is quoted)", async () => {
    const res = await call("git.branches", { cwd: repo });
    expect(res.ok).toBe(true);
    expect(JSON.stringify(res.payload)).toContain("main");
  });
});

describe("git.* through cmd.exe (Windows satellites)", () => {
  it("no git argument relies on single quotes or an unquoted pipe", async () => {
    // cmd.exe treats ' as a literal character and | as a pipe, so a
    // single-quoted --format broke git.log on Windows ("'%h' is not recognized").
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./git.ts", import.meta.url), "utf-8");
    const calls = [...src.matchAll(/(?:safeGit|git)\(\s*(["'`])((?:(?!\1).)*)\1/g)].map(
      (m) => m[2],
    );
    expect(calls.length).toBeGreaterThan(5);
    for (const raw of calls) {
      // Drop ${...} JS expressions; only the literal shell text matters.
      const args = raw.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "X");
      expect(args, raw).not.toMatch(/'/);
      expect(args.replace(/"[^"]*"/g, ""), raw).not.toMatch(/\|/);
    }
    expect(src).toMatch(/--format=%H%x1f%h/);
  });
});
