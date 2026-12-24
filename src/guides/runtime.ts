/**
 * The gateway's guide engine singleton, wired to the live catalog, live state,
 * gateway RPC, the user's browser tab (ui_control session_step) and the secure
 * secret modal.
 */

import { join } from "node:path";

import { loadConfig } from "../config/config.js";
import { getScopedUserId, resolveStateDir } from "../config/paths.js";

import { buildGuideCatalog, type GuideCatalog } from "./catalog.js";
import { GuideEngine, type GuideEngineDeps, type PushResult } from "./engine.js";
import { liveCatalogInput } from "./sources.js";

let engine: GuideEngine | null = null;
let catalogCache: { at: number; catalog: GuideCatalog } | null = null;
const CATALOG_MS = 10_000;

export async function getLiveGuideCatalog(): Promise<GuideCatalog> {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_MS) return catalogCache.catalog;
  const catalog = buildGuideCatalog(await liveCatalogInput());
  catalogCache = { at: Date.now(), catalog };
  return catalog;
}

async function push(
  session: Parameters<GuideEngineDeps["push"]>[0],
  view: Parameters<GuideEngineDeps["push"]>[1],
): Promise<PushResult> {
  const { invokeUIControlAction } = await import("../gateway/server-methods/ui-control.js");
  const r = (await invokeUIControlAction({
    action: view ? "session_step" : "session_clear",
    sessionKey: session.sessionKey,
    connId: session.connId,
    agentName: session.agentName,
    args: { view, sessionId: session.id },
  })) as {
    ok?: boolean;
    error?: string;
    connIds?: string[];
    fallback?: boolean;
    delivered?: unknown;
  };
  return {
    ok: r.ok !== false,
    ...(r.error ? { error: r.error } : {}),
    ...(r.connIds?.[0] ? { connId: r.connIds[0] } : {}),
    ...(r.fallback ? { fallback: true } : {}),
    ...(r.delivered ? { delivered: r.delivered } : {}),
  };
}

export function createLiveGuideEngine(): GuideEngine {
  return new GuideEngine({
    catalog: getLiveGuideCatalog,
    state: async ({ force }) => {
      const { getInfinibotState } = await import("../infinibot-knowledge/live-state.js");
      return getInfinibotState({ force });
    },
    rpc: async (method, params) => {
      const { callGatewayTool } = await import("../agents/tools/gateway.js");
      return callGatewayTool(method, { timeoutMs: 6_000 }, params);
    },
    config: () => {
      try {
        return loadConfig() as unknown as Record<string, unknown>;
      } catch {
        return {};
      }
    },
    push,
    requestSecret: async ({ session, action, reason }) => {
      try {
        const { createUserInputRequest, listUserInputRequests } =
          await import("../user-input/registry.js");
        // Pressing the button twice (or a retry) must not stack identical forms.
        const same = listUserInputRequests({ status: "pending" }).find(
          (r) =>
            r.kind === "secret" &&
            (action.provider
              ? r.secret?.provider === action.provider
              : r.secret?.name === action.secretName),
        );
        const rec =
          same ??
          createUserInputRequest({
            kind: "secret",
            title: action.provider
              ? `${action.provider} API key needed`
              : `Secret needed: ${action.secretName ?? "key"}`,
            prompt: reason,
            secret: {
              target: action.provider ? "provider" : "named",
              ...(action.provider ? { provider: action.provider } : {}),
              ...(action.secretName ? { name: action.secretName } : {}),
              ...(action.envVar ? { envVar: action.envVar } : {}),
            },
            requester: {
              sessionKey: session.sessionKey ?? null,
              label: session.agentName ?? "InfiniBot guide",
              channel: "webchat",
            },
          });
        // When the person stores (or cancels) the key, bring the guide back.
        const { onUserInputEvent } = await import("../user-input/registry.js");
        const off = onUserInputEvent((ev) => {
          if (ev.type !== "resolved" || ev.record.id !== rec.id) return;
          off();
          void getGuideEngine().advance({ sessionId: session.id, action: "retry", by: "system" });
        });
        return { requestId: rec.id };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
    storePath: () => {
      try {
        return join(resolveStateDir(), "guides", "sessions.json");
      } catch {
        return null;
      }
    },
    ns: () => {
      try {
        return getScopedUserId();
      } catch {
        return undefined;
      }
    },
  });
}

export function getGuideEngine(): GuideEngine {
  engine ??= createLiveGuideEngine();
  return engine;
}

/** Tests: swap the engine. */
export function setGuideEngineForTests(e: GuideEngine | null): void {
  engine = e;
  catalogCache = null;
}
