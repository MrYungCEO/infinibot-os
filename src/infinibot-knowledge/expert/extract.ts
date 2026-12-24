/**
 * Pure extractors: plain data from the codebase → expert chunks.
 * scripts/gen-infinibot-knowledge.ts gathers the inputs; everything here is
 * deterministic and unit-testable (no fs, no config).
 */

import type { KnowledgeEntry } from "../types.js";
import type { ExpertChunk, ExpertChunkKind, Surface, UpdateKind } from "./types.js";

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const uniq = <T>(xs: T[]) => [...new Set(xs.filter(Boolean))];
const words = (s: string) => clean(s).split(" ").length;

export function truncateWords(s: string, max: number): string {
  const w = clean(s).split(" ");
  return w.length <= max ? clean(s) : `${w.slice(0, max).join(" ")} …`;
}

/** `agents.defaults.thinkingDefault` → "thinking default". */
export function humanizeKey(key: string): string {
  return key
    .replace(/\[\]|\.\*/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
}

// ─── Settings ────────────────────────────────────────────────────────────

export type SettingLeaf = {
  path: string;
  type: string;
  enumValues?: string[];
  default?: unknown;
  label?: string;
  help?: string;
  sensitive?: boolean;
  /** How a change takes effect (config-reload rules). */
  applies?: "immediately" | "hot-reload" | "gateway restart";
};

type JsonSchemaNode = {
  type?: string | string[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  additionalProperties?: boolean | JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  description?: string;
};

type Hint = { label?: string; help?: string; sensitive?: boolean };

/** Hint lookup tolerant of the three array/record spellings used in schema.ts. */
export function hintFor(hints: Record<string, Hint>, path: string): Hint | undefined {
  const variants = uniq([
    path,
    path.replace(/\[\]/g, ".*"),
    path.replace(/\.\*/g, "[]"),
    path.replace(/\[\]|\.\*/g, ""),
  ]);
  for (const v of variants) if (hints[v]) return hints[v];
  return undefined;
}

function typeOf(n: JsonSchemaNode): { type: string; enumValues?: string[] } {
  const alts = n.anyOf ?? n.oneOf;
  if (n.enum) return { type: "enum", enumValues: n.enum.map(String) };
  if (alts?.length) {
    const consts = alts.filter((a) => a.const !== undefined).map((a) => String(a.const));
    if (consts.length === alts.length) return { type: "enum", enumValues: consts };
    const enums = alts.flatMap((a) => (a.enum ? a.enum.map(String) : []));
    const types = uniq(
      alts.map((a) => (Array.isArray(a.type) ? a.type.join("|") : (a.type ?? ""))),
    );
    return { type: types.join("|") || "any", ...(enums.length ? { enumValues: enums } : {}) };
  }
  if (Array.isArray(n.type)) return { type: n.type.join("|") };
  if (n.type === "array") return { type: `array<${n.items ? typeOf(n.items).type : "any"}>` };
  return { type: n.type ?? "any" };
}

/** Walk a JSON schema into leaf settings (objects recurse; arrays of objects use `[]`). */
export function settingLeaves(
  schema: JsonSchemaNode,
  hints: Record<string, Hint>,
  opts: {
    prefix?: string;
    applies?: (path: string) => SettingLeaf["applies"];
    maxDepth?: number;
  } = {},
): SettingLeaf[] {
  const out: SettingLeaf[] = [];
  const seen = new Set<string>();
  const walk = (n: JsonSchemaNode | undefined, p: string, depth: number) => {
    if (!n || typeof n !== "object" || depth > (opts.maxDepth ?? 9)) return;
    const objAlts = (n.anyOf ?? n.oneOf ?? []).filter((a) => a.properties);
    if (n.properties || objAlts.length) {
      for (const node of n.properties ? [n] : objAlts)
        for (const [k, v] of Object.entries(node.properties ?? {}))
          walk(v, p ? `${p}.${k}` : k, depth + 1);
      return;
    }
    if (n.type === "array" && n.items?.properties) return walk(n.items, `${p}[]`, depth + 1);
    if (
      n.additionalProperties &&
      typeof n.additionalProperties === "object" &&
      n.additionalProperties.properties
    )
      return walk(n.additionalProperties, `${p}.*`, depth + 1);
    if (!p || seen.has(p)) return;
    seen.add(p);
    const h = hintFor(hints, p);
    const t = typeOf(n);
    out.push({
      path: p,
      ...t,
      ...(n.default !== undefined ? { default: n.default } : {}),
      label: h?.label,
      help: clean(h?.help ?? n.description ?? "") || undefined,
      sensitive: h?.sensitive,
      applies: opts.applies?.(p),
    });
  };
  walk(schema, opts.prefix ?? "", 0);
  return out;
}

const HIGH_RISK =
  /(^|\.)(exec|elevated|sandbox|security|allow(From)?|deny|approvals?|auth|password|bind|expose|funnel|kill|autoTrade|risk|lots?|maxOpenTrades|liveTrading|secureMode|owner)(\.|$|[A-Z])/i;

export function settingRisk(l: SettingLeaf): NonNullable<ExpertChunk["risk"]> {
  if (l.sensitive) return "secret";
  if (HIGH_RISK.test(l.path)) return "high";
  if (l.applies === "gateway restart") return "restart";
  return "normal";
}

const RISK_ORDER = { normal: 0, restart: 1, high: 2, secret: 3 } as const;

function leafLine(l: SettingLeaf): string {
  const meta = [
    l.type === "enum" && l.enumValues ? `one of ${l.enumValues.slice(0, 8).join(" | ")}` : l.type,
    l.default !== undefined ? `default ${JSON.stringify(l.default)}` : "",
    l.applies && l.applies !== "immediately" ? `applies: ${l.applies}` : "",
    l.sensitive ? "secret — never echo it" : "",
  ]
    .filter(Boolean)
    .join("; ");
  const what = l.help ?? (l.label ? `${l.label}.` : "");
  return `- \`${l.path}\` (${meta})${what ? ` — ${l.label && l.help ? `${l.label}: ` : ""}${truncateWords(what, 45)}` : ""}`;
}

/** Group leaves by parent object into chunks of ≤ maxPerChunk settings. */
export function settingChunks(
  leaves: SettingLeaf[],
  opts: {
    pack?: (path: string) => string;
    groupLabel?: (parent: string) => string | undefined;
    nav?: (path: string) => string[];
    source: string;
    maxPerChunk?: number;
  },
): ExpertChunk[] {
  const max = opts.maxPerChunk ?? 10;
  const groups = new Map<string, SettingLeaf[]>();
  for (const l of leaves) {
    const parent = l.path.includes(".") ? l.path.slice(0, l.path.lastIndexOf(".")) : l.path;
    groups.set(parent, [...(groups.get(parent) ?? []), l]);
  }
  const out: ExpertChunk[] = [];
  for (const [parent, ls] of groups) {
    for (let i = 0; i < ls.length; i += max) {
      const part = ls.slice(i, i + max);
      const label = opts.groupLabel?.(parent);
      const title = `Settings: ${label ? `${label} (${parent})` : parent}`;
      const risk = part
        .map(settingRisk)
        .reduce((a, b) => (RISK_ORDER[b] > RISK_ORDER[a] ? b : a), "normal" as const);
      out.push({
        id: `setting:${parent}${i ? `#${i / max + 1}` : ""}`,
        kind: "setting",
        title,
        text: [
          `Config settings under \`${parent}\` (edit in Settings › Setup › Config or via config.patch; agents need owner approval for config writes).`,
          ...part.map(leafLine),
        ].join("\n"),
        pack: opts.pack?.(parent) ?? "core",
        keywords: uniq([
          parent,
          ...part.map((l) => l.path),
          ...part.map((l) => l.label ?? ""),
          ...part.map((l) => humanizeKey(l.path.split(".").pop() ?? "")),
          humanizeKey(parent),
        ]),
        settings: part.map((l) => l.path),
        nav: uniq(part.flatMap((l) => opts.nav?.(l.path) ?? [])),
        risk,
        update: "config",
        source: opts.source,
      });
    }
  }
  return out;
}

// ─── RPC methods ─────────────────────────────────────────────────────────

export type RpcGroupInput = {
  /** Stable group key (handler file stem for core; `<plugin>:<ns>` for plugins). */
  key: string;
  pack: string;
  doc?: string;
  methods: Array<{ method: string; scope?: string }>;
  source: string;
};

export function rpcChunks(groups: RpcGroupInput[], nsDocs: Record<string, string>): ExpertChunk[] {
  const out: ExpertChunk[] = [];
  for (const g of groups) {
    if (!g.methods.length) continue;
    const ns = commonPrefix(g.methods.map((m) => m.method));
    const doc = clean(g.doc ?? "") || nsDocs[ns] || nsDocs[g.key] || "";
    const list = g.methods
      .map((m) =>
        m.scope && /^(write|admin)/.test(m.scope) ? `${m.method} (${m.scope})` : m.method,
      )
      .join(", ");
    // Long method lists: keep the chunk small; the full list stays searchable via keywords.
    const shown =
      list.length > 1100
        ? `${list.slice(0, 1100).replace(/,[^,]*$/, "")}, … (${g.methods.length} methods)`
        : list;
    out.push({
      id: `rpc:${g.key}`,
      kind: "rpc",
      title: `Gateway RPCs: ${ns || g.key}${g.pack !== "core" ? ` (${g.pack} plugin)` : ""}`,
      text: [
        doc ? truncateWords(doc, 70) : `Gateway methods in ${ns || g.key}.`,
        `Methods: ${shown}`,
        "Agents reach these through their tools (or the `gateway` tool); users through the UI. Never tell a user to call an RPC when a UI control exists.",
      ].join("\n"),
      pack: g.pack,
      keywords: uniq([ns, g.key, ...g.methods.map((m) => m.method)]),
      rpc: g.methods.map((m) => m.method),
      source: g.source,
    });
  }
  return out;
}

export function commonPrefix(methods: string[]): string {
  if (!methods.length) return "";
  const parts = methods.map((m) => m.split("."));
  const first = parts[0];
  let n = 0;
  while (n < first.length - 1 && parts.every((p) => p[n] === first[n])) n++;
  return first.slice(0, n).join(".");
}

/** Leading JSDoc block of a source file → plain text (null when absent). */
export function leadingDoc(src: string): string | null {
  const m = src.match(/^\s*\/\*\*([\s\S]*?)\*\//);
  if (!m) return null;
  const t = m[1]
    .split("\n")
    .map((l) => l.replace(/^\s*\*\s?/, ""))
    .join(" ");
  return clean(t) || null;
}

/** Quoted gateway method keys of a handler file: `"transfer.export": async …`. */
export function handlerMethods(src: string): string[] {
  return uniq([...src.matchAll(/^\s*"([a-z][\w-]*(?:\.[\w-]+)+)"\s*:/gim)].map((m) => m[1]));
}

// ─── Tools ───────────────────────────────────────────────────────────────

export type ToolInfo = { name: string; description: string; pack: string; source: string };

/**
 * Tool definitions in a TS source: `name: "x"` followed (within the same
 * object) by `description: "…"` / `description: [ "…", … ].join(" ")` /
 * template literal. Best-effort static read — the runtime tool list
 * supplements it (runtime.ts).
 */
export function extractTools(src: string, pack: string, source: string): ToolInfo[] {
  const out: ToolInfo[] = [];
  // `export const FOO_TOOL = "foo_tool";` … `name: FOO_TOOL`
  const consts = new Map<string, string>();
  for (const c of src.matchAll(
    /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*["'`]([a-z][a-z0-9_]{2,})["'`]/g,
  ))
    consts.set(c[1], c[2]);
  const re = /["']?\bname["']?:\s*(?:["'`]([a-z][a-z0-9_]{2,})["'`]|([A-Za-z_$][\w$]*)\b)/g;
  for (const raw of src.matchAll(re)) {
    const name = raw[1] ?? consts.get(raw[2] ?? "");
    if (!name) continue;
    const m = Object.assign([raw[0], name], { index: raw.index }) as unknown as RegExpMatchArray;
    const after = src.slice(m.index! + m[0].length, m.index! + m[0].length + 2500);
    const d = after.match(/["']?\bdescription["']?:\s*/);
    if (!d || d.index! > 600) continue;
    // Another tool/object starts before the description: not ours.
    const between = after.slice(0, d.index);
    if (/["']?\bname["']?:\s*["'`A-Za-z_$]/.test(between)) continue;
    const desc = readStringExpr(after.slice(d.index! + d[0].length));
    if (desc && desc.length > 8) out.push({ name: m[1], description: clean(desc), pack, source });
  }
  return out;
}

function readStringExpr(s: string): string | null {
  const t = s.trimStart();
  const q = t[0];
  if (q === '"' || q === "'" || q === "`") {
    let out = "";
    for (let i = 1; i < t.length; i++) {
      if (t[i] === "\\") {
        out += t[i + 1] ?? "";
        i++;
        continue;
      }
      if (t[i] === q) {
        // String concatenation: "a" + "b"
        const rest = t.slice(i + 1).match(/^\s*\+\s*/);
        if (rest) {
          const more = readStringExpr(t.slice(i + 1 + rest[0].length));
          return more ? out + more : out;
        }
        return q === "`" ? out.replace(/\$\{[^}]*\}/g, "…") : out;
      }
      out += t[i];
    }
    return null;
  }
  if (q === "[") {
    const end = t.indexOf("]");
    if (end < 0) return null;
    const parts = [...t.slice(1, end).matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/gs)].map((m) => m[2]);
    return parts.length ? parts.join(" ").replace(/\\(.)/g, "$1") : null;
  }
  return null;
}

export function toolChunks(tools: ToolInfo[]): ExpertChunk[] {
  const byName = new Map<string, ToolInfo>();
  for (const t of tools) {
    const prev = byName.get(t.name);
    if (!prev || t.description.length > prev.description.length) byName.set(t.name, t);
  }
  return [...byName.values()].map((t) => ({
    id: `tool:${t.name}`,
    kind: "tool" as const,
    title: `Agent tool ${t.name}`,
    text: truncateWords(t.description, 150),
    pack: t.pack,
    keywords: uniq([t.name, humanizeKey(t.name)]),
    tools: [t.name],
    source: t.source,
  }));
}

// ─── Changelogs ──────────────────────────────────────────────────────────

/** `## 2026.11.18` sections of a changelog → release chunks (split when long). */
export function changelogChunks(
  md: string,
  opts: { pack: string; productName: string; source: string; maxVersions?: number },
): ExpertChunk[] {
  const out: ExpertChunk[] = [];
  const sections = md.split(/^## /m).slice(1);
  for (const sec of sections.slice(0, opts.maxVersions ?? 40)) {
    const nl = sec.indexOf("\n");
    const head = clean(sec.slice(0, nl < 0 ? undefined : nl));
    const version = head.match(/\d{4}\.\d{1,2}\.\d+/)?.[0] ?? head.split(" ")[0];
    const body = sec.slice(nl + 1).trim();
    if (!body) continue;
    // Bullets stay intact; split into parts of ≤ ~200 words.
    const blocks = body
      .split(/\n(?=- |\n)/)
      .map((b) => b.trim())
      .filter(Boolean);
    const parts: string[] = [];
    let cur = "";
    for (const b of blocks) {
      if (cur && words(cur) + words(b) > 200) {
        parts.push(cur);
        cur = "";
      }
      cur = cur ? `${cur}\n${truncateWords(b, 200)}` : truncateWords(b, 200);
    }
    if (cur) parts.push(cur);
    parts.forEach((p, i) => {
      const needs = p.match(/Needs InfiniBot (\d{4}\.\d{1,2}\.\d+)/i)?.[1];
      out.push({
        id: `release:${opts.pack}@${version}${i ? `#${i + 1}` : ""}`,
        kind: "release",
        title: `What changed in ${opts.productName} ${version}${parts.length > 1 ? ` (part ${i + 1})` : ""}`,
        text: p,
        pack: opts.pack,
        keywords: uniq([
          version,
          `${opts.productName} ${version}`,
          "changelog",
          "what's new",
          "release notes",
        ]),
        version,
        since: `${opts.productName} ${version}`,
        update: opts.pack === "core" ? "desktop" : "plugin",
        ...(needs
          ? { keywords: uniq([version, `needs infinibot ${needs}`, "changelog", "what's new"]) }
          : {}),
        source: opts.source,
      });
    });
  }
  return out;
}

// ─── Curated facts (./facts/*.md) ────────────────────────────────────────

const FACT_KINDS = new Set<ExpertChunkKind>([
  "troubleshoot",
  "limitation",
  "howto",
  "concept",
  "deployment",
  "plan",
  "release",
]);
const UPDATE_KINDS = new Set<UpdateKind>(["desktop", "plugin", "cloud", "config", "none"]);
const SURFACES = new Set<Surface>(["desktop", "cloud", "selfhost"]);

export type FactParseIssue = { file: string; id?: string; problem: string };

export function parseFacts(
  md: string,
  file: string,
): { chunks: ExpertChunk[]; issues: FactParseIssue[] } {
  const issues: FactParseIssue[] = [];
  const fm = md.match(/^---\n([\s\S]*?)\n---\n/);
  const meta: Record<string, string> = {};
  for (const line of (fm?.[1] ?? "").split("\n")) {
    const m = line.match(/^(\w+):\s*(.*?)\s*(#.*)?$/);
    if (m) meta[m[1]] = m[2];
  }
  const pack = meta.pack || "core";
  const body = fm ? md.slice(fm[0].length) : md;
  const chunks: ExpertChunk[] = [];
  for (const sec of body.split(/^## /m).slice(1)) {
    const nl = sec.indexOf("\n");
    const head = sec.slice(0, nl < 0 ? undefined : nl).trim();
    const [rawId, ...titleParts] = head.split("|");
    const id = rawId.trim();
    const title = titleParts.join("|").trim() || id;
    const lines = sec.slice(nl + 1).split("\n");
    const fields: Record<string, string> = {};
    let i = 0;
    for (; i < lines.length; i++) {
      const m = lines[i].match(
        /^(kind|keywords|nav|rpc|tools|settings|update|appliesTo|since):\s*(.*)$/,
      );
      if (!m) {
        if (lines[i].trim() === "" && Object.keys(fields).length) {
          i++;
          break;
        }
        if (lines[i].trim() === "") continue;
        break;
      }
      fields[m[1]] = m[2].trim();
    }
    const text = lines.slice(i).join("\n").trim();
    const list = (k: string) =>
      (fields[k] ?? "")
        .split(",")
        .map((s) => s.trim().replace(/^`|`$/g, ""))
        .filter(Boolean);
    const kind = (fields.kind ?? "concept") as ExpertChunkKind;
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) issues.push({ file, id, problem: "bad id" });
    if (!FACT_KINDS.has(kind)) issues.push({ file, id, problem: `bad kind ${kind}` });
    if (!text) issues.push({ file, id, problem: "empty body" });
    const update = fields.update as UpdateKind | undefined;
    if (update && !UPDATE_KINDS.has(update))
      issues.push({ file, id, problem: `bad update ${update}` });
    const appliesTo = list("appliesTo") as Surface[];
    for (const s of appliesTo)
      if (!SURFACES.has(s)) issues.push({ file, id, problem: `bad appliesTo ${s}` });
    chunks.push({
      id: `fact:${id}`,
      kind,
      title,
      text: truncateWords(text.replace(/\n{3,}/g, "\n\n"), 260),
      pack,
      keywords: uniq([...list("keywords"), title]),
      ...(list("nav").length ? { nav: list("nav") } : {}),
      ...(list("rpc").length ? { rpc: list("rpc") } : {}),
      ...(list("tools").length ? { tools: list("tools") } : {}),
      ...(list("settings").length ? { settings: list("settings") } : {}),
      ...(update ? { update } : {}),
      ...(appliesTo.length ? { appliesTo } : {}),
      ...(fields.since ? { since: fields.since } : {}),
      source: file,
    });
  }
  return { chunks, issues };
}

// ─── UI map entries → chunks (runtime) ───────────────────────────────────

const ENTRY_KIND: Record<KnowledgeEntry["kind"], ExpertChunkKind> = {
  page: "page",
  subview: "page",
  section: "page",
  plugin: "plugin",
  "plugin-detail": "plugin",
  "plugin-settings": "setting",
  control: "control",
  "setup-check": "check",
  tool: "tool",
  flow: "flow",
  doc: "doc",
};

export function entryToChunk(e: KnowledgeEntry): ExpertChunk {
  const crumb = e.breadcrumb.join(" › ");
  const lines = [
    e.summary,
    `Where: ${crumb}${e.route ? ` (${e.route})` : ""}.`,
    e.requiresPlugin ? `Only while the ${e.requiresPlugin} plugin is enabled.` : "",
    e.localOnly ? "Not available on InfiniBot Cloud." : "",
    ...(e.steps?.length ? ["Steps:", ...e.steps.map((s, i) => `${i + 1}. ${s}`)] : []),
    typeof e.facts?.onPage === "string" ? `On the page: ${e.facts.onPage}` : "",
  ].filter(Boolean);
  return {
    id: e.id,
    kind: ENTRY_KIND[e.kind] ?? "page",
    title: e.title,
    text: truncateWords(lines.join("\n"), 200),
    pack: e.pluginId ?? e.requiresPlugin ?? "core",
    keywords: uniq([...e.keywords, ...e.breadcrumb]),
    nav: e.targets,
    ...(e.kind === "tool" ? { tools: [e.title] } : {}),
    ...(e.localOnly ? { appliesTo: ["desktop", "selfhost"] as Surface[] } : {}),
    source: e.source,
  };
}

/** Patterns that must never appear in shipped knowledge (customer-facing). */
export const PRIVATE_PATTERNS: RegExp[] = [
  /\/home\/[a-z]/i,
  /[\w.+-]+@(gmail|yahoo|outlook|hotmail|icloud)\.com/i,
  /\b6[0-9]{9}\b/,
  /\bib-gw-[0-9a-f]{6,}/i,
  /\brt-[0-9a-f]{8}\b/,
  /\brollback-pre-/i,
  /\bdist\.pre-/i,
  /\bcontrol-ui\.prev-/i,
];
