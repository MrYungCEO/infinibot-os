/**
 * Appearance — background photo + glass clarity, a per-user server-side
 * preference (same pattern as ui.mode: the UI keeps a localStorage copy only
 * for the first paint) so it follows the user across desktop, Cloud and
 * mobile. Also read by the desktop orb.
 *
 * Stored in state/ui/[users/<scope>/]appearance.json; an uploaded photo is a
 * sibling file (appearance-photo.<ext>) in the same per-user directory: the
 * user's own state dir on desktop/self-host, the tenant volume on Cloud.
 * Never infinibot.json (a config write restarts the gateway) and never a
 * third-party host.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { resizeToJpeg } from "../../media/image-ops.js";
import { userScope } from "./nav-sidebar.js";
import type { GatewayClient, GatewayRequestHandlers } from "./types.js";
import { resolveStateDir } from "../../config/paths.js";

export interface AppearanceRecord {
  /** null = no photo; "builtin:<id>" or "custom" (the uploaded file). */
  backgroundPhoto: string | null;
  /** px, 0..40 — applied once to the fixed photo layer. */
  backgroundBlur: number;
  /** % black (dark) / white (light) scrim over the photo, 0..80. */
  backgroundDim: number;
  /** 0..100, 100 = clearest glass (the UI still clamps to stay WCAG AA). */
  glassClarity: number;
  /** Desktop orb: null/"inherit" = backgroundPhoto, "none" = off, else same encoding. */
  orbPhoto: string | null;
  /** Changes on every custom upload (client cache key). */
  photoId: string | null;
  updatedAt: number;
}

export const APPEARANCE_DEFAULTS: Readonly<Omit<AppearanceRecord, "updatedAt">> = Object.freeze({
  backgroundPhoto: null,
  backgroundBlur: 12,
  backgroundDim: 25,
  glassClarity: 60,
  orbPhoto: null,
  photoId: null,
});

/** 6 MB of base64 ≈ 4.5 MB image; the UI downsizes to ≤ 2560 px JPEG first. */
export const MAX_PHOTO_DATA_URL = 6 * 1024 * 1024;
const BUILTIN_RE = /^builtin:[a-z0-9][a-z0-9-]{0,40}$/;
const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/;
const EXT: Record<string, string> = { jpeg: "jpg", png: "png", webp: "webp" };
const MIME: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

function photoRef(value: unknown, fallback: string | null, allow: string[] = []): string | null {
  if (value === null) return null;
  if (typeof value !== "string") return fallback;
  if (value === "custom" || BUILTIN_RE.test(value) || allow.includes(value)) return value;
  return fallback;
}

/** Merge a (partial, untrusted) patch onto a record, clamping every field. */
export function normalizeAppearance(
  patch: Record<string, unknown> | null | undefined,
  base: Omit<AppearanceRecord, "updatedAt"> = APPEARANCE_DEFAULTS,
): Omit<AppearanceRecord, "updatedAt"> {
  const p = patch ?? {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(p, k);
  return {
    backgroundPhoto: has("backgroundPhoto")
      ? photoRef(p.backgroundPhoto, base.backgroundPhoto)
      : base.backgroundPhoto,
    backgroundBlur: has("backgroundBlur")
      ? clampInt(p.backgroundBlur, 0, 40, base.backgroundBlur)
      : base.backgroundBlur,
    backgroundDim: has("backgroundDim")
      ? clampInt(p.backgroundDim, 0, 80, base.backgroundDim)
      : base.backgroundDim,
    glassClarity: has("glassClarity")
      ? clampInt(p.glassClarity, 0, 100, base.glassClarity)
      : base.glassClarity,
    orbPhoto: has("orbPhoto")
      ? photoRef(p.orbPhoto, base.orbPhoto, ["inherit", "none"])
      : base.orbPhoto,
    photoId: typeof base.photoId === "string" ? base.photoId : null,
  };
}

function stateDir(): string {
  return resolveStateDir();
}

function userDir(client: GatewayClient | null): string {
  const scope = userScope(client);
  return scope ? resolve(stateDir(), "ui", "users", scope) : resolve(stateDir(), "ui");
}

export function appearancePath(client: GatewayClient | null): string {
  return resolve(userDir(client), "appearance.json");
}

async function readRecord(path: string): Promise<AppearanceRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf-8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const base = {
      ...APPEARANCE_DEFAULTS,
      photoId: typeof parsed.photoId === "string" ? parsed.photoId : null,
    };
    return {
      ...normalizeAppearance(parsed, base),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

let writeChain: Promise<void> = Promise.resolve();

/** Serialised atomic write (tmp + rename) so overlapping saves never interleave. */
function atomicWrite(path: string, data: string | Buffer): Promise<void> {
  const run = writeChain.then(async () => {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, path);
  });
  writeChain = run.catch(() => undefined);
  return run;
}

export async function resolveAppearance(client: GatewayClient | null): Promise<AppearanceRecord> {
  return (await readRecord(appearancePath(client))) ?? { ...APPEARANCE_DEFAULTS, updatedAt: 0 };
}

async function findPhotoFile(client: GatewayClient | null): Promise<string | null> {
  const dir = userDir(client);
  try {
    const hit = (await readdir(dir)).find((f) => /^appearance-photo\.(jpg|png|webp)$/.test(f));
    return hit ? resolve(dir, hit) : null;
  } catch {
    return null;
  }
}

async function removePhotoFiles(client: GatewayClient | null): Promise<void> {
  const dir = userDir(client);
  let files: string[] = [];
  try {
    files = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    files
      .filter((f) => /^appearance-photo\.(jpg|png|webp)$/.test(f))
      .map((f) => unlink(resolve(dir, f)).catch(() => undefined)),
  );
}

type Broadcast = (event: string, payload: unknown, opts?: { dropIfSlow?: boolean }) => void;

function announce(
  broadcast: Broadcast | undefined,
  client: GatewayClient | null,
  updatedAt: number,
): void {
  try {
    // Every client receives this, so it carries no settings — each client
    // re-reads ui.appearance.get, which answers for its own user scope.
    broadcast?.(
      "ui.appearance.changed",
      { scope: userScope(client), updatedAt },
      { dropIfSlow: true },
    );
  } catch {
    /* best effort */
  }
}

function fail(
  respond: (ok: boolean, payload?: unknown, err?: { code: string; message: string }) => void,
  e: unknown,
) {
  respond(false, undefined, { code: "-1", message: e instanceof Error ? e.message : String(e) });
}

export const uiAppearanceHandlers: GatewayRequestHandlers = {
  "ui.appearance.get": async ({ respond, client }) => {
    try {
      respond(true, await resolveAppearance(client));
    } catch (e) {
      fail(respond, e);
    }
  },

  "ui.appearance.set": async ({ params, respond, client, context }) => {
    const raw = (params ?? {}) as Record<string, unknown>;
    const patch = (raw.patch && typeof raw.patch === "object" ? raw.patch : raw) as Record<
      string,
      unknown
    >;
    try {
      const current = await resolveAppearance(client);
      const next: AppearanceRecord = {
        ...normalizeAppearance(patch, current),
        updatedAt: Date.now(),
      };
      // "custom" only makes sense once a photo was uploaded.
      if (next.backgroundPhoto === "custom" && !(await findPhotoFile(client))) {
        next.backgroundPhoto =
          current.backgroundPhoto === "custom" ? null : current.backgroundPhoto;
      }
      await atomicWrite(appearancePath(client), JSON.stringify(next, null, 2));
      announce(context?.broadcast as Broadcast | undefined, client, next.updatedAt);
      respond(true, next);
    } catch (e) {
      fail(respond, e);
    }
  },

  "ui.appearance.reset": async ({ respond, client, context }) => {
    try {
      await removePhotoFiles(client);
      const next: AppearanceRecord = { ...APPEARANCE_DEFAULTS, updatedAt: Date.now() };
      await atomicWrite(appearancePath(client), JSON.stringify(next, null, 2));
      announce(context?.broadcast as Broadcast | undefined, client, next.updatedAt);
      respond(true, next);
    } catch (e) {
      fail(respond, e);
    }
  },

  "ui.appearance.photo.upload": async ({ params, respond, client, context }) => {
    const dataUrl = (params as { dataUrl?: unknown } | undefined)?.dataUrl;
    if (typeof dataUrl !== "string" || dataUrl.length > MAX_PHOTO_DATA_URL) {
      respond(false, undefined, {
        code: "-1",
        message: "dataUrl must be a JPEG, PNG or WebP data URL under 6 MB",
      });
      return;
    }
    const m = DATA_URL_RE.exec(dataUrl);
    if (!m) {
      respond(false, undefined, {
        code: "-1",
        message: "dataUrl must be data:image/(jpeg|png|webp);base64,…",
      });
      return;
    }
    const bytes = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
    const ext = EXT[m[1]];
    // Magic-number check: the declared type must match the bytes.
    const ok =
      (ext === "jpg" && bytes[0] === 0xff && bytes[1] === 0xd8) ||
      (ext === "png" && bytes.subarray(0, 4).toString("hex") === "89504e47") ||
      (ext === "webp" &&
        bytes.subarray(0, 4).toString() === "RIFF" &&
        bytes.subarray(8, 12).toString() === "WEBP");
    if (!ok || bytes.length < 64) {
      respond(false, undefined, { code: "-1", message: "the file is not a valid image" });
      return;
    }
    try {
      await removePhotoFiles(client);
      await atomicWrite(resolve(userDir(client), `appearance-photo.${ext}`), bytes);
      const current = await resolveAppearance(client);
      const next: AppearanceRecord = {
        ...current,
        backgroundPhoto: "custom",
        photoId: `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`,
        updatedAt: Date.now(),
      };
      await atomicWrite(appearancePath(client), JSON.stringify(next, null, 2));
      announce(context?.broadcast as Broadcast | undefined, client, next.updatedAt);
      respond(true, next);
    } catch (e) {
      fail(respond, e);
    }
  },

  "ui.appearance.photo.get": async ({ params, respond, client }) => {
    // Phones ask for a size that suits their screen; without `maxEdge` (the
    // web, the desktop orb) the stored file is returned as it is.
    const asked = Number((params as { maxEdge?: unknown } | undefined)?.maxEdge);
    const maxEdge = Number.isFinite(asked) && asked > 0 ? clampInt(asked, 320, 4096, 4096) : null;
    try {
      const file = await findPhotoFile(client);
      if (!file) {
        respond(true, { dataUrl: null, photoId: null });
        return;
      }
      const ext = file.slice(file.lastIndexOf(".") + 1);
      const bytes = await readFile(file);
      const record = await resolveAppearance(client);
      // A failed resize (no image library, odd file) still sends the original.
      const small = maxEdge
        ? await resizeToJpeg({ buffer: bytes, maxSide: maxEdge, quality: 82 }).catch(() => null)
        : null;
      const useSmall = small !== null && small.length < bytes.length;
      const mime = useSmall ? "image/jpeg" : MIME[ext];
      respond(true, {
        dataUrl: `data:${mime};base64,${(useSmall ? small : bytes).toString("base64")}`,
        photoId: record.photoId,
      });
    } catch (e) {
      fail(respond, e);
    }
  },
};
