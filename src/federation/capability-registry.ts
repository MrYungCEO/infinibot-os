/**
 * Capability registry: last verified CapabilityReport per node, persisted so
 * the master (and the mesh map) still knows what an OFFLINE device can do.
 * Freshness is explicit — callers get `ageMs` + `stale`, never silent reuse.
 */

import fs from "node:fs";
import path from "node:path";
import type { CapabilityReport } from "./capability-probe.js";

export const CAPABILITY_STALE_MS = 10 * 60_000;

export interface RegistryRow {
  nodeId: string;
  nodeName: string;
  report: CapabilityReport;
  receivedAt: number;
  error?: string;
}

export interface RegistryView extends RegistryRow {
  ageMs: number;
  stale: boolean;
}

export function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export class CapabilityRegistry {
  private rows = new Map<string, RegistryRow>();

  constructor(
    private readonly file: string | null,
    private readonly now: () => number = Date.now,
  ) {
    if (file) {
      const data = readJson<{ rows?: RegistryRow[] }>(file, {});
      for (const r of data.rows ?? []) if (r?.nodeId && r.report) this.rows.set(r.nodeId, r);
    }
  }

  upsert(nodeId: string, nodeName: string, report: CapabilityReport): RegistryRow {
    const row: RegistryRow = { nodeId, nodeName, report, receivedAt: this.now() };
    this.rows.set(nodeId, row);
    this.persist();
    return row;
  }

  markError(nodeId: string, error: string): void {
    const row = this.rows.get(nodeId);
    if (row) {
      row.error = error;
      this.persist();
    }
  }

  get(nodeId: string, staleMs = CAPABILITY_STALE_MS): RegistryView | undefined {
    const row = this.rows.get(nodeId);
    if (!row) return undefined;
    const ageMs = this.now() - row.receivedAt;
    return { ...row, ageMs, stale: ageMs > staleMs };
  }

  list(staleMs = CAPABILITY_STALE_MS): RegistryView[] {
    return [...this.rows.keys()]
      .map((id) => this.get(id, staleMs)!)
      .sort((a, b) => a.nodeName.localeCompare(b.nodeName));
  }

  remove(nodeId: string): boolean {
    const ok = this.rows.delete(nodeId);
    if (ok) this.persist();
    return ok;
  }

  private persist(): void {
    if (!this.file) return;
    writeJsonAtomic(this.file, { schema: 1, rows: [...this.rows.values()] });
  }
}
