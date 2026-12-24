/**
 * Design store: one folder per design under the designs root (the only
 * folder the SolidCraft MCP server may touch).
 *
 *   <root>/<id>/design.json      record (name, project link, versions…)
 *   <root>/<id>/design.sc        working copy SolidCraft saves after each build
 *   <root>/<id>/live/r<N>.glb    streamed mesh frames (last few kept)
 *   <root>/<id>/v<N>/…           frozen versions: design.sc, model.glb, model.step, preview.png, …
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { Design, DesignFile, DesignVersion, MeasureSummary } from "./types.js";

const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
/** Files the HTTP route and attachments may name, relative to the design folder. */
const FILE_RE = /^(?:design\.sc|live\/r\d{1,7}\.glb|v\d{1,5}\/(?:design\.sc|model\.(?:glb|step|stl|3mf|obj)|preview\.png))$/;
const KEEP_FRAMES = 4;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "design"
  );
}

export function isSafeDesignFile(file: string): boolean {
  return FILE_RE.test(file);
}

export const MIME: Record<string, string> = {
  glb: "model/gltf-binary",
  step: "model/step",
  stl: "model/stl",
  "3mf": "model/3mf",
  obj: "model/obj",
  sc: "application/zip",
  png: "image/png",
};

export function mimeOf(file: string): string {
  return MIME[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
}

export function summarizeMeasure(raw: unknown): MeasureSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { bodies?: unknown[]; body_count?: number; total?: { volume_mm3?: number } };
  if (!Array.isArray(r.bodies)) return null;
  const bodies = r.bodies
    .filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    .map((b) => ({
      name: String(b.name ?? ""),
      volume_mm3: typeof b.volume_mm3 === "number" ? Math.round(b.volume_mm3 * 1000) / 1000 : undefined,
      faces: typeof b.faces === "number" ? b.faces : undefined,
      closed: typeof b.closed === "boolean" ? b.closed : undefined,
      bbox: b.bbox && typeof b.bbox === "object" ? (b.bbox as { min: number[]; max: number[] }) : undefined,
    }));
  const total = typeof r.total?.volume_mm3 === "number" ? r.total.volume_mm3 : bodies.reduce((a, b) => a + (b.volume_mm3 ?? 0), 0);
  return { bodies, body_count: typeof r.body_count === "number" ? r.body_count : bodies.length, total_volume_mm3: Math.round(total * 1000) / 1000 };
}

export class DesignStore {
  constructor(readonly root: string) {}

  ensure(): void {
    fs.mkdirSync(this.root, { recursive: true });
  }

  dir(id: string): string {
    if (!ID_RE.test(id)) throw new Error(`invalid design id: ${id}`);
    return path.join(this.root, id);
  }

  /** Absolute path of a design file after validating its name. */
  file(id: string, file: string): string {
    if (!isSafeDesignFile(file)) throw new Error(`file not allowed: ${file}`);
    const abs = path.join(this.dir(id), file);
    if (!abs.startsWith(this.dir(id) + path.sep)) throw new Error("path escapes the design folder");
    return abs;
  }

  scPath(id: string): string {
    return path.join(this.dir(id), "design.sc");
  }

  list(): Design[] {
    this.ensure();
    const out: Design[] = [];
    for (const e of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!e.isDirectory() || !ID_RE.test(e.name)) continue;
      try {
        out.push(this.get(e.name));
      } catch {
        /* half-written folder */
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  has(id: string): boolean {
    try {
      return fs.existsSync(path.join(this.dir(id), "design.json"));
    } catch {
      return false;
    }
  }

  get(id: string): Design {
    const p = path.join(this.dir(id), "design.json");
    if (!fs.existsSync(p)) throw new Error(`design not found: ${id}`);
    return JSON.parse(fs.readFileSync(p, "utf8")) as Design;
  }

  /** Resolve by id, or by exact (case-insensitive) name. */
  resolve(idOrName: string): Design {
    const key = idOrName.trim();
    if (ID_RE.test(key) && this.has(key)) return this.get(key);
    const hit = this.list().filter((d) => d.name.toLowerCase() === key.toLowerCase());
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) throw new Error(`more than one design is named "${key}"; use its id (${hit.map((d) => d.id).join(", ")})`);
    throw new Error(`design not found: ${key}`);
  }

  save(d: Design): Design {
    const dir = this.dir(d.id);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `design.json.${process.pid}.tmp`);
    fs.writeFileSync(tmp, `${JSON.stringify(d, null, 2)}\n`);
    fs.renameSync(tmp, path.join(dir, "design.json"));
    return d;
  }

  create(input: { name: string; description?: string; projectId?: string | null; projectName?: string | null }): Design {
    this.ensure();
    const name = input.name.trim().slice(0, 120) || "Untitled design";
    const id = `${slugify(name)}-${randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const d: Design = {
      id,
      name,
      description: (input.description ?? "").slice(0, 2000),
      projectId: input.projectId ?? null,
      projectName: input.projectName ?? null,
      createdAt: now,
      updatedAt: now,
      rev: 0,
      liveFile: null,
      steps: 0,
      versions: [],
      measure: null,
      lastError: null,
      state: "idle",
    };
    fs.mkdirSync(path.join(this.dir(id), "live"), { recursive: true });
    return this.save(d);
  }

  update(id: string, patch: Partial<Design>): Design {
    const d = { ...this.get(id), ...patch, id, updatedAt: new Date().toISOString() };
    return this.save(d);
  }

  delete(id: string): void {
    fs.rmSync(this.dir(id), { recursive: true, force: true });
  }

  /** Next live frame path (relative + absolute) for a design. */
  nextFrame(id: string, rev: number): { rel: string; abs: string } {
    const rel = `live/r${rev}.glb`;
    fs.mkdirSync(path.join(this.dir(id), "live"), { recursive: true });
    return { rel, abs: path.join(this.dir(id), rel) };
  }

  pruneFrames(id: string, currentRev: number): void {
    const dir = path.join(this.dir(id), "live");
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const m = /^r(\d+)\.glb$/.exec(n);
      if (m && Number(m[1]) <= currentRev - KEEP_FRAMES) fs.rmSync(path.join(dir, n), { force: true });
    }
  }

  versionDir(id: string, n: number): string {
    const p = path.join(this.dir(id), `v${n}`);
    fs.mkdirSync(p, { recursive: true });
    return p;
  }

  describeFile(id: string, rel: string, format: string): DesignFile {
    const abs = this.file(id, rel);
    const buf = fs.readFileSync(abs);
    return { file: rel, format, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
  }

  addVersion(id: string, v: DesignVersion): Design {
    const d = this.get(id);
    return this.update(id, { versions: [...d.versions.filter((x) => x.n !== v.n), v].sort((a, b) => a.n - b.n) });
  }
}
