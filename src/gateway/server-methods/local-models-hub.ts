/**
 * Local Models hub RPCs: the hub view, catalog refresh, engine installs,
 * one-click model setup, speed tests and setting presets.
 */
import { HUB_ENGINES, refreshCatalog, type HubEngineId } from "../../local-models-hub/catalog.js";
import {
  deletePreset,
  exportPresets,
  importPresets,
  listPresets,
  renamePreset,
  savePreset,
} from "../../local-models-hub/presets.js";
import {
  hubView,
  listJobs,
  startBenchJob,
  startInstallJob,
  startSetupJob,
} from "../../local-models-hub/service.js";
import { sanitizeSettings, type LocalEngine } from "../../local-runtimes/model-params.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";

type P = Record<string, unknown>;

function str(p: P, k: string): string {
  const v = p[k];
  return typeof v === "string" ? v.trim() : "";
}

function engineParam(p: P): HubEngineId {
  const e = str(p, "engine") as HubEngineId;
  if (!HUB_ENGINES.includes(e)) throw new Error(`engine must be one of ${HUB_ENGINES.join(", ")}`);
  return e;
}

function handle(fn: (p: P) => Promise<unknown> | unknown) {
  return async (opts: GatewayRequestHandlerOptions) => {
    try {
      opts.respond(true, await fn((opts.params ?? {}) as P));
    } catch (err) {
      opts.respond(false, undefined, {
        code: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };
}

const ENGINE_FOR_SANITIZE: LocalEngine = "llamacpp";

export const localModelsHubHandlers: GatewayRequestHandlers = {
  "localModels.hub": handle(() => hubView()),
  "localModels.jobs": handle(() => ({ jobs: listJobs() })),
  "localModels.catalog.refresh": handle(() => refreshCatalog()),
  "localModels.engine.install": handle((p) => ({ job: startInstallJob(engineParam(p)) })),
  "localModels.setup": handle((p) => ({
    job: startSetupJob({
      modelId: str(p, "modelId"),
      quantId: str(p, "quantId"),
      engine: engineParam(p),
      setDefault: p.setDefault === true,
      useLocalFiles: p.useLocalFiles !== false,
    }),
  })),
  "localModels.bench": handle((p) => ({
    job: startBenchJob({
      provider: str(p, "provider"),
      model: str(p, "model"),
      modelId: str(p, "modelId"),
      engine: engineParam(p),
    }),
  })),
  "localModels.presets.list": handle(() => ({ presets: listPresets() })),
  "localModels.presets.save": handle((p) => ({
    preset: savePreset(
      str(p, "label"),
      sanitizeSettings(p.settings, ENGINE_FOR_SANITIZE),
      str(p, "impact") || undefined,
    ),
  })),
  "localModels.presets.rename": handle((p) => ({
    preset: renamePreset(str(p, "id"), str(p, "label")),
  })),
  "localModels.presets.delete": handle((p) => {
    deletePreset(str(p, "id"));
    return { ok: true };
  }),
  "localModels.presets.export": handle(() => ({ json: exportPresets() })),
  "localModels.presets.import": handle((p) => ({
    presets: importPresets(str(p, "json"), (s) => sanitizeSettings(s, ENGINE_FOR_SANITIZE)),
  })),
};

export const LOCAL_MODELS_READ_METHODS = [
  "localModels.hub",
  "localModels.jobs",
  "localModels.presets.list",
  "localModels.presets.export",
] as const;

export const LOCAL_MODELS_WRITE_METHODS = [
  "localModels.catalog.refresh",
  "localModels.engine.install",
  "localModels.setup",
  "localModels.bench",
  "localModels.presets.save",
  "localModels.presets.rename",
  "localModels.presets.delete",
  "localModels.presets.import",
] as const;
