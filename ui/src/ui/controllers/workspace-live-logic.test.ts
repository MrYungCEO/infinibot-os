import { describe, expect, it, vi } from "vitest";

import { createDebouncer, fileChangeFromTool, previewNeedsReload, shortFile } from "./workspace-live-logic";

describe("workspace live logic", () => {
  it("detects file-writing tools only", () => {
    expect(fileChangeFromTool("edit", { path: "/w/index.html" })).toBe("/w/index.html");
    expect(fileChangeFromTool("write", '{"file_path":"a.css"}')).toBe("a.css");
    expect(fileChangeFromTool("read", { path: "a" })).toBeNull();
    expect(fileChangeFromTool("exec", { command: "ls" })).toBeNull();
  });

  it("HMR dev servers skip the iframe reload, static ones do not", () => {
    expect(previewNeedsReload({ status: "ready" }, "vite")).toBe(false);
    expect(previewNeedsReload({ status: "ready" }, "static")).toBe(true);
    expect(previewNeedsReload(null, "vite")).toBe(true);
  });

  it("debounces a burst of edits into one refresh", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const d = createDebouncer(500, run);
    d.push("a.js");
    vi.advanceTimersByTime(300);
    d.push("b.js");
    vi.advanceTimersByTime(499);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(["a.js", "b.js"]);
    vi.useRealTimers();
  });

  it("shortens paths against the workspace root", () => {
    expect(shortFile("/w/proj/src/car.js", "/w/proj")).toBe("src/car.js");
  });
});
