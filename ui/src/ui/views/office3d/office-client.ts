/**
 * Typed client for the agent office + mesh-map customization RPCs
 * (src/gateway/server-methods/office.ts). Contract: ./types.ts.
 *
 *   const office = createOfficeClient();          // app gateway client
 *   const layout = await office.layoutGet();
 *   const off = onOfficeEvent((e) => …);          // live changes (UI or agents)
 */

import { gatewayCall } from "../../gateway-client.js";
import {
  OFFICE_RPC,
  type MeshMapCustomization,
  type OfficeLayout,
  type OfficePresetId,
} from "./types";

export type OfficeAssetKind = "agent-image" | "background" | "decoration";
export type OfficeGenerateStyle =
  | "3d-avatar"
  | "pixel-sprite"
  | "portrait"
  | "background-scene"
  | "isometric-room";

export const OFFICE_GENERATE_STYLES: ReadonlyArray<{ id: OfficeGenerateStyle; label: string }> = [
  { id: "3d-avatar", label: "3D avatar" },
  { id: "pixel-sprite", label: "Pixel sprite" },
  { id: "portrait", label: "Portrait" },
  { id: "background-scene", label: "Background scene" },
  { id: "isometric-room", label: "Isometric room" },
];

export type OfficeLayoutSummary = { id: string; name: string; preset: OfficePresetId; updatedAt: number };
export type OfficePreset = { id: OfficePresetId; name: string; description?: string; thumbnailUrl?: string };
export type OfficeUploadResult = { url: string; mime?: string; bytes?: number };
export type OfficeGenerateResult = { url: string; flypicJobId: string; sourceUrl?: string; style?: OfficeGenerateStyle; model?: string };

/** Anything with the gateway client's request signature (for tests / embeds). */
export type OfficeRpc = <T>(method: string, params: unknown, opts?: { timeoutMs?: number }) => Promise<T>;

/** FlyPic generation can take minutes; uploads up to 15 MB. */
const GENERATE_TIMEOUT_MS = 6 * 60_000;
const UPLOAD_TIMEOUT_MS = 2 * 60_000;
export const OFFICE_MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const OFFICE_UPLOAD_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

const defaultRpc: OfficeRpc = async <T>(method: string, params: unknown, opts?: { timeoutMs?: number }) => {
  if (opts?.timeoutMs) {
    const { awaitGatewayClient } = await import("../../gateway-client.js");
    const client = await awaitGatewayClient();
    return client.request<T>(method, params, { timeoutMs: opts.timeoutMs });
  }
  return gatewayCall<T>(method, params);
};

export function createOfficeClient(rpc: OfficeRpc = defaultRpc) {
  return {
    layoutGet: (id?: string) => rpc<OfficeLayout>(OFFICE_RPC.layoutGet, id ? { id } : {}),
    layoutList: () =>
      rpc<{ layouts: OfficeLayoutSummary[]; activeId: string | null }>(OFFICE_RPC.layoutList, {}),
    layoutSave: (layout: OfficeLayout, activate?: boolean) =>
      rpc<OfficeLayout>(OFFICE_RPC.layoutSave, { layout, ...(activate !== undefined ? { activate } : {}) }),
    layoutActivate: (id: string) => rpc<OfficeLayout>(OFFICE_RPC.layoutActivate, { id }),
    layoutDelete: (id: string) =>
      rpc<{ id: string; deleted: boolean; activeId: string | null }>(OFFICE_RPC.layoutDelete, { id }),
    presetsList: () => rpc<{ presets: OfficePreset[] }>(OFFICE_RPC.presetsList, {}),
    assetUpload: (p: { kind: OfficeAssetKind; agentId?: string; filename: string; dataBase64: string; mime: string }) =>
      rpc<OfficeUploadResult>(OFFICE_RPC.assetUpload, p, { timeoutMs: UPLOAD_TIMEOUT_MS }),
    assetGenerate: (p: { kind: OfficeAssetKind; agentId?: string; prompt: string; style?: OfficeGenerateStyle }) =>
      rpc<OfficeGenerateResult>(OFFICE_RPC.assetGenerate, p, { timeoutMs: GENERATE_TIMEOUT_MS }),
    meshGet: () => rpc<MeshMapCustomization>(OFFICE_RPC.meshGet, {}),
    meshSave: (patch: Partial<MeshMapCustomization>) => rpc<MeshMapCustomization>(OFFICE_RPC.meshSave, { patch }),
  };
}
export type OfficeClient = ReturnType<typeof createOfficeClient>;

/** Read a File as bare base64 (no data: prefix). */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.onload = () => {
      const s = String(reader.result ?? "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

/** Client-side pre-check mirroring the gateway's rules (the gateway re-checks bytes). */
export function validateOfficeUpload(file: { size: number; type: string; name: string }): string | null {
  if (!OFFICE_UPLOAD_MIMES.includes(file.type as (typeof OFFICE_UPLOAD_MIMES)[number])) {
    return file.type === "image/svg+xml"
      ? "SVG isn't supported. Use PNG, JPEG, WebP or GIF."
      : "Use a PNG, JPEG, WebP or GIF image.";
  }
  if (file.size > OFFICE_MAX_UPLOAD_BYTES) return "That image is over 15 MB.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

// ── live change events ─────────────────────────────────────────────────────

export const OFFICE_EVENT = "infinibot:office-event";
export type OfficeChangeEvent =
  | { event: "office.layout.changed"; payload: { id: string; active?: boolean; deleted?: boolean } }
  | { event: "mesh.customization.changed"; payload: Record<string, never> };

/** Subscribe to office/mesh changes (relayed from the gateway by app-gateway.ts). Returns unsubscribe. */
export function onOfficeEvent(cb: (e: OfficeChangeEvent) => void): () => void {
  const handler = (ev: Event) => cb((ev as CustomEvent<OfficeChangeEvent>).detail);
  window.addEventListener(OFFICE_EVENT, handler);
  return () => window.removeEventListener(OFFICE_EVENT, handler);
}
