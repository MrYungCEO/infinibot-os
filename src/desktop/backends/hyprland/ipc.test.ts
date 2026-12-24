import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OLD = "aaaa_1700000000_1";
const NEW = "bbbb_1800000000_2";

type Call = { args: string[]; env: NodeJS.ProcessEnv };
const calls: Call[] = [];
let instancesStdout = "[]";

vi.mock("node:child_process", () => ({
  spawn: vi.fn((_cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
    const env = opts.env ?? process.env;
    calls.push({ args, env });
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: () => void;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      let out = "";
      let code = 0;
      if (args.includes("instances")) out = instancesStdout;
      else if (env.HYPRLAND_INSTANCE_SIGNATURE !== NEW) {
        code = 4;
        out = `Couldn't connect to /run/user/1000/hypr/${env.HYPRLAND_INSTANCE_SIGNATURE}/.socket.sock. (4)`;
      } else if (args.includes("clients")) out = '[{"address":"0x1","class":"google-chrome"}]';
      else if (args.includes("misc")) out = "unknown request";
      child.stdout.emit("data", Buffer.from(out));
      child.emit("close", code);
    });
    return child;
  }),
}));

const { listClients } = await import("./ipc.js");

describe("hyprctl per-call instance rediscovery", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    calls.length = 0;
    process.env.XDG_RUNTIME_DIR = "/run/user/1000";
    process.env.HYPRLAND_INSTANCE_SIGNATURE = OLD;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("ignores the stale startup signature and queries the live instance", async () => {
    instancesStdout = JSON.stringify([
      { instance: NEW, time: 1800000000, pid: process.pid, wl_socket: "wayland-1" },
    ]);
    const clients = await listClients();
    expect(clients).toHaveLength(1);
    const clientsCall = calls.find((call) => call.args.includes("clients"));
    expect(clientsCall?.env.HYPRLAND_INSTANCE_SIGNATURE).toBe(NEW);
    expect(clientsCall?.env.WAYLAND_DISPLAY).toBe("wayland-1");
  });

  it("rejects with an actionable error instead of reporting zero windows", async () => {
    instancesStdout = "[]";
    await expect(listClients()).rejects.toThrow(/stale Hyprland session.*Is Hyprland running\?/);
    expect(calls.some((call) => call.args.includes("clients"))).toBe(false);
  });
});
