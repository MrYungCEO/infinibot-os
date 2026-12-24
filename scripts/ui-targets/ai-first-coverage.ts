/**
 * AI-first coverage table + manifest lint.
 *
 *   node --import tsx scripts/ui-targets/ai-first-coverage.ts [--check] [--json out.json]
 *
 * 1. Lints every first-party v2 manifest's `contributes.ui` block with the
 *    same parser the plugin loader uses (unknown rpc/tool, bad ids, undeclared
 *    placeholders → exit 1). New plugin pages/actions can't ship half-registered.
 * 2. Writes docs/reference/ai-first-coverage.md (every page / tab / setting of
 *    core + all plugins: registered? navigable? settable?). --check fails when
 *    a REQUIRED inventory place is unregistered or not navigable.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { buildUiActions } from "../../src/ui-actions/registry.js";
import { computeCoverage, renderCoverageMarkdown } from "../../src/ui-actions/coverage.js";
import { parsePluginUiContribution } from "../../src/ui-actions/manifest.js";
import { buildUiTargets } from "../../src/ui-targets/registry.js";
import { collectStaticSources } from "./gen-ui-targets.js";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = join(ROOT, "docs/reference/ai-first-coverage.md");

type RawManifest = {
  id: string;
  manifestVersion?: number;
  contributes?: {
    rpc?: Array<string | { method: string; scope?: string }>;
    rpcAliases?: Array<{ method: string; target: string }>;
    tools?: Array<string | { name: string }>;
    pages?: Array<{ route: string }>;
    ui?: unknown;
  };
};

export function lintManifests(): { errors: string[]; parsed: Map<string, ReturnType<typeof parsePluginUiContribution>> } {
  const errors: string[] = [];
  const parsed = new Map<string, ReturnType<typeof parsePluginUiContribution>>();
  const extDir = join(ROOT, "extensions");
  for (const dir of readdirSync(extDir).sort()) {
    const mf = join(extDir, dir, "infinibot.plugin.json");
    if (!existsSync(mf)) continue;
    const m = JSON.parse(readFileSync(mf, "utf8")) as RawManifest;
    if (m.manifestVersion !== 2) continue;
    const c = m.contributes ?? {};
    const r = parsePluginUiContribution(c.ui, {
      pluginId: m.id,
      rpc: (c.rpc ?? []).map((x) => (typeof x === "string" ? { method: x, scope: "admin" } : { method: x.method, scope: x.scope ?? "admin" })),
      rpcAliases: c.rpcAliases ?? [],
      tools: (c.tools ?? []).map((t) => (typeof t === "string" ? t : t.name)),
      pages: c.pages ?? [],
    });
    if (typeof r === "string") errors.push(`${m.id}: ${r}`);
    parsed.set(m.id, r);
  }
  return { errors, parsed };
}

export function buildStaticCoverage() {
  const { errors, parsed } = lintManifests();
  const src = collectStaticSources();
  // Use the linted (normalised) ui blocks.
  for (const p of src.plugins) {
    const ui = parsed.get(p.id);
    if (ui && typeof ui !== "string" && p.contributes) (p.contributes as Record<string, unknown>).ui = ui;
  }
  const targets = buildUiTargets(src);
  const actions = buildUiActions(src.plugins.map((p) => ({ id: p.id, contributes: p.contributes as never })));
  return { errors, report: computeCoverage(targets, actions), targets, actions };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const { errors, report } = buildStaticCoverage();
  if (errors.length) {
    console.error(`contributes.ui lint failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    process.exit(1);
  }
  const md = renderCoverageMarkdown(report);
  const jsonIdx = process.argv.indexOf("--json");
  if (jsonIdx > 0 && process.argv[jsonIdx + 1]) writeFileSync(process.argv[jsonIdx + 1]!, JSON.stringify(report, null, 2));
  const missing = report.rows.filter((r) => r.required && (!r.registered || !r.navigable));
  if (process.argv.includes("--check")) {
    if (missing.length) {
      console.error(`required places not registered/navigable:\n${missing.map((r) => `  - ${r.area}: ${r.id}`).join("\n")}`);
      process.exit(1);
    }
    console.log(`coverage ok: ${report.totals.rows} places, ${report.totals.actions} actions`);
  } else {
    writeFileSync(OUT, md);
    console.log(`wrote ${OUT}`);
    for (const a of report.areas)
      console.log(`${a.area.padEnd(22)} ${String(a.total).padStart(4)} places  reg ${a.registered}  nav ${a.navigable}  set ${a.settable}  ro ${a.readOnly}  gaps ${a.gaps.length}`);
  }
}
