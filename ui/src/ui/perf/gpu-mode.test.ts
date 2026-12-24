import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeLocalLlm,
  getGpuModeState,
  normalizeLocalLlmActivity,
  onGpuModeChange,
  overrideAutoGpuMode,
  readGpuModePref,
  resetGpuModeForTest,
  resolveGpuMode,
  setGpuModePref,
  setLocalLlmActivity,
} from "./gpu-mode";

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe("resolveGpuMode", () => {
  it("auto → low while a local runtime is active", () => {
    expect(resolveGpuMode({ pref: "auto", localLlmActive: true })).toEqual({
      mode: "low",
      reason: "local-llm",
      overridden: false,
    });
  });

  it("auto → full when nothing local runs on a capable device", () => {
    expect(resolveGpuMode({ pref: "auto", localLlmActive: false }).mode).toBe("full");
  });

  it("auto → low on a weak device", () => {
    expect(resolveGpuMode({ pref: "auto", localLlmActive: false, lowPowerDevice: true })).toMatchObject({
      mode: "low",
      reason: "device",
    });
  });

  it("the chip override wins only while auto + local LLM", () => {
    expect(resolveGpuMode({ pref: "auto", localLlmActive: true, override: "full" })).toEqual({
      mode: "full",
      reason: "override",
      overridden: true,
    });
    expect(resolveGpuMode({ pref: "auto", localLlmActive: false, override: "full" }).reason).toBe("default");
  });

  it("explicit choices ignore the local runtime", () => {
    for (const pref of ["full", "low", "none"] as const) {
      expect(resolveGpuMode({ pref, localLlmActive: true, override: "full" })).toEqual({
        mode: pref,
        reason: "user",
        overridden: false,
      });
    }
  });
});

describe("normalizeLocalLlmActivity / describeLocalLlm", () => {
  it("rejects junk and keeps runtime labels", () => {
    expect(normalizeLocalLlmActivity(null)).toBeNull();
    expect(normalizeLocalLlmActivity({ runtimes: [] })).toBeNull();
    const a = normalizeLocalLlmActivity({
      active: true,
      runtimes: [{ id: "llamacpp-worker", label: "llama.cpp (:8091)", state: "active" }],
      checkedAt: 5,
    });
    expect(a?.active).toBe(true);
    expect(describeLocalLlm(a)).toBe("llama.cpp (:8091)");
    expect(describeLocalLlm({ active: true, runtimes: [{ id: "a", label: "a", state: "x" }, { id: "b", label: "b", state: "x" }] })).toBe(
      "2 local models",
    );
  });
});

describe("live state (auto follows the gateway)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memStorage());
    vi.stubGlobal("sessionStorage", memStorage());
    resetGpuModeForTest();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetGpuModeForTest();
  });

  it("switches auto to low when a runtime becomes active and back when it stops", () => {
    const seen: string[] = [];
    onGpuModeChange((s) => seen.push(`${s.mode}/${s.reason}`));
    expect(getGpuModeState().mode).toBe("full");
    setLocalLlmActivity({ active: true, runtimes: [{ id: "llamacpp-worker", label: "llama.cpp", state: "active" }] });
    expect(getGpuModeState()).toMatchObject({ mode: "low", reason: "local-llm" });
    setLocalLlmActivity({ active: false, runtimes: [] });
    expect(getGpuModeState().mode).toBe("full");
    expect(seen).toEqual(["low/local-llm", "full/default"]);
  });

  it("override lasts until the local model stops", () => {
    setLocalLlmActivity({ active: true, runtimes: [] });
    overrideAutoGpuMode("full");
    expect(getGpuModeState()).toMatchObject({ mode: "full", reason: "override" });
    setLocalLlmActivity({ active: false, runtimes: [] });
    setLocalLlmActivity({ active: true, runtimes: [] });
    expect(getGpuModeState()).toMatchObject({ mode: "low", reason: "local-llm" });
  });

  it("persists the preference and migrates the legacy perfMode switch", () => {
    localStorage.setItem("infinibot:perfMode", "on");
    expect(readGpuModePref()).toBe("low");
    setGpuModePref("none");
    expect(readGpuModePref()).toBe("none");
    expect(localStorage.getItem("infinibot:perfMode")).toBeNull();
    resetGpuModeForTest();
    expect(getGpuModeState()).toMatchObject({ pref: "none", mode: "none", reason: "user" });
  });

  it("boots into low from a fresh cached activity (no full-mode flash on reload)", () => {
    setLocalLlmActivity({ active: true, runtimes: [] });
    resetGpuModeForTest();
    expect(getGpuModeState()).toMatchObject({ mode: "low", reason: "local-llm" });
  });
});
