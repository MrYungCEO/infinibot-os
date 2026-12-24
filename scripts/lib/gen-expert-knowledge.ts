/**
 * Build-time extraction of the EXPERT knowledge snapshot (see
 * src/infinibot-knowledge/expert/types.ts). Called by
 * scripts/gen-infinibot-knowledge.ts; reads only the repo.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  changelogChunks,
  handlerMethods,
  leadingDoc,
  parseFacts,
  rpcChunks,
  settingChunks,
  settingLeaves,
  toolChunks,
  extractTools,
  type FactParseIssue,
  type RpcGroupInput,
  type SettingLeaf,
  type ToolInfo,
} from "../../src/infinibot-knowledge/expert/extract.js";
import { RPC_NAMESPACE_DOCS } from "../../src/infinibot-knowledge/expert/rpc-docs.js";
import type {
  ExpertChunk,
  ExpertCoverage,
  ExpertPackMeta,
  ExpertSnapshot,
} from "../../src/infinibot-knowledge/expert/types.js";
import type { KnowledgeSnapshot } from "../../src/infinibot-knowledge/types.js";

type Manifest = {
  id: string;
  /** Directory under extensions/ (can differ from the id). */
  dir: string;
  name?: string;
  version?: string;
  description?: string;
  skills?: string[];
  configSchema?: Record<string, unknown>;
  uiHints?: Record<string, { label?: string; help?: string; sensitive?: boolean }>;
  contributes?: {
    rpc?: Array<{ method: string; scope?: string }>;
    rpcAliases?: Array<{ method: string; target: string }>;
    tools?: Array<string | { name: string }>;
  };
};

const SKIP_DIR = new Set(["node_modules", "dist", "test", "tests", "__tests__", "fixtures", "ui", "build"]);

function walkTs(root: string, abs: string, out: string[] = []): string[] {
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(abs, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIR.has(e.name)) walkTs(root, p, out);
    } else if (/\.ts$/.test(e.name) && !/\.(test|spec|e2e|d)\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

export async function buildExpertSnapshot(opts: {
  root: string;
  ui: KnowledgeSnapshot;
}): Promise<{ snap: ExpertSnapshot; issues: FactParseIssue[] }> {
  const { root } = opts;
  const rel = (p: string) => path.relative(root, p);
  const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
  const chunks: ExpertChunk[] = [];

  // ── Plugin manifests ──
  const manifests: Manifest[] = [];
  for (const dir of fs.readdirSync(path.join(root, "extensions")).sort()) {
    const mf = path.join("extensions", dir, "infinibot.plugin.json");
    if (fs.existsSync(path.join(root, mf)))
      manifests.push({ ...(JSON.parse(read(mf)) as Omit<Manifest, "dir">), dir });
  }
  const pluginIds = new Set(manifests.map((m) => m.id));

  // ── Settings: core config schema + reload rules ──
  const { buildConfigSchema } = await import("../../src/config/schema.js");
  const { buildGatewayReloadPlan } = await import("../../src/gateway/config-reload.js");
  const cfg = buildConfigSchema();
  const hints = cfg.uiHints as Record<string, { label?: string; help?: string; sensitive?: boolean }>;
  const applies = (p: string): SettingLeaf["applies"] => {
    try {
      const plan = buildGatewayReloadPlan([p.replace(/\[\]|\.\*/g, "")]);
      if (plan.restartGateway) return "gateway restart";
      if (plan.hotReasons.length) return "hot-reload";
      return "immediately";
    } catch {
      return undefined;
    }
  };
  const coreLeaves = settingLeaves(cfg.schema as never, hints, { applies });
  const navForSetting = (p: string): string[] => {
    if (p.startsWith("plugins.entries.")) return [`plugin:${p.split(".")[2]}/settings`];
    return ["page:setup/config"].filter((id) => opts.ui.entries.some((e) => e.targets.includes(id)));
  };
  chunks.push(
    ...settingChunks(coreLeaves, {
      source: "src/config/schema.ts",
      groupLabel: (parent) => hints[parent]?.label,
      nav: navForSetting,
    }),
  );
  // Channel settings (channels.<id>.*): the channel plugins' zod schemas.
  try {
    const core = await import("../../src/config/zod-schema.providers-core.js");
    const wa = await import("../../src/config/zod-schema.providers-whatsapp.js");
    const CHANNEL_IDS: Record<string, string> = {
      WhatsApp: "whatsapp",
      Telegram: "telegram",
      Discord: "discord",
      GoogleChat: "googlechat",
      Slack: "slack",
      Signal: "signal",
      IMessage: "imessage",
      BlueBubbles: "bluebubbles",
      MSTeams: "msteams",
    };
    for (const [name, mod] of Object.entries({ ...core, ...wa }) as Array<[string, unknown]>) {
      const m = name.match(/^(\w+)ConfigSchema$/);
      const id = m ? CHANNEL_IDS[m[1]] : undefined;
      const zod = mod as { toJSONSchema?: (o: unknown) => unknown };
      if (!id || typeof zod?.toJSONSchema !== "function") continue;
      const js = zod.toJSONSchema({ target: "draft-07", unrepresentable: "any" });
      const leaves = settingLeaves(js as never, hints, {
        prefix: `channels.${id}`,
        applies: () => "hot-reload",
      });
      coreLeaves.push(...leaves);
      chunks.push(
        ...settingChunks(leaves, {
          source: "src/config/zod-schema.providers-core.ts",
          groupLabel: (parent) => hints[parent]?.label ?? `${m![1]} channel`,
          nav: () => ["page:channels"].filter((nid) => opts.ui.entries.some((e) => e.targets.includes(nid))),
        }),
      );
    }
  } catch (err) {
    console.warn(`[knowledge] channel schemas unavailable: ${String(err)}`);
  }
  // Plugin config schemas.
  const pluginLeaves: SettingLeaf[] = [];
  for (const m of manifests) {
    if (!m.configSchema) continue;
    const prefix = `plugins.entries.${m.id}.config`;
    const ph: Record<string, { label?: string; help?: string; sensitive?: boolean }> = {};
    for (const [k, v] of Object.entries(m.uiHints ?? {})) ph[`${prefix}.${k}`] = v;
    const leaves = settingLeaves(m.configSchema as never, ph, {
      prefix,
      applies: () => "gateway restart",
    });
    pluginLeaves.push(...leaves);
    chunks.push(
      ...settingChunks(leaves, {
        source: `extensions/${m.dir}/infinibot.plugin.json`,
        pack: () => m.id,
        groupLabel: () => `${m.name ?? m.id} plugin settings`,
        nav: navForSetting,
      }),
    );
  }

  // ── RPCs: core handler files (doc header) + plugin manifests ──
  const { listGatewayMethods } = await import("../../src/gateway/server-methods-list.js");
  const coreMethods = new Set<string>(listGatewayMethods());
  const groups: RpcGroupInput[] = [];
  const assigned = new Set<string>();
  const handlerDir = path.join(root, "src/gateway/server-methods");
  for (const f of fs.readdirSync(handlerDir).sort()) {
    if (!/\.ts$/.test(f) || /\.(test|e2e)\.ts$/.test(f)) continue;
    const src = fs.readFileSync(path.join(handlerDir, f), "utf8");
    const methods = handlerMethods(src).filter((m) => coreMethods.has(m) && !assigned.has(m));
    if (!methods.length) continue;
    for (const m of methods) assigned.add(m);
    groups.push({
      key: f.replace(/\.ts$/, ""),
      pack: "core",
      doc: leadingDoc(src) ?? undefined,
      methods: methods.map((method) => ({ method })),
      source: `src/gateway/server-methods/${f}`,
    });
  }
  // Methods registered elsewhere (plugins wired into core, aliases): group by namespace.
  const rest = new Map<string, string[]>();
  for (const m of coreMethods) {
    if (assigned.has(m)) continue;
    const ns = m.split(".")[0];
    rest.set(ns, [...(rest.get(ns) ?? []), m]);
  }
  for (const [ns, methods] of rest)
    groups.push({
      key: `ns.${ns}`,
      pack: pluginIds.has(ns) ? ns : "core",
      methods: methods.sort().map((method) => ({ method })),
      source: "src/gateway/server-methods-list.ts",
    });
  for (const m of manifests) {
    const byNs = new Map<string, Array<{ method: string; scope?: string }>>();
    for (const r of [
      ...(m.contributes?.rpc ?? []),
      ...(m.contributes?.rpcAliases ?? []).map((a) => ({ method: a.method, scope: `alias of ${a.target}` })),
    ]) {
      const ns = r.method.split(".").slice(0, 2).join(".");
      byNs.set(ns, [...(byNs.get(ns) ?? []), r]);
    }
    for (const [ns, methods] of byNs)
      groups.push({
        key: `${m.id}:${ns}`,
        pack: m.id,
        doc:
          RPC_NAMESPACE_DOCS[ns] ??
          `${m.name ?? m.id} plugin: ${ns.split(".").slice(1).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").toLowerCase()} (${methods.length} method${methods.length === 1 ? "" : "s"}). ${(m.description ?? "").split(/(?<=[.!?])\s/)[0]}`,
        methods,
        source: `extensions/${m.dir}/infinibot.plugin.json`,
      });
  }
  chunks.push(...rpcChunks(groups, RPC_NAMESPACE_DOCS));

  // ── Tools: the real core tool factory (descriptions as agents see them) ──
  const tools: ToolInfo[] = [];
  try {
    const { createInfiniBotTools } = await import("../../src/agents/infinibot-tools.js");
    for (const t of createInfiniBotTools({ config: {} } as never) as Array<{ name: string; description?: string }>)
      if (t.description) tools.push({ name: t.name, description: t.description, pack: "core", source: "src/agents/infinibot-tools.ts" });
  } catch (err) {
    console.warn(`[knowledge] core tool factory unavailable (${String(err)}); static read only`);
  }
  // Static read of tool definitions (plugins, conditional core tools).
  for (const file of walkTs(root, path.join(root, "src"))) {
    const src = fs.readFileSync(file, "utf8");
    if (!/\bexecute\b/.test(src) || !/\bparameters\b/.test(src)) continue;
    tools.push(...extractTools(src, "core", rel(file)));
  }
  for (const m of manifests) {
    const declared = new Set(
      (m.contributes?.tools ?? []).map((t) => (typeof t === "string" ? t : t.name)),
    );
    for (const file of walkTs(root, path.join(root, "extensions", m.dir))) {
      const src = fs.readFileSync(file, "utf8");
      if (!/\bexecute\b|inputSchema/.test(src)) continue;
      for (const t of extractTools(src, m.id, rel(file))) {
        // MCP-bridged plugins prefix their tool names (set_zoom → excalidraw_set_zoom).
        const prefixed = [...declared].find((d) => d !== t.name && d.endsWith(`_${t.name}`));
        if (declared.has(t.name) || /_/.test(t.name)) tools.push(t);
        if (prefixed) tools.push({ ...t, name: prefixed });
      }
    }
  }
  // Keep plausible tool names only (snake_case or a declared plugin tool).
  const declaredAll = new Set(
    manifests.flatMap((m) =>
      (m.contributes?.tools ?? []).map((t) => (typeof t === "string" ? t : t.name)),
    ),
  );
  const toolList = tools.filter(
    (t) =>
      t.source === "src/agents/infinibot-tools.ts" ||
      declaredAll.has(t.name) ||
      /^[a-z]+(_[a-z0-9]+)+$/.test(t.name),
  );
  chunks.push(...toolChunks(toolList));

  // ── Changelogs ──
  if (fs.existsSync(path.join(root, "CHANGELOG.md")))
    chunks.push(
      ...changelogChunks(read("CHANGELOG.md"), {
        pack: "core",
        productName: "InfiniBot",
        source: "CHANGELOG.md",
        maxVersions: 25,
      }),
    );
  for (const m of manifests) {
    const f = `extensions/${m.dir}/CHANGELOG.md`;
    if (!fs.existsSync(path.join(root, f))) continue;
    // Changelogs inherited from the upstream fork (no 2026.9+ entry) are noise.
    const newest = read(f).match(/^## .*?(\d{4})\.(\d{1,2})\.\d+/m);
    if (!newest || Number(newest[1]) * 100 + Number(newest[2]) < 202609) continue;
    chunks.push(
      ...changelogChunks(read(f), {
        pack: m.id,
        productName: m.name ?? m.id,
        source: f,
        maxVersions: 25,
      }),
    );
  }

  // ── Curated facts ──
  const issues: FactParseIssue[] = [];
  const factsDir = "src/infinibot-knowledge/expert/facts";
  for (const f of fs.readdirSync(path.join(root, factsDir)).sort()) {
    if (!f.endsWith(".md") || f === "README.md") continue;
    const r = parseFacts(read(`${factsDir}/${f}`), `${factsDir}/${f}`);
    chunks.push(...r.chunks);
    issues.push(...r.issues);
  }

  // ── Facts must reference what THIS build has (nav ids, RPCs, tools,
  // settings). A fact about a feature this branch lacks (e.g. a cloud
  // release behind the live line) is dropped, not shipped as a wrong answer.
  const uiTargetIds = new Set<string>();
  try {
    const raw = JSON.parse(read("src/ui-targets/ui-targets.json")) as
      | { targets?: Array<{ id: string }> }
      | Array<{ id: string }>;
    for (const t of Array.isArray(raw) ? raw : (raw.targets ?? [])) uiTargetIds.add(t.id);
  } catch {
    /* no registry in this build */
  }
  const navIds = new Set([...uiTargetIds, ...opts.ui.entries.flatMap((e) => [e.id, ...e.targets])]);
  const rpcIds = new Set(chunks.filter((c) => c.kind === "rpc").flatMap((c) => c.rpc ?? []));
  const toolIds = new Set([
    ...chunks.filter((c) => c.kind === "tool").flatMap((c) => c.tools ?? []),
    ...manifests.flatMap((m) => (m.contributes?.tools ?? []).map((t) => (typeof t === "string" ? t : t.name))),
  ]);
  const settingIds = chunks.filter((c) => c.kind === "setting").flatMap((c) => c.settings ?? []);
  const norm = (p: string) => p.replace(/\[\]|\.\*/g, "");
  const settingOk = (p: string) =>
    settingIds.some((x) => x === p || x.startsWith(`${p}.`) || x.startsWith(`${p}[]`) || norm(x) === norm(p) || norm(x).startsWith(`${norm(p)}.`));
  const droppedFacts: Array<{ id: string; missing: string[] }> = [];
  for (let i = chunks.length - 1; i >= 0; i--) {
    const c = chunks[i];
    if (!c.id.startsWith("fact:")) continue;
    const missing = [
      ...(c.nav ?? []).filter((n) => !navIds.has(n)),
      ...(c.rpc ?? []).filter((r) => !rpcIds.has(r)),
      ...(c.tools ?? []).filter((t) => !toolIds.has(t)),
      ...(c.settings ?? []).filter((x) => !settingOk(x)),
    ];
    if (missing.length) {
      droppedFacts.push({ id: c.id, missing });
      chunks.splice(i, 1);
    }
  }
  if (droppedFacts.length)
    console.warn(`[knowledge] dropped ${droppedFacts.length} fact(s) referencing what this build lacks: ${droppedFacts.map((d) => `${d.id} (${d.missing.join(", ")})`).join("; ")}`);

  // ── Dedupe ids ──
  const seen = new Map<string, number>();
  const unique: ExpertChunk[] = [];
  for (const c of chunks) {
    const n = seen.get(c.id) ?? 0;
    seen.set(c.id, n + 1);
    if (n) {
      if (c.id.startsWith("fact:")) issues.push({ file: c.source, id: c.id, problem: "duplicate id" });
      continue;
    }
    unique.push(c);
  }

  // ── Packs ──
  const packs: Record<string, ExpertPackMeta> = {};
  for (const m of manifests) {
    const pages = opts.ui.entries
      .filter((e) => (e.pluginId ?? e.requiresPlugin) === m.id && e.kind === "page")
      .slice(0, 16)
      .map((e) => ({ title: e.title, route: e.route, nav: e.id }));
    packs[m.id] = {
      id: m.id,
      name: m.name ?? m.id,
      summary: (m.description ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
      version: m.version,
      pages,
      tools: (m.contributes?.tools ?? []).map((t) => (typeof t === "string" ? t : t.name)),
      skills: m.skills ?? [],
      chunks: unique.filter((c) => c.pack === m.id).length,
    };
  }

  // ── Coverage ──
  const settingMissing = [...coreLeaves, ...pluginLeaves]
    .filter((l) => !l.help && !l.label)
    .map((l) => l.path);
  const rpcChunksAll = unique.filter((c) => c.kind === "rpc");
  const rpcMissing = rpcChunksAll
    .filter((c) => /^Gateway methods in /.test(c.text))
    .map((c) => c.id);
  const toolNames = new Set(toolList.map((t) => t.name));
  const toolMissing = [...declaredAll].filter((t) => !toolNames.has(t)).sort();
  const coverage: ExpertCoverage = {
    settings: {
      total: coreLeaves.length + pluginLeaves.length,
      described: coreLeaves.length + pluginLeaves.length - settingMissing.length,
      missing: settingMissing,
    },
    rpcGroups: {
      total: rpcChunksAll.length,
      described: rpcChunksAll.length - rpcMissing.length,
      missing: rpcMissing,
    },
    tools: { total: declaredAll.size, described: declaredAll.size - toolMissing.length, missing: toolMissing },
    droppedFacts,
  };

  const counts: Record<string, number> = {};
  for (const c of unique) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  const inputsHash = crypto
    .createHash("sha1")
    .update(JSON.stringify(unique))
    .digest("hex")
    .slice(0, 16);
  return { snap: { version: 1, inputsHash, chunks: unique, packs, counts, coverage }, issues };
}
