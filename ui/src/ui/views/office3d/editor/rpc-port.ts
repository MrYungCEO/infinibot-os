/**
 * rpc-port.ts — the editor's view of the gateway (branch D's office.* RPCs).
 *
 * The integrator passes the app's GatewayBrowserClient through
 * `rpcPortFromClient(client)`. Tests and the preview harness use
 * `createMemoryRpcPort()` which implements the same contract in memory.
 */
import { OFFICE_RPC, type OfficeLayout, type OfficePresetId } from "../types";

export interface LayoutSummary {
  id: string;
  name: string;
  preset: OfficePresetId;
  updatedAt: number;
}

export interface OfficeRpcPort {
  layoutGet(id?: string): Promise<OfficeLayout | null>;
  layoutList(): Promise<{ layouts: LayoutSummary[]; activeId?: string | null }>;
  layoutSave(layout: OfficeLayout, activate?: boolean): Promise<OfficeLayout>;
  layoutActivate(id: string): Promise<OfficeLayout>;
  layoutDelete(id: string): Promise<void>;
  assetUpload(p: {
    kind: "agent-image" | "background" | "decoration";
    agentId?: string;
    filename: string;
    dataBase64: string;
    mime: string;
  }): Promise<{ url: string }>;
  assetGenerate(p: {
    kind: "agent-image" | "background" | "decoration";
    agentId?: string;
    prompt: string;
    style?: string;
  }): Promise<{ url: string; flypicJobId?: string }>;
}

/** Exactly what the editor sends to save — exported so tests can assert the payload. */
export function buildLayoutSaveParams(layout: OfficeLayout, activate: boolean): {
  method: typeof OFFICE_RPC.layoutSave;
  params: { layout: OfficeLayout; activate: boolean };
} {
  return { method: OFFICE_RPC.layoutSave, params: { layout, activate } };
}

export interface RequestClient {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export function rpcPortFromClient(client: RequestClient): OfficeRpcPort {
  return {
    async layoutGet(id) {
      return (await client.request<OfficeLayout | null>(OFFICE_RPC.layoutGet, id ? { id } : {})) ?? null;
    },
    layoutList() {
      return client.request(OFFICE_RPC.layoutList, {});
    },
    layoutSave(layout, activate = false) {
      const { method, params } = buildLayoutSaveParams(layout, activate);
      return client.request<OfficeLayout>(method, params);
    },
    layoutActivate(id) {
      return client.request<OfficeLayout>(OFFICE_RPC.layoutActivate, { id });
    },
    async layoutDelete(id) {
      await client.request(OFFICE_RPC.layoutDelete, { id });
    },
    assetUpload(p) {
      return client.request(OFFICE_RPC.assetUpload, p);
    },
    assetGenerate(p) {
      return client.request(OFFICE_RPC.assetGenerate, p);
    },
  };
}

/** In-memory implementation (tests, harness, offline preview). Records every call. */
export function createMemoryRpcPort(seed: OfficeLayout[] = []): OfficeRpcPort & {
  calls: Array<{ method: string; params: unknown }>;
  store: Map<string, OfficeLayout>;
  activeId: string | null;
} {
  const store = new Map<string, OfficeLayout>(seed.map((l) => [l.id, structuredClone(l)]));
  const port = {
    calls: [] as Array<{ method: string; params: unknown }>,
    store,
    activeId: seed[0]?.id ?? null,
    async layoutGet(id?: string) {
      port.calls.push({ method: OFFICE_RPC.layoutGet, params: { id } });
      const key = id ?? port.activeId;
      return key && store.has(key) ? structuredClone(store.get(key)!) : null;
    },
    async layoutList() {
      port.calls.push({ method: OFFICE_RPC.layoutList, params: {} });
      return {
        layouts: [...store.values()].map((l) => ({ id: l.id, name: l.name, preset: l.preset, updatedAt: l.updatedAt })),
        activeId: port.activeId,
      };
    },
    async layoutSave(layout: OfficeLayout, activate = false) {
      const { method, params } = buildLayoutSaveParams(layout, activate);
      port.calls.push({ method, params: structuredClone(params) });
      const saved = { ...structuredClone(layout), updatedAt: Date.now() };
      store.set(saved.id, saved);
      if (activate) port.activeId = saved.id;
      return structuredClone(saved);
    },
    async layoutActivate(id: string) {
      port.calls.push({ method: OFFICE_RPC.layoutActivate, params: { id } });
      if (!store.has(id)) throw new Error(`unknown layout ${id}`);
      port.activeId = id;
      return structuredClone(store.get(id)!);
    },
    async layoutDelete(id: string) {
      port.calls.push({ method: OFFICE_RPC.layoutDelete, params: { id } });
      store.delete(id);
    },
    async assetUpload(p: Parameters<OfficeRpcPort["assetUpload"]>[0]) {
      port.calls.push({ method: OFFICE_RPC.assetUpload, params: { ...p, dataBase64: `<${p.dataBase64.length} chars>` } });
      return { url: `data:${p.mime};base64,${p.dataBase64}` };
    },
    async assetGenerate(p: Parameters<OfficeRpcPort["assetGenerate"]>[0]) {
      port.calls.push({ method: OFFICE_RPC.assetGenerate, params: p });
      return { url: "", flypicJobId: "memory" };
    },
  };
  return port;
}
