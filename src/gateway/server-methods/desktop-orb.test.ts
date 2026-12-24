import { afterEach, describe, expect, it, vi } from "vitest";
import { __setDesktopOrbControllerForTest, desktopOrbHandlers } from "./desktop-orb.js";

type Ctl = Parameters<typeof __setDesktopOrbControllerForTest>[0];

function fakeController(over: Record<string, unknown> = {}) {
  const status = {
    settings: { enabled: true, lassoEnabled: true },
    platform: "hyprland",
    binds: {},
    shellRunning: false,
    deps: {},
  };
  return {
    getDesktopOrbStatus: vi.fn(async () => status),
    updateDesktopOrbSettings: vi.fn(async (p: unknown) => ({ ...status, patched: p })),
    shellRequest: vi.fn(async (cmd: string) => ({ ok: true, op: cmd })),
    ...over,
  } as unknown as Ctl;
}

async function call(method: string, params?: unknown) {
  let out: { ok: boolean; payload?: unknown; error?: { code: string; message: string } } = {
    ok: false,
  };
  await desktopOrbHandlers[method]({
    params,
    respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) =>
      (out = { ok, payload, error }),
  } as never);
  return out;
}

describe("desktopOrb.* RPCs", () => {
  afterEach(() => __setDesktopOrbControllerForTest(null));

  it("status passes through", async () => {
    __setDesktopOrbControllerForTest(fakeController());
    const r = await call("desktopOrb.status");
    expect(r.ok).toBe(true);
    expect((r.payload as { platform: string }).platform).toBe("hyprland");
  });
  it("settings.set accepts {patch} and maps validation errors to INVALID_REQUEST", async () => {
    const ctl = fakeController();
    __setDesktopOrbControllerForTest(ctl);
    expect((await call("desktopOrb.settings.set", { patch: { enabled: true } })).ok).toBe(true);
    expect(
      (ctl as unknown as { updateDesktopOrbSettings: ReturnType<typeof vi.fn> })
        .updateDesktopOrbSettings,
    ).toHaveBeenCalledWith({ enabled: true });
    __setDesktopOrbControllerForTest(
      fakeController({
        updateDesktopOrbSettings: vi.fn(async () => {
          throw new Error("bad hotkey");
        }),
      }),
    );
    const bad = await call("desktopOrb.settings.set", { patch: { hotkey: "x" } });
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe("INVALID_REQUEST");
  });
  it("open + lasso call the shell only when enabled on Hyprland", async () => {
    const ctl = fakeController();
    __setDesktopOrbControllerForTest(ctl);
    expect((await call("desktopOrb.open", { action: "show" })).payload).toEqual({
      ok: true,
      op: "show",
    });
    expect((await call("desktopOrb.open", { action: "weird" })).payload).toEqual({
      ok: true,
      op: "toggle",
    });
    expect((await call("desktopOrb.lasso")).payload).toEqual({ ok: true, op: "lasso" });

    __setDesktopOrbControllerForTest(
      fakeController({
        getDesktopOrbStatus: vi.fn(async () => ({
          settings: { enabled: false },
          platform: "hyprland",
        })),
      }),
    );
    expect((await call("desktopOrb.open")).error?.code).toBe("FAILED_PRECONDITION");
    __setDesktopOrbControllerForTest(
      fakeController({
        getDesktopOrbStatus: vi.fn(async () => ({
          settings: { enabled: true, lassoEnabled: true },
          platform: "unsupported",
          reason: "no Hyprland",
        })),
      }),
    );
    expect((await call("desktopOrb.lasso")).error).toEqual({
      code: "UNAVAILABLE",
      message: "no Hyprland",
    });
  });
});
