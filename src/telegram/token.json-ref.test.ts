import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveTelegramToken } from "./token.js";

describe("telegram account tokenFile json#key", () => {
  const dir = mkdtempSync(join(tmpdir(), "tok-"));
  const file = join(dir, "bots.json");
  writeFileSync(
    file,
    JSON.stringify({ "acme-ceo": { username: "x", token: "123:abc" }, raw: "456:def" }),
  );
  const cfg = (tokenFile: string) =>
    ({ channels: { telegram: { botToken: "main", accounts: { a: { tokenFile } } } } }) as never;
  it("reads {key:{token}}", () => {
    expect(resolveTelegramToken(cfg(`${file}#acme-ceo`), { accountId: "a" })).toEqual({
      token: "123:abc",
      source: "tokenFile",
    });
  });
  it("reads {key:'token'}", () => {
    expect(resolveTelegramToken(cfg(`${file}#raw`), { accountId: "a" }).token).toBe("456:def");
  });
  it("missing key → no token (never falls back to the main bot)", () => {
    expect(resolveTelegramToken(cfg(`${file}#nope`), { accountId: "a" })).toEqual({
      token: "",
      source: "none",
    });
  });
});
