/**
 * Live output of one session, shared by every client that watches it.
 * Read-only by construction: a run's log file is tailed, or the pane is
 * captured. Nothing here attaches to, resizes or writes to a tmux session.
 */

import { open, stat } from "node:fs/promises";
import path from "node:path";

import { ActivityParser, type ActivityItem } from "./activity-parser.js";
import { maskScreen, maskSecrets } from "./mask.js";

/** History read when a tile opens. Logs reach 20 MB+, so never the whole file. */
export const BACKLOG_BYTES = 768 * 1024;
const READ_CHUNK = 1024 * 1024;

export interface LiveOutput {
  /** Pass back as `cursor` to get only what changed. */
  cursor: number;
  /** Changed activity items (log-backed runs). */
  items?: ActivityItem[];
  /** The whole screen, ANSI colours included (pane-backed sessions). */
  screen?: string;
  /** True when the client must drop what it has (first read, or a new stream). */
  reset?: boolean;
  model?: string;
}

async function readRange(file: string, from: number, to: number): Promise<Buffer> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.allocUnsafe(to - from);
    let got = 0;
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, from + got);
      if (bytesRead <= 0) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  } finally {
    await fh.close();
  }
}

export class LogStream {
  readonly parser: ActivityParser;
  private offset = -1;
  private errOffset = 0;
  private decoder = new TextDecoder("utf-8");
  private file: string;
  private busy: Promise<boolean> | null = null;

  constructor(private dir: string) {
    this.file = path.join(dir, "stdout.log");
    this.parser = new ActivityParser();
  }

  /** The run was resumed: keep the history and follow the new attempt's log. */
  switchTo(dir: string, label: string): void {
    if (dir === this.dir) return;
    this.dir = dir;
    this.file = path.join(dir, "stdout.log");
    this.offset = 0;
    this.errOffset = 0;
    this.decoder = new TextDecoder("utf-8");
    this.parser.push("\n"); // close a line the old attempt left open
    this.parser.note(label, Date.now());
  }

  /** Read what was appended. True when something changed. */
  poll(): Promise<boolean> {
    this.busy ??= this.read().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  private async read(): Promise<boolean> {
    const before = this.parser.cursor;
    try {
      const { size } = await stat(this.file);
      if (this.offset < 0) {
        this.offset = Math.max(0, size - BACKLOG_BYTES);
        // Started inside a line: drop its tail.
        if (this.offset > 0) {
          const nl = (await readRange(this.file, this.offset, size)).indexOf(10);
          this.offset = nl === -1 ? size : this.offset + nl + 1;
        }
      }
      if (size < this.offset) {
        this.offset = 0; // the log was started again
        this.decoder = new TextDecoder("utf-8");
      }
      while (this.offset < size) {
        const buf = await readRange(
          this.file,
          this.offset,
          Math.min(size, this.offset + READ_CHUNK),
        );
        if (!buf.length) break;
        this.offset += buf.length;
        this.parser.push(this.decoder.decode(buf, { stream: true }));
      }
    } catch {
      /* not written yet, or already cleaned up */
    }
    await this.readErrors();
    return this.parser.cursor !== before;
  }

  /** stderr matters when a CLI dies early; it is plain text. */
  private async readErrors(): Promise<void> {
    const file = path.join(this.dir, "stderr.log");
    try {
      const { size } = await stat(file);
      if (size <= this.errOffset) return;
      const buf = await readRange(file, Math.max(this.errOffset, size - 16 * 1024), size);
      this.errOffset = size;
      this.parser.noteStderr(buf.toString("utf8"));
    } catch {
      /* none */
    }
  }
}

/** Last part of the untouched log, masked, for the Raw view. */
export async function readRawLog(dir: string, maxChars: number): Promise<string> {
  const tail = async (name: string, max: number): Promise<string> => {
    try {
      const file = path.join(dir, name);
      const { size } = await stat(file);
      // Over-read so a secret cut by the window start still has its prefix.
      const from = Math.max(0, size - max - 4096);
      const text = maskSecrets((await readRange(file, from, size)).toString("utf8"));
      return from > 0 ? text.slice(-max) : text;
    } catch {
      return "";
    }
  };
  const [out, err] = await Promise.all([tail("stdout.log", maxChars), tail("stderr.log", 8192)]);
  return err.trim() ? `${out}\n--- errors ---\n${err}` : out;
}

export class ScreenStream {
  cursor = 0;
  screen = "";
  private busy: Promise<boolean> | null = null;

  constructor(private readonly capture: () => Promise<string>) {}

  poll(): Promise<boolean> {
    this.busy ??= (async () => {
      const raw = await this.capture().catch(() => "");
      const next = maskScreen(raw.replace(/\s+$/, ""));
      if (next === this.screen) return false;
      // A dead pane answers with nothing: keep the last screen visible.
      if (!next && this.screen) return false;
      this.screen = next;
      this.cursor++;
      return true;
    })().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }
}
