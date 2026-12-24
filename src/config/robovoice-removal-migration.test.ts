import { describe, expect, it } from "vitest";

import { applyLegacyMigrations, findLegacyConfigIssues } from "./legacy.js";
import {
  isRetiredPluginId,
  isRetiredPluginPath,
  migrateRobovoiceRemoval,
} from "./legacy.migrations.part-4.js";
import { normalizeVoiceConfig } from "../gateway/voice/config.js";

describe("Robovoice removal config migration", () => {
  const owner = {
    voice: {
      provider: "native",
      backend: "robovoice",
      robovoiceUrl: "https://robovoice.io",
      livekitUrlExternal: "ws://x:7882",
    },
    plugins: {
      allow: ["robovoice", "kanban"],
      deny: ["robovoice"],
      load: { paths: ["/opt/ib/extensions/robovoice", "/opt/ib/extensions/kanban"] },
      entries: {
        robovoice: {
          enabled: true,
          config: { deployment: "cloud", baseUrl: "https://robovoice.io" },
        },
        kanban: { enabled: true },
      },
    },
  };

  it("never blocks start-up: no legacy-config error, only warnings until migrated", () => {
    // Legacy rules make the CLI refuse to start ("Config invalid, run doctor --fix").
    expect(findLegacyConfigIssues(owner)).toEqual([]);
  });

  it("drops every Robovoice reference and keeps everything else", () => {
    const { next, changes } = applyLegacyMigrations(owner);
    expect(changes.length).toBeGreaterThanOrEqual(5);
    const plugins = next!.plugins as typeof owner.plugins;
    expect(plugins.entries).toEqual({ kanban: { enabled: true } });
    expect(plugins.allow).toEqual(["kanban"]);
    expect(plugins.deny).toEqual([]);
    expect(plugins.load.paths).toEqual(["/opt/ib/extensions/kanban"]);
    const voice = next!.voice as Record<string, unknown>;
    expect(voice.backend).toBeUndefined(); // "auto" = local voice
    expect(voice.robovoiceUrl).toBeUndefined();
    expect(voice.livekitUrlExternal).toBe("ws://x:7882");
    // The original is untouched (migration works on a clone).
    expect(owner.plugins.entries.robovoice).toBeDefined();
  });

  it("is a no-op for configs without Robovoice", () => {
    const raw = { voice: { backend: "local" }, plugins: { entries: { kanban: {} } } };
    const changes: string[] = [];
    migrateRobovoiceRemoval(raw, changes);
    expect(changes).toEqual([]);
  });

  it("retired ids/paths are recognised (validation downgrades them to warnings)", () => {
    expect(isRetiredPluginId("robovoice")).toBe(true);
    expect(isRetiredPluginId("kanban")).toBe(false);
    expect(isRetiredPluginPath("/opt/ib/extensions/robovoice")).toBe(true);
    expect(isRetiredPluginPath("C:\\ib\\extensions\\robovoice\\index.ts")).toBe(true);
    expect(isRetiredPluginPath("/opt/ib/extensions/robovoice-extra")).toBe(false);
  });

  it("voice.json providers that said robovoice fall back to local voice", () => {
    const cfg = normalizeVoiceConfig({
      mode: "cloud",
      stt: { provider: "robovoice" },
      tts: { provider: "robovoice" },
    });
    expect(cfg.stt.provider).toBe("native");
    expect(cfg.tts.provider).toBe("native");
  });

  it("keeps the owner's Speaches voice.json local (speaches → native, not groq)", () => {
    const cfg = normalizeVoiceConfig({
      mode: "docker",
      stt: {
        provider: "speaches",
        endpoint: "http://localhost:8002",
        model: "Systran/faster-whisper-medium",
      },
      tts: { provider: "native", voice: "bm_george" },
    });
    expect(cfg.stt.provider).toBe("native");
    expect(cfg.tts).toMatchObject({ provider: "native", voice: "bm_george" });
  });
});

describe("persistRobovoiceRemoval (gateway boot)", () => {
  it("rewrites the config file once and is idempotent", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rv-mig-"));
    const file = path.join(dir, "infinibot.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        voice: {
          backend: "robovoice",
          robovoiceUrl: "https://robovoice.io",
          speachesUrl: "http://localhost:8002",
        },
        // memory-core isn't discoverable in unit tests: keep the slot empty.
        plugins: { slots: { memory: "none" }, entries: { robovoice: { enabled: true } } },
      }),
    );
    const prev = process.env.INFINIBOT_CONFIG_PATH;
    process.env.INFINIBOT_CONFIG_PATH = file;
    try {
      const { readConfigFileSnapshot } = await import("./io.js");
      const before = await readConfigFileSnapshot();
      // Leftovers never make the config invalid (warnings only).
      expect(before.valid).toBe(true);
      expect(before.warnings.some((w) => w.path === "plugins.entries.robovoice")).toBe(true);
      const { persistRobovoiceRemoval } = await import("./legacy.migrations.part-4.js");
      const changes = await persistRobovoiceRemoval();
      expect(changes.length).toBe(3);
      const after = JSON.parse(fs.readFileSync(file, "utf8"));
      expect(after.plugins?.entries?.robovoice).toBeUndefined();
      expect(after.plugins.slots.memory).toBe("none");
      expect(after.voice.backend).toBeUndefined();
      expect(after.voice.robovoiceUrl).toBeUndefined();
      expect(after.voice.speachesUrl).toBe("http://localhost:8002");
      expect(await persistRobovoiceRemoval()).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.INFINIBOT_CONFIG_PATH;
      else process.env.INFINIBOT_CONFIG_PATH = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
