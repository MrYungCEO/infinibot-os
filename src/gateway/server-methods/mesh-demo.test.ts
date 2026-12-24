import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetMeshDemoForTests, meshDemoHandlers } from "./mesh-demo.js";
import { MESH_DEMO_READ_METHODS, MESH_DEMO_WRITE_METHODS } from "./mesh-demo-methods.js";

/** A context whose every member except `broadcast` throws: any side effect fails the test. */
function strictContext(broadcast: ReturnType<typeof vi.fn>) {
  return new Proxy(
    { broadcast },
    {
      get(target, prop) {
        if (prop === "broadcast") return target.broadcast;
        if (prop === "then") return undefined;
        throw new Error(`mesh.demo touched context.${String(prop)}`);
      },
    },
  );
}

async function call(method: string, params: Record<string, unknown> = {}) {
  const broadcast = vi.fn();
  let result: { ok: boolean; payload?: any; error?: any } | null = null;
  await meshDemoHandlers[method]({
    req: { type: "req", id: "1", method, params } as any,
    params,
    client: null,
    isWebchatConnect: () => false,
    respond: (ok, payload, error) => {
      result = { ok, payload, error };
    },
    context: strictContext(broadcast) as any,
  });
  return { ...(result as any), broadcast } as {
    ok: boolean;
    payload?: any;
    error?: any;
    broadcast: typeof broadcast;
  };
}

describe("mesh.demo handlers", () => {
  afterEach(() => __resetMeshDemoForTests());

  it("every handler is classified as read or write", () => {
    const classified = new Set<string>([...MESH_DEMO_READ_METHODS, ...MESH_DEMO_WRITE_METHODS]);
    expect(Object.keys(meshDemoHandlers).sort()).toEqual([...classified].sort());
  });

  it("spawn → update → link → fx → clear only broadcasts mesh.demo events", async () => {
    const s = await call("mesh.demo.spawn", {
      agents: [
        { id: "lead", name: "Lead", role: "planner", brain: "claude" },
        { id: "build", name: "Builder", role: "coder", brain: "codex" },
      ],
    });
    expect(s.ok).toBe(true);
    expect(s.payload.demo).toBe(true);
    expect(s.payload.agents).toHaveLength(2);
    expect(s.broadcast).toHaveBeenCalledWith(
      "mesh.demo",
      expect.objectContaining({ op: "spawn", demo: true }),
      {
        dropIfSlow: true,
      },
    );

    const u = await call("mesh.demo.update", {
      id: "build",
      state: "working",
      progress: 40,
      log: "editing",
    });
    expect(u.payload.agent).toMatchObject({ state: "working", progress: 40, log: ["editing"] });

    const l = await call("mesh.demo.link", { from: "lead", to: "build" });
    expect(l.payload.link.id).toBe("lead--build");

    const fx = await call("mesh.demo.fx", { fx: "packets", from: "lead", to: "build" });
    expect(fx.payload.fx).toMatchObject({ fx: "packets", from: "lead", to: "build" });

    const st = await call("mesh.demo.state");
    expect(st.payload.agents.map((a: any) => a.id)).toEqual(["lead", "build"]);
    expect(st.broadcast).not.toHaveBeenCalled();

    const c = await call("mesh.demo.clear");
    expect(c.payload.cleared).toBe(2);
    expect((await call("mesh.demo.state")).payload.agents).toEqual([]);
  });

  it("returns INVALID_REQUEST / NOT_FOUND errors instead of throwing", async () => {
    const bad = await call("mesh.demo.spawn", { id: "" });
    expect(bad.ok).toBe(false);
    expect(bad.error.code).toBe("INVALID_REQUEST");
    const missing = await call("mesh.demo.update", { id: "ghost" });
    expect(missing.ok).toBe(false);
    expect(missing.error.code).toBe("NOT_FOUND");
    const fx = await call("mesh.demo.fx", { fx: "nope" });
    expect(fx.ok).toBe(false);
  });
});
