/**
 * Pure logic for <channel-dm-access> (no DOM): DM policy copy and the
 * "Set it up with my agent" hand-off to the chat for Discord community setup.
 */

export type DmPolicy = "pairing" | "allowlist" | "open" | "disabled";

export const DM_POLICY_COPY: Record<DmPolicy, { title: string; body: string }> = {
  pairing: {
    title: "Ask me first (recommended)",
    body: "Anyone can DM the bot, but strangers only get \"waiting for the owner to approve you\". You get an Approve / Deny card here and on Telegram.",
  },
  allowlist: {
    title: "Only people on my list",
    body: "Only the user ids or usernames below (plus people you approved) can talk to your agent. Everyone else is ignored silently.",
  },
  open: {
    title: "Anyone",
    body: "Anyone who can DM the bot talks to your agent. Use this only for a public bot.",
  },
  disabled: {
    title: "No DMs",
    body: "The bot ignores all direct messages. Server channels still work.",
  },
};

export const COMMUNITY_SETUP_PROMPT =
  "Help me set up Discord community management with the Community Manager plugin (welcome flows, roles, moderation, signals). Walk me through it step by step.";

export const WEBCHAT_PREFILL_KEY = "ib:webchat-prefill";

/** Hand a ready prompt to the chat and open it: the agent runs the setup with the user. */
export function startCommunitySetupWithAgent(deps: {
  storage: Pick<Storage, "setItem"> | null;
  navigate: (path: string) => void;
  dispatch: (eventName: string) => void;
  now?: () => number;
}): void {
  try {
    deps.storage?.setItem(
      WEBCHAT_PREFILL_KEY,
      JSON.stringify({ text: COMMUNITY_SETUP_PROMPT, at: (deps.now ?? Date.now)() }),
    );
  } catch {
    /* storage blocked */
  }
  deps.navigate("/webchat");
  deps.dispatch(WEBCHAT_PREFILL_KEY);
}
