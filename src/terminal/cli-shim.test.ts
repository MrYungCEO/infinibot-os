import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildCliShim, resetInfinibotCliShimCache, withInfinibotCliOnPath } from "./cli-shim.js";

describe("infinibot CLI shim", () => {
  const prev = process.env.INFINIBOT_STATE_DIR;
  afterEach(() => {
    resetInfinibotCliShimCache();
    if (prev === undefined) delete process.env.INFINIBOT_STATE_DIR;
    else process.env.INFINIBOT_STATE_DIR = prev;
  });

  it("runs the gateway's own build (posix + electron)", () => {
    const shim = buildCliShim({
      execPath: "/opt/InfiniBot/infinibot",
      entry: "/opt/InfiniBot/resources/app/dist/entry.js",
      electron: true,
      platform: "linux",
    });
    expect(shim.file).toBe("infinibot");
    expect(shim.body).toContain("ELECTRON_RUN_AS_NODE=1");
    expect(shim.body).toContain(
      `exec '/opt/InfiniBot/infinibot' '/opt/InfiniBot/resources/app/dist/entry.js' "$@"`,
    );
    const win = buildCliShim({
      execPath: "C:\\IB\\node.exe",
      entry: "C:\\IB\\entry.js",
      electron: false,
      platform: "win32",
    });
    expect(win.file).toBe("infinibot.cmd");
    expect(win.body).toContain('"C:\\IB\\node.exe" "C:\\IB\\entry.js" %*');
  });

  it("puts a shim on PATH for terminals when `infinibot` isn't installed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-shim-"));
    process.env.INFINIBOT_STATE_DIR = dir;
    process.env.INFINIBOT_CLI_SHIM_TEST = "1";
    const env = withInfinibotCliOnPath({ PATH: "/usr/bin:/bin" });
    const shimDir = path.join(dir, "bin");
    expect(env.PATH.split(path.delimiter)[0]).toBe(shimDir);
    expect(
      fs.existsSync(
        path.join(shimDir, process.platform === "win32" ? "infinibot.cmd" : "infinibot"),
      ),
    ).toBe(true);
    delete process.env.INFINIBOT_CLI_SHIM_TEST;
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
