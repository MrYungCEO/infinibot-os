/**
 * Parameter handling for AI-first actions and parameterised targets:
 * validation against the compact schema, `{name}` template filling, and
 * entity resolution ("Alex", "both groups" → ids). Pure except for the
 * injected `call` used to list entities.
 */

import type { UiEntitySpec, UiParamSchema } from "./types.js";

export type Caller = (spec: {
  rpc?: string;
  tool?: string;
  params?: Record<string, unknown>;
}) => Promise<unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Coerce + check params against a schema; returns errors (empty = ok). */
export function validateParams(
  schema: UiParamSchema | undefined,
  params: Record<string, unknown>,
): { params: Record<string, unknown>; errors: string[] } {
  const out = { ...params };
  const errors: string[] = [];
  if (!schema || schema.any || schema.type !== "object" || !schema.properties)
    return { params: out, errors };
  for (const req of schema.required ?? []) {
    if (out[req] === undefined || out[req] === null || out[req] === "")
      errors.push(`missing "${req}"`);
  }
  for (const [k, s] of Object.entries(schema.properties)) {
    let v = out[k];
    if (v === undefined) continue;
    if (s.type === "boolean" && typeof v === "string") {
      const t = v.trim().toLowerCase();
      if (["true", "on", "yes", "1", "enable", "enabled"].includes(t)) v = true;
      else if (["false", "off", "no", "0", "disable", "disabled"].includes(t)) v = false;
    }
    if (
      (s.type === "number" || s.type === "integer") &&
      typeof v === "string" &&
      v.trim() &&
      !Number.isNaN(Number(v))
    )
      v = Number(v);
    if (s.type === "boolean" && typeof v !== "boolean") errors.push(`"${k}" must be true/false`);
    if ((s.type === "number" || s.type === "integer") && typeof v !== "number")
      errors.push(`"${k}" must be a number`);
    if (s.enum && !s.enum.includes(v as never)) {
      const hit = s.enum.find((e) => String(e).toLowerCase() === String(v).toLowerCase());
      if (hit !== undefined) v = hit;
      else errors.push(`"${k}" must be one of ${s.enum.join(", ")}`);
    }
    out[k] = v;
  }
  return { params: out, errors };
}

/** Compact one-line param doc: `id*:string, enabled*:boolean, theme:system|light|dark`. */
export function describeParams(schema: UiParamSchema | undefined): string {
  if (!schema) return "";
  if (schema.any || !schema.properties) return schema.description ?? "any";
  const req = new Set(schema.required ?? []);
  return Object.entries(schema.properties)
    .map(
      ([k, s]) => `${k}${req.has(k) ? "*" : ""}:${s.enum ? s.enum.join("|") : (s.type ?? "any")}`,
    )
    .join(", ");
}

/** Read a dotted path (`account.label`). */
export function pick(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!isRecord(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/** Set a dotted path into a fresh nested object: ("a.b", 1) → {a:{b:1}}. */
export function nestPath(path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".").filter(Boolean);
  const root: Record<string, unknown> = {};
  let cur = root;
  parts.forEach((p, i) => {
    if (i === parts.length - 1) cur[p] = value;
    else {
      const next: Record<string, unknown> = {};
      cur[p] = next;
      cur = next;
    }
  });
  return root;
}

/** Deep merge (b wins). */
export function deepMerge(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = isRecord(v) && isRecord(out[k]) ? deepMerge(out[k] as Record<string, unknown>, v) : v;
  }
  return out;
}

/**
 * Fill `{name}` placeholders. Query params that end up empty are dropped
 * (`/agents?edit=x&section=` → `/agents?edit=x`); `mode` decides escaping.
 */
export function fillTemplate(
  tpl: string,
  values: Record<string, unknown>,
  mode: "route" | "css" | "plain" = "plain",
): string {
  let s = tpl.replace(/\{([a-zA-Z][\w]*)\}/g, (_m, k: string) => {
    const v = values[k];
    if (v === undefined || v === null) return "";
    const raw = String(v);
    if (mode === "route") return encodeURIComponent(raw);
    if (mode === "css") return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return raw;
  });
  if (mode === "route" && s.includes("?")) {
    const [path, query] = s.split("?");
    const sp = new URLSearchParams(query);
    for (const [k, v] of [...sp.entries()]) if (!v) sp.delete(k);
    const qs = sp.toString();
    s = `${path}${qs ? `?${qs}` : ""}`;
  }
  return s;
}

/** Fill placeholders throughout a JSON value (routes in `route` fields get route escaping). */
export function fillDeep<T>(value: T, values: Record<string, unknown>): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string")
      return fillTemplate(
        v,
        values,
        key === "route" ? "route" : /selector/i.test(key ?? "") ? "css" : "plain",
      );
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(value) as T;
}

const ALL_WORDS = new Set([
  "*",
  "all",
  "both",
  "every",
  "each",
  "everything",
  "all of them",
  "both of them",
  "all groups",
  "both groups",
  "all sources",
  "both sources",
  "all accounts",
  "both accounts",
]);

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export type EntityRow = { id: string; labels: string[]; raw: Record<string, unknown> };

/** Find the entity array in an RPC/tool response. */
export function entityRows(res: unknown, spec: UiEntitySpec): EntityRow[] {
  let list: unknown = spec.list ? pick(res, spec.list) : undefined;
  if (!Array.isArray(list)) {
    if (Array.isArray(res)) list = res;
    else if (isRecord(res)) list = Object.values(res).find((v) => Array.isArray(v));
  }
  if (!Array.isArray(list)) return [];
  const idKey = spec.id ?? "id";
  const labelKeys = spec.label ?? ["name", "label", "title"];
  const rows: EntityRow[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = pick(item, idKey);
    if (typeof id !== "string" && typeof id !== "number") continue;
    const labels = labelKeys
      .map((k) => pick(item, k))
      .filter((x): x is string | number => typeof x === "string" || typeof x === "number")
      .map(String);
    rows.push({ id: String(id), labels, raw: item });
  }
  return rows;
}

export type EntityMatch =
  | { ok: true; ids: string[]; labels: string[] }
  | { ok: false; error: string; candidates: Array<{ id: string; label: string }> };

/** Match user words against entity rows. Supports "all"/"both" and "A and B". */
export function matchEntities(raw: unknown, rows: EntityRow[], noun = "item"): EntityMatch {
  const cands = rows.slice(0, 20).map((r) => ({ id: r.id, label: r.labels[0] ?? r.id }));
  const values = Array.isArray(raw) ? raw.map(String) : [String(raw ?? "")];
  const ids: string[] = [];
  const labels: string[] = [];
  for (const value of values) {
    const v = value.trim();
    if (!v) return { ok: false, error: `which ${noun}?`, candidates: cands };
    if (ALL_WORDS.has(norm(v)) || /^(all|both|every)\b/.test(norm(v))) {
      if (!rows.length) return { ok: false, error: `there are no ${noun}s yet`, candidates: [] };
      for (const r of rows)
        if (!ids.includes(r.id)) (ids.push(r.id), labels.push(r.labels[0] ?? r.id));
      continue;
    }
    const parts = v.split(/\s*(?:,|&|\band\b|\+)\s*/i).filter(Boolean);
    for (const part of parts) {
      const exactId = rows.find((r) => r.id === part);
      const n = norm(part);
      const exact = exactId ?? rows.find((r) => r.labels.some((l) => norm(l) === n));
      let hit = exact;
      if (!hit) {
        const partial = rows.filter((r) =>
          r.labels.some((l) => {
            const nl = norm(l);
            return (
              nl.includes(n) ||
              n.includes(nl) ||
              n.split(" ").every((w) => nl.split(" ").includes(w))
            );
          }),
        );
        if (partial.length === 1) hit = partial[0];
        else if (partial.length > 1)
          return {
            ok: false,
            error: `"${part}" matches ${partial.length} ${noun}s — which one?`,
            candidates: partial.map((r) => ({ id: r.id, label: r.labels[0] ?? r.id })),
          };
      }
      if (!hit) return { ok: false, error: `no ${noun} called "${part}"`, candidates: cands };
      if (!ids.includes(hit.id)) (ids.push(hit.id), labels.push(hit.labels[0] ?? hit.id));
    }
  }
  return { ok: true, ids, labels };
}

/** Resolve every entity param in place. Returns per-param resolution (for fan-out + messages). */
export async function resolveEntities(
  entities: Record<string, UiEntitySpec> | undefined,
  params: Record<string, unknown>,
  call: Caller,
): Promise<
  | {
      ok: true;
      params: Record<string, unknown>;
      resolved: Record<string, { ids: string[]; labels: string[] }>;
    }
  | { ok: false; param: string; error: string; candidates: Array<{ id: string; label: string }> }
> {
  const out = { ...params };
  const resolved: Record<string, { ids: string[]; labels: string[] }> = {};
  for (const [name, spec] of Object.entries(entities ?? {})) {
    const v = out[name];
    if (v === undefined || v === null || v === "") continue;
    let res: unknown;
    try {
      res = await call({
        rpc: spec.rpc,
        tool: spec.tool,
        params: spec.rpc ? spec.params : spec.args,
      });
    } catch (err) {
      // Can't list them (plugin off, older gateway): pass the value through.
      resolved[name] = { ids: [String(v)], labels: [String(v)] };
      void err;
      continue;
    }
    const m = matchEntities(v, entityRows(res, spec), spec.noun);
    if (!m.ok) return { ok: false, param: name, error: m.error, candidates: m.candidates };
    resolved[name] = { ids: m.ids, labels: m.labels };
    out[name] = m.ids.length === 1 ? m.ids[0] : m.ids;
  }
  return { ok: true, params: out, resolved };
}
