/**
 * Federation replica sync — shared types.
 *
 * Every node (master and satellites) keeps a FULL copy of the replicated
 * stores: agents + plugin entries (config), pinned agent contacts and other
 * UI prefs, plugin data files and every plugin SQLite store. Changes are
 * tracked per record in a local journal (`<state>/replica/journal.db`) so a
 * node that was offline reconciles on reconnect in both directions:
 *
 *   - per-record last-writer-wins on (updatedAt, role, deviceId)
 *   - deletes become tombstones (never resurrected by a stale peer)
 *   - an empty / vanished store never tombstones a non-empty one
 *
 * The journal is state based: a node does not need to be running when the
 * edit happens; the next scan compares the store against the journal and
 * records whatever changed while it was offline.
 */

export type ReplicaRole = "master" | "satellite";

/** One versioned record as it travels between nodes. */
export interface ReplicaChange {
  store: string;
  key: string;
  /** Record value; `null` for a tombstone. */
  value: unknown;
  deleted: boolean;
  updatedAt: number;
  deviceId: string;
  role: ReplicaRole;
}

/** Journal row (no value — values live in the store itself). */
export interface JournalEntry {
  store: string;
  key: string;
  hash: string;
  updatedAt: number;
  deviceId: string;
  role: ReplicaRole;
  deleted: boolean;
  seq: number;
  /** Which node delivered this version: "self" for local edits, else the peer device id. */
  src: string;
}

export interface ScannedRecord {
  key: string;
  value: unknown;
  /** Best-known edit time from the record itself (an updated_at column, file mtime). */
  updatedAt?: number;
}

export interface ApplyOutcome {
  applied: string[];
  /** Could not apply yet (e.g. plugin not installed); retried next cycle. */
  deferred: Array<{ key: string; reason: string }>;
  failed: Array<{ key: string; error: string }>;
}

/** A replicated store (one SQLite DB, one JSON doc, a directory, the config). */
export interface StoreAdapter {
  readonly id: string;
  /** False when the store does not exist on this node (never tombstone it). */
  available(): boolean;
  /** Cheap change marker; an unchanged fingerprint skips the scan. */
  fingerprint?(): string;
  scan(): Iterable<ScannedRecord>;
  read(keys: string[]): Map<string, unknown>;
  apply(changes: Array<{ key: string; value: unknown; deleted: boolean }>): ApplyOutcome;
  close?(): void;
}

export interface ExchangeRequest {
  /** Satellite device id. */
  deviceId: string;
  /** Master journal seq the satellite has already applied. */
  since: number;
  /** Satellite's local changes (one page). */
  changes: ReplicaChange[];
  /** Max changes to return in this page. */
  limit?: number;
  /** Plugin ids the satellite can load (bundled + installed); master returns installs for the rest. */
  havePlugins?: string[];
}

export interface PluginInstallBundle {
  id: string;
  files: Array<{ path: string; b64: string }>;
}

export interface ExchangeResponse {
  ok: true;
  masterDeviceId: string;
  /** Result of applying the satellite's changes on the master. */
  accepted: number;
  rejected: number;
  changes: ReplicaChange[];
  next: number;
  more: boolean;
  installs?: PluginInstallBundle[];
}
