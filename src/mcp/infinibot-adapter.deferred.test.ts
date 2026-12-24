import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";

import {
  createInfinibotAdapter,
  createInfinibotAdapterDeferred,
  type GatewayCall,
  type InfinibotAdapterHandle,
} from "./infinibot-adapter.js";

type Tool = { name: string; description?: string };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Fake gateway: agent.tools.list resolves when the test releases it. */
function fakeGateway(initial: Tool[]) {
  let tools = initial;
  let gate: ReturnType<typeof deferred<void>> | null = null;
  const calls: string[] = [];
  const call: GatewayCall = async (method, params) => {
    calls.push(method);
    if (method === "agent.tools.list") {
      if (gate) await gate.promise;
      return { tools };
    }
    if (method === "mcp.tools.list") return { tools: [{ mcp: "excalidraw", name: "draw" }] };
    if (method === "agent.tools.invoke") {
      return { result: `ran ${(params as { tool: string }).tool}` };
    }
    if (method === "mcp.tools.invoke") return { content: [{ type: "text", text: "drawn" }] };
    return {};
  };
  return {
    call,
    calls,
    hold() {
      gate = deferred<void>();
    },
    release() {
      gate?.resolve();
      gate = null;
    },
    set(next: Tool[]) {
      tools = next;
    },
  };
}

let handle: InfinibotAdapterHandle | null = null;
let client: Client | null = null;
afterEach(async () => {
  handle?.close();
  await client?.close();
  handle = null;
  client = null;
});

async function connect(h: InfinibotAdapterHandle) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await h.server.connect(a);
  const c = new Client({ name: "t", version: "1" }, { capabilities: {} });
  await c.connect(b);
  return c;
}

describe("deferred adapter (stdio fast start)", () => {
  it("answers initialize before the gateway returns any tools", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    gw.hold();
    handle = createInfinibotAdapterDeferred({ callGateway: gw.call, deferInitialLoad: true });
    const t0 = Date.now();
    client = await connect(handle);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(handle.loaded).toBe(false);
    gw.release();
    await handle.firstLoad;
    expect(handle.loaded).toBe(true);
  });

  it("serves the cached list instantly, then notifies list_changed when the live list differs", async () => {
    const gw = fakeGateway([{ name: "memory_search" }, { name: "kanban" }]);
    gw.hold();
    const writes: Array<{ names: string[]; changed: boolean }> = [];
    handle = createInfinibotAdapterDeferred({
      callGateway: gw.call,
      deferInitialLoad: true,
      includeExternalMcpTools: true,
      seed: { agentTools: [{ name: "memory_search" }], externalTools: [] },
      onToolsLoaded: (d) =>
        writes.push({ names: d.agentTools.map((t) => t.name), changed: d.changed }),
    });
    client = await connect(handle);
    const changed = deferred<void>();
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed.resolve());

    const first = await client.listTools();
    expect(first.tools.map((t) => t.name)).toEqual(["memory_search"]);

    gw.release();
    await changed.promise;
    const second = await client.listTools();
    expect(second.tools.map((t) => t.name).sort()).toEqual([
      "excalidraw_draw",
      "kanban",
      "memory_search",
    ]);
    expect(writes).toEqual([{ names: ["memory_search", "kanban"], changed: true }]);
  });

  it("does not re-fetch from the gateway on every tools/list", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    handle = createInfinibotAdapterDeferred({
      callGateway: gw.call,
      deferInitialLoad: true,
      listRefreshIntervalMs: 60_000,
    });
    client = await connect(handle);
    await handle.firstLoad;
    for (let i = 0; i < 5; i++) await client.listTools();
    expect(gw.calls.filter((m) => m === "agent.tools.list")).toHaveLength(1);
  });

  it("first run (no cache): tools/list waits for the first fetch", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    gw.hold();
    handle = createInfinibotAdapterDeferred({ callGateway: gw.call, deferInitialLoad: true });
    client = await connect(handle);
    const pending = client.listTools();
    setTimeout(() => gw.release(), 50);
    expect((await pending).tools.map((t) => t.name)).toEqual(["memory_search"]);
  });

  it("first run: tools/list returns what it has after the bounded wait", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    gw.hold();
    handle = createInfinibotAdapterDeferred({
      callGateway: gw.call,
      deferInitialLoad: true,
      firstListWaitMs: 50,
    });
    client = await connect(handle);
    expect((await client.listTools()).tools).toEqual([]);
    gw.release();
  });

  it("tools/call for a not-yet-loaded tool waits for the fetch instead of 'Unknown tool'", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    gw.hold();
    handle = createInfinibotAdapterDeferred({ callGateway: gw.call, deferInitialLoad: true });
    client = await connect(handle);
    const res = client.callTool({ name: "memory_search", arguments: {} });
    setTimeout(() => gw.release(), 50);
    const out = (await res) as { content: Array<{ text: string }>; isError?: boolean };
    expect(out.isError).toBe(false);
    expect(out.content[0].text).toBe("ran memory_search");
  });

  it("tools/call before load gives a clear 'still connecting' error after the bound", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    gw.hold();
    handle = createInfinibotAdapterDeferred({
      callGateway: gw.call,
      deferInitialLoad: true,
      unknownToolWaitMs: 50,
    });
    client = await connect(handle);
    const out = (await client.callTool({ name: "memory_search", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/still connecting/);
    gw.release();
    await handle.firstLoad;
    const unknown = (await client.callTool({ name: "nope", arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    expect(unknown.content[0].text).toBe("Unknown tool: nope");
  });

  it("external MCP tools are proxied through mcp.tools.invoke", async () => {
    const gw = fakeGateway([{ name: "memory_search" }]);
    handle = createInfinibotAdapterDeferred({
      callGateway: gw.call,
      deferInitialLoad: true,
      includeExternalMcpTools: true,
    });
    client = await connect(handle);
    const out = (await client.callTool({ name: "excalidraw_draw", arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    expect(out.content[0].text).toBe("drawn");
  });

  it("classic mode still blocks on (and throws from) the first fetch", async () => {
    const failing: GatewayCall = async () => {
      throw new Error("down");
    };
    await expect(createInfinibotAdapter({ callGateway: failing })).rejects.toThrow("down");
  });
});
