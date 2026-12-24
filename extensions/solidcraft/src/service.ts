/**
 * SolidCraft service: per-design MCP sessions (each restricted to its own
 * design folder), live-streamed builds, versions, exports and kanban links.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { freeBytes, installSolidcraft, type InstallProgress, type InstallResult } from "./install.js";
import { compareVersions, installRoot, locateSolidcraft, MIN_VERSION, type Located } from "./locate.js";
import { SolidcraftMcpClient, type ToolResult } from "./mcp-client.js";
import { DesignStore, mimeOf, summarizeMeasure } from "./store.js";
import type { BuildCommand, Design, DesignFile, DesignVersion, FrameEvent, MeasureSummary, SolidcraftConfig } from "./types.js";

export type Broadcast = (event: string, payload: unknown) => void;

export interface ProjectRef {
  id: string;
  name: string;
}

export interface ProjectLinker {
  /** Look a kanban project up by id or exact name; null when it does not exist. */
  find(idOrName: string): Promise<ProjectRef | null>;
  /** Attach a local file to a project; returns the attachment id. */
  attach(projectId: string, file: { name: string; path: string; size: number; mimeType: string; sha256?: string }): Promise<string | null>;
}

export const EXPORT_FORMATS = ["step", "stl", "3mf", "obj", "glb"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** MCP tools an agent may call directly through `command`. File tools are ours (paths are managed). */
export const READ_TOOLS = new Set(["inspect_design", "measure", "body_topology", "skill_reference", "find_commands", "describe_command", "list_commands", "check_parameters", "version"]);
export const WRITE_TOOLS = new Set(["batch", "call_command", "execute", "set_parameter", "undo", "redo"]);
/** Commands that touch files or the app; refused inside build/command (use export/version instead). */
const BLOCKED_COMMAND = /^(file\.|app\.|plugin\.(install|remove)|assistant)/;

/** Did this step change geometry (worth a new live frame)? */
export function changedGeometry(stepResult: unknown, command: string): boolean {
  const r = stepResult && typeof stepResult === "object" ? (stepResult as Record<string, unknown>) : {};
  for (const k of ["created_bodies", "changed_bodies", "removed_bodies"]) {
    const v = r[k];
    if (Array.isArray(v) && v.length) return true;
  }
  return /^(solid|surface|sheet|body|appearance|parameters|timeline)\./.test(command);
}

export function assertCommandAllowed(cmd: BuildCommand): void {
  if (!cmd || typeof cmd.command !== "string" || !cmd.command.trim()) throw new Error("each step needs a `command` id (e.g. solid.box)");
  if (BLOCKED_COMMAND.test(cmd.command)) throw new Error(`${cmd.command} is not allowed in a build: files are managed by the plugin (use export or version).`);
}

export function normalizeCommands(raw: unknown): BuildCommand[] {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      throw new Error("commands must be a JSON array of {command, params}");
    }
  }
  if (list && typeof list === "object" && !Array.isArray(list) && Array.isArray((list as { commands?: unknown }).commands)) list = (list as { commands: unknown[] }).commands;
  if (!Array.isArray(list) || !list.length) throw new Error("commands must be a non-empty array of {command, params}");
  if (list.length > 400) throw new Error("at most 400 steps per build");
  return list.map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const cmd: BuildCommand = { command: String(o.command ?? ""), params: o.params && typeof o.params === "object" ? (o.params as Record<string, unknown>) : {} };
    assertCommandAllowed(cmd);
    return cmd;
  });
}

function errText(r: ToolResult): string {
  const d = r.data as Record<string, unknown> | string;
  if (typeof d === "string") return d.slice(0, 800);
  const failed = (d?.failed ?? d?.error) as Record<string, unknown> | string | undefined;
  if (typeof failed === "string") return failed;
  if (failed && typeof failed === "object") return String(failed.error ?? JSON.stringify(failed)).slice(0, 800);
  return r.text.slice(0, 800);
}

interface Session {
  client: SolidcraftMcpClient;
  idle: NodeJS.Timeout | null;
}

export class SolidcraftService {
  private sessions = new Map<string, Session>();
  private locks = new Map<string, Promise<unknown>>();
  private located: Located | null = null;
  installing: Promise<InstallResult> | null = null;

  constructor(
    readonly store: DesignStore,
    private config: SolidcraftConfig,
    private readonly broadcast: Broadcast,
    private readonly projects: ProjectLinker | null,
  ) {}

  // ── install / status / doctor ──────────────────────────────────────────

  async locate(refresh = false): Promise<Located> {
    if (!this.located || refresh || !this.located.found) this.located = await locateSolidcraft(this.config.binaryPath);
    return this.located;
  }

  async status(): Promise<Record<string, unknown>> {
    const loc = await this.locate();
    return {
      installed: loc.found,
      binary: loc.path,
      version: loc.version,
      source: loc.source,
      minVersion: MIN_VERSION,
      outdated: loc.version ? compareVersions(loc.version, MIN_VERSION) < 0 : null,
      error: loc.error,
      searched: loc.found ? undefined : loc.searched.slice(0, 8),
      installRoot: installRoot(),
      designsDir: this.store.root,
      designs: this.store.list().length,
      sessions: [...this.sessions.keys()],
      installing: !!this.installing,
      platform: `${process.platform}/${process.arch}`,
      liveFrames: this.config.liveFrames,
    };
  }

  install(tag?: string, progress?: InstallProgress): Promise<InstallResult> {
    if (this.installing) return this.installing;
    const p = installSolidcraft({ tag: tag || this.config.releaseTag, progress: (stage, detail) => {
      progress?.(stage, detail);
      this.broadcast("solidcraft.install.progress", { stage, ...detail });
    } });
    this.installing = p;
    return p.then(
      async (r) => {
        this.installing = null;
        await this.locate(true);
        return r;
      },
      (e) => {
        this.installing = null;
        this.broadcast("solidcraft.install.progress", { stage: "error", error: e instanceof Error ? e.message : String(e) });
        throw e;
      },
    );
  }

  /** Every check with an honest pass/fail and how to fix it. */
  async doctor(): Promise<{ ok: boolean; checks: Array<{ id: string; ok: boolean; detail: string; fix?: string }> }> {
    const checks: Array<{ id: string; ok: boolean; detail: string; fix?: string }> = [];
    const loc = await this.locate(true);
    checks.push({
      id: "binary",
      ok: loc.found,
      detail: loc.found ? `${loc.path} (${loc.source})` : (loc.error ?? "not found"),
      fix: loc.found ? undefined : "Install SolidCraft from the 3D CAD page (Install button) or the solidcraft tool action install.",
    });
    if (loc.version) {
      const ok = compareVersions(loc.version, MIN_VERSION) >= 0;
      checks.push({ id: "version", ok, detail: `${loc.version} (tested with ${MIN_VERSION}+)`, fix: ok ? undefined : "Install the latest release." });
    }
    let writable = false;
    try {
      this.store.ensure();
      const probe = path.join(this.store.root, `.probe-${process.pid}`);
      fs.writeFileSync(probe, "ok");
      fs.rmSync(probe);
      writable = true;
    } catch (e) {
      checks.push({ id: "designs-dir", ok: false, detail: `${this.store.root}: ${e instanceof Error ? e.message : String(e)}`, fix: "Set designsDir in the plugin settings to a writable folder." });
    }
    if (writable) {
      const free = freeBytes(this.store.root);
      checks.push({ id: "designs-dir", ok: true, detail: `${this.store.root} writable${free !== null ? `, ${Math.round(free / 1e9)} GB free` : ""}` });
      if (free !== null && free < 1e9) checks.push({ id: "disk", ok: false, detail: `only ${Math.round(free / 1e6)} MB free`, fix: "Free disk space before building large designs." });
    }
    if (loc.found && loc.path && writable) {
      const tmp = fs.mkdtempSync(path.join(this.store.root, ".doctor-"));
      const client = new SolidcraftMcpClient({ binary: loc.path, allowPaths: [tmp], callTimeoutMs: 60_000 });
      try {
        await client.start();
        checks.push({ id: "mcp", ok: true, detail: `MCP handshake ok, ${client.tools.length} tools listed` });
        const b = await client.callTool("batch", { commands: [{ command: "solid.box", params: { length: 10, width: 10, height: 10, center: [0, 0, 5] } }] });
        checks.push({ id: "kernel", ok: b.ok, detail: b.ok ? "built a 10 mm test cube" : errText(b) });
        const g = await client.callTool("export", { path: path.join(tmp, "t.glb") });
        const bytes = fs.existsSync(path.join(tmp, "t.glb")) ? fs.statSync(path.join(tmp, "t.glb")).size : 0;
        checks.push({ id: "glb-export", ok: g.ok && bytes > 0, detail: g.ok ? `GLB ${bytes} bytes` : errText(g) });
        const outside = path.join(os.tmpdir(), `solidcraft-doctor-outside-${process.pid}.glb`);
        const o = await client.callTool("export", { path: outside });
        const leaked = fs.existsSync(outside);
        if (leaked) fs.rmSync(outside, { force: true });
        checks.push({ id: "path-restriction", ok: !o.ok && !leaked, detail: !o.ok && !leaked ? "writes outside the designs folder are refused" : "WARNING: SolidCraft wrote outside the allowed folder" });
      } catch (e) {
        checks.push({ id: "mcp", ok: false, detail: `${e instanceof Error ? e.message : String(e)} ${client.stderr().slice(-2).join(" | ")}`.trim(), fix: "Run solidcraft-cli mcp --headless by hand to see the error." });
      } finally {
        await client.stop();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    return { ok: checks.every((c) => c.ok), checks };
  }

  // ── sessions ───────────────────────────────────────────────────────────

  async requireBinary(): Promise<string> {
    const loc = await this.locate();
    if (!loc.found || !loc.path) throw new Error(loc.error ?? "SolidCraft is not installed.");
    return loc.path;
  }

  private async session(id: string): Promise<SolidcraftMcpClient> {
    const existing = this.sessions.get(id);
    if (existing?.client.alive) {
      this.touch(id, existing);
      return existing.client;
    }
    if (existing) this.sessions.delete(id);
    const binary = await this.requireBinary();
    const sc = this.store.scPath(id);
    const client = new SolidcraftMcpClient({
      binary,
      allowPaths: [this.store.dir(id)],
      inFile: fs.existsSync(sc) ? sc : undefined,
      callTimeoutMs: 180_000,
    });
    await client.start();
    const s: Session = { client, idle: null };
    this.sessions.set(id, s);
    // Keep at most 3 warm sessions.
    if (this.sessions.size > 3) {
      const oldest = [...this.sessions.keys()].find((k) => k !== id);
      if (oldest) void this.closeSession(oldest);
    }
    this.touch(id, s);
    return client;
  }

  private touch(id: string, s: Session): void {
    if (s.idle) clearTimeout(s.idle);
    s.idle = setTimeout(() => void this.closeSession(id), this.config.idleSeconds * 1000);
    s.idle.unref?.();
  }

  async closeSession(id: string): Promise<void> {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    if (s.idle) clearTimeout(s.idle);
    await s.client.stop();
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)));
  }

  /** One operation per design at a time. */
  private withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(id, next.catch(() => undefined));
    return next;
  }

  // ── designs ────────────────────────────────────────────────────────────

  async create(input: { name: string; description?: string; project?: string; willBuild?: boolean }): Promise<Design> {
    // Don't leave an empty design behind when the build cannot run.
    if (input.willBuild) await this.requireBinary();
    let ref: ProjectRef | null = null;
    if (input.project) ref = await this.findProject(input.project);
    const d = this.store.create({ name: input.name, description: input.description, projectId: ref?.id ?? null, projectName: ref?.name ?? null });
    this.broadcast("solidcraft.designs.changed", { id: d.id, reason: "created" });
    return d;
  }

  private async findProject(idOrName: string): Promise<ProjectRef> {
    if (!this.projects) throw new Error("The project system is not reachable from this plugin.");
    const ref = await this.projects.find(idOrName);
    if (!ref) throw new Error(`kanban project not found: ${idOrName}`);
    return ref;
  }

  private frameUrl(id: string, rel: string): string {
    return `/plugins/solidcraft/file?id=${encodeURIComponent(id)}&file=${encodeURIComponent(rel)}`;
  }

  /** Export the current model as the next live frame and announce it. */
  private async emitFrame(client: SolidcraftMcpClient, d: Design, info: { step: number; total: number; label: string; done: boolean; measure?: MeasureSummary | null; error?: string }): Promise<Design> {
    const rev = d.rev + 1;
    const { rel, abs } = this.store.nextFrame(d.id, rev);
    const r = await client.callTool("export", { path: abs, quality: this.config.liveQuality });
    if (!r.ok) {
      // An empty design has nothing to export: not an error for the stream.
      if (/no bod|nothing to export|empty/i.test(r.text)) return d;
      throw new Error(`live frame export failed: ${errText(r)}`);
    }
    const next = this.store.update(d.id, { rev, liveFile: rel });
    this.store.pruneFrames(d.id, rev);
    const ev: FrameEvent = {
      designId: d.id,
      name: d.name,
      rev,
      url: this.frameUrl(d.id, rel),
      step: info.step,
      total: info.total,
      label: info.label,
      measure: info.measure ?? null,
      done: info.done,
      ...(info.error ? { error: info.error } : {}),
    };
    this.broadcast("solidcraft.frame", ev);
    return next;
  }

  private async measure(client: SolidcraftMcpClient): Promise<MeasureSummary | null> {
    const m = await client.callTool("measure", { summary: true });
    return m.ok ? summarizeMeasure(m.data) : null;
  }

  private async saveWorking(client: SolidcraftMcpClient, id: string): Promise<void> {
    const r = await client.callTool("save", { path: this.store.scPath(id) });
    if (!r.ok) throw new Error(`saving the design failed: ${errText(r)}`);
  }

  /**
   * Run build steps. Live mode runs them one at a time and streams a mesh
   * after each geometry change (earlier steps are kept when a later one
   * fails, and the reply says which step failed). Atomic mode sends one
   * all-or-nothing batch and streams the result.
   */
  async build(idOrName: string, rawCommands: unknown, opts: { atomic?: boolean; note?: string; version?: boolean; stepDelayMs?: number } = {}): Promise<Record<string, unknown>> {
    const commands = normalizeCommands(rawCommands);
    const d0 = this.store.resolve(idOrName);
    return this.withLock(d0.id, async () => {
      const client = await this.session(d0.id);
      let d = this.store.update(d0.id, { state: "building", lastError: null });
      this.broadcast("solidcraft.designs.changed", { id: d.id, reason: "building" });
      const live = this.config.liveFrames && !opts.atomic;
      const results: unknown[] = [];
      let failed: { index: number; command: string; error: string } | null = null;
      try {
        if (!live) {
          const r = await client.callTool("batch", { commands, verbose: false });
          if (!r.ok) failed = { index: Number((r.data as { failed?: { index?: number } })?.failed?.index ?? 0), command: "batch", error: errText(r) };
          else results.push(r.data);
        } else {
          for (let i = 0; i < commands.length; i++) {
            const c = commands[i];
            const r = await client.callTool("batch", { commands: [c], verbose: false });
            if (!r.ok) {
              failed = { index: i, command: c.command, error: errText(r) };
              break;
            }
            const step = ((r.data as { results?: unknown[] })?.results ?? [])[0];
            results.push(step ?? r.data);
            if (changedGeometry(step, c.command)) {
              d = await this.emitFrame(client, d, { step: i + 1, total: commands.length, label: String(c.params?.name ?? c.command), done: false });
              if (opts.stepDelayMs) await new Promise((res) => setTimeout(res, Math.min(opts.stepDelayMs ?? 0, 2000)));
            }
          }
        }
        const measure = await this.measure(client);
        await this.saveWorking(client, d.id);
        const completed = failed ? failed.index : commands.length;
        d = this.store.update(d.id, {
          steps: d.steps + completed,
          measure,
          state: failed ? "error" : "idle",
          lastError: failed ? `step ${failed.index + 1} (${failed.command}): ${failed.error}` : null,
        });
        d = await this.emitFrame(client, d, {
          step: completed,
          total: commands.length,
          label: failed ? `failed at step ${failed.index + 1}` : "done",
          done: true,
          measure,
          error: failed ? d.lastError ?? undefined : undefined,
        });
        let version: DesignVersion | null = null;
        if (opts.version && !failed) version = await this.snapshotLocked(client, d.id, opts.note ?? "build", ["glb", "step"], true);
        this.broadcast("solidcraft.designs.changed", { id: d.id, reason: "built" });
        return {
          ok: !failed,
          design: this.store.get(d.id),
          completed,
          total: commands.length,
          ...(failed ? { failed: { step: failed.index + 1, command: failed.command, error: failed.error, kept: live ? `steps 1-${failed.index} are kept` : "nothing was kept (atomic batch)" } } : {}),
          measure,
          version,
          results: results.length > 40 ? `${results.length} step results (omitted)` : results,
        };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.store.update(d.id, { state: "error", lastError: msg });
        this.broadcast("solidcraft.designs.changed", { id: d.id, reason: "error" });
        if (!client.alive) await this.closeSession(d.id);
        throw e;
      }
    });
  }

  /** Direct MCP tool call (read tools, or write tools that stream a frame after). */
  async command(idOrName: string, tool: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const d0 = this.store.resolve(idOrName);
    if (!READ_TOOLS.has(tool) && !WRITE_TOOLS.has(tool)) {
      throw new Error(`tool ${tool} is not available here. Read: ${[...READ_TOOLS].join(", ")}. Write: ${[...WRITE_TOOLS].join(", ")} (files: use export / version).`);
    }
    if (tool === "batch") normalizeCommands(args.commands);
    if (tool === "call_command" || tool === "execute") assertCommandAllowed({ command: String(args.command ?? args.id ?? ""), params: {} });
    return this.withLock(d0.id, async () => {
      const client = await this.session(d0.id);
      const r = await client.callTool(tool, args);
      if (!r.ok) return { ok: false, error: errText(r) };
      if (WRITE_TOOLS.has(tool)) {
        const measure = await this.measure(client);
        await this.saveWorking(client, d0.id);
        let d = this.store.update(d0.id, { measure, steps: this.store.get(d0.id).steps + 1 });
        d = await this.emitFrame(client, d, { step: 1, total: 1, label: tool, done: true, measure });
        this.broadcast("solidcraft.designs.changed", { id: d.id, reason: tool });
      }
      return { ok: true, result: r.data };
    });
  }

  async inspect(idOrName: string): Promise<Record<string, unknown>> {
    const d = this.store.resolve(idOrName);
    const insp = await this.command(d.id, "inspect_design", { measure: false, sketches: false });
    const meas = await this.command(d.id, "measure", { summary: true });
    return { design: this.store.get(d.id), timeline: insp.result ?? insp.error, measure: summarizeMeasure(meas.result) ?? meas.error };
  }

  /** Freeze the current model as a new version with files; attach to the linked project. */
  snapshot(idOrName: string, note = "", formats: ExportFormat[] = ["glb", "step"], attach = true): Promise<DesignVersion> {
    const d = this.store.resolve(idOrName);
    return this.withLock(d.id, async () => this.snapshotLocked(await this.session(d.id), d.id, note, formats, attach));
  }

  private async snapshotLocked(client: SolidcraftMcpClient, id: string, note: string, formats: ExportFormat[], attach: boolean): Promise<DesignVersion> {
    const d = this.store.get(id);
    const n = (d.versions.at(-1)?.n ?? 0) + 1;
    const vdir = this.store.versionDir(id, n);
    const files: DesignFile[] = [];
    const sc = await client.callTool("save", { path: path.join(vdir, "design.sc") });
    if (!sc.ok) throw new Error(`saving version ${n} failed: ${errText(sc)}`);
    // `save` re-points the session's file; keep the working copy current too.
    await this.saveWorking(client, id);
    files.push(this.store.describeFile(id, `v${n}/design.sc`, "sc"));
    for (const f of [...new Set(formats)]) {
      if (!EXPORT_FORMATS.includes(f)) throw new Error(`unknown export format ${f}; use ${EXPORT_FORMATS.join(", ")}`);
      const rel = `v${n}/model.${f}`;
      const r = await client.callTool("export", { path: path.join(vdir, `model.${f}`) });
      if (!r.ok) throw new Error(`export ${f} failed: ${errText(r)}`);
      files.push(this.store.describeFile(id, rel, f));
    }
    const shot = await client.callTool("screenshot", { source: "model", view: "iso", width: 640, height: 420 });
    if (shot.ok && shot.images[0]) {
      fs.writeFileSync(path.join(vdir, "preview.png"), Buffer.from(shot.images[0].data, "base64"));
      files.push(this.store.describeFile(id, `v${n}/preview.png`, "png"));
    }
    const measure = await this.measure(client);
    let version: DesignVersion = { n, at: new Date().toISOString(), note: note.slice(0, 300), files, measure };
    this.store.addVersion(id, version);
    if (attach && d.projectId) version = await this.attachVersion(id, n);
    this.broadcast("solidcraft.designs.changed", { id, reason: "version" });
    return version;
  }

  private async attachVersion(id: string, n: number): Promise<DesignVersion> {
    const d = this.store.get(id);
    const v = d.versions.find((x) => x.n === n);
    if (!v || !d.projectId || !this.projects) return v as DesignVersion;
    const ids: string[] = [];
    for (const f of v.files) {
      if (f.format === "sc" && v.files.length > 1) continue; // the .sc is internal; STEP/GLB/preview are what people open
      const abs = this.store.file(id, f.file);
      const label = f.format === "png" ? `${d.name} v${n} preview.png` : `${d.name} v${n}.${f.format}`;
      const att = await this.projects.attach(d.projectId, { name: label, path: abs, size: f.bytes, mimeType: mimeOf(abs), sha256: f.sha256 });
      if (att) ids.push(att);
    }
    const updated = { ...v, attachmentIds: ids };
    this.store.addVersion(id, updated);
    return updated;
  }

  /** Link a design to a kanban project and attach its latest version's files. */
  async attach(idOrName: string, project: string): Promise<Design> {
    const d = this.store.resolve(idOrName);
    const ref = await this.findProject(project);
    this.store.update(d.id, { projectId: ref.id, projectName: ref.name });
    const last = this.store.get(d.id).versions.at(-1);
    if (last) await this.attachVersion(d.id, last.n);
    this.broadcast("solidcraft.designs.changed", { id: d.id, reason: "attached" });
    return this.store.get(d.id);
  }

  async remove(idOrName: string): Promise<void> {
    const d = this.store.resolve(idOrName);
    await this.closeSession(d.id);
    this.store.delete(d.id);
    this.broadcast("solidcraft.designs.changed", { id: d.id, reason: "deleted" });
  }

  liveUrl(d: Design): string | null {
    return d.liveFile ? this.frameUrl(d.id, d.liveFile) : null;
  }

  openViewer(idOrName: string | null, mode: "holo" | "page" = "holo"): Record<string, unknown> {
    const d = idOrName ? this.store.resolve(idOrName) : (this.store.list()[0] ?? null);
    const payload = { designId: d?.id ?? null, mode, url: d ? this.liveUrl(d) : null, rev: d?.rev ?? 0, name: d?.name ?? null };
    this.broadcast("solidcraft.viewer.open", payload);
    return { ...payload, route: d ? `/solidcraft?design=${encodeURIComponent(d.id)}` : "/solidcraft" };
  }
}
