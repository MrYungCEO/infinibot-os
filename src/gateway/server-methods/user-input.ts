/**
 * Agent → user input RPCs (src/user-input/registry.ts).
 *
 *   user_input.list            {status?, sessionKey?, limit?}  pending by default
 *   user_input.get             {id}
 *   user_input.wait            {id, waitSec?}                  long-poll ≤ 300s
 *   user_input.request         {kind, title, prompt?, question?, secret?, timeoutSec?, sessionKey?, agentId?}
 *   user_input.cancel          {id, reason?}
 *   user_input.answer          {id, answer}                    question → answer
 *   user_input.provide_secret  {id, value, validate?}          secret → existing store
 *
 * `answer` and `provide_secret` sit in the approvals-scope set (like
 * approvals.resolve): an agent holding only operator.write can ASK but can't
 * answer itself or inject a key. Params are never logged by the WS layer; the
 * provide_secret response and the resolved event carry references only.
 */

import { parseAgentSessionKey } from "../../routing/session-key.js";
import {
  answerUserInputRequest,
  cancelUserInputRequest,
  createUserInputRequest,
  getUserInputRequest,
  listUserInputRequests,
  waitForUserInput,
  type QuestionSpec,
  type SecretSpec,
  type UserInputStatus,
} from "../../user-input/registry.js";
import { storeSecretForRequest } from "../../user-input/secret-sink.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

export const USER_INPUT_READ_METHODS = [
  "user_input.list",
  "user_input.get",
  "user_input.wait",
] as const;
export const USER_INPUT_WRITE_METHODS = ["user_input.request", "user_input.cancel"] as const;
/** Requires operator.approvals (or admin): only the person at the UI answers. */
export const USER_INPUT_RESOLVE_METHODS = [
  "user_input.answer",
  "user_input.provide_secret",
] as const;

const STATUSES = new Set(["pending", "answered", "stored", "cancelled", "expired", "all"]);
export const USER_INPUT_WAIT_MAX_SEC = 300;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

const bad = (message: string) => errorShape(ErrorCodes.INVALID_REQUEST, message);

export const userInputHandlers: GatewayRequestHandlers = {
  "user_input.list": ({ params, respond }) => {
    const status = str(params?.status);
    const records = listUserInputRequests({
      status: status && STATUSES.has(status) ? (status as UserInputStatus | "all") : "pending",
      sessionKey: str(params?.sessionKey),
      limit: typeof params?.limit === "number" ? params.limit : 100,
    });
    respond(true, { requests: records, pendingCount: listUserInputRequests().length });
  },

  "user_input.get": ({ params, respond }) => {
    const id = str(params?.id);
    const rec = id ? getUserInputRequest(id) : null;
    if (!rec) return respond(false, undefined, bad(id ? "unknown request id" : "id required"));
    respond(true, rec);
  },

  "user_input.wait": async ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const waitSec = Math.min(
      USER_INPUT_WAIT_MAX_SEC,
      Math.max(0, typeof params?.waitSec === "number" ? params.waitSec : 60),
    );
    const rec = await waitForUserInput(id, waitSec * 1000);
    if (!rec) return respond(false, undefined, bad("unknown request id"));
    respond(true, rec);
  },

  "user_input.request": ({ params, respond }) => {
    const kind =
      params?.kind === "secret" ? "secret" : params?.kind === "question" ? "question" : null;
    if (!kind) return respond(false, undefined, bad('kind must be "question" or "secret"'));
    const sessionKey = str(params?.sessionKey) ?? null;
    const agentId =
      str(params?.agentId) ??
      (sessionKey ? (parseAgentSessionKey(sessionKey)?.agentId ?? null) : null);
    try {
      const rec = createUserInputRequest({
        kind,
        title: str(params?.title) ?? "",
        prompt: str(params?.prompt),
        question: (params?.question as QuestionSpec | undefined) ?? undefined,
        secret: (params?.secret as SecretSpec | undefined) ?? undefined,
        timeoutMs: typeof params?.timeoutSec === "number" ? params.timeoutSec * 1000 : undefined,
        requester: {
          agentId,
          sessionKey,
          label: str(params?.label) ?? null,
          channel: str(params?.channel) ?? null,
        },
      });
      respond(true, rec);
    } catch (err) {
      respond(false, undefined, bad((err as Error).message));
    }
  },

  "user_input.cancel": ({ params, respond, client }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const fromUi =
      client?.connect?.client?.id === "infinibot-control-ui" ||
      client?.connect?.client?.mode === "webchat";
    const r = cancelUserInputRequest(id, str(params?.reason), fromUi ? "ui" : "agent");
    if (!r.ok) return respond(false, undefined, bad(r.error));
    respond(true, r.record);
  },

  "user_input.answer": ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const r = answerUserInputRequest(id, params?.answer, "ui");
    if (!r.ok) return respond(false, undefined, bad(r.error));
    respond(true, r.record);
  },

  "user_input.provide_secret": async ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const r = await storeSecretForRequest(id, params?.value, {
      validate: typeof params?.validate === "boolean" ? params.validate : undefined,
      via: "ui",
    });
    if (!r.ok) {
      // `rejected` is an answer, not a transport error: the modal shows it and the request stays open.
      if (r.code === "rejected")
        return respond(true, { ok: false, rejected: true, error: r.error });
      return respond(false, undefined, bad(r.error));
    }
    respond(true, { ok: true, record: r.record });
  },
};
