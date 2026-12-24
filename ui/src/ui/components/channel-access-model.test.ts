import { describe, expect, it } from "vitest";

import {
  COMMUNITY_SETUP_PROMPT,
  DM_POLICY_COPY,
  WEBCHAT_PREFILL_KEY,
  startCommunitySetupWithAgent,
} from "./channel-access-model";

describe("channel DM access model", () => {
  it("explains every DM policy in plain words and never mentions a CLI", () => {
    expect(Object.keys(DM_POLICY_COPY)).toEqual(["pairing", "allowlist", "open", "disabled"]);
    expect(DM_POLICY_COPY.pairing.body).toContain("waiting for the owner to approve you");
    for (const p of Object.values(DM_POLICY_COPY)) expect(p.body).not.toMatch(/infinibot pairing|CLI/);
  });

  it("'Set it up with my agent' hands the Community Manager setup prompt to the chat and opens it", () => {
    const store = new Map<string, string>();
    const nav: string[] = [];
    const events: string[] = [];
    startCommunitySetupWithAgent({
      storage: { setItem: (k, v) => void store.set(k, v) },
      navigate: (p) => nav.push(p),
      dispatch: (e) => events.push(e),
      now: () => 42,
    });
    expect(JSON.parse(store.get(WEBCHAT_PREFILL_KEY) ?? "{}")).toEqual({ text: COMMUNITY_SETUP_PROMPT, at: 42 });
    expect(COMMUNITY_SETUP_PROMPT).toMatch(/Community Manager plugin/);
    expect(nav).toEqual(["/webchat"]);
    expect(events).toEqual([WEBCHAT_PREFILL_KEY]);
  });
});
