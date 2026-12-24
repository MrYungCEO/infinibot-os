import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  coalesceKey,
  invalidateCoalesced,
  resetCoalesceCache,
  runCoalesced,
} from "./read-coalesce.js";

describe("read-coalesce", () => {
  beforeEach(() => resetCoalesceCache());

  it("only keys whitelisted, non-forced, non-workspace-user calls", () => {
    expect(coalesceKey("node.list", {}, {})).toBeTruthy();
    expect(coalesceKey("chat.send", {}, {})).toBeNull();
    expect(coalesceKey("node.list", {}, { access: { userId: "u" } })).toBeNull();
    expect(coalesceKey("solatrix.wallets.balances", { force: true }, {})).toBeNull();
  });

  it("separates callers by identity and params", () => {
    const a = coalesceKey("nav.sidebar.get", {}, { authUser: "a" });
    const b = coalesceKey("nav.sidebar.get", {}, { authUser: "b" });
    const c = coalesceKey("nav.sidebar.get", { x: 1 }, { authUser: "a" });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("shares one in-flight run between concurrent identical calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const handler = vi.fn(async (respond: (ok: boolean, p?: unknown) => void) => {
      await gate;
      respond(true, { n: 1 });
    });
    const r1 = vi.fn();
    const r2 = vi.fn();
    const p1 = runCoalesced("k", "node.list", r1, handler);
    const p2 = runCoalesced("k", "node.list", r2, handler);
    release();
    await Promise.all([p1, p2]);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(r1).toHaveBeenCalledWith(true, { n: 1 }, undefined, undefined);
    expect(r2).toHaveBeenCalledWith(true, { n: 1 }, undefined, undefined);
  });

  it("reuses a success within TTL, refreshes after it, never caches errors", async () => {
    let t = 0;
    const now = () => t;
    const ok = vi.fn(async (respond: (ok: boolean, p?: unknown) => void) => respond(true, t));
    await runCoalesced("k", "node.list", vi.fn(), ok, now);
    t = 1500;
    await runCoalesced("k", "node.list", vi.fn(), ok, now);
    expect(ok).toHaveBeenCalledTimes(1);
    t = 2500;
    await runCoalesced("k", "node.list", vi.fn(), ok, now);
    expect(ok).toHaveBeenCalledTimes(2);

    const bad = vi.fn(async (respond: (ok: boolean, p?: unknown, e?: unknown) => void) =>
      respond(false, undefined, { code: "X" }),
    );
    await runCoalesced("e", "node.list", vi.fn(), bad, now);
    await runCoalesced("e", "node.list", vi.fn(), bad, now);
    expect(bad).toHaveBeenCalledTimes(2);
  });

  it("a write drops the cached read it changes, and nothing else", async () => {
    const read = vi.fn(async (respond: (ok: boolean, p?: unknown) => void) => respond(true, 1));
    const mode = coalesceKey("ui.mode.get", {}, {})!;
    const nodes = coalesceKey("node.list", {}, {})!;
    await runCoalesced(mode, "ui.mode.get", vi.fn(), read);
    await runCoalesced(nodes, "node.list", vi.fn(), read);
    invalidateCoalesced("ui.mode.set");
    await runCoalesced(mode, "ui.mode.get", vi.fn(), read);
    await runCoalesced(nodes, "node.list", vi.fn(), read);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("answers joined callers when the handler throws", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const boom = async () => {
      await gate;
      throw new Error("boom");
    };
    const r2 = vi.fn();
    const p1 = runCoalesced("k", "node.list", vi.fn(), boom);
    const p2 = runCoalesced("k", "node.list", r2, boom);
    release();
    await expect(p1).rejects.toThrow("boom");
    await p2;
    expect(r2).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: "UNAVAILABLE" }),
    );
  });
});
