import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  __resetTranscriptIndexCacheForTest,
  compactHistoryMessages,
  readSessionMessages,
  readSessionMessagesPage,
} from "./session-utils.fs.js";

let dir: string;
let storePath: string;
const sid = "sess-1";
const file = () => path.join(dir, `${sid}.jsonl`);

function msgLine(i: number, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "message",
    id: `m${i}`,
    message: {
      role: i % 2 ? "assistant" : "user",
      content: [{ type: "text", text: `hello ${i}` }],
      ...extra,
    },
  });
}

function write(lines: string[], trailingNewline = true) {
  fs.writeFileSync(file(), lines.join("\n") + (trailingNewline ? "\n" : ""));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hist-page-"));
  storePath = path.join(dir, "sessions.json");
  __resetTranscriptIndexCacheForTest();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("readSessionMessagesPage", () => {
  test("pages match a full read: same messages, order, indices; no dup/loss", () => {
    const lines = [JSON.stringify({ type: "session", version: 3, id: "s" })];
    for (let i = 0; i < 237; i++) {
      lines.push(msgLine(i));
      if (i % 50 === 0)
        lines.push(JSON.stringify({ type: "custom", customType: "model-snapshot", data: {} }));
    }
    write(lines);
    const full = readSessionMessages(sid, storePath);
    expect(full).toHaveLength(237);
    // Walk back page by page exactly like the UI's scroll-back.
    const seen: unknown[] = [];
    let before: number | undefined;
    for (;;) {
      const page = readSessionMessagesPage(sid, storePath, undefined, {
        limit: 60,
        beforeIndex: before,
      });
      expect(page.total).toBe(237);
      expect(page.messages).toEqual(full.slice(page.start, page.end));
      seen.unshift(...page.messages);
      if (page.start === 0) break;
      before = page.start;
    }
    expect(seen).toEqual(full);
  });

  test("appended lines are picked up incrementally (cached index)", () => {
    write([msgLine(0), msgLine(1)]);
    expect(readSessionMessagesPage(sid, storePath, undefined, { limit: 10 }).total).toBe(2);
    fs.appendFileSync(file(), `${msgLine(2)}\n${msgLine(3)}\n`);
    const page = readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    expect(page.total).toBe(4);
    expect(page.messages).toEqual(readSessionMessages(sid, storePath));
  });

  test("a rewritten transcript (same or other size) rebuilds the index", () => {
    write([msgLine(0), msgLine(1), msgLine(2)]);
    readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    // Trim-in-place style rewrite: fewer, different records.
    write([msgLine(7, { content: "trimmed" })]);
    const page = readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    expect(page.total).toBe(1);
    expect(page.messages).toEqual(readSessionMessages(sid, storePath));
  });

  test("a final line without newline counts once it parses; a half-written one does not", () => {
    write([msgLine(0), msgLine(1)], false);
    let page = readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    expect(page.total).toBe(2);
    expect(page.messages).toEqual(readSessionMessages(sid, storePath));
    fs.appendFileSync(file(), `\n${msgLine(2).slice(0, 20)}`);
    page = readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    expect(page.total).toBe(2);
    fs.appendFileSync(file(), `${msgLine(2).slice(20)}\n`);
    page = readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    expect(page.total).toBe(3);
    expect(page.messages).toEqual(readSessionMessages(sid, storePath));
  });

  test("CRLF and odd record shapes keep full-read semantics", () => {
    const odd = JSON.stringify({ id: "x", message: { role: "user", content: "no type prefix" } });
    fs.writeFileSync(file(), [msgLine(0), odd, "not json", msgLine(1)].join("\r\n") + "\r\n");
    const page = readSessionMessagesPage(sid, storePath, undefined, { limit: 10 });
    expect(page.messages).toEqual(readSessionMessages(sid, storePath));
    expect(page.total).toBe(3);
  });

  test("missing transcript is an empty page", () => {
    expect(readSessionMessagesPage("nope", storePath, undefined, { limit: 5 })).toEqual({
      messages: [],
      total: 0,
      start: 0,
      end: 0,
    });
  });
});

describe("compactHistoryMessages", () => {
  test("caps tool-result text, keeps MEDIA lines, drops details, marks the absolute index", () => {
    const big = `${"x".repeat(9000)}\nMEDIA: /tmp/out.png\n`;
    const msgs = [
      { role: "user", content: "hi" },
      {
        role: "toolResult",
        toolCallId: "t1",
        content: [{ type: "text", text: big }],
        details: { huge: "y".repeat(5000) },
      },
      {
        role: "toolResult",
        toolCallId: "t2",
        content: [{ type: "text", text: "small" }],
        details: { a: 1 },
      },
      { role: "toolResult", toolCallId: "t3", content: [{ type: "text", text: "ok" }] },
    ];
    const out = compactHistoryMessages(msgs, 100, 8000) as Array<Record<string, unknown>>;
    expect(out[0]).toBe(msgs[0]);
    const t1 = out[1];
    const text = (t1.content as Array<{ text: string }>)[0].text;
    expect(text.length).toBeLessThan(8100);
    expect(text).toContain("MEDIA: /tmp/out.png");
    expect(t1.details).toBeUndefined();
    expect(t1.__truncated).toEqual({ chars: big.length, index: 101 });
    expect(out[2].details).toBeUndefined();
    expect(out[2].__truncated).toBeUndefined();
    expect(out[3]).toBe(msgs[3]);
    // Inputs untouched.
    expect((msgs[1].content as Array<{ text: string }>)[0].text).toBe(big);
  });
});
