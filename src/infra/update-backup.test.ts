/**
 * Every update needs a verified backup first (P0 2026-12-13):
 *  - real create → verify → restore round trip in a throwaway HOME / state dir
 *  - runGatewayUpdate, the npm install path and plugin updates call the backup
 *    and refuse to touch anything when it fails
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createUpdateBackup,
  ensureBackupBeforeUpdate,
  listUpdateBackups,
  pruneUpdateBackups,
  restoreUpdateBackup,
  UpdateBackupError,
  verifyUpdateBackup,
} from "./update-backup.js";
import { runGatewayUpdate } from "./update-runner.js";
import { runInstall } from "./prod-updater.js";

let home = "";
let state = "";
let root = "";
const saved = { ...process.env };

function write(rel: string, body: string, mode = 0o644) {
  const f = path.join(state, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body, { mode });
  fs.chmodSync(f, mode);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ib-backup-home-"));
  state = path.join(home, ".infinibot");
  root = path.join(home, ".infinibot-backups");
  process.env.HOME = home;
  process.env.INFINIBOT_STATE_DIR = state;
  delete process.env.INFINIBOT_UPDATE_BACKUP_DIR;
  write("infinibot.json", '{"gateway":{"port":18789}}');
  write("agents/main/sessions/s1.jsonl", '{"role":"user","text":"hi"}\n');
  write("memory/notes.md", "# memory\n");
  write("reports/r1.md", "report\n");
  write("plugin-data/infinitrade/journal.json", '{"trades":[1,2,3]}');
  write("secrets/api.json", '{"key":"s3cr3t"}', 0o600);
  write("logs/gateway.log", "noise");
  write("browser/Default/Cookies", "cache");
  write("plugin-data/x/node_modules/dep/index.js", "module");
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(home, { recursive: true, force: true });
});

describe("verified backup round trip (temp HOME)", () => {
  it("create → manifest + checksums → verify → damage → restore puts it back", async () => {
    const b = await createUpdateBackup({ reason: "manual", appVersion: "2026.12.13" });
    expect(b.dir.startsWith(root)).toBe(true);
    expect(b.appVersion).toBe("2026.12.13");
    const manifest = JSON.parse(fs.readFileSync(path.join(b.dir, "manifest.json"), "utf8"));
    const paths = manifest.files.map((f: { path: string }) => f.path).sort();
    expect(paths).toEqual(
      [
        "agents/main/sessions/s1.jsonl",
        "infinibot.json",
        "memory/notes.md",
        "plugin-data/infinitrade/journal.json",
        "reports/r1.md",
        "secrets/api.json",
      ].sort(),
    );
    for (const f of manifest.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.archive.sha256).toMatch(/^[0-9a-f]{64}$/);
    // archive + manifest are private; the backups folder too
    expect(fs.statSync(b.archivePath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(b.dir, "manifest.json")).mode & 0o777).toBe(0o600);
    expect(fs.statSync(root).mode & 0o777).toBe(0o700);
    expect(await verifyUpdateBackup(b.id)).toMatchObject({ ok: true, fileCount: 6 });

    // the user loses data after a bad update
    fs.rmSync(path.join(state, "plugin-data"), { recursive: true });
    write("memory/notes.md", "CORRUPTED");
    fs.rmSync(path.join(state, "secrets/api.json"));

    const r = await restoreUpdateBackup({ id: b.id });
    expect(r.restoredFiles).toBe(6);
    expect(r.safetyBackupId).toBeTruthy();
    expect(fs.readFileSync(path.join(state, "memory/notes.md"), "utf8")).toBe("# memory\n");
    expect(fs.readFileSync(path.join(state, "plugin-data/infinitrade/journal.json"), "utf8")).toBe(
      '{"trades":[1,2,3]}',
    );
    expect(fs.readFileSync(path.join(state, "secrets/api.json"), "utf8")).toBe('{"key":"s3cr3t"}');
    expect(fs.statSync(path.join(state, "secrets/api.json")).mode & 0o777).toBe(0o600);
    // the pre-restore snapshot holds the damaged state (restore is undoable)
    const all = await listUpdateBackups();
    expect(all.find((x) => x.id === r.safetyBackupId)?.reason).toBe("pre-restore");
  });

  it("survives files that vanish, shrink, grow and get replaced while it runs", async () => {
    for (let i = 0; i < 300; i++) write(`agents/a/sessions/s${i}.jsonl`, "x".repeat(20_000 + i));
    write("plugin-data/big.bin", "b".repeat(17 * 1024 * 1024));
    const live = path.join(state, "agents/zz");
    fs.mkdirSync(live, { recursive: true });
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(live, `t${i}.tmp`), "temp");
    fs.writeFileSync(path.join(live, "grow.log"), "start\n");
    let n = 0;
    const churn = setInterval(() => {
      fs.rmSync(path.join(live, `t${n++ % 200}.tmp`), { force: true });
      fs.writeFileSync(path.join(live, "index.json"), "y".repeat((n * 7919) % 50_000));
      fs.appendFileSync(path.join(live, "grow.log"), "more\n");
    }, 1);
    try {
      const b = await createUpdateBackup({ reason: "desktop-update" });
      expect(await verifyUpdateBackup(b.id)).toMatchObject({ ok: true });
      const m = JSON.parse(fs.readFileSync(path.join(b.dir, "manifest.json"), "utf8"));
      const got = new Set(m.files.map((f: { path: string }) => f.path));
      for (let i = 0; i < 300; i++) expect(got.has(`agents/a/sessions/s${i}.jsonl`)).toBe(true);
      expect(got.has("plugin-data/big.bin")).toBe(true);
      expect(fs.readdirSync(b.dir).sort()).toEqual(["manifest.json", "state.tar.gz"]);
    } finally {
      clearInterval(churn);
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "waits for a file held by another program, and refuses by name if it stays held",
    async () => {
      const f = path.join(state, "memory/notes.md");
      fs.chmodSync(f, 0);
      setTimeout(() => fs.chmodSync(f, 0o644), 150);
      const ok = await createUpdateBackup({ reason: "manual", lockedRetryDelaysMs: [100, 400] });
      expect(ok.fileCount).toBe(6);
      fs.chmodSync(f, 0);
      await expect(
        createUpdateBackup({ reason: "manual", lockedRetryDelaysMs: [10] }),
      ).rejects.toMatchObject({
        code: "file-locked",
        message: expect.stringContaining("memory/notes.md"),
      });
      fs.chmodSync(f, 0o644);
      expect(await listUpdateBackups()).toHaveLength(1);
      expect(fs.readdirSync(root).filter((d) => d.startsWith("."))).toEqual([]);
    },
  );

  it("keeps very long paths and names starting with @", async () => {
    const long = `reports/${"long-folder-name-".repeat(6)}/${"another-name-".repeat(8)}/r.md`;
    write(long, "long");
    write("@team/notes.md", "at");
    const b = await createUpdateBackup({ reason: "manual" });
    expect(b.fileCount).toBe(8);
    fs.rmSync(path.join(state, long));
    await restoreUpdateBackup({ id: b.id, safetySnapshot: false });
    expect(fs.readFileSync(path.join(state, long), "utf8")).toBe("long");
  });

  it("a tampered archive fails verification and restore refuses", async () => {
    const b = await createUpdateBackup({ reason: "manual" });
    fs.appendFileSync(b.archivePath, "x");
    await expect(verifyUpdateBackup(b.id)).rejects.toBeInstanceOf(UpdateBackupError);
    await expect(restoreUpdateBackup({ id: b.id })).rejects.toThrow(/checksum/);
  });

  it("keeps the last N", async () => {
    let t = Date.parse("2026-12-13T00:00:00Z");
    for (let i = 0; i < 4; i++) {
      await createUpdateBackup({
        reason: "cli-update",
        keep: 100,
        now: () => new Date((t += 60_000)),
      });
    }
    await pruneUpdateBackups({ keep: 2 });
    expect(await listUpdateBackups()).toHaveLength(2);
  });

  it("disk-space guard refuses with a clear message", async () => {
    await expect(
      createUpdateBackup({ reason: "cli-update", freeSpace: async () => 1024 }),
    ).rejects.toMatchObject({
      code: "disk-space",
      message: expect.stringMatching(/not enough free disk space/),
    });
    expect(await listUpdateBackups()).toHaveLength(0);
  });

  it("ensureBackupBeforeUpdate reuses a fresh backup of the same reason", async () => {
    const a = await ensureBackupBeforeUpdate({ reason: "plugin-update", reuseWithinMs: 60_000 });
    const b = await ensureBackupBeforeUpdate({ reason: "plugin-update", reuseWithinMs: 60_000 });
    expect(b.id).toBe(a.id);
  });
});

describe("no verified backup → no update", () => {
  it("runGatewayUpdate calls the backup first", async () => {
    const backup = vi.fn(async () => ({}));
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "", code: 1 }));
    await runGatewayUpdate({ backup, runCommand, cwd: home, timeoutMs: 1000 });
    expect(backup).toHaveBeenCalledWith({ reason: "gateway-update" });
    expect(backup.mock.invocationCallOrder[0]).toBeLessThan(
      runCommand.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("runGatewayUpdate aborts before running any command when the backup fails", async () => {
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "", code: 0 }));
    const r = await runGatewayUpdate({
      backup: async () => {
        throw new UpdateBackupError("disk-space", "not enough free disk space");
      },
      runCommand,
      cwd: home,
    });
    expect(r.status).toBe("error");
    expect(r.reason).toBe("backup-failed");
    expect(r.steps[0]?.stderrTail).toMatch(
      /Update cancelled.*verified backup.*Nothing was changed/,
    );
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("the real gate: a failing real backup (backup dir unwritable) aborts runGatewayUpdate", async () => {
    const blocker = path.join(home, "blocker");
    fs.writeFileSync(blocker, "file, not a dir");
    process.env.INFINIBOT_UPDATE_BACKUP_DIR = path.join(blocker, "sub");
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "", code: 0 }));
    const r = await runGatewayUpdate({ runCommand, cwd: home });
    expect(r.reason).toBe("backup-failed");
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("npm/pnpm global install refuses without a backup (never spawns the manager)", async () => {
    const lines: string[] = [];
    const r = await runInstall({
      version: "9.9.9",
      backup: async () => {
        throw new Error("disk full");
      },
      onProgress: (p) => {
        if (p.kind === "line") lines.push(p.line);
      },
    });
    expect(r).toMatchObject({ ok: false, errorKind: "backup", exitCode: null });
    expect(r.hint).toMatch(/Update cancelled/);
    expect(lines.join("\n")).toMatch(/Nothing was changed/);
  });
});

describe("plugin updates", () => {
  it("updateNpmInstalledPlugins reports the backup failure and installs nothing", async () => {
    const { updateNpmInstalledPlugins } = await import("../plugins/update.js");
    const config = {
      plugins: {
        installs: { demo: { source: "npm", spec: "@acme/demo@latest", installPath: "/nowhere" } },
      },
    } as unknown as Parameters<typeof updateNpmInstalledPlugins>[0]["config"];
    const r = await updateNpmInstalledPlugins({
      config,
      backup: async () => {
        throw new UpdateBackupError("create-failed", "backup folder is read-only");
      },
    });
    expect(r.outcomes).toEqual([
      expect.objectContaining({
        pluginId: "demo",
        status: "error",
        message: expect.stringMatching(/Update cancelled/),
      }),
    ]);
    expect(r.changed).toBe(false);
  });
});
