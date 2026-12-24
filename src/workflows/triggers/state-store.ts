/**
 * Persisted per-trigger runtime state: last fired / status, recent executions
 * log, poll "seen" set (n8n new-item semantics), throttle timestamps and
 * dedupe keys. One JSON file under `<stateDir>/workflows/trigger-state.json`,
 * written atomically (tmp + rename).
 */

import fs from "node:fs";
import path from "node:path";

import type { TriggerExecution, TriggerExecutionStatus } from "./types.js";

const EXECUTIONS_KEEP = 25;
const SEEN_KEEP = 5_000;
const DEDUPE_KEEP = 2_000;

export interface TriggerRuntimeState {
  lastFiredAt?: string;
  lastStatus?: TriggerExecutionStatus;
  lastEventAt?: string;
  lastError?: string;
  /** Last time a run was actually started (throttle anchor), epoch ms. */
  lastRunAtMs?: number;
  executions: TriggerExecution[];
  /** Poll: ids/hashes already seen, most recent last. */
  seen?: string[];
  /** Poll: whether the first poll completed (baseline captured). */
  primed?: boolean;
  /** Dedupe keys → epoch ms when first seen. */
  dedupe?: Record<string, number>;
  /** Schedule: next planned fire time (epoch ms) for display. */
  nextRunAtMs?: number;
}

type StateFile = Record<string, TriggerRuntimeState>;

export class TriggerStateStore {
  private readonly file: string;
  private cache: StateFile | null = null;

  constructor(stateDir: string) {
    const dir = path.join(stateDir, "workflows");
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "trigger-state.json");
  }

  private load(): StateFile {
    if (this.cache) return this.cache;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf-8"));
      this.cache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      this.cache = {};
    }
    return this.cache!;
  }

  private save(): void {
    if (!this.cache) return;
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.cache, null, 2), "utf-8");
    fs.renameSync(tmp, this.file);
  }

  get(triggerId: string): TriggerRuntimeState {
    const all = this.load();
    return all[triggerId] ?? { executions: [] };
  }

  /** Mutate a trigger's state and persist. */
  update(triggerId: string, fn: (s: TriggerRuntimeState) => void): TriggerRuntimeState {
    const all = this.load();
    const s = all[triggerId] ?? { executions: [] };
    if (!Array.isArray(s.executions)) s.executions = [];
    fn(s);
    all[triggerId] = s;
    this.save();
    return s;
  }

  recordExecution(triggerId: string, exec: TriggerExecution): TriggerRuntimeState {
    return this.update(triggerId, (s) => {
      s.executions.unshift(exec);
      if (s.executions.length > EXECUTIONS_KEEP) s.executions.length = EXECUTIONS_KEEP;
      s.lastEventAt = exec.at;
      s.lastStatus = exec.status;
      if (exec.status === "fired") s.lastFiredAt = exec.at;
      if (exec.status === "error") s.lastError = exec.detail;
    });
  }

  /** Poll: return the subset of keys not seen before, and remember all of them. */
  markSeen(triggerId: string, keys: string[]): { fresh: string[]; wasPrimed: boolean } {
    let fresh: string[] = [];
    let wasPrimed = false;
    this.update(triggerId, (s) => {
      wasPrimed = s.primed === true;
      const seen = new Set(s.seen ?? []);
      fresh = keys.filter((k) => !seen.has(k));
      const merged = [...(s.seen ?? []), ...fresh];
      s.seen = merged.length > SEEN_KEEP ? merged.slice(merged.length - SEEN_KEEP) : merged;
      s.primed = true;
    });
    return { fresh, wasPrimed };
  }

  /** Dedupe: true when the key was already seen inside the window. Records the key otherwise. */
  checkDedupe(triggerId: string, key: string, windowMs: number, nowMs: number): boolean {
    let dup = false;
    this.update(triggerId, (s) => {
      const map = s.dedupe ?? {};
      for (const [k, t] of Object.entries(map)) if (nowMs - t > windowMs) delete map[k];
      if (map[key] !== undefined) {
        dup = true;
      } else {
        map[key] = nowMs;
        const keys = Object.keys(map);
        if (keys.length > DEDUPE_KEEP) {
          keys
            .sort((a, b) => map[a] - map[b])
            .slice(0, keys.length - DEDUPE_KEEP)
            .forEach((k) => delete map[k]);
        }
      }
      s.dedupe = map;
    });
    return dup;
  }

  remove(triggerId: string): void {
    const all = this.load();
    if (all[triggerId]) {
      delete all[triggerId];
      this.save();
    }
  }

  /** Drop the in-memory cache (simulates a process reload in tests). */
  reload(): void {
    this.cache = null;
  }
}
