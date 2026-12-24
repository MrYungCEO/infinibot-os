/**
 * mesh.demo.* — demo puppets on the agent mesh map (no models, tools or tasks).
 *
 * Puppets live only in the in-memory MeshDemoStore and are broadcast as the
 * `mesh.demo` event. Nothing here touches the sub-agent registry, sessions,
 * kanban, usage or billing.
 */
import {
  MESH_DEMO_EVENT,
  MeshDemoError,
  MeshDemoStore,
  type MeshDemoEventPayload,
} from "../mesh-demo/store.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestContext, GatewayRequestHandlers, RespondFn } from "./types.js";

let broadcastRef: GatewayRequestContext["broadcast"] | null = null;
let store: MeshDemoStore | null = null;

function emit(payload: MeshDemoEventPayload): void {
  broadcastRef?.(MESH_DEMO_EVENT, payload, { dropIfSlow: true });
}

export function getMeshDemoStore(): MeshDemoStore {
  if (!store) {
    store = new MeshDemoStore((p) => emit(p));
    store.startSweep();
  }
  return store;
}

/** Test hook: drop module state between tests. */
export function __resetMeshDemoForTests(): void {
  store?.stopSweep();
  store = null;
  broadcastRef = null;
}

function fail(respond: RespondFn, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  const code =
    err instanceof MeshDemoError && err.code === "NOT_FOUND"
      ? ErrorCodes.NOT_FOUND
      : ErrorCodes.INVALID_REQUEST;
  respond(false, undefined, errorShape(code, msg));
}

type Op = (params: Record<string, unknown>, s: MeshDemoStore) => unknown;

function op(fn: Op): GatewayRequestHandlers[string] {
  return ({ params, respond, context }) => {
    broadcastRef = context.broadcast;
    try {
      respond(true, { ok: true, demo: true, ...(fn(params ?? {}, getMeshDemoStore()) as object) });
    } catch (err) {
      fail(respond, err);
    }
  };
}

export const meshDemoHandlers: GatewayRequestHandlers = {
  "mesh.demo.state": op((_p, s) => s.snapshot()),
  "mesh.demo.spawn": op((p, s) => ({ agents: s.spawn(p) })),
  "mesh.demo.update": op((p, s) => ({ agent: s.update(p) })),
  "mesh.demo.link": op((p, s) => ({ link: s.link(p) })),
  "mesh.demo.unlink": op((p, s) => ({ removedLinks: s.unlink(p) })),
  "mesh.demo.remove": op((p, s) => ({ removed: s.remove(p) })),
  "mesh.demo.clear": op((_p, s) => ({ cleared: s.clear() })),
  "mesh.demo.stage": op((p, s) => ({ stage: s.setStage(p) })),
  "mesh.demo.fx": op((p, s) => ({ fx: s.fx(p) })),
};
