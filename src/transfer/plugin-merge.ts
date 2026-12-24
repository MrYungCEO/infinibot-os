/**
 * Plugin-aware JSON merge for `plugin-data/<id>/…` during an import.
 *
 * Plain file merge keeps a target file that differs from the incoming one. A
 * plugin that was just installed on the target already wrote its own DEFAULT
 * settings, so the source's real settings were silently dropped (Infinitrade:
 * the copier arrived empty). This module decides per file:
 *
 *   incoming  the target's doc is pristine (a default / empty one): take the source's
 *   merged    both have content and a merge rule exists: structural union
 *   keep      both have content, no rule: keep the target's (the incoming copy is
 *             set aside so the user can "Use the incoming version" with one click)
 *
 * Rules come from the built-in registry below (Infinitrade) and from a plugin's
 * own manifest: `infinibot.plugin.json` → `"transfer": { "merge": [JsonMergeRule…] }`.
 */
import fs from "node:fs";
import path from "node:path";

export type MergeArraySpec = string | { path: string; id?: string };

export type JsonMergeRule = {
  /** File inside plugin-data/<id>/ (POSIX). `*` matches within one path segment. */
  file: string;
  /** Arrays of objects merged by id (default id key "id"). "" = the document itself. */
  arrays?: MergeArraySpec[];
  /** Objects merged by key ("" = the document itself). Same-key values: union when both are id-arrays, else incoming unless the target's is newer (updatedAt). */
  maps?: string[];
  /** Paths whose emptiness on the target means "pristine" (default: generic detection). */
  content?: string[];
  /** Everything not listed in arrays/maps: which side wins (default incoming). */
  rest?: "incoming" | "target";
};

export type MergeContext = {
  pluginId: string;
  /** Path inside plugin-data/<id>/. */
  rel: string;
  /** False when the incoming encrypted credentials can't be used on the target (no passphrase / secrets skipped / different key kept). */
  secretsUsable: boolean;
};

export type MergeDecision =
  | { action: "incoming"; reason: string }
  | { action: "merged"; doc: unknown; reason: string; notes: string[] }
  | { action: "keep"; reason: string };

type PostHook = (
  merged: Record<string, unknown>,
  target: Record<string, unknown>,
  incoming: Record<string, unknown>,
  ctx: MergeContext,
  notes: string[],
) => void;

type BuiltinRule = JsonMergeRule & { post?: PostHook };

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

function getPath(doc: unknown, p: string): unknown {
  if (!p) return doc;
  let cur: unknown = doc;
  for (const k of p.split(".")) {
    if (!isObj(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function setPath(doc: Record<string, unknown>, p: string, v: unknown): void {
  const keys = p.split(".");
  let cur = doc;
  for (const k of keys.slice(0, -1)) {
    if (!isObj(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1] as string] = v;
}

function stamp(v: unknown): number {
  if (!isObj(v)) return Number.NaN;
  const u = v.updatedAt;
  if (typeof u === "number") return u;
  if (typeof u === "string") return Date.parse(u);
  return Number.NaN;
}

/** The target's copy wins only when it is strictly newer by updatedAt. */
function targetNewer(t: unknown, i: unknown): boolean {
  const a = stamp(t);
  const b = stamp(i);
  return Number.isFinite(a) && (!Number.isFinite(b) || a > b);
}

function isIdArray(v: unknown, id = "id"): v is Record<string, unknown>[] {
  return (
    Array.isArray(v) &&
    v.every((x) => isObj(x) && (typeof x[id] === "string" || typeof x[id] === "number"))
  );
}

/** Union by id: incoming wins on the same id unless the target's is newer. Target order first, new incoming appended. */
export function unionById(
  target: unknown,
  incoming: unknown,
  id = "id",
): { out: unknown[]; added: number; updated: number; keptNewer: number } {
  const t = Array.isArray(target) ? target : [];
  const i = Array.isArray(incoming) ? incoming : [];
  if (!isIdArray(t, id) || !isIdArray(i, id)) {
    // No ids (logs, audit trails): keep the target's entries, append the incoming
    // ones it doesn't already have.
    const have = new Set(t.map((x) => JSON.stringify(x)));
    const extra = i.filter((x) => !have.has(JSON.stringify(x)));
    return { out: [...t, ...extra], added: extra.length, updated: 0, keptNewer: 0 };
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const x of i) byId.set(String(x[id]), x);
  const out: unknown[] = [];
  const seen = new Set<string>();
  let updated = 0;
  let keptNewer = 0;
  for (const x of t) {
    const k = String(x[id]);
    seen.add(k);
    const inc = byId.get(k);
    if (!inc) out.push(x);
    else if (targetNewer(x, inc)) {
      out.push(x);
      keptNewer += 1;
    } else {
      out.push(inc);
      updated += 1;
    }
  }
  let added = 0;
  for (const x of i) {
    if (seen.has(String(x[id]))) continue;
    out.push(x);
    added += 1;
  }
  return { out, added, updated, keptNewer };
}

function mergeMap(target: unknown, incoming: unknown): Record<string, unknown> {
  const t = isObj(target) ? target : {};
  const i = isObj(incoming) ? incoming : {};
  const out: Record<string, unknown> = { ...t };
  for (const [k, v] of Object.entries(i)) {
    if (!(k in out)) out[k] = v;
    else if (isIdArray(out[k]) && isIdArray(v)) out[k] = unionById(out[k], v).out;
    else if (!targetNewer(out[k], v)) out[k] = v;
  }
  return out;
}

function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (isObj(v)) return Object.keys(v).length === 0;
  return false;
}

/**
 * Generic "fresh default" detection: no non-empty array anywhere and no record
 * carrying an id. Scalars (versions, toggles, timestamps) don't count as user content.
 */
export function isPristineJson(doc: unknown): boolean {
  if (Array.isArray(doc)) return doc.length === 0;
  if (!isObj(doc)) return doc === null || doc === undefined || doc === "";
  if (typeof doc.id === "string" && doc.id) return false;
  return Object.values(doc).every((v) =>
    Array.isArray(v) ? v.length === 0 : isObj(v) ? isPristineJson(v) : true,
  );
}

function pristineFor(doc: unknown, rule: JsonMergeRule | null): boolean {
  if (Array.isArray(doc)) return doc.length === 0;
  if (rule?.content?.length) return rule.content.every((p) => isEmptyValue(getPath(doc, p)));
  return isPristineJson(doc);
}

// ── built-in rules ──────────────────────────────────────────────────────────

const infinitradeSettingsPost: PostHook = (merged, target, incoming) => {
  // Safety: a kill switch engaged on either side stays engaged.
  const tk = isObj(target.killSwitch) ? target.killSwitch : {};
  const ik = isObj(incoming.killSwitch) ? incoming.killSwitch : {};
  if (tk.engaged === true || ik.engaged === true)
    merged.killSwitch = { ...ik, ...(tk.engaged === true ? tk : {}), engaged: true };
  // The routes migration marker only stays when both sides were migrated
  // (otherwise the copier re-runs its idempotent migration on load).
  const tm = isObj(target.migrations) ? target.migrations.routes : undefined;
  const im = isObj(incoming.migrations) ? incoming.migrations.routes : undefined;
  if (tm && im)
    merged.migrations = { ...(target.migrations as object), ...(incoming.migrations as object) };
  else delete merged.migrations;
};

const infinitradeDeskPost: PostHook = (merged, target, incoming, ctx, notes) => {
  if (ctx.secretsUsable) return;
  // The incoming broker logins can't be decrypted here: keep the target's own
  // connections, mark source-only ones for a fresh sign-in.
  const tConns = Array.isArray(target.connections)
    ? (target.connections as Record<string, unknown>[])
    : [];
  const tIds = new Set(tConns.map((c) => String(c.id)));
  const iConns = Array.isArray(incoming.connections)
    ? (incoming.connections as Record<string, unknown>[])
    : [];
  const out: Record<string, unknown>[] = [...tConns];
  let relogin = 0;
  for (const c of iConns) {
    if (tIds.has(String(c.id))) continue;
    out.push({
      ...c,
      status: "error",
      lastError: "Sign in again: this login came from another instance without its key",
    });
    relogin += 1;
  }
  merged.connections = out;
  if (typeof target.primaryAccountId === "string" && target.primaryAccountId)
    merged.primaryAccountId = target.primaryAccountId;
  notes.push(
    `broker: kept this instance's ${tConns.length} connection(s) (the incoming logins can't be decrypted here)${relogin ? `; ${relogin} from the source need a fresh sign-in` : ""}`,
  );
};

const BUILTIN: Record<string, BuiltinRule[]> = {
  infinitrade: [
    {
      file: "copier/settings.json",
      arrays: ["sources", "profiles"],
      maps: ["accounts", "aliases"],
      content: ["sources", "profiles", "accounts", "aliases"],
      post: infinitradeSettingsPost,
    },
    {
      file: "copier/forward.json",
      maps: ["sources"],
      arrays: [],
      content: ["sources", "guildId", "channelId"],
    },
    {
      file: "copier/forward-teaser.json",
      maps: ["sources"],
      arrays: [{ path: "posts", id: "key" }],
      content: ["sources", "posts"],
    },
    {
      file: "copier/journal.json",
      arrays: ["feed", "groups", "audit"],
      content: ["feed", "groups", "audit"],
    },
    { file: "copier/strategy/journal.json", arrays: [""] },
    { file: "copier/strategy/versions.json", maps: [""] },
    {
      file: "copier/strategy/reports.json",
      arrays: ["verification", "backtests"],
      content: ["verification", "backtests"],
    },
    {
      file: "broker/desk.json",
      arrays: ["connections", "accounts"],
      content: ["connections", "accounts"],
      rest: "target",
      post: infinitradeDeskPost,
    },
    { file: "omnitrade/indicators.json", arrays: ["indicators"], content: ["indicators"] },
    { file: "omnitrade/scanner-settings.json", maps: [""] },
    { file: "alerts/*.json", arrays: ["rules", "alerts"], maps: [] },
  ],
};

function globToRe(g: string): RegExp {
  const esc = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp(`^${esc}$`);
}

/** Merge rules a plugin declares in its manifest (`transfer.merge`). */
export function readDeclaredRules(pluginDirs: string[]): JsonMergeRule[] {
  for (const dir of pluginDirs) {
    const file = path.join(dir, "infinibot.plugin.json");
    try {
      const m = JSON.parse(fs.readFileSync(file, "utf8")) as { transfer?: { merge?: unknown } };
      const rules = m.transfer?.merge;
      if (!Array.isArray(rules)) continue;
      return rules.filter((r): r is JsonMergeRule => isObj(r) && typeof r.file === "string");
    } catch {
      // not there
    }
  }
  return [];
}

export function findRule(
  pluginId: string,
  rel: string,
  declared: JsonMergeRule[] = [],
): BuiltinRule | null {
  for (const r of [...declared, ...(BUILTIN[pluginId] ?? [])])
    if (globToRe(r.file).test(rel)) return r;
  return null;
}

export function hasMergeRules(pluginId: string, declared: JsonMergeRule[] = []): boolean {
  return declared.length > 0 || Boolean(BUILTIN[pluginId]?.length);
}

/** Apply one rule to two parsed docs. */
export function mergeWithRule(
  rule: BuiltinRule,
  target: unknown,
  incoming: unknown,
  ctx: MergeContext,
): { doc: unknown; notes: string[] } {
  const notes: string[] = [];
  // Whole-document arrays (older files are a bare list).
  if (Array.isArray(target) && Array.isArray(incoming)) {
    const spec = rule.arrays?.find((a) => (typeof a === "string" ? a : a.path) === "");
    const u = unionById(
      target,
      incoming,
      !spec || typeof spec === "string" ? "id" : (spec.id ?? "id"),
    );
    notes.push(
      `${u.added} added, ${u.updated} updated${u.keptNewer ? `, ${u.keptNewer} newer here kept` : ""}`,
    );
    return { doc: u.out, notes };
  }
  if (rule.maps?.includes("")) {
    return { doc: mergeMap(target, incoming), notes };
  }
  const t = isObj(target) ? target : {};
  const i = isObj(incoming) ? incoming : {};
  const merged: Record<string, unknown> = rule.rest === "target" ? { ...i, ...t } : { ...t, ...i };
  for (const spec of rule.arrays ?? []) {
    const p = typeof spec === "string" ? spec : spec.path;
    const id = typeof spec === "string" ? "id" : (spec.id ?? "id");
    if (getPath(t, p) === undefined && getPath(i, p) === undefined) continue;
    const u = unionById(getPath(t, p), getPath(i, p), id);
    setPath(merged, p, u.out);
    if (u.added || u.updated || u.keptNewer)
      notes.push(
        `${p}: ${u.added} added, ${u.updated} updated${u.keptNewer ? `, ${u.keptNewer} newer here kept` : ""}`,
      );
  }
  for (const p of rule.maps ?? []) {
    if (!p || (getPath(t, p) === undefined && getPath(i, p) === undefined)) continue;
    setPath(merged, p, mergeMap(getPath(t, p), getPath(i, p)));
  }
  rule.post?.(merged, t, i, ctx, notes);
  return { doc: merged, notes };
}

/**
 * Decide what to do with one differing plugin-data JSON file. Never throws:
 * unparsable input → keep (the incoming copy is still set aside by the caller).
 */
export function decidePluginJson(
  ctx: MergeContext & { targetText: string; incomingText: string; declared?: JsonMergeRule[] },
): MergeDecision {
  let target: unknown;
  let incoming: unknown;
  try {
    target = JSON.parse(ctx.targetText);
  } catch {
    return { action: "keep", reason: "this instance's file isn't valid JSON" };
  }
  try {
    incoming = JSON.parse(ctx.incomingText);
  } catch {
    return { action: "keep", reason: "the incoming file isn't valid JSON" };
  }
  const rule = findRule(ctx.pluginId, ctx.rel, ctx.declared);
  if (pristineFor(target, rule))
    return { action: "incoming", reason: "this instance only had the default file" };
  if (!rule) return { action: "keep", reason: "both sides have their own data" };
  if (pristineFor(incoming, rule))
    return { action: "keep", reason: "the incoming file is a default one" };
  const { doc, notes } = mergeWithRule(rule, target, incoming, ctx);
  return { action: "merged", doc, reason: "merged both sides", notes };
}
