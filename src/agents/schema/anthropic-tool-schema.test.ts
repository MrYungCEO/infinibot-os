import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";

import {
  checkJsonSchema,
  providerSchemaProblems,
  toProviderSafeInputSchema,
  validateArgsAgainstOriginal,
} from "./anthropic-tool-schema.js";

const json = (s: unknown) => JSON.parse(JSON.stringify(s)) as Record<string, unknown>;

// The exact shape that broke Claude Code chats (extensions/voice-call before the fix).
const ROOT_UNION = json(
  Type.Union([
    Type.Object({
      action: Type.Literal("initiate_call"),
      to: Type.Optional(Type.String()),
      message: Type.String(),
    }),
    Type.Object({
      action: Type.Literal("continue_call"),
      callId: Type.String(),
      message: Type.String(),
    }),
    Type.Object({ action: Type.Literal("end_call"), callId: Type.String() }),
  ]),
);

describe("toProviderSafeInputSchema", () => {
  it("flags the root union the way Anthropic does", () => {
    expect(providerSchemaProblems(ROOT_UNION)).toEqual(
      expect.arrayContaining(['top-level "anyOf"']),
    );
  });

  it("flattens a root anyOf into one object with an enum discriminator", () => {
    const { schema, flattened } = toProviderSafeInputSchema(ROOT_UNION);
    expect(flattened).toBe(true);
    expect(providerSchemaProblems(schema)).toEqual([]);
    expect(schema.type).toBe("object");
    expect(schema.anyOf).toBeUndefined();
    const props = schema.properties as Record<string, Record<string, unknown>>;
    expect(props.action.enum).toEqual(["initiate_call", "continue_call", "end_call"]);
    expect(props.action.type).toBe("string");
    expect(Object.keys(props).sort()).toEqual(["action", "callId", "message", "to"]);
    // only keys required by every variant
    expect(schema.required).toEqual(["action"]);
    expect(String(schema.description)).toContain(
      'action="continue_call": requires callId, message',
    );
  });

  it("flattens oneOf and allOf, and fixes a non-object top-level type", () => {
    const one = toProviderSafeInputSchema({
      type: "object",
      properties: { a: { type: "string" } },
      oneOf: [{ required: ["a"] }, { properties: { b: { type: "number" } }, required: ["b"] }],
    }).schema;
    expect(providerSchemaProblems(one)).toEqual([]);
    expect(Object.keys(one.properties as object).sort()).toEqual(["a", "b"]);

    const all = toProviderSafeInputSchema({
      allOf: [
        { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
        { type: "object", properties: { b: { type: "number" } }, required: ["b"] },
      ],
    }).schema;
    expect(providerSchemaProblems(all)).toEqual([]);
    expect(all.required).toEqual(["a", "b"]);

    expect(toProviderSafeInputSchema({ type: "string" }).schema.type).toBe("object");
    expect(toProviderSafeInputSchema(undefined).schema).toEqual({ type: "object", properties: {} });
  });

  it("leaves compatible schemas alone (nested unions are fine)", () => {
    const ok = json(
      Type.Object({ mode: Type.Optional(Type.Union([Type.Literal("x"), Type.Literal("y")])) }),
    );
    const { schema, flattened } = toProviderSafeInputSchema(ok);
    expect(flattened).toBe(false);
    expect(schema).toEqual(ok);
  });

  it("merges conflicting shapes for one key into a nested anyOf", () => {
    const { schema } = toProviderSafeInputSchema({
      anyOf: [
        { type: "object", properties: { v: { type: "string" } } },
        { type: "object", properties: { v: { type: "number" } } },
      ],
    });
    expect((schema.properties as Record<string, unknown>).v).toEqual({
      anyOf: [{ type: "string" }, { type: "number" }],
    });
  });
});

describe("validateArgsAgainstOriginal", () => {
  it("accepts args matching one variant", () => {
    expect(
      validateArgsAgainstOriginal(ROOT_UNION, { action: "end_call", callId: "c1" }),
    ).toBeNull();
    expect(
      validateArgsAgainstOriginal(ROOT_UNION, { action: "initiate_call", message: "hi" }),
    ).toBeNull();
  });

  it("rejects a shape no variant allows, listing the allowed shapes", () => {
    const err = validateArgsAgainstOriginal(ROOT_UNION, { action: "continue_call", callId: "c1" });
    expect(err).toContain("Invalid arguments");
    expect(err).toContain('action="continue_call": requires callId, message');
  });

  it("is a no-op for schemas without a top-level union", () => {
    expect(validateArgsAgainstOriginal({ type: "object", required: ["x"] }, {})).toBeNull();
  });

  it("checkJsonSchema handles types, enums, items and additionalProperties", () => {
    const s = {
      type: "object",
      properties: { n: { type: "integer" }, tags: { type: "array", items: { enum: ["a", "b"] } } },
      additionalProperties: false,
    };
    expect(checkJsonSchema(s, { n: 1, tags: ["a"] })).toBeNull();
    expect(checkJsonSchema(s, { n: 1.5 })).toContain("args.n");
    expect(checkJsonSchema(s, { tags: ["c"] })).toContain("args.tags[0]");
    expect(checkJsonSchema(s, { extra: 1 })).toContain("not allowed");
  });
});
