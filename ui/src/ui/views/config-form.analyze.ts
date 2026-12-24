import { pathKey, schemaType, type JsonSchema } from "./config-form.shared";

export type ConfigSchemaAnalysis = {
  schema: JsonSchema | null;
  unsupportedPaths: string[];
};

const META_KEYS = new Set(["title", "description", "default", "nullable"]);

function isAnySchema(schema: JsonSchema): boolean {
  const keys = Object.keys(schema ?? {}).filter((key) => !META_KEYS.has(key));
  return keys.length === 0;
}

function normalizeEnum(values: unknown[]): { enumValues: unknown[]; nullable: boolean } {
  const filtered = values.filter((value) => value != null);
  const nullable = filtered.length !== values.length;
  const enumValues: unknown[] = [];
  for (const value of filtered) {
    if (!enumValues.some((existing) => Object.is(existing, value))) {
      enumValues.push(value);
    }
  }
  return { enumValues, nullable };
}

export function analyzeConfigSchema(raw: unknown): ConfigSchemaAnalysis {
  if (!raw || typeof raw !== "object") {
    return { schema: null, unsupportedPaths: ["<root>"] };
  }
  return normalizeSchemaNode(raw as JsonSchema, []);
}

function normalizeSchemaNode(
  schema: JsonSchema,
  path: Array<string | number>,
): ConfigSchemaAnalysis {
  const unsupported = new Set<string>();
  const normalized: JsonSchema = { ...schema };
  const pathLabel = pathKey(path) || "<root>";

  if (schema.anyOf || schema.oneOf || schema.allOf) {
    const union = normalizeUnion(schema, path);
    if (union) return union;
    return { schema, unsupportedPaths: [pathLabel] };
  }

  const nullable = Array.isArray(schema.type) && schema.type.includes("null");
  const type =
    schemaType(schema) ??
    (schema.properties || schema.additionalProperties ? "object" : undefined);
  normalized.type = type ?? schema.type;
  normalized.nullable = nullable || schema.nullable;

  if (normalized.enum) {
    const { enumValues, nullable: enumNullable } = normalizeEnum(normalized.enum);
    normalized.enum = enumValues;
    if (enumNullable) normalized.nullable = true;
    if (enumValues.length === 0) unsupported.add(pathLabel);
  }

  if (type === "object") {
    const properties = schema.properties ?? {};
    const normalizedProps: Record<string, JsonSchema> = {};
    for (const [key, value] of Object.entries(properties)) {
      // An untyped leaf ({} — zod transforms/pipes) is a free text value.
      const leaf = value && typeof value === "object" && isAnySchema(value)
        ? ({ ...value, type: "string" } as JsonSchema)
        : value;
      const res = normalizeSchemaNode(leaf, [...path, key]);
      if (res.schema) normalizedProps[key] = res.schema;
      // Bubble inner unsupported paths up — the renderer marks them at
      // their leaf positions. We do NOT taint the current object: a
      // single quirky leaf shouldn't gate editing every supported
      // sibling under e.g. `channels.telegram.accounts`.
      for (const entry of res.unsupportedPaths) unsupported.add(entry);
    }
    normalized.properties = normalizedProps;

    if (schema.additionalProperties === true) {
      unsupported.add(pathLabel);
    } else if (schema.additionalProperties === false) {
      normalized.additionalProperties = false;
    } else if (
      schema.additionalProperties &&
      typeof schema.additionalProperties === "object"
    ) {
      if (!isAnySchema(schema.additionalProperties as JsonSchema)) {
        const res = normalizeSchemaNode(
          schema.additionalProperties as JsonSchema,
          [...path, "*"],
        );
        normalized.additionalProperties =
          res.schema ?? (schema.additionalProperties as JsonSchema);
        // Same — propagate inner unsupported leaves but don't mark the
        // map (e.g. `accounts`) itself as unsupported. Without this,
        // any quirky leaf inside a per-account schema (custom-commands
        // transforms, capability unions, etc.) silently locked the
        // entire Telegram → Accounts editor behind the Raw-mode wall.
        for (const entry of res.unsupportedPaths) unsupported.add(entry);
      }
    }
  } else if (type === "array") {
    const itemsSchema = Array.isArray(schema.items)
      ? schema.items[0]
      : schema.items;
    if (!itemsSchema) {
      unsupported.add(pathLabel);
    } else {
      const res = normalizeSchemaNode(itemsSchema, [...path, "*"]);
      normalized.items = res.schema ?? itemsSchema;
      // Propagate, don't taint. The array renderer happily lays out
      // supported items even when an item field has a quirky union.
      for (const entry of res.unsupportedPaths) unsupported.add(entry);
    }
  } else if (
    type !== "string" &&
    type !== "number" &&
    type !== "integer" &&
    type !== "boolean" &&
    !normalized.enum
  ) {
    unsupported.add(pathLabel);
  }

  return {
    schema: normalized,
    unsupportedPaths: Array.from(unsupported),
  };
}

/**
 * Flatten object-shaped `allOf` / `anyOf` members into one object schema
 * (every property optional). zod's intersections (allOf) and "single OR
 * multi-account" unions (Twitch) both reach the UI like this; one merged form
 * edits either shape. Returns null when a member isn't object-shaped.
 */
function mergeObjectVariants(variants: JsonSchema[]): JsonSchema | null {
  const properties: Record<string, JsonSchema> = {};
  let additional: JsonSchema["additionalProperties"] = false;
  for (const raw of variants) {
    if (!raw || typeof raw !== "object") return null;
    let entry: JsonSchema | null = raw;
    if (raw.allOf || raw.anyOf || raw.oneOf) {
      entry = mergeObjectVariants((raw.allOf ?? raw.anyOf ?? raw.oneOf) as JsonSchema[]);
      if (!entry) return null;
    }
    const type = schemaType(entry) ?? (entry.properties ? "object" : undefined);
    if (type !== "object") return null;
    for (const [key, value] of Object.entries(entry.properties ?? {})) {
      if (!properties[key]) properties[key] = value;
    }
    if (entry.additionalProperties) {
      additional = entry.additionalProperties;
    }
  }
  return { type: "object", properties, additionalProperties: additional };
}

function normalizeUnion(
  schema: JsonSchema,
  path: Array<string | number>,
): ConfigSchemaAnalysis | null {
  if (schema.allOf) {
    const merged = mergeObjectVariants(schema.allOf as JsonSchema[]);
    if (!merged) return null;
    return normalizeSchemaNode({ ...merged, title: schema.title, description: schema.description }, path);
  }
  const union = schema.anyOf ?? schema.oneOf;
  if (!union) return null;

  const literals: unknown[] = [];
  const remaining: JsonSchema[] = [];
  let nullable = false;

  for (const entry of union) {
    if (!entry || typeof entry !== "object") return null;
    if (Array.isArray(entry.enum)) {
      const { enumValues, nullable: enumNullable } = normalizeEnum(entry.enum);
      literals.push(...enumValues);
      if (enumNullable) nullable = true;
      continue;
    }
    if ("const" in entry) {
      if (entry.const == null) {
        nullable = true;
        continue;
      }
      literals.push(entry.const);
      continue;
    }
    if (schemaType(entry) === "null") {
      nullable = true;
      continue;
    }
    remaining.push(entry);
  }

  if (literals.length > 0 && remaining.length === 0) {
    const unique: unknown[] = [];
    for (const value of literals) {
      if (!unique.some((existing) => Object.is(existing, value))) {
        unique.push(value);
      }
    }
    return {
      schema: {
        ...schema,
        enum: unique,
        nullable,
        anyOf: undefined,
        oneOf: undefined,
        allOf: undefined,
      },
      unsupportedPaths: [],
    };
  }

  if (remaining.length === 1) {
    const res = normalizeSchemaNode(remaining[0], path);
    if (res.schema) {
      res.schema.nullable = nullable || res.schema.nullable;
    }
    return res;
  }

  // Object + array-of-primitive(s): pick the object as the canonical render
  // form. zod accepts both shapes at parse-time; the structured form has
  // strictly more expressivity than the bare array, so the array variant just
  // becomes unreachable through this UI (users can still write it via Raw).
  // Telegram's `capabilities` (string[] | { inlineButtons }) is the motivating
  // case. Narrow on purpose — does not affect [string, object] etc.
  const objectVariants = remaining.filter((entry) => schemaType(entry) === "object");
  const arrayVariants = remaining.filter((entry) => schemaType(entry) === "array");
  if (
    objectVariants.length === 1 &&
    arrayVariants.length === remaining.length - 1
  ) {
    const res = normalizeSchemaNode(objectVariants[0], path);
    if (res.schema) {
      res.schema.nullable = nullable || res.schema.nullable;
    }
    return res;
  }

  // Several object shapes (e.g. single-account vs { accounts }): one merged form.
  if (remaining.length > 1 && literals.length === 0) {
    const merged = mergeObjectVariants(remaining);
    if (merged) {
      const res = normalizeSchemaNode({ ...merged, title: schema.title, description: schema.description }, path);
      if (res.schema) res.schema.nullable = nullable || res.schema.nullable;
      return res;
    }
  }

  // String OR free-form object (Google Chat serviceAccount: a JSON string or
  // the parsed key object): edit it as text — the string form accepts both.
  const stringVariant = remaining.find((entry) => schemaType(entry) === "string");
  if (
    stringVariant &&
    remaining.length === 2 &&
    remaining.some(
      (entry) =>
        schemaType(entry) === "object" && Object.keys(entry.properties ?? {}).length === 0,
    )
  ) {
    return {
      schema: { ...stringVariant, title: schema.title, description: schema.description, nullable, "x-json-text": true } as JsonSchema,
      unsupportedPaths: [],
    };
  }

  const primitiveTypes = ["string", "number", "integer", "boolean"];
  if (
    remaining.length > 0 &&
    literals.length === 0 &&
    remaining.every((entry) => entry.type && primitiveTypes.includes(String(entry.type)))
  ) {
    return {
      schema: {
        ...schema,
        nullable,
      },
      unsupportedPaths: [],
    };
  }

  return null;
}
