import { describe, expect, it } from "vitest";

import { getCoderEntry } from "./catalog.js";
import {
  coderHealth,
  compareVersions,
  isOlder,
  parseVersion,
  planUpdates,
  runSelfTest,
  selfTestArgs,
  updateRoute,
} from "./maintenance.js";

describe("versions", () => {
  it("parses CLI version outputs", () => {
    expect(parseVersion("2.1.319 (Claude Code)")).toBe("2.1.319");
    expect(parseVersion("codex-cli 0.160.0")).toBe("0.160.0");
    expect(parseVersion("grok 1.0.70 (f50904eaee6c)")).toBe("1.0.70");
    expect(parseVersion("v1.2")).toBe("1.2.0");
    expect(parseVersion("1.0.0-beta.2")).toBe("1.0.0-beta.2");
    expect(parseVersion("nope")).toBeUndefined();
  });
  it("compares numerically, pre-release before release", () => {
    expect(compareVersions("0.160.0", "0.167.0")).toBeLessThan(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBeLessThan(0);
    expect(isOlder("codex-cli 0.160.0", "0.167.0")).toBe(true);
    expect(isOlder("2.1.319 (Claude Code)", "2.1.319")).toBe(false);
    // a newer local build is never "outdated"
    expect(isOlder("2.2.0", "2.1.319")).toBe(false);
  });
});

describe("health + update route", () => {
  it("detects broken and outdated installs", () => {
    expect(coderHealth({ installed: false }).health).toBe("not-installed");
    expect(coderHealth({ installed: true, error: "Error: Cannot find module" }).health).toBe(
      "broken",
    );
    expect(coderHealth({ installed: true, version: "1", updateAvailable: true }).health).toBe(
      "outdated",
    );
    expect(coderHealth({ installed: true, version: "1" }).health).toBe("ok");
  });
  it("picks managed reinstall, the CLI's own updater, or a managed copy", () => {
    const claude = getCoderEntry("claude-code")!;
    const codex = getCoderEntry("codex")!;
    expect(updateRoute(claude, { managed: true, installed: true })).toEqual({
      route: "managed",
      action: "update",
    });
    expect(updateRoute(claude, { managed: false, installed: true })).toEqual({
      route: "self",
      action: "self-update",
    });
    expect(updateRoute(codex, { managed: false, installed: true })).toEqual({
      route: "managed-install",
      action: "install",
    });
  });
  it("plans update-all, with repair for broken when asked", () => {
    const plan = planUpdates(
      [
        {
          id: "codex",
          installed: true,
          managed: false,
          version: "0.160.0",
          latestVersion: "0.167.0",
          updateAvailable: true,
        },
        {
          id: "claude-code",
          installed: true,
          managed: false,
          version: "2.1.319",
          latestVersion: "2.1.319",
          updateAvailable: false,
        },
        { id: "gemini", installed: true, managed: true, health: "broken" },
        { id: "opencode", installed: false, managed: false, updateAvailable: true },
      ],
      { includeBroken: true },
    );
    expect(plan.map((p) => `${p.id}:${p.action}`)).toEqual(["codex:install", "gemini:repair"]);
  });
});

describe("self-test", () => {
  it("has a headless prompt for the five chat CLIs", () => {
    for (const id of ["claude-code", "codex", "gemini", "opencode", "grok-build"] as const) {
      expect(selfTestArgs(id)?.join(" ")).toContain("OK");
    }
    expect(selfTestArgs("claude-code")).toContain("--strict-mcp-config");
  });

  it("classifies a failing CLI into a friendly error", async () => {
    const fakeRun = async (
      _bin: string,
      _args: string[],
      opts: { onLine?: (l: string) => void },
    ) => {
      opts.onLine?.("API Error: 404 model: claude-opus-9 not found");
      return {
        code: 1,
        output:
          "There's an issue with the selected model (claude-opus-9). It may not exist or you may not have access to it.",
      };
    };
    const r = await runSelfTest("claude-code", { run: fakeRun as never });
    // On a machine without claude this is "not installed"; with it, the model error.
    if (r.binPath) {
      expect(r.ok).toBe(false);
      expect(r.error?.kind).toBe("model_unavailable");
      expect(r.log.join("\n")).toContain("404");
    } else {
      expect(r.error?.actions).toContain("update_cli");
    }
  });
});

describe("latestNpmVersion", () => {
  it("works before the coders root exists (fresh install / new cloud tenant)", async () => {
    const { latestNpmVersion } = await import("./installer.js");
    const fakeHost = {
      npm: { command: process.execPath, args: ["-e", "console.log('9.9.9')", "--"] },
    } as never;
    const prev = process.env.INFINIBOT_STATE_DIR;
    process.env.INFINIBOT_STATE_DIR = `/tmp/ib-no-such-state-${process.pid}`;
    try {
      expect(await latestNpmVersion("x", fakeHost)).toBe("9.9.9");
    } finally {
      if (prev === undefined) delete process.env.INFINIBOT_STATE_DIR;
      else process.env.INFINIBOT_STATE_DIR = prev;
    }
  });
});
