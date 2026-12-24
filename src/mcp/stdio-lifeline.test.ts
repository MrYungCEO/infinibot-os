import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import { installStdioLifeline } from "./stdio-lifeline.js";

function setup(opts: { ppid?: number; alive?: boolean } = {}) {
  const stdin = new EventEmitter();
  const stdout = new EventEmitter();
  let ppid = opts.ppid ?? 4242;
  let alive = opts.alive ?? true;
  let tick: (() => void) | null = null;
  const stop = vi.fn(async () => {});
  const exit = vi.fn();
  const onExit = vi.fn();
  const lifeline = installStdioLifeline({
    stop,
    exit,
    onExit,
    stdin,
    stdout,
    getPpid: () => ppid,
    isAlive: () => alive,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
  });
  return {
    stdin,
    stdout,
    stop,
    exit,
    onExit,
    lifeline,
    tick: () => tick?.(),
    hasTimer: () => tick !== null,
    setPpid: (p: number) => {
      ppid = p;
    },
    setAlive: (a: boolean) => {
      alive = a;
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("installStdioLifeline", () => {
  it("does nothing while the client is alive", async () => {
    const t = setup();
    t.tick();
    t.tick();
    await flush();
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.exit).not.toHaveBeenCalled();
  });

  it.each(["end", "close", "error"] as const)("stops and exits 0 on stdin %s", async (ev) => {
    const t = setup();
    t.stdin.emit(ev, new Error("x"));
    await flush();
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(t.exit).toHaveBeenCalledWith(0);
    expect(t.onExit).toHaveBeenCalledWith(`stdin-${ev}`);
    expect(t.hasTimer()).toBe(false);
  });

  it("exits on stdout EPIPE but ignores other stdout errors", async () => {
    const t = setup();
    t.stdout.emit("error", Object.assign(new Error("other"), { code: "EIO" }));
    await flush();
    expect(t.exit).not.toHaveBeenCalled();
    t.stdout.emit("error", Object.assign(new Error("pipe"), { code: "EPIPE" }));
    await flush();
    expect(t.exit).toHaveBeenCalledWith(0);
    expect(t.onExit).toHaveBeenCalledWith("stdout-epipe");
  });

  it("exits when the parent pid changes (reparented to init / systemd)", async () => {
    const t = setup();
    t.setPpid(1);
    t.tick();
    await flush();
    expect(t.exit).toHaveBeenCalledWith(0);
    expect(t.onExit).toHaveBeenCalledWith("parent-gone");
  });

  it("exits when the original parent no longer exists (ESRCH)", async () => {
    const t = setup();
    t.setAlive(false);
    t.tick();
    await flush();
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(t.exit).toHaveBeenCalledWith(0);
  });

  it("only shuts down once when several triggers fire", async () => {
    const t = setup();
    t.stdin.emit("end");
    t.stdin.emit("close");
    t.setAlive(false);
    t.lifeline.check();
    await flush();
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(t.exit).toHaveBeenCalledTimes(1);
  });

  it("does not poll when started already orphaned (ppid <= 1)", () => {
    const t = setup({ ppid: 1 });
    expect(t.hasTimer()).toBe(false);
  });

  it("still exits when stop() hangs", async () => {
    vi.useFakeTimers();
    try {
      const stdin = new EventEmitter();
      const exit = vi.fn();
      installStdioLifeline({
        stop: () => new Promise<void>(() => {}),
        exit,
        stdin,
        stdout: new EventEmitter(),
        getPpid: () => 99,
        isAlive: () => true,
        setInterval: () => 1,
        clearInterval: () => {},
        stopTimeoutMs: 500,
      });
      stdin.emit("end");
      await vi.advanceTimersByTimeAsync(600);
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
