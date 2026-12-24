import AjvPkg, { type ErrorObject, type ValidateFunction } from "ajv";

/**
 * Validates plugin config values against the JSON schema in each plugin manifest.
 *
 * Memory note (gateway leak 2026-11-19): the plugin manifest registry is cached for
 * only 200 ms, so every config load re-reads the manifests and hands us a NEW
 * `configSchema` object with the same content. The old code recompiled whenever the
 * schema object changed. Ajv keeps every compiled function forever in
 * `ajv.scope._values` (and `ajv._cache`), so the live gateway grew ~250 MB/h of
 * SchemaEnv / generated code until it reached the heap limit.
 *
 * Now:
 *  - validators are cached by schema CONTENT (a JSON fingerprint), so a re-read
 *    manifest reuses the compiled validator;
 *  - the fingerprint of a schema object is remembered in a WeakMap, so the same
 *    object is never stringified twice;
 *  - after MAX_COMPILES_PER_INSTANCE real compiles (schemas that really changed,
 *    e.g. plugin updates) the Ajv instance is replaced, which releases everything
 *    the old one retained. Memory is bounded no matter how many schemas are seen.
 */

type AjvInstance = import("ajv").default;
const AjvCtor = AjvPkg as unknown as new (opts?: object) => AjvInstance;

const MAX_COMPILES_PER_INSTANCE = 256;

function createAjv(): AjvInstance {
  return new AjvCtor({
    allErrors: true,
    strict: false,
    removeAdditional: false,
  });
}

let ajv = createAjv();
let compilesOnInstance = 0;
let totalCompiles = 0;
let instanceResets = 0;

/** fingerprint (JSON of the schema) -> compiled validator on the current Ajv instance */
const validatorsByFingerprint = new Map<string, ValidateFunction>();
/** schema object -> fingerprint, so a reused object is not stringified again */
let fingerprintBySchema = new WeakMap<object, string>();

function fingerprintOf(schema: Record<string, unknown>): string {
  const hit = fingerprintBySchema.get(schema);
  if (hit !== undefined) return hit;
  let fp: string;
  try {
    fp = JSON.stringify(schema);
  } catch {
    // Not serializable (cycles): fall back to a per-object identity key.
    fp = `__obj_${totalCompiles}_${Math.random().toString(36).slice(2)}`;
  }
  fingerprintBySchema.set(schema, fp);
  return fp;
}

function getValidator(schema: Record<string, unknown>): ValidateFunction {
  const fp = fingerprintOf(schema);
  const cached = validatorsByFingerprint.get(fp);
  if (cached) return cached;
  if (compilesOnInstance >= MAX_COMPILES_PER_INSTANCE) {
    // Drop the whole instance: Ajv never frees compiled code on its own.
    ajv = createAjv();
    compilesOnInstance = 0;
    instanceResets += 1;
    validatorsByFingerprint.clear();
    fingerprintBySchema = new WeakMap();
  }
  const validate = ajv.compile(schema) as ValidateFunction;
  compilesOnInstance += 1;
  totalCompiles += 1;
  validatorsByFingerprint.set(fp, validate);
  return validate;
}

function formatAjvErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors || errors.length === 0) return ["invalid config"];
  return errors.map((error) => {
    const path = error.instancePath?.replace(/^\//, "").replace(/\//g, ".") || "<root>";
    const message = error.message ?? "invalid";
    return `${path}: ${message}`;
  });
}

export function validateJsonSchemaValue(params: {
  schema: Record<string, unknown>;
  /** Kept for API compatibility; caching is by schema content now. */
  cacheKey: string;
  value: unknown;
}): { ok: true } | { ok: false; errors: string[] } {
  const validate = getValidator(params.schema);
  const ok = validate(params.value);
  if (ok) return { ok: true };
  return { ok: false, errors: formatAjvErrors(validate.errors) };
}

/** Test/diagnostic hook: how many real Ajv compiles happened. */
export function getSchemaValidatorStats(): {
  totalCompiles: number;
  compilesOnInstance: number;
  cachedValidators: number;
  instanceResets: number;
  maxCompilesPerInstance: number;
} {
  return {
    totalCompiles,
    compilesOnInstance,
    cachedValidators: validatorsByFingerprint.size,
    instanceResets,
    maxCompilesPerInstance: MAX_COMPILES_PER_INSTANCE,
  };
}
