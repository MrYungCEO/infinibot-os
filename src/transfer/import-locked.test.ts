/**
 * Windows semantics: a file the running gateway holds open (SQLite without
 * FILE_SHARE_DELETE, e.g. content-intel.db) can't be renamed or unlinked —
 * EBUSY. Owner bug 11-15: "EBUSY: resource busy or locked, unlink
 * 'C:\Users\…\.infinibot\content-intel.db' — rolled back".
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { exportBundle } from "./export.js";
import {
  applyPendingImports,
  hasPendingImports,
  importBundle,
  isComplete,
  readImportState,
  retryLocked,
  rollbackJournal,
  type FsOps,
} from "./import.js";

let root: string;

function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function sqlite(file: string, rows: string[]) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, v TEXT)");
  for (const v of rows) db.prepare("INSERT INTO items (v) VALUES (?)").run(v);
  db.close();
}

function rowsOf(file: string): string[] {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare("SELECT v FROM items ORDER BY id").all() as { v: string }[]).map((r) => r.v);
  } finally {
    db.close();
  }
}

const installer = {
  check: async () => ({ available: true, how: "bundled" as const }),
  install: async () => ({ ok: true }),
};

/** Mimics Windows: rename/unlink of a "held" path fails with EBUSY (like an open SQLite handle). */
function windowsLocks(held: Set<string>, opts: { failFirst?: number } = {}) {
  let left = opts.failFirst ?? Infinity;
  const busy = (p: string) => {
    if (held.has(path.resolve(p)) && left > 0) {
      left -= 1;
      const e = new Error(`EBUSY: resource busy or locked, unlink '${p}'`) as NodeJS.ErrnoException;
      e.code = "EBUSY";
      throw e;
    }
  };
  const calls: string[] = [];
  const ops: FsOps = {
    rename: async (a, b) => {
      calls.push(`rename ${path.basename(a)} → ${path.basename(b)}`);
      busy(a);
      busy(b);
      await fs.promises.rename(a, b);
    },
    rm: async (p, o) => {
      calls.push(`rm ${path.basename(p)}`);
      busy(p);
      await fs.promises.rm(p, o);
    },
    copyFile: async (a, b) => {
      busy(b);
      await fs.promises.copyFile(a, b);
    },
  };
  return { ops, calls };
}

async function setup() {
  const sHome = path.join(root, "src");
  const sState = path.join(sHome, ".infinibot");
  write(
    path.join(sState, "infinibot.json"),
    JSON.stringify({ agents: { defaults: { workspace: path.join(sHome, "infinibot") } } }),
  );
  sqlite(path.join(sState, "content-intel.db"), ["incoming-1", "incoming-2", "incoming-3"]);
  write(path.join(sState, "notes/a.md"), "note a\n");
  write(path.join(sState, "notes/b.md"), crypto.randomBytes(64).toString("hex"));
  const bundle = path.join(root, "x.ibbundle");
  await exportBundle({ stateDir: sState, homeDir: sHome, outPath: bundle });

  const tHome = path.join(root, "win");
  const tState = path.join(tHome, ".infinibot");
  write(path.join(tState, "infinibot.json"), JSON.stringify({}));
  sqlite(path.join(tState, "content-intel.db"), ["target-old"]);
  // A stale WAL of the OLD database (the live gateway's): must not be replayed onto the new file.
  write(path.join(tState, "content-intel.db-wal"), "stale-wal-of-the-old-db");
  return { bundle, tHome, tState, db: path.join(tState, "content-intel.db") };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ib-import-locked-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("import into a running Windows instance (locked files)", () => {
  it("a DB held open is NOT a failure: verified copy parked, import ok + restartRequired, original untouched; the next start puts it in place", async () => {
    const t = await setup();
    const held = new Set([path.resolve(t.db), path.resolve(`${t.db}-wal`)]);
    const { ops } = windowsLocks(held);
    const rep = await importBundle({
      bundlePath: t.bundle,
      stateDir: t.tState,
      homeDir: t.tHome,
      allowRunning: true,
      defaultMode: "replace",
      pluginInstaller: installer,
      fsOps: ops,
      lockRetryDelaysMs: [1, 1],
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    expect(rep.rolledBack).toBe(false);
    expect(rep.restartRequired).toBe(true);
    expect(rep.pendingFiles).toEqual(["content-intel.db"]);
    expect(rep.checks.find((c) => c.id === "in-use")?.status).toBe("warn");
    // Everything else landed; the locked DB is still the target's original.
    expect(fs.readFileSync(path.join(t.tState, "notes/a.md"), "utf8")).toBe("note a\n");
    expect(rowsOf(t.db)).toEqual(["target-old"]);
    const st = await readImportState(path.join(t.tState, "transfer", "rollback", rep.importId));
    expect(st?.status).toBe("pending-restart");
    expect(await hasPendingImports(t.tState)).toBe(true);

    // Next start (fresh process, nothing holds the DB any more).
    const logs: string[] = [];
    const res = await applyPendingImports(t.tState, { log: (m) => logs.push(m) });
    expect(res).toEqual([
      expect.objectContaining({ importId: rep.importId, applied: 1, remaining: 0 }),
    ]);
    expect(rowsOf(t.db)).toEqual(["incoming-1", "incoming-2", "incoming-3"]);
    expect(fs.existsSync(`${t.db}-wal`)).toBe(false); // stale WAL moved aside with the old DB
    const st2 = await readImportState(path.join(t.tState, "transfer", "rollback", rep.importId));
    expect(st2?.status).toBe("done");
    const saved = JSON.parse(
      fs.readFileSync(
        path.join(t.tState, "transfer", "rollback", rep.importId, "report.json"),
        "utf8",
      ),
    );
    expect(saved.restartRequired).toBe(false);
    expect(await hasPendingImports(t.tState)).toBe(false);
    // Undo after the restart still restores the target's original DB + its WAL.
    await rollbackJournal(path.join(t.tState, "transfer", "rollback", rep.importId));
    expect(rowsOf(t.db)).toEqual(["target-old"]);
    expect(fs.readFileSync(`${t.db}-wal`, "utf8")).toBe("stale-wal-of-the-old-db");
  });

  it("still locked at the next start → stays parked (caller exits for a fresh process), then applies", async () => {
    const t = await setup();
    const held = new Set([path.resolve(t.db)]);
    const rep = await importBundle({
      bundlePath: t.bundle,
      stateDir: t.tState,
      homeDir: t.tHome,
      allowRunning: true,
      defaultMode: "replace",
      pluginInstaller: installer,
      fsOps: windowsLocks(held).ops,
      lockRetryDelaysMs: [1],
    });
    expect(rep.restartRequired).toBe(true);
    const again = await applyPendingImports(t.tState, {
      fsOps: windowsLocks(held).ops,
      lockRetryDelaysMs: [1],
    });
    expect(again[0]).toMatchObject({ applied: 0, remaining: 1 });
    expect(again[0]?.errors[0]).toMatch(/content-intel\.db: EBUSY/);
    expect(rowsOf(t.db)).toEqual(["target-old"]); // original never lost
    const ok = await applyPendingImports(t.tState);
    expect(ok[0]).toMatchObject({ applied: 1, remaining: 0 });
    expect(rowsOf(t.db)).toEqual(["incoming-1", "incoming-2", "incoming-3"]);
  });

  it("a transient lock (antivirus / indexer) is retried with back-off — no restart needed", async () => {
    const t = await setup();
    const { ops, calls } = windowsLocks(new Set([path.resolve(t.db)]), { failFirst: 2 });
    const rep = await importBundle({
      bundlePath: t.bundle,
      stateDir: t.tState,
      homeDir: t.tHome,
      allowRunning: true,
      defaultMode: "replace",
      pluginInstaller: installer,
      fsOps: ops,
      lockRetryDelaysMs: [1, 1, 1],
    });
    expect(rep.ok).toBe(true);
    expect(rep.restartRequired).toBeUndefined();
    expect(isComplete(rep)).toBe(true);
    expect(rowsOf(t.db)).toEqual(["incoming-1", "incoming-2", "incoming-3"]);
    expect(calls.filter((c) => c.startsWith("rename content-intel.db →")).length).toBe(3);
  });

  it("undo before the restart: the parked copy is never applied, the target keeps its original", async () => {
    const t = await setup();
    const rep = await importBundle({
      bundlePath: t.bundle,
      stateDir: t.tState,
      homeDir: t.tHome,
      allowRunning: true,
      defaultMode: "replace",
      pluginInstaller: installer,
      fsOps: windowsLocks(new Set([path.resolve(t.db)])).ops,
      lockRetryDelaysMs: [1],
    });
    expect(rep.restartRequired).toBe(true);
    await rollbackJournal(path.join(t.tState, "transfer", "rollback", rep.importId));
    expect(fs.existsSync(path.join(t.tState, "notes/a.md"))).toBe(false);
    expect(await applyPendingImports(t.tState)).toEqual([]);
    expect(rowsOf(t.db)).toEqual(["target-old"]);
  });

  it("retryLocked only retries lock errors", async () => {
    let n = 0;
    await expect(
      retryLocked(async () => {
        n += 1;
        throw Object.assign(new Error("nope"), { code: "ENOENT" });
      }, [1, 1]),
    ).rejects.toThrow("nope");
    expect(n).toBe(1);
    n = 0;
    await expect(
      retryLocked(async () => {
        n += 1;
        throw Object.assign(new Error("busy"), { code: "EPERM" });
      }, [1, 1]),
    ).rejects.toThrow("busy");
    expect(n).toBe(3);
  });
});
