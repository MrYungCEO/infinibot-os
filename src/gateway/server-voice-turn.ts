/**
 * POST /api/voice/turn — one turn of a LOCAL voice call (the built-in voice
 * provider). The Voice page's local engine does speech-to-text and
 * text-to-speech on this machine (/api/voice/stt, /api/voice/tts) and sends
 * each transcribed utterance here; the reply streams back as SSE so speech
 * can start on the first sentence.
 *
 * It runs the same seam every voice provider uses (runVoiceLlmTurn), so a
 * local call gets exactly what any voice provider call gets:
 *   - direct CLI mode   the Voice page's routing switch (voice.cliRoute.*)
 *                       sends the turn straight into the selected Claude Code /
 *                       Codex / OpenCode session; its reply is spoken back with
 *                       no relay narration (voice-cli-turn.ts)
 *   - gateway agent     the selected InfiniBot agent answers (fast path for
 *                       conversation, the full agent with tools for work);
 *                       spawned sub-agents report back through the call's
 *                       progress hub, which `{ poll: true }` drains
 *
 * The route is protected (gateway credential), so the caller is the owner.
 *
 * Body: { message, agentId?, callKey, sessionKey?, useCliRoute?, mode?, history?, poll?, ended?,
 *         speculative?, turnId? }
 *
 * Streaming STT (voice-speculation.ts): while the caller talks, the client
 * POSTs /api/voice/partial with the STABLE words so far; the gateway warms the
 * fast model on them (prefill) and keeps speculative work tied to them. A
 * turn commits that state (timings.speculation says what was warm). A turn
 * with `speculative: true` runs on the client's last partial before the final
 * transcript exists: its side effects wait until /api/voice/partial
 * { confirm: turnId } (or die on { reject: turnId } / the request closing).
 * SSE:  { delta } … then { done: true, text, sessionKey, updates?, running?, timings? }
 *       or { error }
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import {
  cancelOperator,
  maybeRunOperatorTurn,
  operatorOnPartial,
} from "./voice/voice-desktop-operator.js";
import {
  VoiceSpeculationHub,
  type CommitResult,
  type PrefillFn,
} from "./voice/voice-speculation.js";

import type {
  VoiceLlmTurnRequest,
  VoiceLlmTurnResult,
  VoiceTurnMessage,
} from "./voice/voice-llm-turn.js";

export const VOICE_TURN_PATH = "/api/voice/turn";
/** Provider id local calls run under (part of the call's session key). */
export const LOCAL_VOICE_TURN_PROVIDER = "local";

type TurnRunner = (req: VoiceLlmTurnRequest) => Promise<VoiceLlmTurnResult>;

export type VoiceTurnBody = {
  message?: unknown;
  agentId?: unknown;
  callKey?: unknown;
  sessionKey?: unknown;
  useCliRoute?: unknown;
  mode?: unknown;
  history?: unknown;
  poll?: unknown;
  ended?: unknown;
  speculative?: unknown;
  turnId?: unknown;
};

const TURN_ID = /^[\w.:-]{1,80}$/;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Validate the body into a turn request (minus onDelta/signal). Exported for tests. */
export function parseVoiceTurnBody(
  body: VoiceTurnBody,
):
  | { ok: true; req: Omit<VoiceLlmTurnRequest, "onDelta">; speculativeTurnId?: string }
  | { ok: false; error: string } {
  const callKey = str(body.callKey);
  if (!callKey || callKey.length > 200 || !/^[\w.:-]+$/.test(callKey)) {
    return { ok: false, error: "callKey required ([A-Za-z0-9_.:-], ≤200 chars)" };
  }
  const poll = body.poll === true;
  const ended = body.ended === true;
  const message = typeof body.message === "string" ? body.message.slice(0, 4000) : "";
  if (!poll && !ended && !message.trim()) return { ok: false, error: "message required" };
  const history: VoiceTurnMessage[] = Array.isArray(body.history)
    ? body.history
        .filter(
          (m): m is VoiceTurnMessage =>
            !!m &&
            typeof m === "object" &&
            ((m as VoiceTurnMessage).role === "user" ||
              (m as VoiceTurnMessage).role === "assistant") &&
            typeof (m as VoiceTurnMessage).content === "string",
        )
        .slice(-20)
    : [];
  const sessionKey = str(body.sessionKey);
  const turnId = str(body.turnId);
  const speculativeTurnId =
    body.speculative === true && !poll && !ended && TURN_ID.test(turnId) ? turnId : undefined;
  return {
    ok: true,
    ...(speculativeTurnId ? { speculativeTurnId } : {}),
    req: {
      agentId: str(body.agentId) || "main",
      backend: "gateway",
      message,
      callKey,
      provider: LOCAL_VOICE_TURN_PROVIDER,
      // Protected route: only the gateway's own credential reaches it.
      callerIsOwner: true,
      mode: body.mode === "agent" ? "agent" : "auto",
      ...(history.length ? { history } : {}),
      ...(sessionKey ? { sessionKey } : {}),
      // Only an explicit pick of the Voice page's CLI-session contact reaches
      // the CLI route; every other call lands in the dialled agent's chat.
      ...(body.useCliRoute === true ? { useCliRoute: true } : {}),
      ...(poll ? { pollUpdates: true } : {}),
      ...(ended ? { callEnded: true } : {}),
    },
  };
}

export async function handleVoiceTurnRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: { run?: TurnRunner } = {},
): Promise<boolean> {
  const url = req.url ?? "";
  if (url !== VOICE_TURN_PATH && !url.startsWith(`${VOICE_TURN_PATH}?`)) return false;
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json", Allow: "POST" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return true;
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 256_000) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "body too large" }));
      return true;
    }
  }
  let body: VoiceTurnBody;
  try {
    body = JSON.parse(raw || "{}") as VoiceTurnBody;
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "invalid JSON" }));
    return true;
  }
  const parsed = parseVoiceTurnBody(body);
  if (!parsed.ok) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: parsed.error }));
    return true;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (data: object) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  // The caller hung up or spoke again (barge-in): abort the turn.
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  // Streaming STT: settle what was speculated on this utterance (prefill,
  // speculative work), and gate a speculative turn's side effects.
  const hub = voiceSpeculationHub();
  let speculation: CommitResult | null = null;
  if (parsed.req.callEnded) hub.cancel(parsed.req.callKey, "call ended");
  else if (parsed.req.message.trim())
    speculation = hub.commit(parsed.req.callKey, parsed.req.message);
  let commitGate: (() => Promise<void>) | undefined;
  if (parsed.speculativeTurnId) {
    const turnId = parsed.speculativeTurnId;
    const callKey = parsed.req.callKey;
    let gate: Promise<void> | null = null;
    commitGate = () => (gate ??= hub.waitForCommit(callKey, turnId, abort.signal));
    parsed.req = { ...parsed.req, commitGate };
  }
  if (parsed.req.callEnded) cancelOperator(parsed.req.callKey, "call ended");

  // Desktop tasks ("open gmail in chrome, search invoices…", "click the blue
  // Export button") run in the lean desktop operator, not the chat agent.
  if (
    !parsed.req.callEnded &&
    !parsed.req.pollUpdates &&
    !parsed.req.useCliRoute &&
    parsed.req.message.trim()
  ) {
    try {
      const op = await maybeRunOperatorTurn({
        message: parsed.req.message,
        callKey: parsed.req.callKey,
        signal: abort.signal,
        ...(commitGate ? { waitFinal: commitGate } : {}),
        onDelta: (text) => {
          if (text) send({ delta: text });
        },
      });
      if (op) {
        send({
          done: true,
          text: op.text,
          sessionKey: parsed.req.sessionKey,
          totalMs: op.totalMs,
          timings: {
            operator: {
              status: op.status,
              turnId: op.turnId,
              firstActionMs: op.firstActionMs,
              totalMs: op.totalMs,
              ...(op.prepMs !== undefined ? { prepMs: op.prepMs } : {}),
              ...(op.traceFile ? { traceFile: op.traceFile } : {}),
            },
            ...(speculation?.hadSpeculation
              ? { speculation: speculationSummary(speculation, parsed.speculativeTurnId) }
              : {}),
          },
        });
        if (!res.writableEnded) res.end();
        return true;
      }
    } catch (err) {
      if (abort.signal.aborted) {
        if (!res.writableEnded) res.end();
        return true;
      }
      console.warn(`[voice] desktop operator failed, falling back to the agent: ${String(err)}`);
    }
  }

  // Desktop orb screen context: while the user shares their screen with this
  // agent, tell it (one line) that it may look; end the share with the call.
  try {
    const share = await import("../desktop/orb/screen-share.js");
    const caller = { agentId: parsed.req.agentId, sessionKey: parsed.req.sessionKey ?? null };
    if (parsed.req.callEnded) {
      if (share.shareAllows(share.currentShare(), caller))
        await share.stopScreenShare("call-ended");
    } else if (parsed.req.message) {
      const hint = share.screenContextHint(caller);
      if (hint) parsed.req = { ...parsed.req, message: `${parsed.req.message}\n\n${hint}` };
    }
  } catch {
    /* screen context is optional */
  }

  const run: TurnRunner =
    deps.run ?? (async (r) => (await import("./voice/voice-llm-turn.js")).runVoiceLlmTurn(r));
  try {
    const result = await run({
      ...parsed.req,
      signal: abort.signal,
      onDelta: (text) => {
        if (text) send({ delta: text });
      },
    });
    send({
      done: true,
      text: result.text,
      sessionKey: result.sessionKey,
      firstTokenMs: result.firstTokenMs,
      totalMs: result.totalMs,
      ...(result.updates ? { updates: result.updates } : {}),
      ...(typeof result.running === "number" ? { running: result.running } : {}),
      ...(result.timings || speculation?.hadSpeculation
        ? {
            timings: {
              ...result.timings,
              ...(speculation?.hadSpeculation
                ? { speculation: speculationSummary(speculation, parsed.speculativeTurnId) }
                : {}),
            },
          }
        : {}),
    });
  } catch (err) {
    if (!abort.signal.aborted) {
      send({ error: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
  return true;
}

// ── streaming STT: partials, confirm / reject, barge-in ───────────────────────

export const VOICE_PARTIAL_PATH = "/api/voice/partial";

let hubSingleton: VoiceSpeculationHub | null = null;

/** Default prefill: the request a turn on these words would send, warmed with one output token. */
const defaultPrefill: PrefillFn = async (input, signal) => {
  const [{ prepareVoicePrefillRequest }, { prefillFastVoice }] = await Promise.all([
    import("./voice/voice-llm-turn.js"),
    import("./voice/voice-fast-turn.js"),
  ]);
  const prep = await prepareVoicePrefillRequest({
    agentId: input.agentId,
    message: input.text,
    callKey: input.callKey,
    provider: input.provider,
    callerIsOwner: input.callerIsOwner,
    ...(input.history?.length ? { history: input.history } : {}),
    ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
    ...(input.fastModel ? { fastModel: input.fastModel } : {}),
  });
  if ("skip" in prep) return { ok: false, ms: 0, skipped: prep.skip };
  return prefillFastVoice(prep.req, signal);
};

/** The gateway's one speculation hub (tests may swap it). */
export function voiceSpeculationHub(): VoiceSpeculationHub {
  hubSingleton ??= new VoiceSpeculationHub({
    prefill: defaultPrefill,
    log: { info: (m) => console.info(`[voice] ${m}`), warn: (m) => console.warn(`[voice] ${m}`) },
  });
  return hubSingleton;
}

export function setVoiceSpeculationHubForTests(hub: VoiceSpeculationHub | null): void {
  hubSingleton = hub;
}

function speculationSummary(c: CommitResult, speculativeTurnId?: string) {
  return {
    hit: c.hit,
    prefixWords: c.prefixWords,
    finalWords: c.finalWords,
    prefills: c.prefills,
    corrections: c.corrections,
    prefillWarm: c.prefillWarm,
    ...(c.lastPrefill
      ? {
          prefillMs: c.lastPrefill.ms,
          ...(c.lastPrefill.skipped ? { prefillSkipped: c.lastPrefill.skipped } : {}),
        }
      : {}),
    cancelled: c.cancelled,
    ...(speculativeTurnId ? { speculativeTurn: true } : {}),
  };
}

export type VoicePartialBody = {
  callKey?: unknown;
  agentId?: unknown;
  seq?: unknown;
  stable?: unknown;
  sessionKey?: unknown;
  useCliRoute?: unknown;
  mode?: unknown;
  history?: unknown;
  cancel?: unknown;
  confirm?: unknown;
  reject?: unknown;
};

/** Apply one /api/voice/partial body to the hub (exported for tests). */
export function applyVoicePartial(
  hub: VoiceSpeculationHub,
  body: VoicePartialBody,
): { status: number; body: Record<string, unknown> } {
  const callKey = str(body.callKey);
  if (!callKey || callKey.length > 200 || !/^[\w.:-]+$/.test(callKey)) {
    return { status: 400, body: { error: "callKey required ([A-Za-z0-9_.:-], ≤200 chars)" } };
  }
  if (body.cancel === true) {
    const op = cancelOperator(callKey, "barge-in");
    return {
      status: 200,
      body: { ok: true, cancelled: hub.cancel(callKey, "barge-in") + (op ? 1 : 0) },
    };
  }
  const confirm = str(body.confirm);
  if (confirm) return { status: 200, body: { ok: true, confirmed: hub.confirm(callKey, confirm) } };
  const reject = str(body.reject);
  if (reject) return { status: 200, body: { ok: true, rejected: hub.reject(callKey, reject) } };
  const seq =
    typeof body.seq === "number" && Number.isFinite(body.seq) ? Math.floor(body.seq) : NaN;
  if (!Number.isFinite(seq) || seq < 1)
    return { status: 400, body: { error: "seq (≥1) required" } };
  const stable = typeof body.stable === "string" ? body.stable.slice(0, 2000) : "";
  const history = Array.isArray(body.history)
    ? (body.history as VoiceTurnMessage[])
        .filter(
          (m) =>
            !!m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string",
        )
        .slice(-20)
    : [];
  const sessionKey = str(body.sessionKey);
  const ack = hub.partial({
    callKey,
    agentId: str(body.agentId) || "main",
    seq,
    stable,
    provider: LOCAL_VOICE_TURN_PROVIDER,
    // Same protected route as /api/voice/turn: the caller is the owner.
    callerIsOwner: true,
    mode: body.mode === "agent" ? "agent" : "auto",
    ...(body.useCliRoute === true ? { useCliRoute: true } : {}),
    ...(history.length ? { history } : {}),
    ...(sessionKey ? { sessionKey } : {}),
  });
  let operator: ReturnType<typeof operatorOnPartial> | undefined;
  try {
    if (ack.accepted)
      operator = operatorOnPartial(hub, {
        callKey,
        agentId: str(body.agentId) || "main",
        stable: ack.stable,
        corrected: ack.corrected,
      });
  } catch {
    operator = undefined;
  }
  return { status: 200, body: { ok: true, ...ack, ...(operator ? { operator } : {}) } };
}

export async function handleVoicePartialRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: { hub?: VoiceSpeculationHub } = {},
): Promise<boolean> {
  const url = req.url ?? "";
  if (url !== VOICE_PARTIAL_PATH && !url.startsWith(`${VOICE_PARTIAL_PATH}?`)) return false;
  const reply = (status: number, body: object) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    reply(405, { error: "Method not allowed" });
    return true;
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64_000) {
      reply(413, { error: "body too large" });
      return true;
    }
  }
  let body: VoicePartialBody;
  try {
    body = JSON.parse(raw || "{}") as VoicePartialBody;
  } catch {
    reply(400, { error: "invalid JSON" });
    return true;
  }
  const out = applyVoicePartial(deps.hub ?? voiceSpeculationHub(), body);
  reply(out.status, out.body);
  return true;
}
