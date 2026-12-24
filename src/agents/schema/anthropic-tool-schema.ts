/**
 * Tool input schemas that every model provider accepts.
 *
 * Anthropic's Messages API (and so Claude Code, which forwards MCP tool
 * schemas as-is) rejects a tool whose `input_schema`:
 *   - has `oneOf` / `anyOf` / `allOf` at the TOP level
 *     ("input_schema does not support oneOf, allOf, or anyOf at the top level"),
 *   - or whose top-level `type` is not "object".
 * OpenAI has the same top-level `type: "object"` rule. A TypeBox root
 * `Type.Union([Type.Object(...), ...])` compiles to `{ anyOf: [...] }` with no
 * `type` and trips both.
 *
 * `toProviderSafeInputSchema` flattens such a schema into ONE object:
 *   - the properties of every variant are merged;
 *   - a property that is a constant in each variant (the discriminator, e.g.
 *     `action`) becomes an `enum` of all its values;
 *   - only keys required by EVERY variant stay `required`;
 *   - the per-variant requirements are kept in the description so the model
 *     still knows which fields go together;
 *   - top-level combinators / conditionals are dropped.
 * Arguments are then checked server-side against the ORIGINAL schema
 * (`validateArgsAgainstOriginal`) so tool behaviour is unchanged.
 */

type Json = Record<string, unknown>;

const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;
/** Top-level keywords Anthropic/OpenAI reject or that make no sense once flattened. */
const DROPPED_TOP_LEVEL = ["anyOf", "oneOf", "allOf", "not", "if", "then", "else"] as const;

function isObj(v: unknown): v is Json {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Problems a provider would reject; empty array = compatible. Pure. */
export function providerSchemaProblems(schema: unknown): string[] {
  if (!isObj(schema)) return ["input schema is not a JSON object"];
  const out: string[] = [];
  if (schema.type !== "object")
    out.push(`top-level type is ${JSON.stringify(schema.type)}, not "object"`);
  for (const k of DROPPED_TOP_LEVEL) if (k in schema) out.push(`top-level "${k}"`);
  if ("properties" in schema && !isObj(schema.properties)) out.push("properties is not an object");
  if ("required" in schema) {
    const req = schema.required;
    if (!Array.isArray(req) || req.some((r) => typeof r !== "string")) {
      out.push("required is not a string array");
    } else if (isObj(schema.properties)) {
      const props = schema.properties;
      const missing = req.filter((r) => !(r in props));
      if (missing.length) out.push(`required names unknown properties: ${missing.join(", ")}`);
    }
  }
  return out;
}

function constValues(schema: unknown): unknown[] | undefined {
  if (!isObj(schema)) return undefined;
  if ("const" in schema) return [schema.const];
  if (Array.isArray(schema.enum)) return schema.enum;
  const variants = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null;
  if (!variants) return undefined;
  const vals: unknown[] = [];
  for (const v of variants) {
    const inner = constValues(v);
    if (!inner) return undefined;
    vals.push(...inner);
  }
  return vals;
}

function enumSchema(values: unknown[], from: Json[]): Json {
  const uniq = Array.from(new Set(values));
  const out: Json = {};
  for (const src of from) {
    for (const k of ["title", "description", "default"]) {
      if (!(k in out) && k in src) out[k] = src[k];
    }
  }
  const types = new Set(uniq.map((v) => (v === null ? "null" : typeof v)));
  if (types.size === 1) {
    const t = [...types][0];
    if (t === "string" || t === "number" || t === "boolean") out.type = t;
  }
  out.enum = uniq;
  return out;
}

/** Merge two schemas for the same property name coming from different variants. */
function mergeProperty(a: unknown, b: unknown): unknown {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  const av = constValues(a);
  const bv = constValues(b);
  if (av && bv) return enumSchema([...av, ...bv], [a, b].filter(isObj));
  // Different shapes for the same key: accept either (nested anyOf is allowed).
  const flat = (s: unknown): unknown[] =>
    isObj(s) && Array.isArray(s.anyOf) && Object.keys(s).length === 1 ? s.anyOf : [s];
  const seen = new Set<string>();
  const anyOf: unknown[] = [];
  for (const s of [...flat(a), ...flat(b)]) {
    const key = JSON.stringify(s);
    if (seen.has(key)) continue;
    seen.add(key);
    anyOf.push(s);
  }
  return { anyOf };
}

/** Expand nested top-level combinators into a flat list of object variants. */
function collectVariants(schema: Json, mode: "any" | "all"): Json[] {
  const out: Json[] = [];
  const key = mode === "all" ? "allOf" : Array.isArray(schema.anyOf) ? "anyOf" : "oneOf";
  for (const v of (schema[key] as unknown[]) ?? []) {
    if (!isObj(v)) continue;
    const nested = COMBINATORS.find((k) => Array.isArray(v[k]));
    if (nested && !isObj(v.properties)) {
      out.push(...collectVariants(v, nested === "allOf" ? "all" : "any"));
    } else {
      out.push(v);
    }
  }
  return out;
}

function describeVariant(v: Json, discriminators: string[]): string {
  const props = isObj(v.properties) ? v.properties : {};
  const tag = discriminators
    .map((d) => {
      const vals = constValues(props[d]);
      return vals && vals.length === 1 ? `${d}=${JSON.stringify(vals[0])}` : null;
    })
    .filter(Boolean)
    .join(", ");
  const req = Array.isArray(v.required)
    ? (v.required as string[]).filter((r) => !discriminators.includes(r))
    : [];
  const head = tag || (typeof v.description === "string" ? v.description : "variant");
  return `${head}${req.length ? `: requires ${req.join(", ")}` : ""}`;
}

export type ProviderSafeResult = {
  schema: Json;
  /** True when the top level had combinators that were flattened away. */
  flattened: boolean;
};

/**
 * Return a provider-safe copy of a tool input schema (see file header).
 * Already-compatible schemas come back structurally unchanged (only a
 * missing `properties` object is added). Pure; never throws.
 */
export function toProviderSafeInputSchema(input: unknown): ProviderSafeResult {
  if (!isObj(input)) return { schema: { type: "object", properties: {} }, flattened: false };
  const schema: Json = { ...input };
  const combinator = COMBINATORS.find((k) => Array.isArray(schema[k]));
  let flattened = false;
  let out: Json;

  if (!combinator) {
    out = schema;
  } else {
    flattened = true;
    const mode = combinator === "allOf" ? "all" : "any";
    const variants = collectVariants(schema, mode);
    const objectVariants = variants.filter((v) => isObj(v.properties) || Array.isArray(v.required));
    const properties: Json = isObj(schema.properties) ? { ...schema.properties } : {};
    for (const v of objectVariants) {
      for (const [k, p] of Object.entries(isObj(v.properties) ? v.properties : {})) {
        properties[k] = mergeProperty(properties[k], p);
      }
    }
    const baseRequired = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    let required: string[];
    if (mode === "all") {
      required = Array.from(
        new Set([
          ...baseRequired,
          ...objectVariants.flatMap((v) =>
            Array.isArray(v.required) ? (v.required as string[]) : [],
          ),
        ]),
      );
    } else {
      const counts = new Map<string, number>();
      for (const v of objectVariants) {
        for (const r of new Set(Array.isArray(v.required) ? (v.required as string[]) : []))
          counts.set(r, (counts.get(r) ?? 0) + 1);
      }
      required = Array.from(
        new Set([
          ...baseRequired,
          ...[...counts]
            .filter(([, n]) => n === objectVariants.length && objectVariants.length > 0)
            .map(([k]) => k),
        ]),
      );
    }
    // Discriminators: properties that are a single constant in ≥2 variants.
    const discriminators = Object.keys(properties).filter(
      (k) =>
        objectVariants.filter((v) => {
          const vals = constValues(isObj(v.properties) ? v.properties[k] : undefined);
          return vals && vals.length === 1;
        }).length >= 2,
    );
    let description = typeof schema.description === "string" ? schema.description : "";
    if (mode === "any" && objectVariants.length > 1) {
      const lines = objectVariants.map((v) => `- ${describeVariant(v, discriminators)}`);
      description = `${description ? `${description}\n\n` : ""}Argument shapes (use one):\n${lines.join("\n")}`;
    }
    out = { ...schema };
    out.properties = properties;
    if (required.length) out.required = required.filter((r) => r in properties);
    else delete out.required;
    if (description) out.description = description;
    if (!("additionalProperties" in out)) {
      // A union of closed objects stays closed; otherwise leave open.
      const allClosed =
        objectVariants.length > 0 && objectVariants.every((v) => v.additionalProperties === false);
      if (allClosed) out.additionalProperties = false;
    }
  }

  for (const k of DROPPED_TOP_LEVEL) delete out[k];
  if (out.type !== "object") out.type = "object";
  if (!isObj(out.properties)) out.properties = {};
  if ("required" in out) {
    const props = out.properties as Json;
    const req = Array.isArray(out.required)
      ? (out.required as unknown[]).filter((r): r is string => typeof r === "string" && r in props)
      : [];
    if (req.length) out.required = req;
    else delete out.required;
  }
  return { schema: out, flattened };
}

// ── server-side validation against the original schema ────────────────────

function typeOk(type: unknown, v: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => {
    switch (t) {
      case "object":
        return isObj(v);
      case "array":
        return Array.isArray(v);
      case "string":
        return typeof v === "string";
      case "integer":
        return typeof v === "number" && Number.isInteger(v);
      case "number":
        return typeof v === "number" && Number.isFinite(v);
      case "boolean":
        return typeof v === "boolean";
      case "null":
        return v === null;
      default:
        return true;
    }
  });
}

function discriminatorMatches(variant: unknown, value: unknown): boolean {
  if (!isObj(variant) || !isObj(value) || !isObj(variant.properties)) return false;
  let any = false;
  for (const [k, p] of Object.entries(variant.properties)) {
    const vals = constValues(p);
    if (!vals || vals.length !== 1) continue;
    any = true;
    if (JSON.stringify(vals[0]) !== JSON.stringify(value[k])) return false;
  }
  return any;
}

/**
 * Small structural JSON-Schema check (type / const / enum / required /
 * properties / items / anyOf / oneOf / allOf / additionalProperties:false).
 * Enough to tell which union variant a set of args matches; unknown
 * keywords pass. Returns the first problem, or null when valid.
 */
export function checkJsonSchema(schema: unknown, value: unknown, path = "args"): string | null {
  if (!isObj(schema)) return null;
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    return `${path} must be ${JSON.stringify(schema.const)}`;
  }
  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))
  ) {
    return `${path} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`;
  }
  if (schema.type !== undefined && !typeOk(schema.type, value)) {
    return `${path} must be ${Array.isArray(schema.type) ? schema.type.join("|") : String(schema.type)}`;
  }
  if (Array.isArray(schema.allOf)) {
    for (const s of schema.allOf) {
      const err = checkJsonSchema(s, value, path);
      if (err) return err;
    }
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    if (!Array.isArray(schema[key])) continue;
    const variants = schema[key] as unknown[];
    const errs = variants.map((s) => checkJsonSchema(s, value, path));
    if (!errs.some((e) => e === null)) {
      // Report the variant whose constants (the discriminator) the args hit.
      const hit = variants.findIndex((s) => discriminatorMatches(s, value));
      return (hit >= 0 ? errs[hit] : errs.find(Boolean)) ?? `${path} matches no allowed shape`;
    }
  }
  if (isObj(value)) {
    const props = isObj(schema.properties) ? schema.properties : {};
    for (const r of Array.isArray(schema.required) ? schema.required : []) {
      if (typeof r === "string" && value[r] === undefined) return `${path}.${r} is required`;
    }
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (k in props) {
        const err = checkJsonSchema(props[k], v, `${path}.${k}`);
        if (err) return err;
      } else if (schema.additionalProperties === false) {
        return `${path}.${k} is not allowed`;
      }
    }
  }
  if (Array.isArray(value) && isObj(schema.items)) {
    for (let i = 0; i < value.length; i++) {
      const err = checkJsonSchema(schema.items, value[i], `${path}[${i}]`);
      if (err) return err;
    }
  }
  return null;
}

/**
 * For tools whose schema was flattened: check the args against the original
 * union so a mixed / incomplete shape gets a clear error instead of reaching
 * the tool. Returns null when the args are fine (or the schema had no
 * top-level union, in which case nothing changes).
 */
export function validateArgsAgainstOriginal(original: unknown, args: unknown): string | null {
  if (!isObj(original) || !COMBINATORS.some((k) => Array.isArray(original[k]))) return null;
  const err = checkJsonSchema(original, args);
  if (!err) return null;
  const { schema } = toProviderSafeInputSchema(original);
  const shapes =
    typeof schema.description === "string"
      ? schema.description.split("Argument shapes (use one):\n")[1]
      : undefined;
  return `Invalid arguments: ${err}.${shapes ? `\nAllowed argument shapes:\n${shapes}` : ""}`;
}
