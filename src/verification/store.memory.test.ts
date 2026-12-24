/**
 * Boundedness of the verification store (the live gateway's heap-limit crash,
 * 2026-11-09 … 11-13): records.json had reached 192 MB because reviews stored
 * ~78k changed paths each, every update re-stringified the whole store
 * synchronously, and verification.list answered with up to 165 MB.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MAX_STORED_CHANGED_FILES,
  MAX_STORED_VISUAL_FILES,
  createRecord,
  flushVerificationStore,
  getRecord,
  listRecords,
  markTerminal,
  resetVerificationStoreForTests,
  summarizeRecordForList,
  updateRecord,
  type CompletionReview,
} from "./store.js";

const prevState = process.env.INFINIBOT_STATE_DIR;
let dir: string;

const hugeFiles = (n: number, prefix = "dist.pre-backup") =>
  Array.from({ length: n }, (_, i) => `${prefix}-${i % 40}/chunks/file-${i}.js`);

function hugeReview(n: number): CompletionReview {
  return {
    verdict: "verified",
    reasons: [],
    evidence: Array.from({ length: 400 }, (_, i) => ({
      kind: "file",
      ref: `f${i}`,
      status: "pass",
      detail: "exists",
    })) as CompletionReview["evidence"],
    visualFiles: hugeFiles(1000, "ui"),
    visualSatisfied: true,
    screenshots: [],
    llm: null,
    changedFiles: hugeFiles(n),
    commits: ["abc"],
    reviewedAt: Date.now(),
  };
}

function recordsFile(): string {
  return path.join(dir, "verification", "records.json");
}

function heapMb(): number {
  (globalThis as { gc?: () => void }).gc?.();
  return process.memoryUsage().heapUsed / 1048576;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "ib-verif-mem-"));
  process.env.INFINIBOT_STATE_DIR = dir;
  resetVerificationStoreForTests();
});

afterEach(() => {
  resetVerificationStoreForTests();
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
  rmSync(dir, { recursive: true, force: true });
});

describe("verification store memory bounds", () => {
  it("caps a review's changed/visual file lists and keeps the real counts", () => {
    createRecord({
      runId: "r1",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
    });
    updateRecord("r1", (r) => {
      r.review = hugeReview(78_000);
    });
    const rec = getRecord("r1")!;
    expect(rec.review!.changedFiles).toHaveLength(MAX_STORED_CHANGED_FILES);
    expect(rec.review!.changedFilesTotal).toBe(78_000);
    expect(rec.review!.visualFiles).toHaveLength(MAX_STORED_VISUAL_FILES);
    expect(rec.review!.visualFilesTotal).toBe(1000);
    expect(rec.review!.evidence.length).toBeLessThanOrEqual(120);
    expect(rec.review!.evidenceTotal).toBe(400);
  });

  it("2,000 runs with 78k-file reviews: records.json and heap stay small", () => {
    const before = heapMb();
    for (let i = 0; i < 2000; i++) {
      const runId = `run-${i}`;
      createRecord({
        runId,
        childSessionKey: "c",
        requesterSessionKey: "q",
        label: runId,
        task: "t",
      });
      // Each review builds a fresh 78k-path list (what listChangedFiles returned on live).
      updateRecord(runId, (r) => {
        r.review = hugeReview(i % 20 === 0 ? 78_000 : 2_000);
      });
      markTerminal(runId, "verified");
    }
    flushVerificationStore();
    const after = heapMb();
    const bytes = statSync(recordsFile()).size;
    // Old code: ~4.5 MB per oversized record → >400 MB file for this run.
    expect(bytes).toBeLessThan(40 * 1024 * 1024);
    if ((globalThis as { gc?: () => void }).gc) expect(after - before).toBeLessThan(150);
    expect(listRecords({ limit: 5000 })).toHaveLength(2000);
  });

  it("10,000 updates in a burst are coalesced into one write", () => {
    createRecord({
      runId: "busy",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
    });
    flushVerificationStore();
    const t0 = Date.now();
    for (let i = 0; i < 10_000; i++)
      updateRecord("busy", (r) => {
        r.label = `l${i}`;
      });
    const burstMs = Date.now() - t0;
    // Nothing written yet (debounced) — the old code rewrote the file 10,000 times.
    const onDisk = JSON.parse(readFileSync(recordsFile(), "utf8")) as {
      records: { label: string }[];
    };
    expect(onDisk.records[0].label).toBe("l");
    expect(burstMs).toBeLessThan(2000);
    flushVerificationStore();
    const flushed = JSON.parse(readFileSync(recordsFile(), "utf8")) as {
      records: { label: string }[];
    };
    expect(flushed.records[0].label).toBe("l9999");
  });

  it("an oversized legacy records.json is compacted on load and rewritten once", () => {
    mkdirSync(path.join(dir, "verification"), { recursive: true });
    const legacy = Array.from({ length: 30 }, (_, i) => ({
      runId: `old-${i}`,
      token: "t",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
      backend: null,
      model: null,
      workdir: null,
      baseCommit: null,
      startedAt: i,
      updatedAt: i,
      state: "verified",
      attempts: [],
      maxContinuations: 3,
      result: null,
      review: hugeReview(78_000),
      terminalAt: i,
      round: 1,
    }));
    writeFileSync(recordsFile(), JSON.stringify({ version: 1, records: legacy }, null, 1));
    const legacyBytes = statSync(recordsFile()).size;
    resetVerificationStoreForTests();
    expect(getRecord("old-3")!.review!.changedFiles).toHaveLength(MAX_STORED_CHANGED_FILES);
    expect(getRecord("old-3")!.review!.changedFilesTotal).toBe(78_000);
    flushVerificationStore();
    const compactBytes = statSync(recordsFile()).size;
    expect(legacyBytes).toBeGreaterThan(100 * 1024 * 1024);
    expect(compactBytes).toBeLessThan(legacyBytes / 50);
  });

  it("list projection stays small even with huge prompts and full lists", () => {
    createRecord({
      runId: "p",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
    });
    updateRecord("p", (r) => {
      r.review = hugeReview(78_000);
      r.attempts.push({
        n: 2,
        startedAt: 0,
        endedAt: null,
        exitCode: null,
        kind: null,
        reasons: [],
        sessionId: null,
        durableKey: "p-c2",
        prompt: "x".repeat(500_000),
      });
    });
    const wire = summarizeRecordForList(getRecord("p")!);
    expect(wire.review!.changedFiles.length).toBeLessThanOrEqual(50);
    expect(wire.review!.changedFilesTotal).toBe(78_000);
    expect(JSON.stringify(wire).length).toBeLessThan(64 * 1024);
    // The stored record is untouched by the projection.
    expect(getRecord("p")!.attempts[1].prompt).toHaveLength(500_000);
  });

  it("reload after a restart sees debounced writes (flush on reset/exit)", () => {
    createRecord({
      runId: "keep",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
    });
    markTerminal("keep", "verified");
    resetVerificationStoreForTests();
    expect(getRecord("keep")?.state).toBe("verified");
  });

  it("the debounced write lands on its own without blocking (async path)", async () => {
    createRecord({
      runId: "a",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
    });
    flushVerificationStore();
    updateRecord("a", (r) => {
      r.label = "async-landed";
    });
    const deadline = Date.now() + 5000;
    let label = "";
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        label = (
          JSON.parse(readFileSync(recordsFile(), "utf8")) as { records: { label: string }[] }
        ).records[0].label;
      } catch {
        /* mid-rename */
      }
      if (label === "async-landed") break;
    }
    expect(label).toBe("async-landed");
  });

  it("a sync flush is never overwritten by an older in-flight async write", async () => {
    createRecord({
      runId: "o",
      childSessionKey: "c",
      requesterSessionKey: "q",
      label: "l",
      task: "t",
    });
    flushVerificationStore();
    updateRecord("o", (r) => {
      r.label = "older";
    });
    // Let the debounce fire so an async write is in flight…
    await new Promise((r) => setTimeout(r, 1050));
    updateRecord("o", (r) => {
      r.label = "newer";
    });
    flushVerificationStore();
    await new Promise((r) => setTimeout(r, 500));
    const onDisk = JSON.parse(readFileSync(recordsFile(), "utf8")) as {
      records: { label: string }[];
    };
    expect(onDisk.records[0].label).toBe("newer");
  });
});
