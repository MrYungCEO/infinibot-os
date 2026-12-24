import type { GatewayRequestHandler } from "infinibot/plugin-sdk";

import { EXPORT_FORMATS, type ExportFormat, type SolidcraftService } from "./service.js";

type Params = Record<string, unknown>;

function rec(v: unknown): Params {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Params) : {};
}
function str(p: Params, k: string, required = false): string {
  const v = p[k];
  if (typeof v === "string" && v.trim()) return v.trim();
  if (required) throw new Error(`${k} is required`);
  return "";
}
export function formatsOf(v: unknown): ExportFormat[] | undefined {
  if (v == null) return undefined;
  const list = (Array.isArray(v) ? v : String(v).split(/[\s,]+/)).map((x) => String(x).toLowerCase().replace(/^\./, "")).filter(Boolean);
  for (const f of list) if (!EXPORT_FORMATS.includes(f as ExportFormat)) throw new Error(`unknown format ${f}; use ${EXPORT_FORMATS.join(", ")}`);
  return list as ExportFormat[];
}

function handler(fn: (p: Params, opts: Parameters<GatewayRequestHandler>[0]) => unknown): GatewayRequestHandler {
  return async (opts) => {
    try {
      opts.respond(true, await fn(rec(opts.params), opts));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      opts.respond(false, undefined, { code: /not found/i.test(message) ? "NOT_FOUND" : /not installed|not running/i.test(message) ? "UNAVAILABLE" : "INVALID_PARAMS", message });
    }
  };
}

export function createSolidcraftHandlers(svc: SolidcraftService): Record<string, GatewayRequestHandler> {
  const withUrl = (d: ReturnType<SolidcraftService["store"]["get"]>) => ({ ...d, liveUrl: svc.liveUrl(d) });
  return {
    "solidcraft.status": handler(() => svc.status()),
    "solidcraft.doctor": handler(() => svc.doctor()),
    "solidcraft.install": handler(async (p) => {
      // Long download: answer at once, progress arrives as solidcraft.install.progress events.
      const run = svc.install(str(p, "tag") || undefined);
      if (p.wait === true) return run;
      run.catch(() => undefined);
      return { started: true };
    }),
    "solidcraft.list": handler(async (p) => {
      const project = str(p, "projectId");
      const designs = svc.store.list().filter((d) => !project || d.projectId === project);
      return { designs: designs.map(withUrl), status: await svc.status() };
    }),
    "solidcraft.get": handler((p) => withUrl(svc.store.resolve(str(p, "id", true)))),
    "solidcraft.create": handler(async (p) => {
      const d = await svc.create({ name: str(p, "name") || "Untitled design", description: str(p, "description"), project: str(p, "project") || undefined, willBuild: !!p.commands });
      if (p.commands) return { design: withUrl(d), build: await svc.build(d.id, p.commands, { note: str(p, "note"), version: p.version === true }) };
      return { design: withUrl(d) };
    }),
    "solidcraft.build": handler((p) => svc.build(str(p, "id", true), p.commands, { atomic: p.atomic === true, note: str(p, "note"), version: p.version === true, stepDelayMs: typeof p.stepDelayMs === "number" ? p.stepDelayMs : undefined })),
    "solidcraft.inspect": handler((p) => svc.inspect(str(p, "id", true))),
    "solidcraft.version": handler((p) => svc.snapshot(str(p, "id", true), str(p, "note"), formatsOf(p.formats), p.attach !== false)),
    "solidcraft.attach": handler(async (p) => withUrl(await svc.attach(str(p, "id", true), str(p, "project", true)))),
    "solidcraft.delete": handler(async (p) => {
      await svc.remove(str(p, "id", true));
      return { deleted: true };
    }),
    "solidcraft.openViewer": handler((p) => svc.openViewer(str(p, "id") || null, p.mode === "page" ? "page" : "holo")),
  };
}
