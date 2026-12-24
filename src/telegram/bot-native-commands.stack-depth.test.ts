import { Bot } from "grammy";
import { describe, expect, it, vi } from "vitest";

import type { ChannelGroupPolicy } from "../config/group-policy.js";
import type { InfinibotConfig } from "../config/config.js";
import type { TelegramAccountConfig } from "../config/types.js";
import type { RuntimeEnv } from "../runtime.js";
import {
  registerTelegramNativeCommands,
  resolveTelegramCommandName,
} from "./bot-native-commands.js";

// Live 2026-11-10/11: ~440 skills x 23 agents = 10,145 skill commands. Each
// bot.command() nested one more grammy concat() closure, so every update
// (messages AND approval button taps) overflowed the stack.
const SKILL_COUNT = 12_000;
const skills = Array.from({ length: SKILL_COUNT }, (_, i) => ({
  name: `skill_${i}`,
  skillName: `skill-${i}`,
  description: `Skill ${i}`,
}));

vi.mock("../auto-reply/skill-commands.js", () => ({
  listSkillCommandsForAgents: () => skills,
}));
vi.mock("../plugins/commands.js", () => ({
  getPluginCommandSpecs: () => [],
  matchPluginCommand: vi.fn(),
  executePluginCommand: vi.fn(),
}));
vi.mock("./pairing-store.js", () => ({
  readTelegramAllowFromStore: vi.fn(async () => []),
}));

function makeBot() {
  const bot = new Bot("123:abc", {
    botInfo: {
      id: 123,
      is_bot: true,
      first_name: "Infini",
      username: "infini_test_bot",
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
    } as never,
  });
  bot.api.config.use(async () => ({ ok: true, result: true }) as never);
  return bot;
}

function register(bot: Bot, shouldSkipUpdate: () => boolean = () => false) {
  registerTelegramNativeCommands({
    bot: bot as unknown as Parameters<typeof registerTelegramNativeCommands>[0]["bot"],
    cfg: {} as InfinibotConfig,
    runtime: { error: vi.fn(), log: vi.fn() } as unknown as RuntimeEnv,
    accountId: "default",
    telegramCfg: {} as TelegramAccountConfig,
    allowFrom: [],
    groupAllowFrom: [],
    replyToMode: "off",
    textLimit: 4000,
    useAccessGroups: false,
    nativeEnabled: true,
    nativeSkillsEnabled: true,
    nativeDisabledExplicit: false,
    resolveGroupPolicy: () => ({ allowlistEnabled: false, allowed: true }) as ChannelGroupPolicy,
    resolveTelegramGroupConfig: () => ({ groupConfig: undefined, topicConfig: undefined }),
    shouldSkipUpdate,
    opts: { token: "token" },
  });
}

const chat = { id: 123456789, type: "private" as const, first_name: "Owner" };
const from = { id: 123456789, is_bot: false, first_name: "Owner" };

describe("registerTelegramNativeCommands (middleware depth)", () => {
  it("dispatches messages and callback taps with thousands of skill commands", async () => {
    const bot = makeBot();
    register(bot);
    const seen: string[] = [];
    bot.on("callback_query", async () => {
      seen.push("callback");
    });
    bot.on("message", async () => {
      seen.push("message");
    });
    let caught: unknown;
    bot.catch((err) => {
      caught = err.error;
    });

    await bot.handleUpdate({
      update_id: 1,
      message: { message_id: 1, date: 1, chat, from, text: "hello" },
    } as never);
    await bot.handleUpdate({
      update_id: 2,
      callback_query: {
        id: "cb1",
        from,
        chat_instance: "x",
        data: "approve:abc",
        message: { message_id: 2, date: 1, chat, from },
      },
    } as never);

    expect(caught).toBeUndefined();
    expect(seen).toEqual(["message", "callback"]);
  });

  it("routes a skill command (incl. /cmd@bot) to its own handler", async () => {
    const bot = makeBot();
    const skipped: string[] = [];
    // shouldSkipUpdate is the first thing each command handler runs, so it
    // proves which command matched without driving the whole reply path.
    register(bot, () => {
      skipped.push("hit");
      return true;
    });
    const fallthrough = vi.fn();
    bot.on("message", fallthrough);
    let caught: unknown;
    bot.catch((err) => {
      caught = err.error;
    });
    const text = `/skill_${SKILL_COUNT - 1}@infini_test_bot go`;
    await bot.handleUpdate({
      update_id: 3,
      message: {
        message_id: 3,
        date: 1,
        chat,
        from,
        text,
        entities: [{ type: "bot_command", offset: 0, length: text.indexOf(" ") }],
      },
    } as never);
    expect(caught).toBeUndefined();
    expect(skipped).toEqual(["hit"]);
    expect(fallthrough).not.toHaveBeenCalled();
  });

  it("parses the command name from text and entities", () => {
    expect(resolveTelegramCommandName({ message: { text: "/status" } })).toBe("status");
    expect(resolveTelegramCommandName({ message: { text: "/verbose on" } })).toBe("verbose");
    expect(
      resolveTelegramCommandName({
        message: {
          text: "/Foo@bot x",
          entities: [{ type: "bot_command", offset: 0, length: 8 }],
        },
      }),
    ).toBe("Foo");
    expect(resolveTelegramCommandName({ message: { text: "hi" } })).toBeUndefined();
  });
});
