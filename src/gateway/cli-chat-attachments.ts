/**
 * Attachments for the /chat CLI mode (chat.cli.send).
 *
 * The composer used to refuse attachments in CLI mode ("Attachments go to the
 * agent"). A CLI in a terminal reads files from disk, so the same works here:
 * each attachment becomes a real file (under the Files root, so it also shows
 * on the Files page) and the prompt lists the paths for the CLI's own
 * read/vision tools. Files-root uploads (`filePath`) are used in place.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { resolveFilesRoot } from "../ocr/runtime.js";

export type CliChatAttachmentInput = {
  type?: unknown;
  mimeType?: unknown;
  fileName?: unknown;
  content?: unknown;
  filePath?: unknown;
};

export type CliChatAttachmentFile = { path: string; name: string; mimeType: string };

const MAX_ATTACHMENTS = 20;
const MAX_BYTES = 50 * 1024 * 1024;

function safeName(raw: string, fallback: string): string {
  const base = path
    .basename(raw)
    .replace(/[^\w.\- ()]+/g, "_")
    .slice(0, 120)
    .trim();
  return base && base !== "." && base !== ".." ? base : fallback;
}

function extFor(mime: string): string {
  const sub =
    mime
      .split("/")[1]
      ?.split(";")[0]
      ?.replace(/[^\w]+/g, "") ?? "";
  return sub ? `.${sub === "jpeg" ? "jpg" : sub}` : "";
}

/** Write / resolve the attachments; skips anything unreadable. Never throws. */
export async function materializeCliChatAttachments(
  input: unknown,
  opts: { runId: string; filesRoot?: string },
): Promise<CliChatAttachmentFile[]> {
  if (!Array.isArray(input) || input.length === 0) return [];
  const root = path.resolve(opts.filesRoot ?? resolveFilesRoot());
  const out: CliChatAttachmentFile[] = [];
  const runDir = path.join(root, "chat-uploads", safeName(opts.runId, "run"));
  for (const [i, raw] of (input as CliChatAttachmentInput[]).slice(0, MAX_ATTACHMENTS).entries()) {
    const mimeType = typeof raw?.mimeType === "string" ? raw.mimeType : "application/octet-stream";
    const given = typeof raw?.fileName === "string" ? raw.fileName : "";
    try {
      if (typeof raw?.filePath === "string" && raw.filePath.trim()) {
        const abs = path.resolve(root, raw.filePath.trim().replace(/^\/+/, ""));
        if (abs !== root && abs.startsWith(root + path.sep)) {
          await fs.access(abs);
          out.push({ path: abs, name: given || path.basename(abs), mimeType });
          continue;
        }
      }
      if (typeof raw?.content !== "string" || !raw.content) continue;
      const bytes = Buffer.from(raw.content, "base64");
      if (bytes.length === 0 || bytes.length > MAX_BYTES) continue;
      const name = safeName(given, `attachment-${i + 1}${extFor(mimeType)}`);
      await fs.mkdir(runDir, { recursive: true, mode: 0o700 });
      const file = path.join(runDir, `${i + 1}-${name}`);
      await fs.writeFile(file, bytes, { mode: 0o600 });
      out.push({ path: file, name, mimeType });
    } catch {
      // unreadable attachment: the rest still go through
    }
  }
  return out;
}

/** Prompt suffix telling the CLI where the files are. */
export function cliChatAttachmentNote(files: CliChatAttachmentFile[]): string {
  if (files.length === 0) return "";
  const lines = files.map((f) => `- ${f.path}  (${f.name}, ${f.mimeType})`);
  return `\n\nThe user attached ${files.length === 1 ? "a file" : `${files.length} files`}. Read ${files.length === 1 ? "it" : "them"} from disk with your tools:\n${lines.join("\n")}`;
}
