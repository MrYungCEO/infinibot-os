import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readLoggingConfig, resetLoggingConfigCacheForTest } from "./config.js";
import { getConsoleSettings } from "./console.js";

describe("logging config cache (event-loop + recursion fix)", () => {
  let dir: string;
  let cfgPath: string;
  const prev = process.env.INFINIBOT_CONFIG_PATH;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "logcfg-"));
    cfgPath = path.join(dir, "infinibot.json");
    // Big config with NO logging key — the live default that used to trigger
    // a full file read + parse (and a loadConfig()) on every log line.
    const big = { agents: { list: Array.from({ length: 400 }, (_, i) => ({ id: `a${i}` })) } };
    fs.writeFileSync(cfgPath, JSON.stringify(big));
    process.env.INFINIBOT_CONFIG_PATH = cfgPath;
    resetLoggingConfigCacheForTest();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (prev === undefined) delete process.env.INFINIBOT_CONFIG_PATH;
    else process.env.INFINIBOT_CONFIG_PATH = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads the config file once for many log-setting lookups", () => {
    const spy = vi.spyOn(fs, "readFileSync");
    for (let i = 0; i < 200; i++) {
      readLoggingConfig();
      getConsoleSettings();
    }
    const reads = spy.mock.calls.filter((c) => String(c[0]) === cfgPath).length;
    expect(reads).toBe(1);
  });

  it("picks up a changed logging section when the file changes", () => {
    expect(readLoggingConfig()).toBeUndefined();
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ logging: { level: "debug", consoleLevel: "warn" } }),
    );
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(cfgPath, future, future);
    expect(readLoggingConfig()?.level).toBe("debug");
  });
});
