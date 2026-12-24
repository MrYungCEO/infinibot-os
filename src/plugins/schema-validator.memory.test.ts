/**
 * Boundedness of plugin config-schema validation (live gateway leak 2026-11-19).
 *
 * The plugin manifest registry cache lives 200 ms, so every config load re-reads the
 * manifests and passes a NEW configSchema object with the same content. The old
 * validator recompiled on every new object, and Ajv retains every compiled function
 * (ajv.scope._values / SchemaEnv), so the gateway heap grew ~250 MB/h.
 */
import fs from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

import { getSchemaValidatorStats, validateJsonSchemaValue } from "./schema-validator.js";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;

function heapUsedMb(): number {
  gc();
  gc();
  return process.memoryUsage().heapUsed / 1048576;
}

/** The real plugin config schemas shipped in this repo (what the gateway validates). */
function realManifestSchemas(): Array<{ id: string; json: string }> {
  const root = path.resolve(__dirname, "../../extensions");
  const out: Array<{ id: string; json: string }> = [];
  for (const dir of fs.readdirSync(root)) {
    const p = path.join(root, dir, "infinibot.plugin.json");
    if (!fs.existsSync(p)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(p, "utf8")) as { id?: string; configSchema?: unknown };
      if (m.configSchema && typeof m.configSchema === "object") {
        out.push({ id: m.id ?? dir, json: JSON.stringify(m.configSchema) });
      }
    } catch {
      // ignore unreadable manifests
    }
  }
  return out;
}

describe("plugin schema validator memory", () => {
  it("re-read manifests (fresh schema objects, same content) never recompile", () => {
    const schemas = realManifestSchemas();
    expect(schemas.length).toBeGreaterThan(10);
    // warm: one compile per distinct schema
    for (const s of schemas) {
      validateJsonSchemaValue({ schema: JSON.parse(s.json), cacheKey: s.id, value: {} });
    }
    const compilesAfterWarm = getSchemaValidatorStats().totalCompiles;
    const before = heapUsedMb();
    const t0 = Date.now();
    // 10,000 config loads x every plugin schema, each with a freshly parsed object
    // (exactly what loadPluginManifestRegistry hands over after its 200 ms TTL).
    for (let i = 0; i < 10_000; i++) {
      const s = schemas[i % schemas.length];
      validateJsonSchemaValue({ schema: JSON.parse(s.json), cacheKey: `${s.id}:${i}`, value: {} });
    }
    const after = heapUsedMb();
    const stats = getSchemaValidatorStats();
    console.log(
      `[mem] same-content x10000: heap ${before.toFixed(1)} -> ${after.toFixed(1)} MB (delta ${(after - before).toFixed(1)}), compiles ${stats.totalCompiles - compilesAfterWarm}`,
    );
    expect(stats.totalCompiles).toBe(compilesAfterWarm);
    expect(after - before).toBeLessThan(25);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it("10,000 DISTINCT schemas stay bounded (Ajv instance is recycled)", () => {
    const before = heapUsedMb();
    for (let i = 0; i < 10_000; i++) {
      const schema = {
        type: "object",
        additionalProperties: false,
        properties: {
          [`field${i}`]: { type: "string", minLength: 1, description: `v${i}` },
          count: { type: "number", minimum: 0, maximum: i + 1 },
          nested: {
            type: "object",
            properties: { a: { type: "boolean" }, b: { enum: ["x", `y${i}`] } },
          },
        },
      };
      validateJsonSchemaValue({ schema, cacheKey: `distinct-${i}`, value: { count: 0 } });
    }
    const after = heapUsedMb();
    const stats = getSchemaValidatorStats();
    console.log(
      `[mem] distinct x10000: heap ${before.toFixed(1)} -> ${after.toFixed(1)} MB (delta ${(after - before).toFixed(1)}), resets ${stats.instanceResets}`,
    );
    expect(stats.instanceResets).toBeGreaterThan(0);
    expect(stats.cachedValidators).toBeLessThanOrEqual(stats.maxCompilesPerInstance);
    expect(after - before).toBeLessThan(60);
  });

  it("still validates correctly and picks up changed schema content", () => {
    const v1 = { type: "object", properties: { port: { type: "number" } } };
    expect(validateJsonSchemaValue({ schema: v1, cacheKey: "p", value: { port: 1 } }).ok).toBe(
      true,
    );
    const bad = validateJsonSchemaValue({ schema: { ...v1 }, cacheKey: "p", value: { port: "x" } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(" ")).toContain("port");
    // same cacheKey, new content: must use the new schema
    const v2 = { type: "object", properties: { port: { type: "string" } } };
    expect(validateJsonSchemaValue({ schema: v2, cacheKey: "p", value: { port: "x" } }).ok).toBe(
      true,
    );
    expect(validateJsonSchemaValue({ schema: v2, cacheKey: "p", value: { port: 1 } }).ok).toBe(
      false,
    );
  });
});
