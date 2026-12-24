/** Stdio bridge ↔ gateway: reconnects on its own and re-sends calls safely. */
import { createServer } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

let capturedCall: ((m: string, p: unknown, o?: unknown) => Promise<unknown>) | null = null;
vi.mock("./infinibot-adapter.js", async (orig) => {
  const real = await orig<typeof import("./infinibot-adapter.js")>();
  return {
    ...real,
    createInfinibotAdapterDeferred: (o: any) => {
      capturedCall = o.callGateway;
      return {
        server: { connect: async () => undefined },
        refresh: async () => undefined,
        toolCount: 0,
        externalToolCount: 0,
        loaded: true,
        firstLoad: Promise.resolve(),
        close() {},
      };
    },
  };
});

const { runMcpServer } = await import("./server.js");
const { isReplaySafeCall } = await import("./infinibot-adapter.js");

type Req = { id: string; method: string; params: any };
type Gateway = { seen: Req[]; drop: () => void; close: () => Promise<void> };

async function gateway(
  port: number,
  onReq: (req: Req, reply: (body: object) => void) => void,
  auth?: (params: any) => boolean,
): Promise<Gateway> {
  const sockets = new Set<WebSocket>();
  const wss = new WebSocketServer({ port, host: "127.0.0.1" });
  const seen: Req[] = [];
  wss.on("connection", (s) => {
    sockets.add(s);
    s.send(JSON.stringify({ type: "event", event: "connect.challenge", payload: { nonce: "n" } }));
    s.on("message", (d) => {
      const req = JSON.parse(String(d)) as Req;
      const reply = (body: object) => s.send(JSON.stringify({ type: "res", id: req.id, ...body }));
      if (req.method === "connect") {
        if (auth && !auth(req.params)) {
          reply({ ok: false, error: { message: "unauthorized", details: { kind: "auth" } } });
          s.close();
        } else reply({ ok: true, payload: { type: "hello-ok" } });
        return;
      }
      seen.push(req);
      onReq(req, reply);
    });
  });
  await new Promise<void>((r) => wss.once("listening", r));
  const drop = () => sockets.forEach((s) => s.terminate());
  return { seen, drop, close: () => new Promise((r) => (drop(), wss.close(() => r()))) };
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function bridge(port: number, extra: object = {}) {
  const states: string[] = [];
  const dispatched: string[] = [];
  const h = await runMcpServer({
    gatewayUrl: `ws://127.0.0.1:${port}`,
    gatewayPassword: "old",
    onStatus: (s) => states.push(s),
    onDispatched: (id) => dispatched.push(id),
    ...extra,
  });
  cleanups.push(() => h.stop());
  await vi.waitFor(() => expect(states.at(-1)).toBe("connected"), 5_000);
  return { states, dispatched, call: capturedCall! };
}
const replay = (callId: string, safe: boolean) => ({ replay: { callId, replay: false, safe } });

test("reconnects without waiting for a call, and re-sends the one in flight", async () => {
  const port = await freePort();
  let answer = false;
  const gw = await gateway(port, (_r, reply) => answer && reply({ ok: true, payload: "done" }));
  cleanups.push(gw.close);
  const b = await bridge(port);
  const p = b.call("agent.tools.invoke", { tool: "message" }, replay("c1", false));
  await vi.waitFor(() => expect(gw.seen).toHaveLength(1));
  expect(b.dispatched).toEqual(["c1"]);
  answer = true;
  gw.drop();
  await expect(p).resolves.toBe("done");
  expect(gw.seen.map((r) => [r.params.callId, r.params.replay])).toEqual([
    ["c1", undefined],
    ["c1", true],
  ]);
  gw.drop();
  await vi.waitFor(() => expect(b.states.slice(-2)).toEqual(["reconnecting", "connected"]), 5_000);
}, 15_000);

test("after a gateway restart only harmless calls run again", async () => {
  const port = await freePort();
  const first = await gateway(port, () => undefined);
  const b = await bridge(port);
  const unsafe = b.call("agent.tools.invoke", { tool: "message" }, replay("u", false));
  const safe = b.call("agent.tools.invoke", { tool: "subagents_list" }, replay("s", true));
  unsafe.catch(() => undefined);
  await vi.waitFor(() => expect(first.seen).toHaveLength(2));
  await first.close();
  const second = await gateway(port, (r, reply) =>
    reply(
      r.params.replay
        ? { ok: false, error: { code: "REPLAY_UNKNOWN", message: "?" } }
        : { ok: true, payload: "ran" },
    ),
  );
  cleanups.push(second.close);
  await expect(safe).resolves.toBe("ran");
  await expect(unsafe).rejects.toThrow(/may or may not have gone through/);
  expect(second.seen.filter((r) => r.params.callId === "u")).toHaveLength(1);
}, 20_000);

test("picks up a changed gateway password", async () => {
  const port = await freePort();
  const gw = await gateway(
    port,
    () => undefined,
    (p) => p.auth?.password === "new",
  );
  cleanups.push(gw.close);
  const b = await bridge(port, { refreshCredential: async () => ({ password: "new" }) });
  expect(b.states).toEqual(["reconnecting", "connected"]);
}, 15_000);

test("isReplaySafeCall goes by action, then by name", () => {
  expect(isReplaySafeCall("subagents_list", {})).toBe(true);
  expect(isReplaySafeCall("kanban", { action: "list" })).toBe(true);
  expect(isReplaySafeCall("kanban", { action: "create" })).toBe(false);
  expect(isReplaySafeCall("message", {})).toBe(false);
  expect(isReplaySafeCall("telegram_send", {})).toBe(false);
  expect(isReplaySafeCall("subagent_message", {})).toBe(false);
  expect(isReplaySafeCall("claude_coder", {})).toBe(false);
});
