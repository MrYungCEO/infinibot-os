/**
 * Wires the `gateway:proxy:request` listener on a FederationSatellite.
 *
 * `gateway:proxy:request` is the satellite's half of the cross-device RPC
 * pipe — master sends `gateway.proxy.invoke` (terminal.create,
 * terminal.write, etc.) and the satellite has to dispatch the call against
 * its own local gateway and ship the result back via
 * `sendGatewayProxyResult`. Without this listener, master times out after
 * 30s and any mobile UI driving a satellite terminal renders blank.
 *
 * Extracted from `server-runtime-state` so the same wiring runs in BOTH
 * satellite-startup paths: the runtime-state init AND the CLI satellite
 * mode (`infinibot gateway --satellite`). Previously the listener was
 * inlined in the `if (federationSatelliteMode && !skipRuntimeSatellite)`
 * branch which is skipped in the CLI path, leaving the listener missing.
 *
 * Idempotent: a `listenerCount` guard prevents duplicate registration if
 * this is called more than once on the same satellite instance.
 */
import type { FederationSatellite } from "./satellite.js";
import { isMethodShared, notSharedMessage, shareCategoryForMethod } from "./share-policy.js";

export type CallGatewayFn = (opts: {
  method: string;
  params: unknown;
  timeoutMs?: number;
}) => Promise<unknown>;

export interface AttachGatewayProxyListenerOptions {
  /**
   * Override the gateway-call function. Production code leaves this
   * undefined and we dynamic-import `callGateway` to avoid the runtime
   * dependency at module-load time. Tests pass a stub so we don't need
   * to spin up a real WebSocket.
   */
  callGateway?: CallGatewayFn;
  /** Write storage calls to the local audit log (default true; tests pass false). */
  audit?: boolean;
}

export function attachGatewayProxyRequestListener(
  satellite: FederationSatellite,
  options: AttachGatewayProxyListenerOptions = {},
): boolean {
  if (satellite.listenerCount("gateway:proxy:request") > 0) {
    return false;
  }

  satellite.on("gateway:proxy:request", async (request: Record<string, unknown>) => {
    const correlationId = request.correlationId as string | undefined;
    const method = typeof request.method === "string" ? request.method : "";
    const proxyParams = (request.params ?? {}) as Record<string, unknown>;
    if (!correlationId) return;
    if (!method) {
      satellite.sendGatewayProxyResult(correlationId, {
        success: false,
        error: "method is required",
      });
      return;
    }
    // The owner chose what this satellite shares (federation.share); refuse the rest.
    const share =
      typeof satellite.getSharePolicy === "function" ? satellite.getSharePolicy() : undefined;
    if (!isMethodShared(share, method)) {
      satellite.sendGatewayProxyResult(correlationId, {
        success: false,
        error: notSharedMessage(shareCategoryForMethod(method)!),
      });
      return;
    }
    const isStorage = method.startsWith("git.") || method.startsWith("files.");
    const audit = async (ok: boolean, error?: string) => {
      if (!isStorage || options.audit === false) return;
      try {
        const { appendStorageAudit } =
          await import("../gateway/server-methods/federation-storage.js");
        appendStorageAudit({
          ts: Date.now(),
          peerId: "local",
          method,
          path: String(proxyParams.path ?? proxyParams.cwd ?? proxyParams.oldPath ?? ""),
          ok,
          error,
          actor: "master (federation)",
        });
      } catch {
        /* audit is best effort */
      }
    };
    try {
      const callGateway = options.callGateway ?? (await import("../gateway/call.js")).callGateway;
      // Git over the federation only inside folders this device shares
      // (its files root + the roots its owner added). No full-disk access.
      if (method.startsWith("git.")) {
        const cwd = typeof proxyParams.cwd === "string" ? proxyParams.cwd : "";
        const rootsRes = (await callGateway({
          method: "files.roots.list",
          params: {},
          timeoutMs: 15_000,
        })) as { roots?: Array<{ path: string }>; mainRoot?: { path?: string } };
        const { isInsideRoots } = await import("../gateway/server-methods/federation-storage.js");
        if (!cwd || !isInsideRoots(cwd, rootsRes?.roots ?? [], rootsRes?.mainRoot?.path)) {
          const error = "That repo is not inside a folder this device shares.";
          await audit(false, error);
          satellite.sendGatewayProxyResult(correlationId, { success: false, error });
          return;
        }
      }
      const payload = await callGateway({
        method,
        params: proxyParams,
        timeoutMs: 30_000,
      });
      await audit(true);
      satellite.sendGatewayProxyResult(correlationId, {
        success: true,
        payload,
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await audit(false, error);
      satellite.sendGatewayProxyResult(correlationId, {
        success: false,
        error,
      });
    }
  });

  return true;
}
