/**
 * Run each MCP tool call once, however often it arrives.
 *
 * The stdio MCP bridge re-sends a call when its connection (or the bridge
 * itself) dropped before the answer came back, under the same `callId`. A known
 * id gets the outcome of the run that already started; an id sent with
 * `replay: true` that we have never seen (the gateway restarted in between) is
 * refused with REPLAY_UNKNOWN, and the bridge decides whether running it again
 * is harmless.
 */
import type { GatewayRequestHandler } from "./server-methods/types.js";

type Outcome = Parameters<Parameters<GatewayRequestHandler>[0]["respond"]>;

const KEEP_MS = 2 * 60_000;
const MAX_KEPT = 200;

const calls = new Map<string, Promise<Outcome>>();

export function runToolCallOnce(
  method: string,
  handler: GatewayRequestHandler,
): GatewayRequestHandler {
  return async (opts) => {
    const params = (opts.params ?? {}) as Record<string, unknown>;
    const callId = typeof params.callId === "string" ? params.callId.slice(0, 100) : "";
    if (!callId) return await handler(opts);
    const key = `${method}|${callId}`;
    const known = calls.get(key);
    if (known) {
      opts.respond(...(await known));
      return;
    }
    if (params.replay === true) {
      opts.respond(false, undefined, {
        code: "REPLAY_UNKNOWN",
        message: "This gateway has no record of the call",
      });
      return;
    }
    let settle!: (outcome: Outcome) => void;
    calls.set(key, new Promise<Outcome>((resolve) => (settle = resolve)));
    const done = (outcome: Outcome) => {
      settle(outcome);
      setTimeout(() => calls.delete(key), KEEP_MS).unref?.();
      // Results can hold images: keep the newest only.
      if (calls.size > MAX_KEPT) calls.delete(calls.keys().next().value!);
    };
    try {
      await handler({
        ...opts,
        respond: (...outcome) => {
          done(outcome);
          opts.respond(...outcome);
        },
      });
    } catch (err) {
      done([false, undefined, { code: "INTERNAL_ERROR", message: String(err) }]);
      throw err;
    }
  };
}
