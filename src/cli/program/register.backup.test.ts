/**
 * The desktop updater's contract with the CLI, through the real command line:
 * 2026.12.13 – 2026.12.17 could not update because `backup create --json`
 * printed plain text and nothing ran the two sides together.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRuntime } from "../../runtime.js";
import { registerBackupCommands } from "./register.backup.js";

const require = createRequire(import.meta.url);
const { runPreUpdateBackup } = require("../../../electron/desktop-update.js");

let home = "";
const saved = { ...process.env };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ib-backup-cli-"));
  process.env.HOME = home;
  process.env.INFINIBOT_STATE_DIR = path.join(home, ".infinibot");
  delete process.env.INFINIBOT_UPDATE_BACKUP_DIR;
  fs.mkdirSync(path.join(home, ".infinibot/memory"), { recursive: true });
  fs.writeFileSync(path.join(home, ".infinibot/memory/a.md"), "hi");
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(home, { recursive: true, force: true });
});

/** Stands in for child_process.spawn: same argv, real commander program, real backup. */
function cliSpawn(_cmd: string, args: string[]) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: () => true,
  });
  let code = 0;
  vi.spyOn(defaultRuntime, "log").mockImplementation(
    (m: unknown) => void child.stdout.emit("data", `${m}\n`),
  );
  vi.spyOn(defaultRuntime, "error").mockImplementation(
    (m: unknown) => void child.stderr.emit("data", `${m}\n`),
  );
  vi.spyOn(defaultRuntime, "exit").mockImplementation(((c: number) => void (code = c)) as never);
  const program = new Command();
  registerBackupCommands(program);
  setImmediate(
    () => void program.parseAsync(args, { from: "user" }).then(() => child.emit("close", code)),
  );
  return child;
}
const backup = () =>
  runPreUpdateBackup({
    spawnFn: cliSpawn,
    invocation: { command: "infinibot", args: [] },
    env: {},
    appVersion: "2026.12.17",
    targetVersion: "2026.12.18",
  });

describe("desktop updater ↔ `infinibot backup create`", () => {
  it("a verified backup is understood as one", async () => {
    const r = await backup();
    expect(r).toMatchObject({ ok: true, fileCount: 1 });
    expect(fs.existsSync(path.join(r.dir, "state.tar.gz"))).toBe(true);
  });

  it("an empty data folder still gets a verified (empty) backup", async () => {
    fs.rmSync(path.join(home, ".infinibot"), { recursive: true });
    fs.mkdirSync(path.join(home, ".infinibot"));
    expect(await backup()).toMatchObject({ ok: true, fileCount: 0 });
  });

  it("a refused backup arrives with its code and message", async () => {
    fs.writeFileSync(path.join(home, "file"), "");
    process.env.INFINIBOT_UPDATE_BACKUP_DIR = path.join(home, "file", "sub");
    expect(await backup()).toMatchObject({
      ok: false,
      code: "create-failed",
      error: expect.stringContaining("cannot create the backup folder"),
    });
  });

  it("list and verify honour --json too", async () => {
    await backup();
    for (const sub of ["list", "verify"]) {
      const out: string[] = [];
      vi.spyOn(defaultRuntime, "log").mockImplementation((m: unknown) => void out.push(String(m)));
      const program = new Command();
      registerBackupCommands(program);
      await program.parseAsync(["backup", sub, "--json"], { from: "user" });
      expect(() => JSON.parse(out.join("\n"))).not.toThrow();
    }
  });
});
