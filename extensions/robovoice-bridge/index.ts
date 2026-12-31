/**
 * Thin RoboVoice Bridge plugin for InfiniBot.
 *
 * Exposes the exact cross-app gateway RPC contract used by RoboVoice Desktop:
 *   - robovoice.link.status
 *   - robovoice.link.start
 *   - robovoice.unlink
 *   - robovoice.test
 */
import path from "node:path";
import type { InfiniBotPluginApi } from "../../src/plugins/types.js";
import { RoboVoiceBridgeError, RoboVoiceBridgeService } from "./src/bridge.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export default function register(api: InfiniBotPluginApi): void {
  const cfg = isRecord(api.pluginConfig) ? api.pluginConfig : {};
  const stateDir = api.runtime.state.resolveStateDir(process.env);
  const service = new RoboVoiceBridgeService({
    stateFilePath: path.join(stateDir, "plugin-data", "robovoice-bridge", "link.json"),
    defaultApiBase: asString(cfg.apiBase),
    version: api.runtime.version,
  });

  const wrap = (fn: (params: Record<string, unknown>) => Promise<unknown> | unknown) => {
    return async ({
      params,
      respond,
    }: {
      params: Record<string, unknown>;
      respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) => void;
    }) => {
      try {
        respond(true, await fn(isRecord(params) ? params : {}));
      } catch (err) {
        const code = err instanceof RoboVoiceBridgeError ? err.code : "robovoice_bridge_error";
        const message = err instanceof Error ? err.message : String(err ?? "request failed");
        respond(false, undefined, { code, message });
      }
    };
  };

  api.registerGatewayMethod(
    "robovoice.link.status",
    wrap((p) => service.status({ remote: p.remote !== false })),
  );
  api.registerGatewayMethod(
    "robovoice.link.start",
    wrap((p) => service.startLink({ apiBase: asString(p.apiBase) })),
  );
  api.registerGatewayMethod(
    "robovoice.unlink",
    wrap(() => service.unlink()),
  );
  api.registerGatewayMethod(
    "robovoice.test",
    wrap((p) => service.test({ apiBase: asString(p.apiBase), baseUrl: asString(p.baseUrl) })),
  );
}
