import type { loadConfig } from "../config/config.js";
import { loadInfiniBotPlugins } from "../plugins/loader.js";
import type { PluginRegistry } from "../plugins/registry.js";
import { setGatewayPluginRegistry } from "../plugins/runtime.js";
import type { GatewayRequestHandler, GatewayRequestHandlers } from "./server-methods/types.js";

/**
 * The WS dispatch table: fixed handlers first, then the plugin registry's
 * handlers looked up LIVE, so a plugin hot-reloaded in place (update,
 * rollback) answers with its new code without a gateway restart.
 */
export function livePluginGatewayHandlers(
  registry: PluginRegistry,
  fixed: GatewayRequestHandlers = {},
): GatewayRequestHandlers {
  const lookup = (key: string) =>
    Object.prototype.hasOwnProperty.call(fixed, key)
      ? fixed[key]
      : Object.prototype.hasOwnProperty.call(registry.gatewayHandlers, key)
        ? registry.gatewayHandlers[key]
        : undefined;
  return new Proxy({} as GatewayRequestHandlers, {
    get: (_t, key) => (typeof key === "string" ? lookup(key) : undefined),
    has: (_t, key) => typeof key === "string" && lookup(key) !== undefined,
    ownKeys: () => [...new Set([...Object.keys(registry.gatewayHandlers), ...Object.keys(fixed)])],
    getOwnPropertyDescriptor: (_t, key) => {
      const value = typeof key === "string" ? lookup(key) : undefined;
      return value === undefined
        ? undefined
        : { value, enumerable: true, configurable: true, writable: false };
    },
  });
}

export function loadGatewayPlugins(params: {
  cfg: ReturnType<typeof loadConfig>;
  workspaceDir: string;
  log: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
    debug: (msg: string) => void;
  };
  coreGatewayHandlers: Record<string, GatewayRequestHandler>;
  baseMethods: string[];
}) {
  const pluginRegistry = loadInfiniBotPlugins({
    config: params.cfg,
    workspaceDir: params.workspaceDir,
    logger: {
      info: (msg) => params.log.info(msg),
      warn: (msg) => params.log.warn(msg),
      error: (msg) => params.log.error(msg),
      debug: (msg) => params.log.debug(msg),
    },
    coreGatewayHandlers: params.coreGatewayHandlers,
  });
  setGatewayPluginRegistry(pluginRegistry);
  const pluginMethods = Object.keys(pluginRegistry.gatewayHandlers);
  const gatewayMethods = Array.from(new Set([...params.baseMethods, ...pluginMethods]));
  if (pluginRegistry.diagnostics.length > 0) {
    for (const diag of pluginRegistry.diagnostics) {
      const details = [
        diag.pluginId ? `plugin=${diag.pluginId}` : null,
        diag.source ? `source=${diag.source}` : null,
      ]
        .filter((entry): entry is string => Boolean(entry))
        .join(", ");
      const message = details
        ? `[plugins] ${diag.message} (${details})`
        : `[plugins] ${diag.message}`;
      if (diag.level === "error") {
        params.log.error(message);
      } else {
        params.log.info(message);
      }
    }
  }
  return { pluginRegistry, gatewayMethods };
}
