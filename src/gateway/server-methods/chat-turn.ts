/**
 * chat.turn.snapshot — the in-flight part of a chat (see chat-live-turns.ts).
 *
 * { sessionKey } → { sessionKey, turn: LiveTurnSnapshot | null, running }
 * {}             → { turns: LiveTurnSnapshot[], running: string[] }  (owner only;
 *                  feeds the sessions list "working…" indicator after a reload)
 *
 * `running` also counts chat.send turns that are accepted but have not
 * streamed anything yet (queued behind another run, model warming up).
 */
import { ErrorCodes, errorShape } from "../protocol/index.js";
import { getLiveTurn, listLiveTurns, sameLiveSession, turnEndedSince } from "../chat-live-turns.js";
import type { GatewayRequestHandlers } from "./types.js";

export const chatTurnHandlers: GatewayRequestHandlers = {
  "chat.turn.snapshot": async ({ params, respond, context }) => {
    const p = (params ?? {}) as { sessionKey?: unknown };
    if (p.sessionKey !== undefined && typeof p.sessionKey !== "string") {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey must be a string"),
      );
      return;
    }
    // A controller outlives its turn by a moment (deleted when the dispatch
    // promise settles, after the final): skip the ones whose turn has ended.
    const controllers = [...(context.chatAbortControllers?.values() ?? [])].filter(
      (c) => c.sessionKey && !turnEndedSince(c.sessionKey, c.startedAtMs),
    );
    const sessionKey = typeof p.sessionKey === "string" ? p.sessionKey.trim() : "";
    if (sessionKey) {
      const turn = getLiveTurn(sessionKey);
      const pending = controllers.find((c) => sameLiveSession(c.sessionKey, sessionKey));
      respond(true, {
        sessionKey,
        turn,
        running: Boolean(turn || pending),
        ...(pending && !turn ? { startedAt: pending.startedAtMs } : {}),
      });
      return;
    }
    const turns = listLiveTurns();
    const running = new Set(turns.map((t) => t.sessionKey));
    for (const c of controllers) running.add(c.sessionKey);
    respond(true, { turns, running: [...running] });
  },
};
