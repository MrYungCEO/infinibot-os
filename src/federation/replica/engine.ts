/**
 * Replica engine: scan local stores into the journal, export a change feed,
 * apply peers' changes with per-record LWW + tombstones.
 */

import type { ReplicaJournal } from "./journal.js";
import {
  decideIncoming,
  hashValue,
  localChangeTimestamp,
  planTombstones,
  tombstoneGroup,
} from "./merge.js";
import type { JournalEntry, ReplicaChange, ReplicaRole, StoreAdapter } from "./types.js";

export interface ReplicaLogger {
  info(msg: string): void;
  warn(msg: string): void;
}

export interface ScanReport {
  stores: number;
  scanned: number;
  changed: number;
  tombstoned: number;
  suppressed: Array<{ store: string; reason: string; missing: number }>;
  errors: Array<{ store: string; error: string }>;
}

export interface ApplyReport {
  applied: number;
  skipped: number;
  deferred: number;
  failed: number;
  unknownStore: number;
}

const DEFAULT_FEED_BYTES = 4 * 1024 * 1024;

export class ReplicaEngine {
  readonly deviceId: string;
  private adapters = new Map<string, StoreAdapter>();

  constructor(
    readonly journal: ReplicaJournal,
    readonly role: ReplicaRole,
    adapters: StoreAdapter[],
    private readonly log: ReplicaLogger = { info: () => {}, warn: () => {} },
    private readonly now: () => number = Date.now,
    /** Builds an adapter for a store this node does not have yet (e.g. a new SQLite DB). */
    private readonly createAdapter?: (storeId: string) => StoreAdapter | undefined,
  ) {
    this.deviceId = journal.deviceId();
    for (const a of adapters) this.adapters.set(a.id, a);
  }

  adapterIds(): string[] {
    return [...this.adapters.keys()];
  }

  close(): void {
    for (const a of this.adapters.values()) a.close?.();
  }

  private adapterFor(store: string): StoreAdapter | undefined {
    let a = this.adapters.get(store);
    if (!a && this.createAdapter) {
      a = this.createAdapter(store);
      if (a) this.adapters.set(store, a);
    }
    return a;
  }

  /** Detect local edits (including ones made while offline) and record them. */
  scan(opts: { force?: boolean } = {}): ScanReport {
    const report: ScanReport = {
      stores: 0,
      scanned: 0,
      changed: 0,
      tombstoned: 0,
      suppressed: [],
      errors: [],
    };
    for (const adapter of this.adapters.values()) {
      try {
        if (!adapter.available()) continue;
        const fp = adapter.fingerprint?.();
        const state = this.journal.storeState(adapter.id);
        if (!opts.force && fp && state.seeded && state.fingerprint === fp) continue;
        report.stores++;
        this.scanStore(adapter, state.seeded, report);
        this.journal.setStoreState(adapter.id, { fingerprint: fp ?? null, seeded: true });
      } catch (err) {
        report.errors.push({
          store: adapter.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return report;
  }

  private scanStore(adapter: StoreAdapter, seeded: boolean, report: ScanReport): void {
    const known = this.journal.storeEntries(adapter.id);
    const seen = new Set<string>();
    const now = this.now();
    let scanned = 0;
    this.journal.transaction(() => {
      for (const rec of adapter.scan()) {
        scanned++;
        seen.add(rec.key);
        const hash = hashValue(rec.value);
        const prev = known.get(rec.key);
        if (prev && !prev.deleted && prev.hash === hash) continue;
        const genesis = !seeded && !prev;
        const updatedAt = localChangeTimestamp({
          genesis,
          // A satellite's first scan (joining): its existing copies lose every
          // tie to the master's versions (satellite = master 1:1), while
          // satellite-only records still replicate (nothing lost).
          hint: genesis && this.role === "satellite" ? undefined : rec.updatedAt,
          previous: prev?.updatedAt,
          now,
        });
        this.journal.put({
          store: adapter.id,
          key: rec.key,
          hash,
          updatedAt,
          deviceId: this.deviceId,
          role: this.role,
          deleted: false,
          src: "self",
        });
        report.changed++;
      }
    });
    report.scanned += scanned;
    // Group per SQLite table (or whole store) so emptying one table is caught.
    const groups = new Map<string, { live: number; seen: number; missing: string[] }>();
    const g = (key: string) => {
      const id = tombstoneGroup(key);
      let v = groups.get(id);
      if (!v) groups.set(id, (v = { live: 0, seen: 0, missing: [] }));
      return v;
    };
    for (const key of seen) g(key).seen++;
    for (const e of known.values()) {
      if (e.deleted) continue;
      const grp = g(e.key);
      grp.live++;
      if (!seen.has(e.key)) grp.missing.push(e.key);
    }
    const tombstone: string[] = [];
    for (const [group, grp] of groups) {
      const plan = planTombstones({
        previouslyLive: grp.live,
        missing: grp.missing,
        scannedCount: grp.seen,
      });
      if (plan.suppressed) {
        const label = group === "_" ? adapter.id : `${adapter.id} ${group.split("\u0000")[1]}`;
        report.suppressed.push({
          store: label,
          reason: plan.reason ?? "?",
          missing: grp.missing.length,
        });
        this.log.warn(
          `replica: ${label} lost ${grp.missing.length}/${grp.live} records in one scan (${plan.reason}); not deleting — restoring from peers`,
        );
        // Forget these hashes so the next incoming copy is applied, and ask the
        // sync loop to re-read the peer feed from the start.
        for (const key of grp.missing) this.journal.setHash(adapter.id, key, "");
        this.journal.setMeta("repull", "1");
        continue;
      }
      tombstone.push(...plan.tombstone);
    }
    this.journal.transaction(() => {
      for (const key of tombstone) {
        const prev = known.get(key);
        this.journal.put({
          store: adapter.id,
          key,
          hash: "",
          updatedAt: Math.max(now, (prev?.updatedAt ?? 0) + 1),
          deviceId: this.deviceId,
          role: this.role,
          deleted: true,
          src: "self",
        });
        report.tombstoned++;
      }
    });
  }

  /** Read one page of the change feed with values attached. */
  exportChanges(params: {
    since: number;
    limit?: number;
    maxBytes?: number;
    onlySrc?: string;
    excludeSrc?: string;
  }): { changes: ReplicaChange[]; next: number; more: boolean } {
    const limit = Math.max(1, Math.min(params.limit ?? 2000, 20000));
    const maxBytes = params.maxBytes ?? DEFAULT_FEED_BYTES;
    const entries = this.journal.feed({
      since: params.since,
      limit,
      onlySrc: params.onlySrc,
      excludeSrc: params.excludeSrc,
    });
    const changes: ReplicaChange[] = [];
    let next = params.since;
    let bytes = 0;
    // Group live keys per store for batched reads.
    const byStore = new Map<string, JournalEntry[]>();
    for (const e of entries) {
      const list = byStore.get(e.store) ?? [];
      list.push(e);
      byStore.set(e.store, list);
    }
    const values = new Map<string, Map<string, unknown>>();
    for (const [store, list] of byStore) {
      const adapter = this.adapterFor(store);
      const keys = list.filter((e) => !e.deleted).map((e) => e.key);
      try {
        values.set(store, adapter && keys.length ? adapter.read(keys) : new Map());
      } catch (err) {
        this.log.warn(
          `replica: read ${store} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        values.set(store, new Map());
      }
    }
    let truncated = false;
    for (const e of entries) {
      let value: unknown = null;
      if (!e.deleted) {
        const vals = values.get(e.store);
        if (!vals?.has(e.key)) {
          // Gone since the last scan; the next scan tombstones it. Skip.
          next = e.seq;
          continue;
        }
        value = vals.get(e.key);
      }
      const change: ReplicaChange = {
        store: e.store,
        key: e.key,
        value,
        deleted: e.deleted,
        updatedAt: e.updatedAt,
        deviceId: e.deviceId,
        role: e.role,
      };
      const size = JSON.stringify(change).length;
      if (changes.length > 0 && bytes + size > maxBytes) {
        truncated = true;
        break;
      }
      bytes += size;
      changes.push(change);
      next = e.seq;
    }
    return { changes, next, more: truncated || entries.length === limit };
  }

  /** Apply peers' changes (LWW per record). `src` = the delivering peer. */
  applyRemote(changes: ReplicaChange[], src: string): ApplyReport {
    const report: ApplyReport = { applied: 0, skipped: 0, deferred: 0, failed: 0, unknownStore: 0 };
    const byStore = new Map<string, ReplicaChange[]>();
    for (const c of changes) {
      const local = this.journal.get(c.store, c.key);
      if (decideIncoming(local, c) === "skip") {
        report.skipped++;
        continue;
      }
      const list = byStore.get(c.store) ?? [];
      list.push(c);
      byStore.set(c.store, list);
    }
    for (const [store, list] of byStore) {
      const adapter = this.adapterFor(store);
      if (!adapter) {
        // Store type this node does not replicate; still journal the version
        // (master relays it to other satellites).
        report.unknownStore += list.length;
        if (this.role === "master") {
          for (const c of list) this.recordRemote(c, src, "");
        }
        continue;
      }
      let outcome;
      try {
        outcome = adapter.apply(
          list.map((c) => ({ key: c.key, value: c.value, deleted: c.deleted })),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const c of list) this.journal.addPending(c, src, msg);
        report.failed += list.length;
        this.log.warn(`replica: apply ${store} failed: ${msg}`);
        continue;
      }
      const applied = new Set(outcome.applied);
      const localValues = applied.size
        ? adapter.read(list.filter((c) => applied.has(c.key) && !c.deleted).map((c) => c.key))
        : new Map<string, unknown>();
      this.journal.transaction(() => {
        for (const c of list) {
          if (applied.has(c.key)) {
            const hash = c.deleted
              ? ""
              : localValues.has(c.key)
                ? hashValue(localValues.get(c.key))
                : "";
            this.recordRemote(c, src, hash);
            this.journal.dropPending(c.store, c.key);
            report.applied++;
          }
        }
        for (const d of outcome.deferred) {
          const c = list.find((x) => x.key === d.key);
          if (c) this.journal.addPending(c, src, d.reason);
          report.deferred++;
        }
        for (const f of outcome.failed) {
          const c = list.find((x) => x.key === f.key);
          if (c) this.journal.addPending(c, src, f.error);
          report.failed++;
        }
      });
    }
    // Keep the store fingerprints current so our own writes are not re-scanned as edits.
    for (const store of byStore.keys()) {
      const a = this.adapters.get(store);
      if (a?.available()) {
        const fp = a.fingerprint?.();
        if (fp) this.journal.setStoreState(store, { fingerprint: fp, seeded: true });
      }
    }
    return report;
  }

  private recordRemote(c: ReplicaChange, src: string, hash: string): void {
    this.journal.put({
      store: c.store,
      key: c.key,
      hash,
      updatedAt: c.updatedAt,
      deviceId: c.deviceId,
      role: c.role,
      deleted: c.deleted,
      src,
    });
  }

  /** Retry deferred changes (e.g. a plugin entry waiting for its install). */
  retryPending(limit = 500): ApplyReport {
    const items = this.journal.takePending(limit);
    const total: ApplyReport = { applied: 0, skipped: 0, deferred: 0, failed: 0, unknownStore: 0 };
    const bySrc = new Map<string, ReplicaChange[]>();
    for (const it of items) {
      const list = bySrc.get(it.src) ?? [];
      list.push(it.change);
      bySrc.set(it.src, list);
    }
    for (const [src, list] of bySrc) {
      const r = this.applyRemote(list, src);
      // A pending change that lost to a newer local version is resolved.
      if (r.skipped) {
        for (const c of list) {
          const local = this.journal.get(c.store, c.key);
          if (local && decideIncoming(local, c) === "skip")
            this.journal.dropPending(c.store, c.key);
        }
      }
      for (const k of Object.keys(total) as Array<keyof ApplyReport>) total[k] += r[k];
    }
    return total;
  }
}
