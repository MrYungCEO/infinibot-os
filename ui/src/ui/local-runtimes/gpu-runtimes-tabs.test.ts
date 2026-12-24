// Regression: the engine tab row inside the model picker's GPU panel used to
// squeeze every tab into an equal slice with text-overflow:ellipsis, so eight
// engines showed as "Ol…", "Ila…" (owner screenshot 2026-12-17).
import { describe, expect, it } from "vitest";
import { GpuRuntimes } from "./gpu-runtimes.js";

const css = String((GpuRuntimes as unknown as { styles: { cssText: string } }).styles.cssText);
const rule = (sel: string) => {
  const m = css.match(new RegExp(`${sel.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : "";
};

describe("gpu runtimes engine tabs", () => {
  it("scrolls sideways instead of squeezing tabs", () => {
    const eng = rule(".eng");
    expect(eng).toMatch(/overflow-x:\s*auto/);
    expect(eng).not.toMatch(/grid-auto-columns/);
  });
  it("keeps each tab's full name (no ellipsis, no shrink)", () => {
    expect(rule(".eng-name")).not.toMatch(/ellipsis/);
    const opt = rule(".eng-opt");
    expect(opt).toMatch(/flex:\s*1 0 auto/);
    expect(opt).not.toMatch(/overflow:\s*hidden/);
  });
});
