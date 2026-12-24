/**
 * Group chat photo storage: `<stateDir>/group-photos/<groupId>.webp`.
 *
 * Every upload is validated (shared/group-chat/photo.ts: magic bytes, no SVG,
 * size cap) and RE-ENCODED with sharp to a 512×512 WebP, so nothing the user
 * sent is ever stored or served verbatim (no polyglots, no metadata/EXIF).
 * The version number on the group metadata is the cache-buster.
 */
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import {
  checkGroupPhotoUpload,
  GROUP_PHOTO_SIZE,
  groupPhotoFileName,
  parsePhotoDataUrl,
} from "../../shared/group-chat/photo.js";
import { GroupChatError } from "./service.js";

export function groupPhotoDir(stateDir = resolveStateDir()): string {
  return path.join(stateDir, "group-photos");
}

export function groupPhotoPath(groupKey: string, stateDir?: string): string {
  return path.join(groupPhotoDir(stateDir), groupPhotoFileName(groupKey));
}

/** Validate + re-encode an upload (data URL or base64) to the stored WebP bytes. */
export async function encodeGroupPhoto(data: string, mimeType?: string | null): Promise<Buffer> {
  if (typeof data !== "string" || !data.trim()) throw new GroupChatError("photo data required");
  const parsed = parsePhotoDataUrl(data);
  const declared = (mimeType ?? parsed.mime ?? "").trim() || null;
  // Rough pre-check before decoding a huge string.
  if (parsed.base64.length > 9 * 1024 * 1024)
    throw new GroupChatError("The image is too big (max 6 MB).");
  const bytes = Buffer.from(parsed.base64, "base64");
  const check = checkGroupPhotoUpload(new Uint8Array(bytes), declared);
  if (!check.ok) throw new GroupChatError(check.error);
  const sharp = (await import("sharp")).default;
  try {
    return await sharp(bytes, { limitInputPixels: 50_000_000, animated: false })
      .rotate()
      .resize(GROUP_PHOTO_SIZE, GROUP_PHOTO_SIZE, { fit: "cover", position: "attention" })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new GroupChatError("That image couldn't be read. Try another PNG, JPEG or WebP.");
  }
}

export function writeGroupPhoto(groupKey: string, webp: Buffer, stateDir?: string): void {
  const file = groupPhotoPath(groupKey, stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, webp, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readGroupPhotoDataUrl(groupKey: string, stateDir?: string): string | null {
  try {
    const buf = fs.readFileSync(groupPhotoPath(groupKey, stateDir));
    return `data:image/webp;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export function removeGroupPhoto(groupKey: string, stateDir?: string): void {
  try {
    fs.rmSync(groupPhotoPath(groupKey, stateDir), { force: true });
  } catch {
    /* already gone */
  }
}
