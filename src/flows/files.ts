/**
 * Flow file handling: read (parse) and write (export) files.
 *
 * Safety: uploaded content is only ever PARSED as data. Nothing here
 * executes, imports, renders HTML or follows links inside a file. Types are
 * checked by extension AND magic bytes before parsing.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FlowItem, FlowOutputFormat } from "../shared/flows/types.js";
import { FLOW_INPUT_MIME, FLOW_LIMITS, FLOW_OUTPUT_MIME } from "../shared/flows/types.js";

export class FlowFileError extends Error {}

export function sha256Hex(buf: Buffer | Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function safeFileName(name: string, fallback = "file"): string {
  const base = path
    .basename(String(name || ""))
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "");
  return (base || fallback).slice(0, 120);
}

export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

/** Sniff the real type from the first bytes. Returns an extension-like key or null. */
export function sniffType(buf: Buffer): "pdf" | "png" | "jpg" | "webp" | "zip" | "text" | null {
  if (buf.length >= 4 && buf.subarray(0, 4).toString("latin1") === "%PDF") return "pdf";
  if (buf.length >= 8 && buf[0] === 0x89 && buf.subarray(1, 4).toString("latin1") === "PNG")
    return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("latin1") === "RIFF" &&
    buf.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "webp";
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)
    return "zip";
  // Text: valid UTF-8 and no NUL bytes in the first 64 KB.
  const head = buf.subarray(0, 65536);
  if (head.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(
      head.length < buf.length ? trimPartialUtf8(head) : head,
    );
    return "text";
  } catch {
    return null;
  }
}

function trimPartialUtf8(buf: Buffer): Buffer {
  // Drop a trailing partial multi-byte sequence so a cut-off head still decodes.
  let end = buf.length;
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const b = buf[end - i];
    if ((b & 0xc0) === 0xc0) return buf.subarray(0, end - i);
    if ((b & 0x80) === 0) break;
  }
  return buf;
}

const TEXT_EXT = new Set(["csv", "json", "txt", "md"]);

/** Validate an input file: allowed extension, size, and magic bytes matching the extension. */
export function checkInputFile(name: string, buf: Buffer): { ext: string; mime: string } {
  const ext = extOf(name);
  const mime = FLOW_INPUT_MIME[ext];
  if (!mime)
    throw new FlowFileError(
      `File type .${ext || "?"} is not allowed. Use CSV, JSON, TXT, MD, PDF, PNG, JPG or WEBP.`,
    );
  if (buf.length > FLOW_LIMITS.maxInputFileBytes)
    throw new FlowFileError(
      `File is too big (max ${Math.round(FLOW_LIMITS.maxInputFileBytes / 1048576)} MB).`,
    );
  const sniff = sniffType(buf);
  const ok =
    (TEXT_EXT.has(ext) && sniff === "text") ||
    (ext === "pdf" && sniff === "pdf") ||
    (ext === "png" && sniff === "png") ||
    ((ext === "jpg" || ext === "jpeg") && sniff === "jpg") ||
    (ext === "webp" && sniff === "webp");
  if (!ok)
    throw new FlowFileError(`The file says .${ext} but its content is ${sniff ?? "unknown"}.`);
  return { ext, mime };
}

// ── Parsers ──────────────────────────────────────────────────────────

/** RFC 4180-ish CSV parser (quotes, escaped quotes, CRLF, custom delimiter). */
export function parseCsv(
  text: string,
  opts: { delimiter?: string; header?: boolean } = {},
): FlowItem[] {
  const d = (opts.delimiter || ",").slice(0, 1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === "") inQuotes = true;
    else if (c === d) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      if (rows.length > FLOW_LIMITS.maxItems + 1) break;
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = opts.header !== false;
  const names = header
    ? rows[0].map((h, i) => h.trim() || `col${i + 1}`)
    : rows[0].map((_, i) => `col${i + 1}`);
  const body = header ? rows.slice(1) : rows;
  return body.slice(0, FLOW_LIMITS.maxItems).map((r) => {
    const json: Record<string, unknown> = {};
    names.forEach((n, i) => {
      json[n] = coerce(r[i] ?? "");
    });
    return { json };
  });
}

function coerce(v: string): unknown {
  const t = v.trim();
  if (t !== "" && /^-?\d+(\.\d+)?$/.test(t) && t.length < 16) return Number(t);
  if (t === "true") return true;
  if (t === "false") return false;
  return v;
}

export function getPath(obj: unknown, dotted: string): unknown {
  if (!dotted) return obj;
  let cur: unknown = obj;
  for (const part of dotted
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean)) {
    if (part === "__proto__" || part === "constructor" || part === "prototype") return undefined;
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function parseJsonItems(text: string, listPath?: string): FlowItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new FlowFileError(`Not valid JSON: ${(e as Error).message}`);
  }
  const target = listPath ? getPath(parsed, listPath) : parsed;
  const arr = Array.isArray(target) ? target : [target];
  return arr.slice(0, FLOW_LIMITS.maxItems).map((v) => ({
    json:
      v && typeof v === "object" && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : { value: v },
  }));
}

export function parseTextItems(text: string, split: "lines" | "none" = "lines"): FlowItem[] {
  if (split === "none") return [{ json: { text } }];
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .slice(0, FLOW_LIMITS.maxItems)
    .map((line, index) => ({ json: { line, index } }));
}

export async function parsePdfItems(buf: Buffer, perPage = false): Promise<FlowItem[]> {
  // pdfjs-dist legacy build works in Node without a DOM. Scripting is off.
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as {
    getDocument: (src: Record<string, unknown>) => { promise: Promise<PdfDoc> };
  };
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
  }).promise;
  const pages: string[] = [];
  const max = Math.min(doc.numPages, 200);
  for (let p = 1; p <= max; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    pages.push(
      content.items
        .map((it) => ("str" in it ? it.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }
  await doc.destroy?.();
  if (perPage) return pages.map((text, i) => ({ json: { page: i + 1, text } }));
  return [{ json: { pages: doc.numPages, text: pages.join("\n\n") } }];
}

interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: Array<{ str?: string }> }> }>;
  destroy?: () => Promise<void>;
}

export async function parseImageItem(buf: Buffer, name: string): Promise<FlowItem[]> {
  const sharp = (await import("sharp")).default;
  const meta = await sharp(buf, { limitInputPixels: 40_000_000 }).metadata();
  return [
    {
      json: {
        name,
        format: meta.format,
        width: meta.width,
        height: meta.height,
        bytes: buf.length,
        hasAlpha: meta.hasAlpha ?? false,
      },
    },
  ];
}

// ── Writers ──────────────────────────────────────────────────────────

function columnsFor(items: FlowItem[], explicit?: string): string[] {
  if (explicit && explicit.trim())
    return explicit
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const cols: string[] = [];
  for (const it of items.slice(0, 500))
    for (const k of Object.keys(it.json)) if (!cols.includes(k)) cols.push(k);
  return cols;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function toCsv(items: FlowItem[], columns?: string): string {
  const cols = columnsFor(items, columns);
  const esc = (s: string) => {
    // Neutralise spreadsheet formula injection (=, +, -, @ at the start).
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [cols.map(esc).join(",")];
  for (const it of items) lines.push(cols.map((c) => esc(cellText(it.json[c]))).join(","));
  return lines.join("\n") + "\n";
}

export function toMarkdown(items: FlowItem[], title?: string, columns?: string): string {
  const cols = columnsFor(items, columns);
  const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const out: string[] = [];
  if (title) out.push(`# ${title}`, "");
  out.push(`${items.length} item${items.length === 1 ? "" : "s"}.`, "");
  if (cols.length) {
    out.push(`| ${cols.map(md).join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`);
    for (const it of items)
      out.push(`| ${cols.map((c) => md(cellText(it.json[c]))).join(" | ")} |`);
  }
  return out.join("\n") + "\n";
}

export async function toPdf(items: FlowItem[], title?: string, columns?: string): Promise<Buffer> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const cols = columnsFor(items, columns);
  // WinAnsi only: strip characters the standard font cannot draw.
  const clean = (s: string) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
  let page = doc.addPage([612, 792]);
  let y = 750;
  const line = (text: string, size = 10, f = font) => {
    if (y < 50) {
      page = doc.addPage([612, 792]);
      y = 750;
    }
    page.drawText(clean(text).slice(0, 110), {
      x: 50,
      y,
      size,
      font: f,
      color: rgb(0.1, 0.1, 0.12),
    });
    y -= size + 6;
  };
  line(title || "Flow result", 18, bold);
  line(`${items.length} item${items.length === 1 ? "" : "s"} · made by your InfiniBot`, 9);
  y -= 6;
  for (const [i, it] of items.slice(0, 2000).entries()) {
    line(`${i + 1}.`, 10, bold);
    for (const c of cols) line(`   ${c}: ${cellText(it.json[c])}`);
    y -= 4;
  }
  doc.setTitle(clean(title || "Flow result"));
  doc.setProducer("InfiniBot Flows");
  return Buffer.from(await doc.save());
}

export async function toZip(
  entries: Array<{ name: string; data: Buffer | string }>,
): Promise<Buffer> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (const e of entries) zip.file(safeFileName(e.name), e.data);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function renderOutput(
  format: FlowOutputFormat,
  items: FlowItem[],
  opts: { title?: string; columns?: string; filename: string },
): Promise<{ name: string; mime: string; data: Buffer }> {
  const base = safeFileName(opts.filename || "result", "result").replace(/\.[A-Za-z0-9]+$/, "");
  let data: Buffer;
  switch (format) {
    case "csv":
      data = Buffer.from(toCsv(items, opts.columns), "utf8");
      break;
    case "json":
      data = Buffer.from(
        JSON.stringify(
          items.map((i) => i.json),
          null,
          2,
        ) + "\n",
        "utf8",
      );
      break;
    case "md":
      data = Buffer.from(toMarkdown(items, opts.title, opts.columns), "utf8");
      break;
    case "txt":
      data = Buffer.from(
        items.map((i) => Object.values(i.json).map(cellText).join("\t")).join("\n") + "\n",
        "utf8",
      );
      break;
    case "pdf":
      data = await toPdf(items, opts.title, opts.columns);
      break;
    case "zip": {
      const entries: Array<{ name: string; data: Buffer | string }> = [
        { name: `${base}.csv`, data: toCsv(items, opts.columns) },
        {
          name: `${base}.json`,
          data: JSON.stringify(
            items.map((i) => i.json),
            null,
            2,
          ),
        },
      ];
      for (const it of items)
        if (it.file?.localPath && fs.existsSync(it.file.localPath))
          entries.push({ name: it.file.name, data: fs.readFileSync(it.file.localPath) });
      data = await toZip(entries);
      break;
    }
    default:
      throw new FlowFileError(`Unknown output format ${String(format)}`);
  }
  if (data.length > FLOW_LIMITS.maxOutputFileBytes)
    throw new FlowFileError("The output file is too big (max 10 MB).");
  return { name: `${base}.${format}`, mime: FLOW_OUTPUT_MIME[format], data };
}
