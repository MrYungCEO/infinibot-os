import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { InfiniBotPluginApi, InfiniBotPluginService } from "infinibot/plugin-sdk";
import { callGatewayTool } from "infinibot/plugin-sdk";

import { createSolidcraftHandlers } from "./src/rpc.js";
import { SolidcraftService, type ProjectLinker, type ProjectRef } from "./src/service.js";
import { DesignStore, mimeOf } from "./src/store.js";
import { createSolidcraftTool } from "./src/tool.js";
import { readSolidcraftConfig } from "./src/types.js";

// The gateway's broadcaster, published on globalThis by the host
// (src/agents/coder-runtime/subagent-broadcast.ts). Not imported: packaged
// installs ship no src/ folder, and jiti would load a second module copy.
const BROADCASTER = Symbol.for("infinibot.gatewayBroadcaster");
function broadcast(event: string, payload: unknown): void {
  try {
    const fn = (globalThis as Record<symbol, unknown>)[BROADCASTER] as ((e: string, p: unknown) => void) | undefined;
    fn?.(event, payload);
  } catch {
    /* the UI also polls solidcraft.list */
  }
}

/**
 * Kanban link through the gateway's own RPCs (same path as the board UI).
 * The gateway's loaded config supplies the auth token explicitly:
 * the plugin's own module instance may otherwise resolve a different token.
 */
export function createKanbanLinker(loadConfig: () => unknown): ProjectLinker {
  // Read at call time: the agent-tool registry hands plugins a redacted config.
  const opts = () => {
    let token: string | undefined;
    try {
      const t = (loadConfig() as { gateway?: { auth?: { token?: unknown } } } | undefined)?.gateway?.auth?.token;
      if (typeof t === "string" && t && !/redact|\*{3}/i.test(t)) token = t;
    } catch {
      /* default resolution */
    }
    return { timeoutMs: 20_000, ...(token ? { gatewayToken: token } : {}) };
  };
  // A stale stored device token is refused once; GatewayClient then drops it,
  // so one retry connects with the shared token.
  const call = async <T>(method: string, params: unknown): Promise<T> => {
    try {
      return await callGatewayTool<T>(method, opts(), params);
    } catch (e) {
      if (!/unauthorized|token mismatch/i.test(String(e))) throw e;
      return await callGatewayTool<T>(method, opts(), params);
    }
  };
  return {
    async find(idOrName: string): Promise<ProjectRef | null> {
      const res = await call<unknown>("kanban.projects.list", { includeArchived: true });
      const rows = (Array.isArray(res) ? res : ((res as { projects?: unknown[] })?.projects ?? [])) as Array<Record<string, unknown>>;
      const key = idOrName.trim().toLowerCase();
      const title = (r: Record<string, unknown>) => String(r.name ?? r.title ?? "").trim();
      const hit = rows.find((r) => String(r.id ?? "").toLowerCase() === key) ?? rows.find((r) => title(r).toLowerCase() === key);
      return hit ? { id: String(hit.id), name: title(hit) || String(hit.id) } : null;
    },
    async attach(projectId, file) {
      const att = await call<{ id?: string }>("kanban.projects.content.addAttachment", { projectId, ...file });
      return att?.id ? String(att.id) : null;
    },
  };
}

export default function register(api: InfiniBotPluginApi): void {
  const config = readSolidcraftConfig(api.pluginConfig);
  const root = config.designsDir || path.join(api.runtime.state.resolveStateDir(), "plugin-data", "solidcraft", "designs");
  const store = new DesignStore(root);
  // One service per process + designs folder: the gateway loads plugins more than once
  // (RPC registry, agent-tool registry); they must share sessions and per-design locks.
  const SERVICES = Symbol.for("infinibot.solidcraft.services");
  const g = globalThis as Record<symbol, Map<string, SolidcraftService> | undefined>;
  const services = (g[SERVICES] ??= new Map<string, SolidcraftService>());
  const svc: SolidcraftService =
    services.get(root) ?? new SolidcraftService(store, config, broadcast, createKanbanLinker(() => api.runtime.config.loadConfig()));
  services.set(root, svc);

  const readGuide = async (name: string, file?: string): Promise<string> => {
    if (!/^solidcraft-[a-z-]+$/.test(name) || (file && !/^[\w./-]+\.md$/.test(file))) throw new Error("unknown guide");
    const loc = await svc.locate();
    if (!loc.path) throw new Error(loc.error ?? "SolidCraft is not installed.");
    return await new Promise<string>((resolve, reject) =>
      execFile(loc.path!, ["skill", name, ...(file ? [file] : [])], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }, (err, out, errOut) =>
        err ? reject(new Error(String(errOut || err.message).slice(0, 300))) : resolve(String(out)),
      ),
    );
  };

  for (const [method, h] of Object.entries(createSolidcraftHandlers(svc))) api.registerGatewayMethod(method, h);
  api.registerTool(() => createSolidcraftTool(svc, readGuide), { optional: true, name: "solidcraft" });

  api.registerHttpRoute({
    path: "/plugins/solidcraft/file",
    handler: (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const id = url.searchParams.get("id") ?? "";
        const file = url.searchParams.get("file") ?? "";
        const abs = store.file(id, file);
        const st = fs.statSync(abs);
        const download = url.searchParams.get("download") === "1";
        res.writeHead(200, {
          "content-type": mimeOf(abs),
          "content-length": st.size,
          // Frames are immutable (new rev = new name); versions too.
          "cache-control": "private, max-age=300",
          "content-disposition": download ? `attachment; filename="${id}-${path.basename(file)}"` : "inline",
          "x-content-type-options": "nosniff",
        });
        fs.createReadStream(abs).pipe(res);
      } catch (error) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    },
  });

  const service: InfiniBotPluginService = {
    id: "solidcraft-sessions",
    start: () => store.ensure(),
    stop: () => svc.stopAll(),
  };
  api.registerService(service);
}
