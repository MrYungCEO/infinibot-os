import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import {
  ownerDmChatId,
  resetAlertChannelsCacheForTests,
  resolveAlertChatId,
} from "./alert-channels.js";

describe("alert-channels", () => {
  beforeEach(() => resetAlertChannelsCacheForTests());
  it("returns the mapped channel", () => {
    const dir = mkdtempSync(join(tmpdir(), "ac-"));
    const path = join(dir, "alert-channels.json");
    writeFileSync(path, JSON.stringify({ reliability: { title: "R", chatId: "-1001" } }));
    expect(resolveAlertChatId("reliability", "42", { path })).toBe("-1001");
  });
  it("falls back to the owner DM when the key or file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "ac-"));
    const path = join(dir, "alert-channels.json");
    writeFileSync(path, JSON.stringify({ reliability: { chatId: "-1001" } }));
    expect(resolveAlertChatId("agents", "42", { path })).toBe("42");
    expect(resolveAlertChatId("agents", "42", { path: join(dir, "nope.json") })).toBe("42");
    expect(resolveAlertChatId("agents", null, { path: join(dir, "nope.json") })).toBeNull();
  });
  it("ignores entries without a chatId and bad JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "ac-"));
    const path = join(dir, "a.json");
    writeFileSync(path, "{not json");
    expect(resolveAlertChatId("agents", "7", { path })).toBe("7");
  });
  it("owner DM prefers defaultChatId then allowFrom[0]", () => {
    expect(ownerDmChatId({ defaultChatId: 5, allowFrom: [9] })).toBe("5");
    expect(ownerDmChatId({ allowFrom: [9] })).toBe("9");
    expect(ownerDmChatId(undefined)).toBeNull();
  });
});
