/**
 * A failed backup is no dead end for a person, and stays one for everything else:
 * the token, the update RPCs that take it, and the two runners behind them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  spawn,
}));
vi.mock("./restart.js", async (orig) => ({
  ...(await orig<typeof import("./restart.js")>()),
  scheduleGatewaySigusr1Restart: vi.fn(() => ({ ok: true })),
}));
vi.mock("./restart-sentinel.js", async (orig) => ({
  ...(await orig<typeof import("./restart-sentinel.js")>()),
  writeRestartSentinel: vi.fn(async () => "/sentinel"),
}));
vi.mock("./prod-updater.js", async (orig) => ({
  ...(await orig<typeof import("./prod-updater.js")>()),
  preflight: vi.fn(async () => ({ ok: true })),
}));

import { EventEmitter } from "node:events";
import { prodUpdateHandlers } from "../gateway/server-methods/prod-update.js";
import { updateHandlers } from "../gateway/server-methods/update.js";
import { autoUpdateHandlers } from "../gateway/server-methods/auto-update.js";
import { offerManualBackup, redeemManualBackup } from "./manual-backup.js";
import { scheduleGatewaySigusr1Restart } from "./restart.js";
import { initAutoUpdateServer, stopAutoUpdateServer } from "./auto-update.js";
import { runGatewayUpdate } from "./update-runner.js";

const as = (mode: string) => ({ connect: { client: { mode } } });
const person = as("webchat");

let home = "";
const saved = { ...process.env };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ib-manual-backup-"));
  process.env.INFINIBOT_STATE_DIR = path.join(home, "data");
  fs.mkdirSync(process.env.INFINIBOT_STATE_DIR);
  fs.writeFileSync(path.join(home, "file"), "");
  // Every real backup fails: its folder can't be created.
  process.env.INFINIBOT_UPDATE_BACKUP_DIR = path.join(home, "file", "sub");
  spawn.mockReset().mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => true,
    });
    setImmediate(() => child.emit("close", 0));
    return child;
  });
  vi.mocked(scheduleGatewaySigusr1Restart).mockClear();
});
afterEach(() => {
  stopAutoUpdateServer();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(home, { recursive: true, force: true });
});

// oxlint-disable-next-line typescript/no-explicit-any
async function rpc(handlers: any, method: string, params: object, client: unknown): Promise<any> {
  let out: unknown;
  await handlers[method]({
    params,
    client,
    context: { broadcast: () => {} },
    respond: (_ok: boolean, payload: unknown, error: unknown) => void (out = payload ?? error),
  });
  return out;
}

describe("the one-time token", () => {
  it("works once, for the same update, while it is fresh", () => {
    const a = offerManualBackup(person, "npm:1", 0)!;
    expect(a.dataDir).toBe(path.join(home, "data"));
    expect(redeemManualBackup(person, "npm:2", a.token, 1)).toBe(false);
    expect(redeemManualBackup(person, "npm:1", "guess", 1)).toBe(false);
    expect(redeemManualBackup(person, "npm:1", a.token, 1)).toBe(true);
    expect(redeemManualBackup(person, "npm:1", a.token, 1)).toBe(false);
    const b = offerManualBackup(person, "npm:1", 0)!;
    expect(redeemManualBackup(person, "npm:1", b.token, 3 * 60 * 60_000)).toBe(false);
  });

  it("is never given to, or taken from, anything but a person's window", () => {
    const { token } = offerManualBackup(person, "npm:1")!;
    for (const c of [null, undefined, {}, as("backend"), as("cli"), as("node")]) {
      expect(offerManualBackup(c, "npm:x")).toBeUndefined();
      expect(redeemManualBackup(c, "npm:1", token)).toBe(false);
    }
    expect(redeemManualBackup(person, "npm:1", token)).toBe(true);
  });
});

describe("update.prod.install", () => {
  it("failed backup → offer → yes installs once; the next install needs a backup again", async () => {
    const install = (p: object, client: unknown = person) =>
      rpc(prodUpdateHandlers, "update.prod.install", { version: "9.9.9", ...p }, client);
    const r = await install({});
    expect(r).toMatchObject({
      ok: false,
      errorKind: "backup",
      manualBackup: { dataDir: path.join(home, "data") },
    });
    expect(spawn).not.toHaveBeenCalled();
    const manualBackupToken = r.manualBackup.token;
    expect(await install({ manualBackupToken }, as("backend"))).toMatchObject({
      ok: false,
      errorKind: "backup",
    });
    expect(await install({ manualBackupToken: true })).toMatchObject({ ok: false });
    expect(spawn).not.toHaveBeenCalled();
    // The refusal above replaced the offer, so take the newest one.
    const fresh = (await install({})).manualBackup.token;
    expect(await install({ manualBackupToken: fresh })).toMatchObject({ ok: true });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(await install({ manualBackupToken: fresh })).toMatchObject({
      ok: false,
      errorKind: "backup",
    });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("an agent or an in-process caller gets the refusal and no way on", async () => {
    for (const client of [null, as("backend"), as("cli")]) {
      const r = await rpc(prodUpdateHandlers, "update.prod.install", { version: "9.9.9" }, client);
      expect(r).toMatchObject({ ok: false, errorKind: "backup" });
      expect(r.manualBackup).toBeUndefined();
    }
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("source updates", () => {
  it("update.run refuses without a restart; only a person is offered the way on", async () => {
    const r = await rpc(updateHandlers, "update.run", {}, person);
    expect(r).toMatchObject({ ok: false, restart: null, result: { reason: "backup-failed" } });
    expect(r.manualBackup.token).toBeTruthy();
    const agent = await rpc(
      updateHandlers,
      "update.run",
      { manualBackupToken: r.manualBackup.token },
      as("backend"),
    );
    expect(agent).toMatchObject({ ok: false, result: { reason: "backup-failed" } });
    expect(agent.manualBackup).toBeUndefined();
    expect(scheduleGatewaySigusr1Restart).not.toHaveBeenCalled();
  });

  it("update.auto.apply: same offer; the timer's own applyUpdate() always needs a backup", async () => {
    const server = initAutoUpdateServer({ config: { enabled: false } } as never);
    (server as unknown as { root: string }).root = home;
    const r = await rpc(autoUpdateHandlers, "update.auto.apply", {}, person);
    expect(r.result).toMatchObject({ applied: false, result: { reason: "backup-failed" } });
    const again = await rpc(
      autoUpdateHandlers,
      "update.auto.apply",
      { manualBackupToken: r.manualBackup.token },
      person,
    );
    expect(again.result.result?.reason).not.toBe("backup-failed");
    expect((await server.applyUpdate()).result?.reason).toBe("backup-failed");
  });

  it("runGatewayUpdate skips the gate only on the explicit yes", async () => {
    const backup = vi.fn(async () => {
      throw new Error("disk full");
    });
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "", code: 1 }));
    const run = (manualBackupConfirmed?: boolean) =>
      runGatewayUpdate({ backup, runCommand, cwd: home, manualBackupConfirmed });
    expect((await run()).reason).toBe("backup-failed");
    expect(runCommand).not.toHaveBeenCalled();
    expect((await run(true)).reason).not.toBe("backup-failed");
    expect(backup).toHaveBeenCalledTimes(1);
  });
});
