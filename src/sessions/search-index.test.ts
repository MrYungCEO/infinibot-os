import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { closeSearchIndex, ingestSessions, isUnchanged } from "./search-index.js";

const line = (id: string, text: string) =>
  JSON.stringify({
    type: "message",
    id,
    timestamp: "2026-11-13T00:00:00Z",
    message: { role: "user", content: text },
  }) + "\n";

describe("sessions search ingest", () => {
  const prev = process.env.INFINIBOT_STATE_DIR;
  afterEach(() => {
    closeSearchIndex();
    if (prev === undefined) delete process.env.INFINIBOT_STATE_DIR;
    else process.env.INFINIBOT_STATE_DIR = prev;
  });

  it("treats a fractional on-disk mtime as unchanged against the floored stored value", () => {
    expect(
      isUnchanged({ mtimeMs: 1789262400123.4567, size: 10 }, { mtime: 1789262400123, size: 10 }),
    ).toBe(true);
    expect(
      isUnchanged({ mtimeMs: 1789262400124.1, size: 10 }, { mtime: 1789262400123, size: 10 }),
    ).toBe(false);
    expect(
      isUnchanged({ mtimeMs: 1789262400123.5, size: 11 }, { mtime: 1789262400123, size: 10 }),
    ).toBe(false);
  });

  it("an idle tick writes nothing (no per-file commits), uses WAL, and still picks up appends", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-idx-"));
    process.env.INFINIBOT_STATE_DIR = dir;
    const sessions = path.join(dir, "agents", "main", "sessions");
    fs.mkdirSync(sessions, { recursive: true });
    for (let i = 0; i < 50; i++) {
      const f = path.join(sessions, `s${i}.jsonl`);
      fs.writeFileSync(f, line(`m${i}`, `hello ${i}`));
      // Fractional (sub-ms) mtimes, as on ext4 — seconds as a float keep them.
      const sec = 1789262400 + i + 0.123456789;
      fs.utimesSync(f, sec, sec);
    }
    expect(fs.statSync(path.join(sessions, "s0.jsonl")).mtimeMs % 1).not.toBe(0);
    const first = ingestSessions();
    expect(first.messagesIndexed).toBe(50);
    closeSearchIndex();

    const db = new DatabaseSync(path.join(dir, "sessions-search.sqlite"));
    expect((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe(
      "wal",
    );
    const before = db.prepare("SELECT path, updated_at FROM session_files ORDER BY path").all();
    db.close();

    const idle = ingestSessions();
    expect(idle).toMatchObject({ filesScanned: 50, filesUpdated: 0, messagesIndexed: 0 });
    closeSearchIndex();
    const db2 = new DatabaseSync(path.join(dir, "sessions-search.sqlite"));
    expect(db2.prepare("SELECT path, updated_at FROM session_files ORDER BY path").all()).toEqual(
      before,
    );
    db2.close();

    fs.appendFileSync(path.join(sessions, "s3.jsonl"), line("m3b", "appended needle"));
    const next = ingestSessions();
    expect(next).toMatchObject({ filesUpdated: 1, messagesIndexed: 1 });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
