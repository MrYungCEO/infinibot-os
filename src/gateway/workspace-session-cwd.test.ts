import os from "node:os";
import { describe, expect, it } from "vitest";
import { resolveSessionToolCwd, clearSessionToolCwdForTest } from "../agents/session-tool-cwd.js";
import { bindWorkspaceSessionCwd } from "./workspace-session-cwd.js";

describe("bindWorkspaceSessionCwd", () => {
  it("binds the selected project dir as the session tool cwd", () => {
    clearSessionToolCwdForTest();
    const dir = os.tmpdir();
    const key = "agent:coder:workspace-abc";
    expect(bindWorkspaceSessionCwd(key, (id) => (id === "abc" ? { path: dir } : undefined))).toBe(
      dir,
    );
    expect(resolveSessionToolCwd(key)).toBe(dir);
  });
  it("ignores non-workspace sessions and missing dirs", () => {
    clearSessionToolCwdForTest();
    expect(
      bindWorkspaceSessionCwd("agent:main:main", () => ({ path: os.tmpdir() })),
    ).toBeUndefined();
    expect(
      bindWorkspaceSessionCwd("agent:coder:workspace-x", () => ({ path: "/nope/zzz" })),
    ).toBeUndefined();
  });
});

describe("bindWorkspaceSessionCwd (remote workspace on a satellite)", () => {
  it("binds the master-forwarded folder when this device has no directory row, and guards secrets", () => {
    clearSessionToolCwdForTest();
    const key = "agent:coder:workspace-remote1";
    const none = () => undefined;
    expect(bindWorkspaceSessionCwd(key, none, os.tmpdir())).toBe(os.tmpdir());
    expect(resolveSessionToolCwd(key)).toBe(os.tmpdir());
    clearSessionToolCwdForTest();
    expect(bindWorkspaceSessionCwd(key, none, `${os.homedir()}/.ssh`)).toBeUndefined();
    expect(resolveSessionToolCwd(key)).toBeUndefined();
  });
});
