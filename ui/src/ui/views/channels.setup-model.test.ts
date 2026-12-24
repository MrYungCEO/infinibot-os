import { describe, expect, it } from "vitest";

import { analyzeConfigSchema } from "./config-form.analyze";
import {
  buildDiscordInviteUrl,
  CHANNEL_SETUP_GUIDES,
  DISCORD_DEFAULT_PERMISSION_KEYS,
  discordClientIdFromToken,
  discordPermissionValue,
} from "./channels.setup-guides";
import {
  buildAskAiPrompt,
  connectionTone,
  diffMergePatch,
  fieldVisible,
  missingRequired,
  normalizeDraft,
  parseList,
  REDACTED_SENTINEL,
  setPath,
  shapeWarning,
  type ChannelSetupEntry,
} from "./channels.setup-model";

const entry = (over: Partial<ChannelSetupEntry> = {}): ChannelSetupEntry => ({
  id: "discord",
  label: "Discord",
  blurb: "",
  docsPath: null,
  pluginId: "discord",
  pluginEnabled: true,
  loaded: true,
  loadError: null,
  channelEnabled: true,
  hasConfig: true,
  canTest: true,
  loginFlow: false,
  accountIds: ["default"],
  secretsSet: ["token"],
  status: { configured: true, running: true, connected: true, lastError: null },
  ...over,
});

describe("channel setup draft model", () => {
  it("diffs a draft into a merge patch (changes, deletes, untouched secrets)", () => {
    const before = { token: REDACTED_SENTINEL, dm: { policy: "pairing", allowFrom: ["1"] }, allowBots: true };
    const after = { token: REDACTED_SENTINEL, dm: { policy: "open", allowFrom: ["1", "*"] } };
    expect(diffMergePatch(before, after)).toEqual({
      dm: { policy: "open", allowFrom: ["1", "*"] },
      allowBots: null,
    });
    expect(diffMergePatch(before, before)).toBeNull();
  });

  it("setPath creates parents and prunes empty ones on delete", () => {
    const a = setPath({}, "dm.policy", "open");
    expect(a).toEqual({ dm: { policy: "open" } });
    expect(setPath(a, "dm.policy", undefined)).toEqual({});
  });

  it("Open DM policy adds * to the allowlist (schema rule)", () => {
    const fields = CHANNEL_SETUP_GUIDES.discord!.fields;
    expect(normalizeDraft({ dm: { policy: "open" } }, fields)).toEqual({ dm: { policy: "open", allowFrom: ["*"] } });
    const tg = CHANNEL_SETUP_GUIDES.telegram!.fields;
    expect(normalizeDraft({ dmPolicy: "open", allowFrom: ["@me"] }, tg)).toEqual({ dmPolicy: "open", allowFrom: ["@me", "*"] });
  });

  it("required fields count a saved secret as present", () => {
    const fields = CHANNEL_SETUP_GUIDES.discord!.fields;
    expect(missingRequired(fields, {}).map((f) => f.path)).toEqual(["token"]);
    expect(missingRequired(fields, { token: REDACTED_SENTINEL })).toEqual([]);
  });

  it("conditional fields follow the controlling value", () => {
    const slack = CHANNEL_SETUP_GUIDES.slack!.fields;
    const appToken = slack.find((f) => f.path === "appToken")!;
    const signing = slack.find((f) => f.path === "signingSecret")!;
    expect(fieldVisible(appToken, {})).toBe(true);
    expect(fieldVisible(signing, {})).toBe(false);
    expect(fieldVisible(signing, { mode: "http" })).toBe(true);
    expect(fieldVisible(appToken, { mode: "http" })).toBe(false);
  });

  it("shape-checks tokens without flagging saved ones", () => {
    const token = CHANNEL_SETUP_GUIDES.discord!.fields[0]!;
    expect(shapeWarning(token, "nope")).toMatch(/three parts/);
    expect(shapeWarning(token, REDACTED_SENTINEL)).toBeNull();
    expect(shapeWarning(token, [btoa("111111111111111111").replace(/=+$/, ""), "x".repeat(6), "x".repeat(30)].join("."))).toBeNull();
  });

  it("parses comma / newline lists", () => {
    expect(parseList(" a, b\n\nc ")).toEqual(["a", "b", "c"]);
  });

  it("derives the connection tone", () => {
    expect(connectionTone(entry())).toBe("connected");
    expect(connectionTone(entry({ pluginEnabled: false }))).toBe("off");
    expect(connectionTone(entry({ status: { configured: false, running: false, connected: false, lastError: null } }))).toBe("unconfigured");
    expect(connectionTone(entry({ status: { configured: true, running: false, connected: false, lastError: "401" } }))).toBe("error");
  });

  it("Ask AI prompt carries context but never a secret", () => {
    const prompt = buildAskAiPrompt({
      label: "Discord",
      id: "discord",
      entry: entry(),
      test: { ok: false, configured: true, accountId: "default", error: "Discord rejected this token (401 Unauthorized).", hint: null, status: 401, elapsedMs: 1, identity: null, details: null },
      guideId: "channel:discord",
    });
    expect(prompt).toContain("Discord rejected this token");
    expect(prompt).toContain("channel:discord");
    expect(prompt).not.toContain(REDACTED_SENTINEL);
  });
});

describe("Discord invite generator", () => {
  it("builds the OAuth2 URL with bot + applications.commands and the permission integer", () => {
    const url = buildDiscordInviteUrl("123456789012345678", DISCORD_DEFAULT_PERMISSION_KEYS, "987654321098765432")!;
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(u.searchParams.get("client_id")).toBe("123456789012345678");
    expect(u.searchParams.get("scope")).toBe("bot applications.commands");
    expect(u.searchParams.get("permissions")).toBe(discordPermissionValue(DISCORD_DEFAULT_PERMISSION_KEYS));
    expect(u.searchParams.get("guild_id")).toBe("987654321098765432");
    expect(buildDiscordInviteUrl("abc", [])).toBeNull();
  });

  it("View + Send + Read History = 68608", () => {
    expect(discordPermissionValue(["view", "send", "history"])).toBe(String(1024 + 2048 + 65536));
  });

  it("reads the client id out of a bot token", () => {
    const id = "123456789012345678";
    const token = `${btoa(id).replace(/=+$/, "")}.GaBcDe.abcdefghijklmnopqrstuvwxyz0123`;
    expect(discordClientIdFromToken(token)).toBe(id);
    expect(discordClientIdFromToken("garbage")).toBeNull();
  });
});

describe("schema analyzer covers every channel shape", () => {
  it("merges allOf / object unions (Twitch single vs multi account)", () => {
    const account = { type: "object", properties: { username: { type: "string" }, accessToken: { type: "string" } }, additionalProperties: false };
    const base = { type: "object", properties: { enabled: { type: "boolean" } }, additionalProperties: false };
    const multi = { type: "object", properties: { accounts: { type: "object", additionalProperties: account } }, additionalProperties: false };
    const res = analyzeConfigSchema({ anyOf: [{ allOf: [base, account] }, { allOf: [base, multi] }] });
    expect(res.unsupportedPaths).toEqual([]);
    expect(Object.keys(res.schema!.properties!)).toEqual(["enabled", "username", "accessToken", "accounts"]);
  });

  it("edits string-or-object unions as text (Google Chat serviceAccount)", () => {
    const res = analyzeConfigSchema({
      type: "object",
      properties: { serviceAccount: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: {} }] } },
    });
    expect(res.unsupportedPaths).toEqual([]);
    expect(res.schema!.properties!.serviceAccount!.type).toBe("string");
  });

  it("treats untyped leaves as text (Telegram customCommands)", () => {
    const res = analyzeConfigSchema({
      type: "object",
      properties: {
        customCommands: { type: "array", items: { type: "object", properties: { command: {}, description: {} }, additionalProperties: false } },
      },
    });
    expect(res.unsupportedPaths).toEqual([]);
  });
});

describe("scopeFieldsToAccount (Community Manager bot account)", () => {
  it("prefixes field and when paths, and leaves top level alone without an id", async () => {
    const { scopeFieldsToAccount, diffMergePatch, setPath: set } = await import("./channels.setup-model");
    const { guideFor } = await import("./channels.setup-guides");
    const fields = guideFor("discord").fields;
    expect(scopeFieldsToAccount(fields, "")).toBe(fields);
    const scoped = scopeFieldsToAccount(fields, "community");
    expect(scoped.map((f) => f.path)).toContain("accounts.community.token");
    expect(scoped.map((f) => f.path)).toContain("accounts.community.intents.guildMembers");
    expect(scoped.every((f) => f.path.startsWith("accounts.community."))).toBe(true);
    const slackHttp = scopeFieldsToAccount(guideFor("slack").fields, "a").find((f) => f.when);
    if (slackHttp) expect(slackHttp.when!.path.startsWith("accounts.a.")).toBe(true);
    // A typed token lands under the account only.
    const patch = diffMergePatch({ token: "__INFINIBOT_REDACTED__" }, set({ token: "__INFINIBOT_REDACTED__" }, "accounts.community.token", "x.y.z"));
    expect(patch).toEqual({ accounts: { community: { token: "x.y.z" } } });
  });
});
