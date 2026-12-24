import { describe, expect, it } from "vitest";
import { safeToolStatusArgs } from "./server-chat.js";

describe("safeToolStatusArgs", () => {
  it("passes display-safe args for whitelisted tools", () => {
    const r = safeToolStatusArgs("mcp__infinibot__content_pages", {
      action: "journal_set",
      niche: "AI OS",
      pillars: ["a", "b"],
      hooks: ["h1"],
      n: 3,
    });
    expect(r.args).toEqual({
      action: "journal_set",
      niche: "AI OS",
      pillars: ["a", "b"],
      hooks: ["h1"],
      n: 3,
    });
  });
  it("drops secret-looking keys and nested objects", () => {
    const r = safeToolStatusArgs("notes", {
      action: "add",
      apiKey: "sk-1",
      token: "t",
      body: { x: 1 },
      title: "T",
    });
    expect(r.args).toEqual({ action: "add", title: "T" });
  });
  it("sends nothing for tools off the whitelist", () => {
    expect(safeToolStatusArgs("request_secret", { name: "x", value: "y" })).toEqual({});
    expect(safeToolStatusArgs("bash", { command: "cat ~/.ssh/id_rsa" })).toEqual({});
  });
  it("clips long strings and tolerates junk", () => {
    expect(
      (safeToolStatusArgs("notes", { body: "x".repeat(900) }).args!.body as string).length,
    ).toBe(400);
    expect(safeToolStatusArgs("notes", null)).toEqual({});
    expect(safeToolStatusArgs(undefined, {})).toEqual({});
  });
  it("describes the inner call of more_tools (local brains), still whitelisted and sanitized", () => {
    const r = safeToolStatusArgs("more_tools", {
      name: "content_pages",
      args: { action: "journal_set", niche: "X", apiKey: "sk" },
    });
    expect(r.args).toEqual({ name: "content_pages", args: { action: "journal_set", niche: "X" } });
    expect(safeToolStatusArgs("more_tools", { name: "content_pages" }).args).toEqual({
      name: "content_pages",
    });
    expect(
      safeToolStatusArgs("more_tools", { name: "request_secret", args: { value: "s" } }),
    ).toEqual({});
  });
});
