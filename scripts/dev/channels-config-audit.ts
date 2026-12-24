/**
 * Channel config audit: loads every bundled channel plugin (isolated state
 * dir — set INFINIBOT_STATE_DIR / INFINIBOT_CONFIG_PATH to a tmp dir first),
 * walks each channel's config JSON schema and runs the control UI's own
 * schema analyzer on it, so "fields the UI cannot render" is computed, not
 * guessed. Prints JSON to stdout.
 *
 *   env -i HOME=$T INFINIBOT_STATE_DIR=$T INFINIBOT_CONFIG_PATH=$T/infinibot.json \
 *     PATH=$PATH node --import tsx scripts/dev/channels-config-audit.ts
 */
import fs from "node:fs";
import path from "node:path";

import { loadInfiniBotPlugins } from "../../src/plugins/loader.js";
import { listChannelPlugins } from "../../src/channels/plugins/index.js";
import { analyzeConfigSchema } from "../../ui/src/ui/views/config-form.analyze.js";

type Json = Record<string, unknown>;

function leafPaths(schema: Json | undefined, prefix: string[] = [], out: Set<string> = new Set()): Set<string> {
  if (!schema || typeof schema !== "object") return out;
  const combos = (["anyOf", "oneOf", "allOf"] as const).flatMap((k) => (schema[k] as Json[] | undefined) ?? []);
  const props = schema.properties as Record<string, Json> | undefined;
  if (combos.length && combos.some((c) => c.properties || c.anyOf || c.allOf || c.oneOf)) {
    for (const c of combos) leafPaths(c, prefix, out);
    if (!props) return out;
  }
  if (props && Object.keys(props).length) {
    for (const [k, v] of Object.entries(props)) leafPaths(v, [...prefix, k], out);
    return out;
  }
  if (!combos.length || !combos.some((c) => c.properties)) out.add(prefix.join("."));
  return out;
}

/** Does a dotted path exist in the schema (through objects, anyOf/oneOf/allOf)? */
function schemaHasPath(schema: Json | undefined, keys: string[]): boolean {
  if (!schema || typeof schema !== "object") return false;
  if (keys.length === 0) return true;
  const combos = (["anyOf", "oneOf", "allOf"] as const).flatMap((k) => (schema[k] as Json[] | undefined) ?? []);
  if (combos.some((c) => schemaHasPath(c, keys))) return true;
  return [schema].some((v) => {
    const props = v.properties as Record<string, Json> | undefined;
    if (props?.[keys[0]] && schemaHasPath(props[keys[0]], keys.slice(1))) return true;
    const extra = v.additionalProperties;
    return Boolean(extra && typeof extra === "object" && schemaHasPath(extra as Json, keys.slice(1)));
  });
}

const extDir = path.resolve(import.meta.dirname, "../../extensions");
const entries: Record<string, { enabled: boolean }> = {};
for (const dir of fs.readdirSync(extDir)) {
  const manifest = path.join(extDir, dir, "infinibot.plugin.json");
  if (!fs.existsSync(manifest)) continue;
  const m = JSON.parse(fs.readFileSync(manifest, "utf8")) as { id?: string; channels?: string[] };
  if (m.channels?.length && m.id) entries[m.id] = { enabled: true };
}

let CHANNEL_SETUP_GUIDES: Record<string, unknown> = {};
try {
  ({ CHANNEL_SETUP_GUIDES } = await import("../../ui/src/ui/views/channels.setup-guides.js"));
} catch {}

const noop = () => {};
loadInfiniBotPlugins({
  config: { plugins: { entries } } as never,
  logger: { info: noop, warn: noop, error: (m: string) => process.stderr.write(`${m}\n`), debug: noop },
  cache: false,
});

const rows = listChannelPlugins().map((plugin) => {
  const schema = plugin.configSchema?.schema as Json | undefined;
  const analysis = schema ? analyzeConfigSchema(schema) : { schema: null, unsupportedPaths: ["<no schema>"] };
  const guide = (CHANNEL_SETUP_GUIDES as Record<string, unknown>)[plugin.id] as
    | { fields?: Array<{ path: string }>; steps?: unknown[] }
    | undefined;
  return {
    id: plugin.id,
    label: plugin.meta.label,
    hasSchema: Boolean(schema),
    leafCount: schema ? leafPaths(schema).size : 0,
    renderedLeafCount: analysis.schema ? leafPaths(analysis.schema as Json).size : 0,
    leavesNotRendered: schema && analysis.schema
      ? [...leafPaths(schema)].filter((p) => !leafPaths(analysis.schema as Json).has(p))
      : [],
    topLevel: schema?.properties ? Object.keys(schema.properties as Json) : [],
    unsupportedInUi: analysis.unsupportedPaths,
    probe: Boolean(plugin.status?.probeAccount),
    loginFlow: Boolean(plugin.gatewayMethods?.some((m) => m.includes("login")) || plugin.auth?.login),
    guide: Boolean(guide),
    guideFields: guide?.fields?.map((f) => f.path) ?? [],
    guideSteps: guide?.steps?.length ?? 0,
    guideFieldsMissingInSchema: (guide?.fields ?? []).map((f) => f.path).filter((p) => !schemaHasPath(schema, p.split("."))),
    // Community Manager scopes the Discord fields to accounts.<id>.*: they must exist there too.
    ...(plugin.id === "discord"
      ? {
          accountScopedMissing: (guide?.fields ?? [])
            .map((f) => `accounts.community.${f.path}`)
            .filter((p) => !schemaHasPath(schema, p.split("."))),
        }
      : {}),
  };
});
process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
