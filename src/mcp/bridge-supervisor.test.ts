import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BRIDGE_SESSION_FILE_ENV,
  CALL_ID_META,
  CALL_REPLAY_META,
  pickCrashReason,
  runBridgeSupervisor,
  type BridgeStatusFile,
  type BridgeSupervisor,
} from "./bridge-supervisor.js";

type Msg = { id?: string | number; method?: string; params?: any; result?: any; error?: any };

/** A scripted bridge child: answers the handshake and tools/list, records the rest. */
class FakeBridge extends EventEmitter {
  static nextPid = 900_000;
  pid = FakeBridge.nextPid++;
  got: Msg[] = [];
  stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  stdin = Object.assign(new EventEmitter(), {
    destroyed: false,
    write: (line: string) => this.onLine(JSON.parse(line) as Msg),
    end() {},
  });
  constructor(readonly tools: string[] = ["kanban"]) {
    super();
  }
  say(msg: Msg) {
    this.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  }
  onLine(msg: Msg) {
    this.got.push(msg);
    if (msg.method === "initialize")
      this.say({ id: msg.id, result: { serverInfo: { name: "x" } } });
    if (msg.method === "tools/list")
      this.say({ id: msg.id, result: { tools: this.tools.map((name) => ({ name })) } });
  }
  calls() {
    return this.got.filter((m) => m.method === "tools/call");
  }
  kill(signal = "SIGTERM") {
    queueMicrotask(() => this.emit("exit", null, signal));
    return true;
  }
}

let dir: string;
let sup: BridgeSupervisor | null = null;
let out: Msg[];
let bridges: FakeBridge[];
let stdin: EventEmitter;

function start(spawnBridge?: () => FakeBridge) {
  out = [];
  bridges = [];
  stdin = new EventEmitter();
  sup = runBridgeSupervisor({
    defaultBridgeEntry: "/nope/mcp-bridge.js",
    env: { [BRIDGE_SESSION_FILE_ENV]: path.join(dir, "bridge.json") },
    stdin: stdin as never,
    stdout: { write: (l: string) => out.push(JSON.parse(l) as Msg) },
    stderr: { write: () => undefined },
    lifeline: false,
    spawnBridge: (() => {
      const b = spawnBridge?.() ?? new FakeBridge();
      bridges.push(b);
      return b;
    }) as never,
    initFallbackMs: 40,
    downCallWaitMs: 80,
    minBackoffMs: 5,
    maxBackoffMs: 10,
    resetPollMs: 10,
  });
}
const send = (msg: Msg) => stdin.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const handshake = () => {
  send({ id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  send({ method: "notifications/initialized" });
};
const answer = (id: number) => out.find((m) => m.id === id && !m.method);
const listChanged = () => out.filter((m) => m.method === "notifications/tools/list_changed").length;
const status = () =>
  JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")) as BridgeStatusFile;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-sup-"));
});
afterEach(async () => {
  await sup?.stop();
  sup = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("bridge supervisor", () => {
  it("passes a normal session straight through", () => {
    start();
    handshake();
    expect(answer(0)?.result.serverInfo.name).toBe("x");
    send({ id: 1, method: "tools/list" });
    expect(answer(1)?.result.tools).toEqual([{ name: "kanban" }]);
    expect(status().tools).toBe(1);
    expect(listChanged()).toBe(0);
  });

  it("restarts a killed bridge, replays the handshake and the call in flight", async () => {
    start();
    handshake();
    send({ id: 5, method: "tools/call", params: { name: "kanban", arguments: {} } });
    const first = bridges[0]!.calls()[0]!;
    const callId = first.params._meta[CALL_ID_META];
    expect(first.params._meta[CALL_REPLAY_META]).toBeUndefined();
    bridges[0]!.emit("message", { type: "dispatched", callId });
    bridges[0]!.emit("exit", null, "SIGKILL");

    await vi.waitFor(() => expect(bridges[1]?.calls().length).toBe(1));
    expect(bridges[1]!.got.map((m) => m.method).slice(0, 2)).toEqual([
      "initialize",
      "notifications/initialized",
    ]);
    expect(bridges[1]!.calls()[0]!.params._meta).toEqual({
      [CALL_ID_META]: callId,
      [CALL_REPLAY_META]: true,
    });
    bridges[1]!.say({ id: 5, result: { content: [] } });
    expect(answer(5)?.result).toEqual({ content: [] });
    expect(listChanged()).toBe(1);
    expect(out.filter((m) => m.id === 0)).toHaveLength(1);
  });

  it("does not flag a replay when the call never reached the gateway", async () => {
    start();
    handshake();
    send({ id: 5, method: "tools/call", params: { name: "message", arguments: {} } });
    bridges[0]!.emit("exit", 1, null);
    await vi.waitFor(() => expect(bridges[1]?.calls().length).toBe(1));
    expect(bridges[1]!.calls()[0]!.params._meta[CALL_REPLAY_META]).toBeUndefined();
  });

  it("keeps the client alive while the bridge can't start, then recovers", async () => {
    fs.writeFileSync(path.join(dir, "tools.json"), '{"tools":[{"name":"cached"}]}');
    let broken = true;
    start(() => {
      const b = new FakeBridge();
      if (broken) {
        b.onLine = () => undefined;
        setTimeout(() => {
          b.stderr.emit("data", "ReferenceError: Cannot access 'X' before initialization\n at y\n");
          b.emit("exit", 1, null);
        }, 1);
      }
      return b;
    });
    handshake();
    send({ id: 1, method: "tools/list" });
    send({ id: 2, method: "tools/call", params: { name: "cached" } });
    await vi.waitFor(() => expect(answer(0)?.result.capabilities.tools.listChanged).toBe(true));
    await vi.waitFor(() => expect(answer(1)?.result.tools).toEqual([{ name: "cached" }]));
    await vi.waitFor(() => expect(answer(2)?.result.isError).toBe(true));
    expect(answer(2)!.result.content[0].text).toContain("Cannot access 'X'");
    expect(status().state).toBe("down");
    broken = false;
    await vi.waitFor(() => expect(listChanged()).toBeGreaterThan(0));
    send({ id: 3, method: "tools/list" });
    expect(answer(3)?.result.tools).toEqual([{ name: "kanban" }]);
  });

  it("restarts in place when the session file gets a new reset nonce", async () => {
    const file = path.join(dir, "bridge.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1 }));
    start();
    handshake();
    fs.writeFileSync(file, JSON.stringify({ version: 1, resetNonce: "n1", env: { A: "1" } }));
    await vi.waitFor(() => expect(bridges).toHaveLength(2));
    expect(status().resetNonce).toBe("n1");
    expect(listChanged()).toBe(1);
    await new Promise((r) => setTimeout(r, 40));
    expect(bridges).toHaveLength(2);
  });

  it("records gateway health from the bridge", () => {
    start();
    bridges[0]!.emit("message", { type: "status", state: "connected" });
    expect(status()).toMatchObject({ state: "connected", lastError: null });
    bridges[0]!.emit("message", { type: "status", state: "reconnecting", error: "closed (1012)" });
    expect(status()).toMatchObject({ state: "reconnecting", lastError: "closed (1012)" });
  });

  it("names the error in a crash dump", () => {
    expect(pickCrashReason("file:///a.js:3\nfoo\nTypeError: bad\n    at b\n\nNode.js v22\n")).toBe(
      "TypeError: bad",
    );
    expect(pickCrashReason("")).toBeNull();
  });
});

describe("mcp-bridge entry", () => {
  // Regression: an import cycle through channels/registry.ts killed the bridge
  // on start ("Cannot access 'CHAT_CHANNEL_ORDER' before initialization").
  it("loads as its own process", () => {
    const repo = fileURLToPath(new URL("../..", import.meta.url));
    const res = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(repo, "src/cli/mcp-bridge.ts"), "--check"],
      { cwd: repo, encoding: "utf8", timeout: 60_000 },
    );
    expect(res.stderr).not.toMatch(/before initialization/);
    expect(res.status).toBe(0);
  }, 70_000);
});
