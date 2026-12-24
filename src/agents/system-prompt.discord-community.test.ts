import { describe, expect, it } from "vitest";

import { discordCommunitySetupPromptLines } from "./system-prompt.js";

describe("Discord community setup guidance", () => {
  it("drives the setup with the Community Manager setup card + wizard tour + request_secret", () => {
    const text = discordCommunitySetupPromptLines(
      new Set(["offer_setup", "guide_start", "request_secret", "channel_access"]),
    ).join("\n");
    expect(text).toContain('offer_setup` {kind:"plugin", id:"community-manager"');
    expect(text).toContain("guide_start");
    expect(text).toContain("request_secret");
    expect(text).toMatch(/messaging channel/);
    expect(text).toMatch(/Channels › Discord/);
  });

  it("degrades to plain directions without the setup tools", () => {
    const text = discordCommunitySetupPromptLines(new Set()).join("\n");
    expect(text).not.toContain("offer_setup");
    expect(text).toContain("/community");
  });
});
