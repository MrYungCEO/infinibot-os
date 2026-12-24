/**
 * Minimal streaming POSIX tar (ustar + PAX) writer/reader.
 *
 * Why not a dependency: bundles must stream on a 2 GB cloud Machine and in the
 * packaged desktop app, and we need full control over entry contents (redacted
 * config, SQLite snapshots, generated manifests) without staging files on disk.
 * Long paths and >8 GiB sizes use PAX `x` headers, so any standard `tar`
 * (GNU/bsdtar/7-Zip) can also open a .ibbundle for inspection.
 */

import type { Readable, Writable } from "node:stream";

const BLOCK = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK);

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function writeString(buf: Buffer, str: string, offset: number, width: number): void {
  buf.write(str.slice(0, width), offset, width, "utf8");
}

function paxRecord(key: string, value: string): string {
  // "%d %s=%s\n" where %d counts the whole record including itself.
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  for (;;) {
    const candidate = `${len}${body}`;
    const real = Buffer.byteLength(candidate);
    if (real === len) return candidate;
    len = real;
  }
}

function header(opts: {
  name: string;
  size: number;
  mode?: number;
  mtime?: number;
  type?: "0" | "5" | "x";
}): Buffer {
  const buf = Buffer.alloc(BLOCK);
  writeString(buf, opts.name, 0, 100);
  writeString(buf, octal(opts.mode ?? 0o644, 8), 100, 8);
  writeString(buf, octal(0, 8), 108, 8);
  writeString(buf, octal(0, 8), 116, 8);
  writeString(buf, octal(Math.min(opts.size, 0o77777777777), 12), 124, 12);
  writeString(buf, octal(Math.floor((opts.mtime ?? Date.now()) / 1000), 12), 136, 12);
  buf.fill(" ", 148, 156);
  buf.write(opts.type ?? "0", 156, 1, "latin1");
  writeString(buf, "ustar\0", 257, 6);
  writeString(buf, "00", 263, 2);
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += buf[i] ?? 0;
  writeString(buf, sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return buf;
}

function needsPax(name: string, size: number): boolean {
  // eslint-disable-next-line no-control-regex
  return Buffer.byteLength(name) > 99 || size > 0o77777777777 || /[^\x20-\x7e]/.test(name);
}

/** Write to a Writable, honouring backpressure. */
export function writeChunk(out: Writable, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    out.once("error", onError);
    const ok = out.write(chunk, (err) => {
      if (err) reject(err);
    });
    if (ok) {
      out.off("error", onError);
      resolve();
    } else {
      out.once("drain", () => {
        out.off("error", onError);
        resolve();
      });
    }
  });
}

export class TarWriter {
  private bytes = 0;
  constructor(private readonly out: Writable) {}

  get bytesWritten(): number {
    return this.bytes;
  }

  private async raw(buf: Buffer): Promise<void> {
    this.bytes += buf.length;
    await writeChunk(this.out, buf);
  }

  private async writeHeader(name: string, size: number, mode?: number, mtime?: number) {
    if (needsPax(name, size)) {
      const pax = Buffer.from(paxRecord("path", name) + paxRecord("size", String(size)), "utf8");
      await this.raw(header({ name: "PaxHeader", size: pax.length, type: "x" }));
      await this.raw(pax);
      await this.pad(pax.length);
      const short = name.replace(/[^\x20-\x7e]/g, "_").slice(-99);
      await this.raw(header({ name: short, size, mode, mtime }));
      return;
    }
    await this.raw(header({ name, size, mode, mtime }));
  }

  private async pad(size: number) {
    const rem = size % BLOCK;
    if (rem) await this.raw(Buffer.alloc(BLOCK - rem));
  }

  async addBuffer(name: string, data: Buffer, mode?: number, mtime?: number): Promise<void> {
    await this.writeHeader(name, data.length, mode, mtime);
    await this.raw(data);
    await this.pad(data.length);
  }

  /**
   * Add an entry whose exact size is known up front, streaming its body from
   * `chunks`. Short sources are zero-padded (and reported); long ones truncated,
   * so the archive is never corrupt even if a live file changes mid-read.
   */
  async addStream(
    name: string,
    size: number,
    chunks: AsyncIterable<Buffer>,
    opts: { mode?: number; mtime?: number; onChunk?: (b: Buffer) => void } = {},
  ): Promise<{ written: number; short: boolean }> {
    await this.writeHeader(name, size, opts.mode, opts.mtime);
    let written = 0;
    for await (const chunk of chunks) {
      if (written >= size) break;
      const piece = written + chunk.length > size ? chunk.subarray(0, size - written) : chunk;
      opts.onChunk?.(piece);
      await this.raw(piece);
      written += piece.length;
    }
    const short = written < size;
    if (short) {
      const filler = Buffer.alloc(size - written);
      opts.onChunk?.(filler);
      await this.raw(filler);
    }
    await this.pad(size);
    return { written, short };
  }

  async finish(): Promise<void> {
    await this.raw(ZERO_BLOCK);
    await this.raw(ZERO_BLOCK);
  }
}

export type TarEntry = {
  name: string;
  size: number;
  mode: number;
  type: string;
  /** Body chunks. Must be fully consumed (or `skip()`ed) before the next entry. */
  body: () => AsyncGenerator<Buffer>;
  skip: () => Promise<void>;
};

function parseOctal(buf: Buffer, offset: number, width: number): number {
  const s = buf
    .toString("latin1", offset, offset + width)
    .replace(/\0.*$/, "")
    .trim();
  return s ? Number.parseInt(s, 8) : 0;
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    if (sp < 0) break;
    const len = Number.parseInt(data.toString("utf8", i, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const rec = data.toString("utf8", sp + 1, i + len - 1);
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Stream tar entries from a Readable (already decompressed). */
export async function* readTar(
  source: Readable | AsyncIterable<Buffer> | Iterable<Buffer>,
): AsyncGenerator<TarEntry> {
  const it = asyncIter(source as AsyncIterable<Buffer> | Iterable<Buffer>);
  let buf: Buffer = Buffer.alloc(0);
  let done = false;

  const fill = async (n: number): Promise<boolean> => {
    while (buf.length < n && !done) {
      const r = await it.next();
      if (r.done) {
        done = true;
        break;
      }
      const chunk: Buffer = Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value as Uint8Array);
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    }
    return buf.length >= n;
  };
  const take = (n: number): Buffer => {
    const out = buf.subarray(0, n);
    buf = buf.subarray(n);
    return out;
  };
  async function* stream(size: number): AsyncGenerator<Buffer> {
    let left = size;
    while (left > 0) {
      if (!buf.length && !(await fill(1))) throw new Error("tar: unexpected end of archive");
      const n = Math.min(left, buf.length);
      left -= n;
      yield Buffer.from(take(n));
    }
    const rem = size % BLOCK;
    if (rem) {
      if (!(await fill(BLOCK - rem))) throw new Error("tar: truncated padding");
      take(BLOCK - rem);
    }
  }
  const readAll = async (size: number): Promise<Buffer> => {
    const parts: Buffer[] = [];
    for await (const p of stream(size)) parts.push(p);
    return Buffer.concat(parts);
  };

  let pax: Record<string, string> = {};
  let longName: string | null = null;
  for (;;) {
    if (!(await fill(BLOCK))) return;
    const h = take(BLOCK);
    if (h.every((b) => b === 0)) return;
    const type = String.fromCharCode(h[156] || 0x30);
    let size = parseOctal(h, 124, 12);
    const prefix = h.toString("utf8", 345, 500).replace(/\0.*$/s, "");
    let name = h.toString("utf8", 0, 100).replace(/\0.*$/s, "");
    if (prefix && h.toString("latin1", 257, 262) === "ustar") name = `${prefix}/${name}`;
    if (type === "x") {
      pax = parsePax(await readAll(size));
      continue;
    }
    if (type === "g") {
      await readAll(size);
      continue;
    }
    if (type === "L") {
      longName = (await readAll(size)).toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (pax.path) name = pax.path;
    if (pax.size) size = Number(pax.size);
    if (longName) name = longName;
    pax = {};
    longName = null;
    let consumed = false;
    const entry: TarEntry = {
      name,
      size,
      mode: parseOctal(h, 100, 8),
      type,
      body: () => {
        consumed = true;
        return stream(size);
      },
      skip: async () => {
        consumed = true;
        for await (const _ of stream(size)) {
          // discard
        }
      },
    };
    yield entry;
    if (!consumed) await entry.skip();
  }
}

/** Accept sync or async iterables of chunks. */
export function asyncIter<T>(src: AsyncIterable<T> | Iterable<T>): AsyncIterator<T> {
  if (Symbol.asyncIterator in (src as object))
    return (src as AsyncIterable<T>)[Symbol.asyncIterator]();
  const it = (src as Iterable<T>)[Symbol.iterator]();
  return { next: async () => it.next() };
}
