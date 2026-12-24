import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { resetAlertChannelsCacheForTests } from "../infra/alert-channels.js";
import { isOwnerRequestedRun, resolveCompletionChatId } from "./telegram-completions.js";

describe("completion ping routing", () => {
  beforeEach(() => resetAlertChannelsCacheForTests());

  const mapWith = (agents?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "ib-agents-ch-"));
    const path = join(dir, "alert-channels.json");
    writeFileSync(
      path,
      JSON.stringify({
        reliability: { chatId: "-100r" },
        ...(agents ? { agents: { chatId: agents } } : {}),
      }),
    );
    return path;
  };

  it("owner-requested (telegram / webchat) runs stay in the DM", () => {
    expect(isOwnerRequestedRun({ channel: "telegram" })).toBe(true);
    expect(isOwnerRequestedRun({ channel: "webchat" })).toBe(true);
    const path = mapWith("-100agents");
    expect(resolveCompletionChatId("111", { channel: "telegram" }, { path })).toEqual({
      chatId: "111",
      routed: "dm",
    });
  });

  it("background runs go to the Agents: Activity channel", () => {
    const path = mapWith("-100agents");
    for (const origin of [undefined, null, {}, { channel: "mcp" }, { channel: "cron" }]) {
      expect(resolveCompletionChatId("111", origin, { path })).toEqual({
        chatId: "-100agents",
        routed: "agents",
      });
    }
  });

  it("falls back to the DM when the agents channel is not mapped", () => {
    const path = mapWith();
    expect(resolveCompletionChatId("111", undefined, { path })).toEqual({
      chatId: "111",
      routed: "dm",
    });
  });
});
