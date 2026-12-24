import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../federation/replica/stores/sqlite-store.js";
import { AgencyFunnelStore } from "./funnel-store.js";
import {
  isAlreadyPresentError,
  runMigrationsAdoptingReplicatedSchema,
} from "./replicated-schema.js";
import { AGENCY_DATABASE_SCHEMA_VERSION } from "./resilience.js";
import { AgencyOperationsStore } from "./store.js";

/** Copy a DB the way federation replica sync does (schema + rows, no bookkeeping). */
function replicate(fromFile: string, toFile: string): void {
  const src = new SqliteStore({
    id: "sqlite:agency-operations/agency.db",
    file: fromFile,
    Sqlite: Database,
  });
  const changes = [...src.scan()].map((r) => ({ key: r.key, value: r.value, deleted: false }));
  src.close?.();
  const dst = new SqliteStore({
    id: "sqlite:agency-operations/agency.db",
    file: toFile,
    Sqlite: Database,
  });
  const out = dst.apply(changes);
  expect(out.failed).toEqual([]);
  dst.close?.();
}

describe("agency stores on a satellite whose replica created agency.db first", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agency-replicated-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("opens with the master's data instead of failing with 'table clients already exists'", () => {
    const masterFile = join(dir, "master.db");
    const master = new AgencyOperationsStore(masterFile);
    const agency = master.createAgency({
      name: "Master Agency",
      slug: "master-agency",
      ownerUserId: "owner",
    });
    new AgencyFunnelStore(masterFile).close();
    master.close();

    const satFile = join(dir, "sat.db");
    replicate(masterFile, satFile);
    const raw = new Database(satFile);
    // Bookkeeping is node-local, so the replica never copies it.
    expect(
      raw.prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'").pluck().get(),
    ).toBeUndefined();
    expect(raw.prepare("SELECT COUNT(*) FROM clients").pluck().get()).toBe(0);
    raw.close();

    // Before the fix this threw "table clients already exists" on every open.
    const sat = new AgencyOperationsStore(satFile);
    expect(sat.listAgencies().map((a) => a.id)).toContain(agency.id);
    sat.close();
    const funnels = new AgencyFunnelStore(satFile);
    funnels.close();

    const check = new Database(satFile);
    expect(check.prepare("SELECT MAX(version) FROM schema_migrations").pluck().get()).toBe(
      AGENCY_DATABASE_SCHEMA_VERSION,
    );
    expect(
      check.prepare("SELECT MAX(version) FROM agency_funnel_schema_migrations").pluck().get(),
    ).toBe(1);
    check.close();

    // And it reopens cleanly (normal path from now on).
    new AgencyOperationsStore(satFile).close();
  });

  it("still applies a step the peer never ran, and rethrows real errors", () => {
    const db = new Database(join(dir, "x.db"));
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)",
    );
    db.exec("CREATE TABLE a (id TEXT PRIMARY KEY)"); // from the peer (step 1)
    const steps = () => {
      db.transaction(() => {
        db.exec("CREATE TABLE a (id TEXT PRIMARY KEY)");
        db.prepare("INSERT INTO schema_migrations VALUES (1, 0)").run();
      })();
      db.transaction(() => {
        db.exec("CREATE TABLE b (id TEXT PRIMARY KEY)"); // newer code only
        db.prepare("INSERT INTO schema_migrations VALUES (2, 0)").run();
      })();
    };
    runMigrationsAdoptingReplicatedSchema(
      db,
      { bookkeepingTable: "schema_migrations", probeTable: "a", currentVersion: 0 },
      steps,
    );
    expect(
      db.prepare("SELECT version FROM schema_migrations ORDER BY version").pluck().all(),
    ).toEqual([1, 2]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='b'").pluck().get()).toBe("b");
    // transaction is restored afterwards
    expect(db.transaction).toBe(Database.prototype.transaction);

    expect(() =>
      runMigrationsAdoptingReplicatedSchema(
        db,
        { bookkeepingTable: "schema_migrations", probeTable: "a", currentVersion: 0 },
        () => {
          db.transaction(() => db.exec("SELECT * FROM missing_table"))();
        },
      ),
    ).toThrow(/no such table/);
    expect(isAlreadyPresentError(new Error("disk I/O error"))).toBe(false);
    db.close();
  });
});
