/**
 * Row-level replica adapter for one SQLite database (plugin stores, business
 * hub, agency ops, ...).
 *
 * Keys:
 *   "r\u0000<table>\u0000<json pk values>"  → row object (column → value)
 *   "d\u0000<table>"                        → CREATE TABLE sql (so a node that
 *                                             lacks the table/DB can create it)
 *   "i\u0000<index>"                         → CREATE INDEX sql
 *   "u"                                     → PRAGMA user_version (applied only
 *                                             to a DB this adapter created)
 *
 * Rows are written with the columns both sides have, so a node on an older
 * schema still receives the data it can store. Tables without a primary key
 * are keyed by row content (set semantics). Virtual tables (FTS) and their
 * shadow tables, sqlite_* and migration/meta bookkeeping tables are skipped.
 */

import type BetterSqlite3 from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { hashValue, parseTimestampHint } from "../merge.js";
import type { SqliteCtor } from "../journal.js";
import type { ApplyOutcome, ScannedRecord, StoreAdapter } from "../types.js";

const SEP = "\u0000";
const SKIP_TABLE_RE =
  /^(sqlite_|_ib_replica)|(^|_)(migrations?|schema_versions?|schema_migrations)$/i;
const TS_COLUMNS = [
  "updated_at",
  "updatedAt",
  "modified_at",
  "modifiedAt",
  "updated",
  "created_at",
  "createdAt",
];

type TableInfo = {
  name: string;
  sql: string;
  columns: string[];
  pk: string[];
  tsColumn?: string;
};

function quoteId(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

function encodeValue(v: unknown): unknown {
  if (Buffer.isBuffer(v)) return { $b64: v.toString("base64") };
  if (typeof v === "bigint") return { $big: v.toString() };
  return v;
}

function decodeValue(v: unknown): unknown {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o.$b64 === "string") return Buffer.from(o.$b64, "base64");
    if (typeof o.$big === "string") return BigInt(o.$big);
  }
  return v;
}

function encodeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = encodeValue(v);
  return out;
}

export interface SqliteStoreOptions {
  /** Store id, e.g. "sqlite:business-hub.db". */
  id: string;
  file: string;
  Sqlite: SqliteCtor;
  /** Extra table names to skip for this DB. */
  excludeTables?: string[];
}

export class SqliteStore implements StoreAdapter {
  readonly id: string;
  private db: BetterSqlite3.Database | null = null;
  private tables: Map<string, TableInfo> | null = null;
  private createdByReplica = false;

  constructor(private readonly opts: SqliteStoreOptions) {
    this.id = opts.id;
  }

  available(): boolean {
    return fs.existsSync(this.opts.file);
  }

  fingerprint(): string {
    const parts: string[] = [];
    for (const suffix of ["", "-wal"]) {
      try {
        const st = fs.statSync(this.opts.file + suffix);
        parts.push(`${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {
        parts.push("-");
      }
    }
    return parts.join("|");
  }

  private open(create = false): BetterSqlite3.Database {
    if (this.db) return this.db;
    if (!this.available()) {
      if (!create) throw new Error(`missing ${this.opts.file}`);
      fs.mkdirSync(path.dirname(this.opts.file), { recursive: true });
      this.createdByReplica = true;
    }
    const db = new this.opts.Sqlite(this.opts.file);
    db.pragma("busy_timeout = 10000");
    if (this.createdByReplica) {
      // Only for DBs we create; an existing store keeps the journal mode its plugin chose.
      try {
        db.pragma("journal_mode = WAL");
      } catch {
        /* ignore */
      }
    }
    this.db = db;
    return db;
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      /* ignore */
    }
    this.db = null;
    this.tables = null;
  }

  private loadTables(): Map<string, TableInfo> {
    if (this.tables) return this.tables;
    const db = this.open();
    const rows = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL")
      .all() as Array<{ name: string; sql: string }>;
    const virtual = rows
      .filter((r) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(r.sql))
      .map((r) => r.name);
    const exclude = new Set(this.opts.excludeTables ?? []);
    const out = new Map<string, TableInfo>();
    for (const r of rows) {
      if (SKIP_TABLE_RE.test(r.name) || exclude.has(r.name)) continue;
      if (virtual.includes(r.name) || virtual.some((v) => r.name.startsWith(`${v}_`))) continue;
      const info = db.prepare(`PRAGMA table_info(${quoteId(r.name)})`).all() as Array<{
        name: string;
        pk: number;
      }>;
      const columns = info.map((c) => c.name);
      const pk = info
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((c) => c.name);
      const tsColumn = TS_COLUMNS.find((c) => columns.includes(c));
      out.set(r.name, { name: r.name, sql: r.sql, columns, pk, tsColumn });
    }
    this.tables = out;
    return out;
  }

  private rowKey(t: TableInfo, row: Record<string, unknown>): string {
    const id = t.pk.length
      ? JSON.stringify(t.pk.map((c) => encodeValue(row[c])))
      : `#${hashValue(encodeRow(row))}`;
    return `r${SEP}${t.name}${SEP}${id}`;
  }

  *scan(): Iterable<ScannedRecord> {
    const db = this.open();
    this.tables = null;
    const tables = this.loadTables();
    for (const t of tables.values()) {
      yield { key: `d${SEP}${t.name}`, value: t.sql, updatedAt: undefined };
    }
    const idx = db
      .prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL",
      )
      .all() as Array<{ name: string; tbl_name: string; sql: string }>;
    for (const i of idx) {
      if (tables.has(i.tbl_name)) yield { key: `i${SEP}${i.name}`, value: i.sql };
    }
    yield { key: "u", value: Number(db.pragma("user_version", { simple: true }) ?? 0) };
    for (const t of tables.values()) {
      const stmt = db.prepare(`SELECT * FROM ${quoteId(t.name)}`);
      for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
        yield {
          key: this.rowKey(t, row),
          value: encodeRow(row),
          updatedAt: t.tsColumn ? parseTimestampHint(row[t.tsColumn]) : undefined,
        };
      }
    }
  }

  read(keys: string[]): Map<string, unknown> {
    const out = new Map<string, unknown>();
    if (!this.available()) return out;
    const db = this.open();
    const tables = this.loadTables();
    const contentKeyed = new Map<string, Set<string>>();
    for (const key of keys) {
      const [kind, table, id] = key.split(SEP);
      if (kind === "u") {
        out.set(key, Number(db.pragma("user_version", { simple: true }) ?? 0));
        continue;
      }
      if (kind === "d") {
        const r = db
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table) as { sql: string } | undefined;
        if (r?.sql) out.set(key, r.sql);
        continue;
      }
      if (kind === "i") {
        const r = db
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get(table) as { sql: string } | undefined;
        if (r?.sql) out.set(key, r.sql);
        continue;
      }
      const t = tables.get(table ?? "");
      if (!t || id === undefined) continue;
      if (!t.pk.length) {
        const set = contentKeyed.get(t.name) ?? new Set<string>();
        set.add(key);
        contentKeyed.set(t.name, set);
        continue;
      }
      const pkVals = (JSON.parse(id) as unknown[]).map(decodeValue);
      const row = db
        .prepare(
          `SELECT * FROM ${quoteId(t.name)} WHERE ${t.pk.map((c) => `${quoteId(c)} IS ?`).join(" AND ")}`,
        )
        .get(...pkVals) as Record<string, unknown> | undefined;
      if (row) out.set(key, encodeRow(row));
    }
    for (const [table, wanted] of contentKeyed) {
      const t = tables.get(table)!;
      for (const row of db.prepare(`SELECT * FROM ${quoteId(table)}`).iterate() as Iterable<
        Record<string, unknown>
      >) {
        const k = this.rowKey(t, row);
        if (wanted.has(k)) out.set(k, encodeRow(row));
      }
    }
    return out;
  }

  apply(changes: Array<{ key: string; value: unknown; deleted: boolean }>): ApplyOutcome {
    const outcome: ApplyOutcome = { applied: [], deferred: [], failed: [] };
    const db = this.open(true);
    // Schema first (tables, then indexes), then rows.
    const rank = (k: string) =>
      k.startsWith(`d${SEP}`) ? 0 : k.startsWith(`i${SEP}`) ? 1 : k === "u" ? 2 : 3;
    const ordered = [...changes].sort((a, b) => rank(a.key) - rank(b.key));
    let schemaChanged = false;
    const run = () => {
      for (const c of ordered) {
        const [kind, table, id] = c.key.split(SEP);
        try {
          if (kind === "d" || kind === "i") {
            if (!c.deleted && typeof c.value === "string") {
              const sql = c.value.replace(
                /^\s*CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+(?!IF\s+NOT\s+EXISTS)/i,
                (_m, u, w) => `CREATE ${u ?? ""}${w} IF NOT EXISTS `,
              );
              db.exec(sql);
              schemaChanged = true;
            }
            // Never drop tables/indexes because a peer did; data deletes are per row.
            outcome.applied.push(c.key);
            continue;
          }
          if (kind === "u") {
            if (this.createdByReplica && typeof c.value === "number")
              db.pragma(`user_version = ${Math.floor(c.value)}`);
            outcome.applied.push(c.key);
            continue;
          }
          if (schemaChanged) {
            this.tables = null;
            schemaChanged = false;
          }
          const t = this.loadTables().get(table ?? "");
          if (!t) {
            outcome.deferred.push({ key: c.key, reason: `table ${table} not present` });
            continue;
          }
          if (c.deleted) {
            if (t.pk.length && id !== undefined) {
              const pkVals = (JSON.parse(id) as unknown[]).map(decodeValue);
              db.prepare(
                `DELETE FROM ${quoteId(t.name)} WHERE ${t.pk.map((col) => `${quoteId(col)} IS ?`).join(" AND ")}`,
              ).run(...pkVals);
            } else {
              const existing = this.read([c.key]).get(c.key) as Record<string, unknown> | undefined;
              if (existing) {
                const cols = Object.keys(existing);
                db.prepare(
                  `DELETE FROM ${quoteId(t.name)} WHERE rowid IN (SELECT rowid FROM ${quoteId(t.name)} WHERE ${cols
                    .map((col) => `${quoteId(col)} IS ?`)
                    .join(" AND ")} LIMIT 1)`,
                ).run(...cols.map((col) => decodeValue(existing[col])));
              }
            }
            outcome.applied.push(c.key);
            continue;
          }
          const row = (c.value ?? {}) as Record<string, unknown>;
          const cols = t.columns.filter((col) => Object.prototype.hasOwnProperty.call(row, col));
          if (!cols.length) {
            outcome.failed.push({ key: c.key, error: "no shared columns" });
            continue;
          }
          const vals = cols.map((col) => decodeValue(row[col]));
          if (t.pk.length) {
            const nonPk = cols.filter((col) => !t.pk.includes(col));
            const sql =
              `INSERT INTO ${quoteId(t.name)} (${cols.map(quoteId).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})` +
              (nonPk.length
                ? ` ON CONFLICT(${t.pk.map(quoteId).join(", ")}) DO UPDATE SET ${nonPk
                    .map((col) => `${quoteId(col)} = excluded.${quoteId(col)}`)
                    .join(", ")}`
                : ` ON CONFLICT(${t.pk.map(quoteId).join(", ")}) DO NOTHING`);
            db.prepare(sql).run(...vals);
          } else if (!this.read([c.key]).has(c.key)) {
            db.prepare(
              `INSERT INTO ${quoteId(t.name)} (${cols.map(quoteId).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
            ).run(...vals);
          }
          outcome.applied.push(c.key);
        } catch (err) {
          outcome.failed.push({
            key: c.key,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };
    db.transaction(run)();
    this.tables = null;
    return outcome;
  }
}
