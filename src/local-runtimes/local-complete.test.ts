import { afterEach, describe, expect, it, vi } from "vitest";

const piComplete = vi.fn(async () => ({ role: "assistant", via: "pi" }));
const piSimple = vi.fn(async () => ({ role: "assistant", via: "pi" }));
const resolve = vi.fn();
const native = vi.fn(() => Promise.resolve({ result: async () => ({ via: "native" }) }));

vi.mock("@mariozechner/pi-ai", () => ({
  complete: piComplete,
  completeSimple: piSimple,
  streamSimple: vi.fn(),
}));
vi.mock("./runtime.js", () => ({ resolveLocalRunControls: resolve }));
vi.mock("./run-controls.js", () => ({ wrapStreamFnLocalControls: () => native }));

const { completeLocalAware, completeSimpleLocalAware } = await import("./local-complete.js");
const model = { id: "m", provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1" } as never;

describe("helper calls on local models", () => {
  afterEach(() => vi.clearAllMocks());

  it("go native on local Ollama, so the saved load profile doesn't reload the model", async () => {
    resolve.mockReturnValue({ spec: { kind: "ollama" }, nativeOllama: true });
    await expect(completeSimpleLocalAware(model, { messages: [] })).resolves.toEqual({
      via: "native",
    });
    expect(piSimple).not.toHaveBeenCalled();
  });

  it("stay on pi-ai for every other model", async () => {
    resolve.mockReturnValue(null);
    await completeLocalAware(model, { messages: [] });
    await completeSimpleLocalAware(model, { messages: [] });
    expect(piComplete).toHaveBeenCalledOnce();
    expect(piSimple).toHaveBeenCalledOnce();
    expect(native).not.toHaveBeenCalled();
  });

  it("stay on pi-ai for a systemd engine, and when native chat is off", async () => {
    resolve.mockReturnValue({ spec: { kind: "systemd" }, nativeOllama: true });
    await completeLocalAware(model, { messages: [] });
    resolve.mockReturnValue({ spec: { kind: "ollama" }, nativeOllama: false });
    await completeLocalAware(model, { messages: [] });
    expect(piComplete).toHaveBeenCalledTimes(2);
  });
});
