/**
 * Per-node replica journal: `<state>/replica/journal.db`.
 *
 * Holds one row per replicated record (hash + version + tombstone flag + a
 * monotonically increasing seq), peer cursors and deferred changes. The seq
 * order is the change feed other nodes pull from; the journal never stores
 * record values (they live in the stores), except for deferred changes.
 */

import type BetterSqlite3 from "better-sqlite3";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { JournalEntry, ReplicaChange, ReplicaRole } from "./types.js";

export type SqliteCtor = new (
  file: string,
  opts?: Record<string, unknown>,
) => BetterSqlite3.Database;

type Row = {
  store: string;
  key: string;
  hash: string;
  updated_at: number;
  device_id: string;
  role: string;
  deleted: number;
  seq: number;
  src: string;
};

function toEntry(r: Row): JournalEntry {
  return {
    store: r.store,
    key: r.key,
    hash: r.hash,
    updatedAt: r.updated_at,
    deviceId: r.device_id,
    role: r.role === "master" ? "master" : "satellite",
    deleted: r.deleted === 1,
    seq: r.seq,
    src: r.src,
  };
}

export class ReplicaJournal {
  readonly db: BetterSqlite3.Database;
  private seqCounter: number;

  constructor(file: string, Sqlite: SqliteCtor) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Sqlite(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS entries (
        store TEXT NOT NULL, key TEXT NOT NULL, hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL, device_id TEXT NOT NULL, role TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, src TEXT NOT NULL,
        PRIMARY KEY (store, key)
      );
      CREATE INDEX IF NOT EXISTS entries_seq ON entries(seq);
      CREATE TABLE IF NOT EXISTS peers (
        peer TEXT PRIMARY KEY, pulled INTEGER NOT NULL DEFAULT 0,
        pushed INTEGER NOT NULL DEFAULT 0, last_sync_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS stores (
        store TEXT PRIMARY KEY, fingerprint TEXT, seeded INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS pending (
        store TEXT NOT NULL, key TEXT NOT NULL, change TEXT NOT NULL,
        reason TEXT, attempts INTEGER NOT NULL DEFAULT 0, src TEXT NOT NULL,
        PRIMARY KEY (store, key)
      );
    `);
    const row = this.db.prepare("SELECT MAX(seq) AS s FROM entries").get() as { s: number | null };
    this.seqCounter = row?.s ?? 0;
  }

  close(): void {
    this.db.close();
  }

  getMeta(k: string): string | undefined {
    const r = this.db.prepare("SELECT v FROM meta WHERE k = ?").get(k) as { v: string } | undefined;
    return r?.v;
  }

  setMeta(k: string, v: string): void {
    this.db
      .prepare("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v")
      .run(k, v);
  }

  /** Stable per-node device id (generated once). */
  deviceId(): string {
    let id = this.getMeta("deviceId");
    if (!id) {
      id = `dev_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      this.setMeta("deviceId", id);
    }
    return id;
  }

  currentSeq(): number {
    return this.seqCounter;
  }

  get(store: string, key: string): JournalEntry | undefined {
    const r = this.db
      .prepare("SELECT * FROM entries WHERE store = ? AND key = ?")
      .get(store, key) as Row | undefined;
    return r ? toEntry(r) : undefined;
  }

  /** All entries of a store (key → entry). */
  storeEntries(store: string): Map<string, JournalEntry> {
    const out = new Map<string, JournalEntry>();
    for (const r of this.db
      .prepare("SELECT * FROM entries WHERE store = ?")
      .iterate(store) as Iterable<Row>) {
      out.set(r.key, toEntry(r));
    }
    return out;
  }

  /** Write a new version of a record; bumps seq so peers pull it. */
  put(e: Omit<JournalEntry, "seq">): number {
    const seq = ++this.seqCounter;
    this.db
      .prepare(
        `INSERT INTO entries(store, key, hash, updated_at, device_id, role, deleted, seq, src)
         VALUES(@store, @key, @hash, @updatedAt, @deviceId, @role, @deleted, @seq, @src)
         ON CONFLICT(store, key) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at,
           device_id = excluded.device_id, role = excluded.role, deleted = excluded.deleted,
           seq = excluded.seq, src = excluded.src`,
      )
      .run({ ...e, deleted: e.deleted ? 1 : 0, seq });
    return seq;
  }

  /** Refresh only the local hash (after applying a remote value) — no seq bump. */
  setHash(store: string, key: string, hash: string): void {
    this.db
      .prepare("UPDATE entries SET hash = ? WHERE store = ? AND key = ?")
      .run(hash, store, key);
  }

  /** Change feed after `since`, optionally only local edits or excluding one source. */
  feed(params: {
    since: number;
    limit: number;
    onlySrc?: string;
    excludeSrc?: string;
  }): JournalEntry[] {
    const where = ["seq > @since"];
    if (params.onlySrc) where.push("src = @onlySrc");
    if (params.excludeSrc) where.push("src != @excludeSrc");
    const rows = this.db
      .prepare(`SELECT * FROM entries WHERE ${where.join(" AND ")} ORDER BY seq LIMIT @limit`)
      .all({
        since: params.since,
        limit: params.limit,
        onlySrc: params.onlySrc ?? null,
        excludeSrc: params.excludeSrc ?? null,
      }) as Row[];
    return rows.map(toEntry);
  }

  peer(peer: string): { pulled: number; pushed: number; lastSyncAt: number | null } {
    const r = this.db.prepare("SELECT * FROM peers WHERE peer = ?").get(peer) as
      | { pulled: number; pushed: number; last_sync_at: number | null }
      | undefined;
    return { pulled: r?.pulled ?? 0, pushed: r?.pushed ?? 0, lastSyncAt: r?.last_sync_at ?? null };
  }

  setPeer(peer: string, patch: { pulled?: number; pushed?: number; lastSyncAt?: number }): void {
    const cur = this.peer(peer);
    this.db
      .prepare(
        `INSERT INTO peers(peer, pulled, pushed, last_sync_at) VALUES(?, ?, ?, ?)
         ON CONFLICT(peer) DO UPDATE SET pulled = excluded.pulled, pushed = excluded.pushed,
           last_sync_at = excluded.last_sync_at`,
      )
      .run(
        peer,
        patch.pulled ?? cur.pulled,
        patch.pushed ?? cur.pushed,
        patch.lastSyncAt ?? cur.lastSyncAt,
      );
  }

  storeState(store: string): { fingerprint: string | null; seeded: boolean } {
    const r = this.db.prepare("SELECT * FROM stores WHERE store = ?").get(store) as
      | { fingerprint: string | null; seeded: number }
      | undefined;
    return { fingerprint: r?.fingerprint ?? null, seeded: r?.seeded === 1 };
  }

  setStoreState(store: string, patch: { fingerprint?: string | null; seeded?: boolean }): void {
    const cur = this.storeState(store);
    this.db
      .prepare(
        `INSERT INTO stores(store, fingerprint, seeded) VALUES(?, ?, ?)
         ON CONFLICT(store) DO UPDATE SET fingerprint = excluded.fingerprint, seeded = excluded.seeded`,
      )
      .run(
        store,
        patch.fingerprint === undefined ? cur.fingerprint : patch.fingerprint,
        (patch.seeded ?? cur.seeded) ? 1 : 0,
      );
  }

  addPending(change: ReplicaChange, src: string, reason: string): void {
    this.db
      .prepare(
        `INSERT INTO pending(store, key, change, reason, attempts, src) VALUES(?, ?, ?, ?, 1, ?)
         ON CONFLICT(store, key) DO UPDATE SET change = excluded.change, reason = excluded.reason,
           attempts = pending.attempts + 1, src = excluded.src`,
      )
      .run(change.store, change.key, JSON.stringify(change), reason, src);
  }

  takePending(limit: number): Array<{ change: ReplicaChange; src: string }> {
    const rows = this.db
      .prepare("SELECT change, src FROM pending ORDER BY attempts, rowid LIMIT ?")
      .all(limit) as Array<{ change: string; src: string }>;
    return rows.map((r) => ({ change: JSON.parse(r.change) as ReplicaChange, src: r.src }));
  }

  dropPending(store: string, key: string): void {
    this.db.prepare("DELETE FROM pending WHERE store = ? AND key = ?").run(store, key);
  }

  pendingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM pending").get() as { n: number }).n;
  }

  stats(): Array<{ store: string; live: number; tombstones: number }> {
    return this.db
      .prepare(
        "SELECT store, SUM(deleted = 0) AS live, SUM(deleted = 1) AS tombstones FROM entries GROUP BY store ORDER BY store",
      )
      .all() as Array<{ store: string; live: number; tombstones: number }>;
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
}

export function asRole(v: string | undefined): ReplicaRole {
  return v === "master" ? "master" : "satellite";
}
