import { chmodSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { checkCliInstalled, clearCliInstallCache } from "./bin-detect.js";

let dir: string | null = null;
afterEach(() => {
  clearCliInstallCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("checkCliInstalled cache", () => {
  it("runs `--version` once per TTL instead of on every poll", () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "ib-clicache-"));
    const counter = path.join(dir, "calls");
    writeFileSync(counter, "");
    const bin = path.join(dir, "fakecli");
    writeFileSync(bin, `#!/bin/sh\necho x >> "${counter}"\necho "fakecli 1.2.3"\n`);
    chmodSync(bin, 0o755);
    for (let i = 0; i < 200; i++) {
      const st = checkCliInstalled(bin, "install fakecli");
      expect(st.installed).toBe(true);
      expect(st.version).toBe("fakecli 1.2.3");
    }
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1);
    clearCliInstallCache();
    checkCliInstalled(bin, "install fakecli");
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("callers cannot mutate the cached status", () => {
    const a = checkCliInstalled("definitely-not-a-real-cli-xyz", "hint");
    expect(a.installed).toBe(false);
    (a as { installed: boolean }).installed = true;
    expect(checkCliInstalled("definitely-not-a-real-cli-xyz", "hint").installed).toBe(false);
  });
});
