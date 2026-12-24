/**
 * Agent Office 3D + mesh-map customization store.
 *
 * Layout (under <stateDir>/office/):
 *   layouts/<id>.json         one OfficeLayout per file
 *   active.json               { "id": "<layout id>" }
 *   mesh-customization.json   MeshMapCustomization
 *   assets/<kind>-<sha>.<ext> uploaded / FlyPic-generated images, content-hashed
 *
 * All writes are atomic (tmp + rename) and synchronous: payloads are small
 * and a torn layout file would blank the office.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import { isEmptyCliCharacters, mergeCliCharacters } from "./cli-characters.js";
import {
  MeshMapCustomizationSchema,
  OfficeIdSchema,
  OfficeLayoutSchema,
  type MeshMapCustomization,
  type MeshPatch,
  type OfficeAssetKind,
  type OfficeLayout,
  type OfficePresetId,
} from "./schema.js";

export const OFFICE_ASSET_URL_PREFIX = "/office-assets/";
export const MAX_ASSET_BYTES = 15 * 1024 * 1024;
const MAX_LAYOUT_BYTES = 4 * 1024 * 1024;
export const DEFAULT_LAYOUT_ID = "default";

export class OfficeStoreError extends Error {
  constructor(
    message: string,
    readonly code: "INVALID_REQUEST" | "NOT_FOUND" = "INVALID_REQUEST",
  ) {
    super(message);
    this.name = "OfficeStoreError";
  }
}

export const OFFICE_PRESETS: ReadonlyArray<{
  id: Exclude<OfficePresetId, "custom">;
  name: string;
  description: string;
}> = [
  {
    id: "classic-agency",
    name: "Classic Agency",
    description:
      "Bullpen, exec offices, lounge with pool tables, kitchen, conference room and lobby.",
  },
  {
    id: "wolf-wallstreet",
    name: "Wall Street Trading Floor",
    description: "90s trading floor: mahogany, brass, ticker walls and a corner exec office.",
  },
  {
    id: "mansion-villa",
    name: "Mansion Villa",
    description: "Marble, chandeliers, grand staircase, pool deck and a library office.",
  },
  {
    id: "highrise-penthouse",
    name: "High-rise Penthouse",
    description: "Floor-to-ceiling glass, night skyline, black and gold, rooftop terrace.",
  },
  {
    id: "thailand-villa",
    name: "Thailand Villa",
    description: "Teak and rattan pavilions, infinity pool, palms and a sala meeting hut.",
  },
];

export function officeDir(stateDir: string = resolveStateDir()): string {
  return path.join(stateDir, "office");
}
export function officeAssetsDir(stateDir?: string): string {
  return path.join(officeDir(stateDir), "assets");
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function assertId(id: unknown, what = "id"): string {
  const parsed = OfficeIdSchema.safeParse(id);
  if (!parsed.success) throw new OfficeStoreError(`invalid ${what}`);
  return parsed.data;
}

/** A layout that names a preset but has no rooms yet — the UI expands it. */
export function presetMarkerLayout(
  presetId: OfficePresetId,
  id?: string,
  by?: string,
): OfficeLayout {
  const preset = OFFICE_PRESETS.find((p) => p.id === presetId);
  const night = presetId === "highrise-penthouse";
  return {
    version: 1,
    id: id ?? (presetId === "custom" ? "custom" : `preset-${presetId}`),
    name: preset?.name ?? "Custom office",
    preset: presetId,
    lighting: night ? "night" : "day",
    exterior:
      presetId === "highrise-penthouse" || presetId === "wolf-wallstreet"
        ? "city"
        : presetId === "thailand-villa"
          ? "jungle"
          : "grass",
    rooms: [],
    agents: [],
    updatedAt: Date.now(),
    ...(by ? { updatedBy: by } : {}),
  };
}

export class OfficeStore {
  readonly root: string;
  constructor(stateDir?: string) {
    this.root = officeDir(stateDir);
  }

  private layoutsDir() {
    return path.join(this.root, "layouts");
  }
  private layoutFile(id: string) {
    return path.join(this.layoutsDir(), `${id}.json`);
  }
  private activeFile() {
    return path.join(this.root, "active.json");
  }
  private meshFile() {
    return path.join(this.root, "mesh-customization.json");
  }
  get assetsDir() {
    return path.join(this.root, "assets");
  }

  // ── layouts ──────────────────────────────────────────────────────────────

  activeId(): string | null {
    const raw = readJson(this.activeFile()) as { id?: unknown } | undefined;
    const id = typeof raw?.id === "string" ? raw.id : null;
    if (!id || !OfficeIdSchema.safeParse(id).success) return null;
    return fs.existsSync(this.layoutFile(id)) ? id : null;
  }

  private readLayout(id: string): OfficeLayout | null {
    const parsed = OfficeLayoutSchema.safeParse(readJson(this.layoutFile(id)));
    return parsed.success ? parsed.data : null;
  }

  /** The named layout, or the active one; a classic-agency marker when nothing is saved yet. */
  getLayout(id?: string): OfficeLayout {
    if (id !== undefined && id !== "") {
      const safe = assertId(id);
      const layout = this.readLayout(safe);
      if (!layout) throw new OfficeStoreError(`layout not found: ${safe}`, "NOT_FOUND");
      return layout;
    }
    const active = this.activeId();
    const layout = active ? this.readLayout(active) : null;
    if (layout) return layout;
    return { ...presetMarkerLayout("classic-agency", DEFAULT_LAYOUT_ID), updatedAt: 0 };
  }

  hasLayout(id: string): boolean {
    return OfficeIdSchema.safeParse(id).success && fs.existsSync(this.layoutFile(id));
  }

  listLayouts(): {
    layouts: Array<{ id: string; name: string; preset: OfficePresetId; updatedAt: number }>;
    activeId: string | null;
  } {
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.layoutsDir()).filter((f) => f.endsWith(".json"));
    } catch {
      /* none yet */
    }
    const layouts = files
      .map((f) => this.readLayout(f.slice(0, -5)))
      .filter((l): l is OfficeLayout => l !== null)
      .map((l) => ({ id: l.id, name: l.name, preset: l.preset, updatedAt: l.updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { layouts, activeId: this.activeId() };
  }

  saveLayout(input: unknown, opts: { activate?: boolean; by?: string } = {}): OfficeLayout {
    const parsed = OfficeLayoutSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new OfficeStoreError(
        `invalid layout: ${issue ? `${issue.path.join(".") || "(root)"}: ${issue.message}` : "bad shape"}`,
      );
    }
    const layout: OfficeLayout = {
      ...parsed.data,
      updatedAt: Date.now(),
      ...(opts.by ? { updatedBy: opts.by } : {}),
    };
    const json = JSON.stringify(layout);
    if (Buffer.byteLength(json) > MAX_LAYOUT_BYTES) {
      throw new OfficeStoreError("layout too large (max 4 MB)");
    }
    writeJsonAtomic(this.layoutFile(layout.id), layout);
    if (opts.activate || !this.activeId()) writeJsonAtomic(this.activeFile(), { id: layout.id });
    return layout;
  }

  activateLayout(id: unknown): OfficeLayout {
    const safe = assertId(id);
    const layout = this.readLayout(safe);
    if (!layout) throw new OfficeStoreError(`layout not found: ${safe}`, "NOT_FOUND");
    writeJsonAtomic(this.activeFile(), { id: safe });
    return layout;
  }

  deleteLayout(id: unknown): { deleted: boolean; activeId: string | null } {
    const safe = assertId(id);
    const file = this.layoutFile(safe);
    if (!fs.existsSync(file)) throw new OfficeStoreError(`layout not found: ${safe}`, "NOT_FOUND");
    const wasActive = this.activeId() === safe;
    fs.rmSync(file, { force: true });
    if (wasActive) {
      // Fall back to the most recently updated remaining layout (if any).
      const next = this.listLayouts().layouts[0]?.id;
      if (next) writeJsonAtomic(this.activeFile(), { id: next });
      else fs.rmSync(this.activeFile(), { force: true });
    }
    return { deleted: true, activeId: this.activeId() };
  }

  // ── mesh map customization ───────────────────────────────────────────────

  getMesh(): MeshMapCustomization {
    const raw = readJson(this.meshFile());
    const parsed = MeshMapCustomizationSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    // A bad characters block must never blank the rest of the map customization.
    if (raw && typeof raw === "object" && "cliCharacters" in raw) {
      const { cliCharacters: _drop, ...rest } = raw as Record<string, unknown>;
      const retry = MeshMapCustomizationSchema.safeParse(rest);
      if (retry.success) return retry.data;
    }
    return { version: 1, agentImages: {}, updatedAt: 0 };
  }

  patchMesh(patch: MeshPatch, by?: string): MeshMapCustomization {
    const next = applyMeshPatch(this.getMesh(), patch);
    next.updatedAt = Date.now();
    if (by) next.updatedBy = by;
    const checked = MeshMapCustomizationSchema.parse(next);
    writeJsonAtomic(this.meshFile(), checked);
    return checked;
  }

  // ── assets ───────────────────────────────────────────────────────────────

  /** Validate + store image bytes under a content-hashed name. Returns the served URL. */
  saveAsset(params: { kind: OfficeAssetKind; data: Buffer; mime?: string; filename?: string }): {
    url: string;
    file: string;
    mime: string;
    bytes: number;
  } {
    const { data } = params;
    if (params.filename !== undefined) validateUploadFilename(params.filename);
    if (data.length === 0) throw new OfficeStoreError("empty file");
    if (data.length > MAX_ASSET_BYTES) throw new OfficeStoreError("file too large (max 15 MB)");
    const sniffed = sniffImageMime(data);
    if (!sniffed) {
      throw new OfficeStoreError(
        looksLikeSvg(data)
          ? "SVG is not accepted (it can carry scripts); upload PNG, JPEG, WebP or GIF"
          : "not a supported image (PNG, JPEG, WebP or GIF)",
      );
    }
    if (params.mime !== undefined) {
      const declared = normalizeMime(params.mime);
      if (!declared || !(declared in IMAGE_EXT)) {
        throw new OfficeStoreError(`unsupported mime type: ${String(params.mime).slice(0, 60)}`);
      }
      if (declared !== sniffed) {
        throw new OfficeStoreError(`file content is ${sniffed}, not ${declared}`);
      }
    }
    const hash = crypto.createHash("sha256").update(data).digest("hex").slice(0, 32);
    const name = `${params.kind}-${hash}.${IMAGE_EXT[sniffed]}`;
    fs.mkdirSync(this.assetsDir, { recursive: true });
    const file = path.join(this.assetsDir, name);
    if (!fs.existsSync(file)) {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, file);
    }
    return { url: `${OFFICE_ASSET_URL_PREFIX}${name}`, file, mime: sniffed, bytes: data.length };
  }

  /** Resolve a served asset name to its file, or null (bad name / traversal / missing). */
  resolveAssetFile(name: string): string | null {
    return resolveOfficeAssetPath(this.assetsDir, name);
  }
}

// ── helpers (exported for tests + the HTTP route) ──────────────────────────

export const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
export const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function normalizeMime(mime: string): string | null {
  const m = String(mime).trim().toLowerCase().split(";")[0]!.trim();
  if (m === "image/jpg" || m === "image/pjpeg") return "image/jpeg";
  return m || null;
}

export function sniffImageMime(buf: Buffer): string | null {
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString("ascii");
    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function looksLikeSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

/** Upload filenames are informational only, but path tricks are rejected outright. */
export function validateUploadFilename(filename: string): string {
  if (typeof filename !== "string" || !filename.trim())
    throw new OfficeStoreError("filename required");
  if (filename.length > 255) throw new OfficeStoreError("filename too long");
  if (/[\\/\0]/.test(filename) || filename.includes("..") || /^[a-zA-Z]:/.test(filename)) {
    throw new OfficeStoreError("invalid filename");
  }
  return filename;
}

const ASSET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,100}\.(png|jpg|webp|gif)$/;

export function resolveOfficeAssetPath(assetsDir: string, name: string): string | null {
  if (!ASSET_NAME_RE.test(name)) return null;
  const base = path.resolve(assetsDir);
  const full = path.resolve(base, name);
  if (path.dirname(full) !== base) return null;
  try {
    const real = fs.realpathSync(full);
    const realBase = fs.realpathSync(base);
    if (path.dirname(real) !== realBase) return null;
    if (!fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/** Merge a mesh patch: null / "" clears; maps merge per key; decorations replace. */
export function applyMeshPatch(
  current: MeshMapCustomization,
  patch: MeshPatch,
): MeshMapCustomization {
  const next: MeshMapCustomization = {
    ...current,
    agentImages: { ...current.agentImages },
    ...(current.roomOverrides ? { roomOverrides: { ...current.roomOverrides } } : {}),
  };
  const setScalar = (key: "themeId" | "backgroundUrl") => {
    if (!(key in patch)) return;
    const v = patch[key];
    if (v === null || v === "") delete next[key];
    else if (v !== undefined) next[key] = v;
  };
  setScalar("themeId");
  setScalar("backgroundUrl");
  if (patch.agentImages) {
    for (const [agentId, url] of Object.entries(patch.agentImages)) {
      if (url === null || url === "") delete next.agentImages[agentId];
      else next.agentImages[agentId] = url;
    }
  }
  if (patch.roomOverrides) {
    const rooms = { ...next.roomOverrides };
    for (const [roomId, ov] of Object.entries(patch.roomOverrides)) {
      if (ov === null) delete rooms[roomId];
      else rooms[roomId] = { ...rooms[roomId], ...ov };
    }
    next.roomOverrides = rooms;
  }
  if ("decorations" in patch) {
    if (patch.decorations === null) delete next.decorations;
    else if (patch.decorations !== undefined) next.decorations = patch.decorations;
  }
  if (patch.cliCharacters) {
    let chars;
    try {
      chars = mergeCliCharacters(current.cliCharacters, patch.cliCharacters);
    } catch (err) {
      throw new OfficeStoreError(err instanceof Error ? err.message : String(err));
    }
    if (isEmptyCliCharacters(chars)) delete next.cliCharacters;
    else next.cliCharacters = chars;
  }
  return next;
}

let shared: { dir: string; store: OfficeStore } | null = null;
/** Store for the current state dir (re-resolved so per-user state dirs work). */
export function getOfficeStore(): OfficeStore {
  const dir = resolveStateDir();
  if (!shared || shared.dir !== dir) shared = { dir, store: new OfficeStore(dir) };
  return shared.store;
}
