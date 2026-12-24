/**
 * Pure conflict-resolution rules for replica sync (no I/O — unit tested).
 */

import { createHash } from "node:crypto";
import type { JournalEntry, ReplicaChange, ReplicaRole } from "./types.js";

/** Edit time used for records first seen at a node's genesis scan with no better hint. */
export const GENESIS_TS = 1;

type Version = { updatedAt: number; deviceId: string; role: ReplicaRole };

/**
 * > 0 when `a` wins over `b`. Last writer wins on updatedAt; on an exact tie
 * the master wins (it is the owner's source of truth), then the higher
 * deviceId, so every node picks the same winner.
 */
export function compareVersions(a: Version, b: Version): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? 1 : -1;
  if (a.role !== b.role) return a.role === "master" ? 1 : -1;
  if (a.deviceId === b.deviceId) return 0;
  return a.deviceId > b.deviceId ? 1 : -1;
}

export type MergeDecision = "apply" | "skip";

/** Should an incoming change replace what this node has? */
export function decideIncoming(
  local: JournalEntry | undefined,
  remote: ReplicaChange,
): MergeDecision {
  if (!local) return "apply";
  const cmp = compareVersions(remote, local);
  // Same version but our copy went missing (suppressed wipe): take it back.
  if (cmp === 0 && !local.deleted && !remote.deleted && local.hash === "") return "apply";
  return cmp > 0 ? "apply" : "skip";
}

export interface TombstonePlan {
  tombstone: string[];
  suppressed: boolean;
  reason?: "empty-store" | "mass-delete";
}

/**
 * Turn "keys that disappeared from a store" into tombstones, unless it looks
 * like the store was wiped/replaced rather than edited (evaluated per group —
 * one SQLite table, or the whole doc/dir for file stores):
 *   - the group now scans EMPTY while the journal knows ≥ emptyMin live records
 *     (never let an empty store overwrite a non-empty one), or
 *   - more than half of a sizeable store vanished in one scan.
 * Suppressed keys are restored from peers on the next exchange.
 */
export function planTombstones(params: {
  previouslyLive: number;
  missing: string[];
  scannedCount: number;
  massDeleteMin?: number;
  /** A group this small may legitimately be emptied (e.g. the last pin removed). */
  emptyMin?: number;
}): TombstonePlan {
  const { previouslyLive, missing, scannedCount } = params;
  const massDeleteMin = params.massDeleteMin ?? 50;
  const emptyMin = params.emptyMin ?? 5;
  if (missing.length === 0) return { tombstone: [], suppressed: false };
  if (scannedCount === 0 && previouslyLive >= emptyMin) {
    return { tombstone: [], suppressed: true, reason: "empty-store" };
  }
  if (missing.length >= massDeleteMin && missing.length > previouslyLive * 0.5) {
    return { tombstone: [], suppressed: true, reason: "mass-delete" };
  }
  return { tombstone: missing, suppressed: false };
}

/**
 * Edit time to record for a locally detected change. At a store's genesis
 * scan the record's own hint (or GENESIS_TS) is used so pre-existing data does
 * not beat newer edits elsewhere; later changes use the hint when it is newer
 * than the previous version, otherwise "now".
 */
export function localChangeTimestamp(params: {
  genesis: boolean;
  hint?: number;
  previous?: number;
  now: number;
}): number {
  const { genesis, hint, previous, now } = params;
  const h =
    typeof hint === "number" && Number.isFinite(hint) && hint > 0 ? Math.min(hint, now) : undefined;
  if (genesis) return h ?? GENESIS_TS;
  const floor = (previous ?? 0) + 1;
  if (h !== undefined && h >= floor) return h;
  return Math.max(now, floor);
}

/** Deterministic JSON (sorted keys) so equal values hash equally on every node. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value === undefined ? null : value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function hashValue(value: unknown): string {
  return createHash("sha1").update(stableStringify(value)).digest("hex");
}

/** Parse an updated_at style column (epoch s/ms, ISO string) to epoch ms. */
export function parseTimestampHint(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    return v < 1e11 ? Math.round(v * 1000) : Math.round(v);
  }
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
    const t = Date.parse(v.includes("T") || v.endsWith("Z") ? v : `${v.replace(" ", "T")}Z`);
    if (Number.isFinite(t) && t > 0) return t;
  }
  return undefined;
}

/** Tombstone guard group of a record key: one SQLite table, else the whole store. */
export function tombstoneGroup(key: string): string {
  if (key.startsWith("r\u0000")) {
    const end = key.indexOf("\u0000", 2);
    return end > 0 ? key.slice(0, end) : key;
  }
  return "_";
}
