/**
 * Per-turn action trace: every perception, highlight, act, verify, block and
 * confirm is one JSON line in <stateDir>/desktop-operator/traces/<turnId>.jsonl.
 * Text only: no screen pixels, no typed secrets (typed text is kept only after
 * the secret check passed, and capped).
 */

import fs from "node:fs";
import path from "node:path";

import type { TraceEntry } from "./types.js";

export class TurnTrace {
  readonly entries: TraceEntry[] = [];
  readonly file: string | null;

  constructor(
    readonly turnId: string,
    readonly t0: number,
    dir: string | null,
    private readonly sink?: (e: TraceEntry) => void,
  ) {
    this.file = dir ? path.join(dir, `${turnId.replace(/[^\w.-]/g, "_")}.jsonl`) : null;
    if (dir) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch {
        /* trace is best effort */
      }
    }
  }

  add(e: Omit<TraceEntry, "turnId" | "t" | "at">): TraceEntry {
    const now = Date.now();
    const entry: TraceEntry = { turnId: this.turnId, t: now, at: now - this.t0, ...e };
    if (entry.action && entry.action.do === "type" && entry.action.text.length > 200)
      entry.action = { ...entry.action, text: `${entry.action.text.slice(0, 200)}…` };
    this.entries.push(entry);
    if (this.file) {
      try {
        fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
      } catch {
        /* best effort */
      }
    }
    try {
      this.sink?.(entry);
    } catch {
      /* best effort */
    }
    return entry;
  }

  /** First "act" entry: time-to-first-action. */
  firstActAt(): number | null {
    const e = this.entries.find((x) => x.kind === "act" || x.kind === "early");
    return e ? e.at : null;
  }
}
