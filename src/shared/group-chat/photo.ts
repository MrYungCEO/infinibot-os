/**
 * Group chat photo — shared rules (gateway validation + control UI + mobile).
 *
 * A group's photo is a square ~512px WebP the gateway re-encodes itself
 * (sharp), stored next to the state dir and referenced by a version number on
 * the group metadata (`meta.photo.v`). Clients fetch it with
 * `groupchat.photo.get` and cache it by `key + v`, so a new photo is picked up
 * everywhere the moment the version changes (cache-busting) and an unchanged
 * one is never re-downloaded.
 *
 * Only raster formats are accepted, identified by their magic bytes; the
 * declared MIME type must agree. SVG (script-capable) is always rejected.
 */

/** Raw upload cap (before the gateway re-encodes). */
export const GROUP_PHOTO_MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
/** Side of the stored square. */
export const GROUP_PHOTO_SIZE = 512;
/** Client-side encode target the UI aims for before upload. */
export const GROUP_PHOTO_CLIENT_MAX_BYTES = 400 * 1024;

export type GroupPhotoMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
export const GROUP_PHOTO_MIMES: readonly GroupPhotoMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

/** Identify a raster image by its leading bytes; null for anything else. */
export function sniffImageMime(bytes: Uint8Array): GroupPhotoMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "image/webp";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38)
    return "image/gif";
  return null;
}

export type PhotoCheck = { ok: true; mime: GroupPhotoMime } | { ok: false; error: string };

/**
 * Validate an upload: allowed declared type, size, and real content matching
 * the declared type. `declared` may be a MIME type or a data: URL prefix.
 */
export function checkGroupPhotoUpload(bytes: Uint8Array, declared?: string | null): PhotoCheck {
  const d = (declared ?? "").trim().toLowerCase();
  if (/svg/.test(d))
    return { ok: false, error: "SVG images aren't allowed. Use a PNG, JPEG or WebP." };
  if (!bytes.length) return { ok: false, error: "The image is empty." };
  if (bytes.length > GROUP_PHOTO_MAX_UPLOAD_BYTES)
    return {
      ok: false,
      error: `The image is too big (max ${GROUP_PHOTO_MAX_UPLOAD_BYTES / 1024 / 1024} MB).`,
    };
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 256)).toLowerCase();
  if (/<svg|<\?xml|<!doctype|<html|<script/.test(head))
    return { ok: false, error: "That file isn't a supported image. Use a PNG, JPEG or WebP." };
  const mime = sniffImageMime(bytes);
  if (!mime)
    return { ok: false, error: "That file isn't a supported image. Use a PNG, JPEG or WebP." };
  if (d && !GROUP_PHOTO_MIMES.includes(d as GroupPhotoMime))
    return { ok: false, error: "Unsupported image type. Use a PNG, JPEG or WebP." };
  if (d && d !== mime) return { ok: false, error: "The file's content doesn't match its type." };
  return { ok: true, mime };
}

/** Split `data:<mime>;base64,<data>` (or bare base64) into mime + base64. */
export function parsePhotoDataUrl(input: string): { mime: string | null; base64: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(input.trim());
  if (m) return { mime: m[1].toLowerCase(), base64: m[3] };
  return { mime: null, base64: input.trim() };
}

/** Cache key for a group's photo at version `v` (cache-busting by version). */
export function groupPhotoCacheKey(groupKey: string, v: number | null | undefined): string | null {
  return v ? `${groupKey}@${v}` : null;
}

/** File name for a group's stored photo: the group id, filesystem-safe. */
export function groupPhotoFileName(groupKey: string): string {
  const id = /groupchat-(.+)$/.exec(groupKey)?.[1] ?? groupKey;
  return `${
    id
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .slice(0, 96) || "group"
  }.webp`;
}
