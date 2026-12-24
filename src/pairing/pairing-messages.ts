import type { PairingChannel } from "./pairing-store.js";

/**
 * The DM a stranger gets the first time they message a bot whose DM policy is
 * "pairing". The owner approves from an in-app card / Telegram button, so the
 * stranger is told to wait — never to run a CLI command they can't run.
 */
export function buildPairingReply(params: {
  channel: PairingChannel;
  idLine: string;
  code: string;
}): string {
  const { idLine, code } = params;
  return [
    "Hi! I only chat with people my owner has approved.",
    "",
    "I've sent them a request to let you in. Waiting for the owner to approve you. I'll message you here as soon as they do.",
    "",
    idLine,
    `Request code: ${code}`,
  ].join("\n");
}
