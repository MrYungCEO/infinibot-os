import type Database from "better-sqlite3";

/**
 * Federation replica sync copies a store's tables (schema + rows) to a
 * satellite but never its migration bookkeeping (schema_migrations), because
 * bookkeeping is per node. On a new satellite the replica can therefore create
 * agency.db before this store ever opens it: the tables exist, the bookkeeping
 * is empty, and re-running migration 1 fails with "table clients already
 * exists". Every agency RPC then fails on that device.
 *
 * When the bookkeeping is empty but the store's first table already exists,
 * the schema came from a peer. Run the steps anyway: a step that fails only
 * because its objects or seed rows are already there is rolled back and
 * recorded as applied; a step the peer never ran (newer code here) still
 * applies normally.
 *
 * `run` must execute the store's migration steps in order, starting at 1, each
 * inside exactly one `db.transaction(...)()`, with steps numbered 1..N.
 */
export function runMigrationsAdoptingReplicatedSchema(
  db: Database.Database,
  opts: { bookkeepingTable: string; probeTable: string; currentVersion: number },
  run: () => void,
): void {
  if (opts.currentVersion !== 0 || !tableExists(db, opts.probeTable)) {
    run();
    return;
  }
  const hadOwn = Object.prototype.hasOwnProperty.call(db, "transaction");
  const original = db.transaction;
  const realTransaction = original.bind(db);
  let step = 0;
  const markApplied = db.prepare(
    `INSERT OR IGNORE INTO "${opts.bookkeepingTable.replace(/"/g, '""')}"(version, applied_at) VALUES (?, ?)`,
  );
  (db as { transaction: unknown }).transaction = ((fn: (...args: unknown[]) => unknown) => {
    const tx = realTransaction(fn);
    return (...args: unknown[]) => {
      step += 1;
      try {
        return tx(...args);
      } catch (err) {
        if (!isAlreadyPresentError(err)) throw err;
        markApplied.run(step, Date.now());
        return undefined;
      }
    };
  }) as typeof db.transaction;
  try {
    run();
  } finally {
    if (hadOwn) (db as { transaction: unknown }).transaction = original;
    else delete (db as { transaction?: unknown }).transaction;
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

export function isAlreadyPresentError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\balready exists\b|duplicate column name|UNIQUE constraint failed/i.test(msg);
}
