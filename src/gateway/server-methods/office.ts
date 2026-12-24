/**
 * Agent Office 3D + mesh-map customization RPCs (contract:
 * ui/src/ui/views/office3d/types.ts).
 *
 *   office.layout.get/list/save/activate/delete, office.presets.list,
 *   office.asset.upload, office.asset.generate,
 *   mesh.customization.get/save
 *
 * Persists under <stateDir>/office (src/office/store.ts). Every change
 * broadcasts "office.layout.changed" {id} or "mesh.customization.changed" {}.
 */

import { z } from "zod";

import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  defaultFlypicToolRunner,
  generateOfficeAsset,
  type ToolRunner,
} from "../../office/generate.js";
import {
  ASSET_KINDS,
  GENERATE_STYLES,
  MeshPatchSchema,
  OfficeIdSchema,
  formatZodError,
} from "../../office/schema.js";
import {
  MAX_ASSET_BYTES,
  OFFICE_PRESETS,
  OfficeStoreError,
  getOfficeStore,
  type OfficeStore,
} from "../../office/store.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";

const log = createSubsystemLogger("gateway").child("office");

export const OFFICE_READ_METHODS = [
  "office.layout.get",
  "office.layout.list",
  "office.presets.list",
  "mesh.customization.get",
] as const;
export const OFFICE_WRITE_METHODS = [
  "office.layout.save",
  "office.layout.activate",
  "office.layout.delete",
  "office.asset.upload",
  "office.asset.generate",
  "mesh.customization.save",
] as const;
export const OFFICE_EVENTS = ["office.layout.changed", "mesh.customization.changed"] as const;

const GetSchema = z.object({ id: z.string().optional() }).passthrough();
const SaveSchema = z
  .object({
    layout: z.unknown(),
    activate: z.boolean().optional(),
    updatedBy: z.string().max(120).optional(),
  })
  .passthrough();
const IdSchema = z.object({ id: OfficeIdSchema }).passthrough();
// base64 of 15 MB ≈ 20 MB of text.
const MAX_B64 = Math.ceil((MAX_ASSET_BYTES * 4) / 3) + 8;
const UploadSchema = z
  .object({
    kind: z.enum(ASSET_KINDS),
    agentId: z.string().max(120).optional(),
    filename: z.string().max(255),
    dataBase64: z.string().min(1).max(MAX_B64, "file too large (max 15 MB)"),
    mime: z.string().max(100),
  })
  .passthrough();
const GenerateSchema = z
  .object({
    kind: z.enum(ASSET_KINDS),
    agentId: z.string().max(120).optional(),
    prompt: z.string().min(1).max(2000),
    style: z.enum(GENERATE_STYLES).optional(),
    model: z.string().max(120).optional(),
  })
  .passthrough();
const MeshSaveSchema = z
  .object({ patch: MeshPatchSchema, updatedBy: z.string().max(120).optional() })
  .passthrough();

function fail(respond: RespondFn, err: unknown) {
  if (err instanceof OfficeStoreError) {
    respond(
      false,
      undefined,
      errorShape(
        err.code === "NOT_FOUND" ? ErrorCodes.NOT_FOUND : ErrorCodes.INVALID_REQUEST,
        err.message,
      ),
    );
    return;
  }
  log.warn(`office rpc failed: ${err instanceof Error ? err.message : String(err)}`);
  respond(
    false,
    undefined,
    errorShape(ErrorCodes.UNAVAILABLE, err instanceof Error ? err.message : String(err)),
  );
}

function parse<T>(schema: z.ZodType<T>, params: unknown, respond: RespondFn): T | null {
  const r = schema.safeParse(params ?? {});
  if (!r.success) {
    respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, formatZodError(r.error)));
    return null;
  }
  return r.data;
}

/** Decode strict base64 (optionally a data: URL); reject junk instead of silently truncating. */
export function decodeBase64Payload(input: string): Buffer {
  let b64 = input.trim();
  const dataUrl = /^data:[^;,]*;base64,/i.exec(b64);
  if (dataUrl) b64 = b64.slice(dataUrl[0].length);
  b64 = b64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64))
    throw new OfficeStoreError("dataBase64 is not valid base64");
  return Buffer.from(b64, "base64");
}

export function createOfficeHandlers(
  deps: {
    store?: () => OfficeStore;
    runTool?: ToolRunner;
    fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {},
): GatewayRequestHandlers {
  const store = deps.store ?? getOfficeStore;
  const runTool = deps.runTool ?? defaultFlypicToolRunner;

  return {
    "office.layout.get": ({ params, respond }) => {
      const p = parse(GetSchema, params, respond);
      if (!p) return;
      try {
        respond(true, store().getLayout(p.id));
      } catch (err) {
        fail(respond, err);
      }
    },

    "office.layout.list": ({ respond }) => {
      try {
        respond(true, store().listLayouts());
      } catch (err) {
        fail(respond, err);
      }
    },

    "office.layout.save": ({ params, respond, context }) => {
      const p = parse(SaveSchema, params, respond);
      if (!p) return;
      try {
        const layout = store().saveLayout(p.layout, {
          activate: p.activate,
          by: p.updatedBy ?? "user",
        });
        context.broadcast("office.layout.changed", { id: layout.id }, { dropIfSlow: true });
        respond(true, layout);
      } catch (err) {
        fail(respond, err);
      }
    },

    "office.layout.activate": ({ params, respond, context }) => {
      const p = parse(IdSchema, params, respond);
      if (!p) return;
      try {
        const layout = store().activateLayout(p.id);
        context.broadcast(
          "office.layout.changed",
          { id: layout.id, active: true },
          { dropIfSlow: true },
        );
        respond(true, layout);
      } catch (err) {
        fail(respond, err);
      }
    },

    "office.layout.delete": ({ params, respond, context }) => {
      const p = parse(IdSchema, params, respond);
      if (!p) return;
      try {
        const out = store().deleteLayout(p.id);
        context.broadcast(
          "office.layout.changed",
          { id: p.id, deleted: true },
          { dropIfSlow: true },
        );
        respond(true, { id: p.id, ...out });
      } catch (err) {
        fail(respond, err);
      }
    },

    "office.presets.list": ({ respond }) => {
      respond(true, {
        presets: OFFICE_PRESETS.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
        })),
      });
    },

    "office.asset.upload": ({ params, respond }) => {
      const p = parse(UploadSchema, params, respond);
      if (!p) return;
      try {
        const data = decodeBase64Payload(p.dataBase64);
        const saved = store().saveAsset({ kind: p.kind, data, mime: p.mime, filename: p.filename });
        respond(true, { url: saved.url, mime: saved.mime, bytes: saved.bytes });
      } catch (err) {
        fail(respond, err);
      }
    },

    "office.asset.generate": async ({ params, respond }) => {
      const p = parse(GenerateSchema, params, respond);
      if (!p) return;
      try {
        const out = await generateOfficeAsset({
          store: store(),
          runTool,
          kind: p.kind,
          prompt: p.prompt,
          style: p.style,
          model: p.model,
          fetcher: deps.fetcher,
        });
        respond(true, out);
      } catch (err) {
        fail(respond, err);
      }
    },

    "mesh.customization.get": ({ respond }) => {
      try {
        respond(true, store().getMesh());
      } catch (err) {
        fail(respond, err);
      }
    },

    "mesh.customization.save": ({ params, respond, context }) => {
      const p = parse(MeshSaveSchema, params, respond);
      if (!p) return;
      try {
        const next = store().patchMesh(p.patch, p.updatedBy ?? "user");
        context.broadcast("mesh.customization.changed", {}, { dropIfSlow: true });
        respond(true, next);
      } catch (err) {
        fail(respond, err);
      }
    },
  };
}

export const officeHandlers: GatewayRequestHandlers = createOfficeHandlers();
