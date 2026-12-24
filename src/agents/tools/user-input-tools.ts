/**
 * Agent → user input tools: `ask_user`, `request_secret`, `wait_user_input`.
 *
 * Native agents get them from createInfiniBotTools; CLI coders (Claude Code,
 * Codex, Gemini, Grok, OpenCode) and external MCP clients get the same tools
 * through the InfiniBot MCP server (agent.tools.list / agent.tools.invoke).
 *
 * Both open a custom modal in the control UI (src/user-input/registry.ts →
 * `user_input.requested`). They block for at most `waitSec` (default 240, max
 * 300), then return `{status:"pending", requestId}`; keep waiting with
 * wait_user_input. A secret's value NEVER reaches the agent: the result is the
 * place it was stored (`profileId` for a provider key, `ref` / `envVar` for a
 * named secret). From a non-UI channel (Telegram, Discord…):
 *   - ask_user does not open a modal: it tells the agent to ask in its reply;
 *   - request_secret still opens the modal and returns a link to it — the
 *     agent must NEVER ask for the secret in the chat itself.
 */

import { Type } from "@sinclair/typebox";

import type { InfinibotConfig } from "../../config/config.js";
import { resolvePublicBaseUrl } from "../../notifications/links.js";
import { parseAgentSessionKey } from "../../routing/session-key.js";
import {
  createUserInputRequest,
  getUserInputRequest,
  waitForUserInput,
  type QuestionSpec,
  type UserInputRecord,
} from "../../user-input/registry.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, readNumberParam, readStringParam } from "./common.js";

export const USER_INPUT_WAIT_MAX_SEC = 300;
const DEFAULT_WAIT_SEC = 240;
const DEFAULT_TIMEOUT_SEC = 30 * 60;
const MAX_TIMEOUT_SEC = 24 * 60 * 60;

type ToolOpts = {
  agentSessionKey?: string;
  agentChannel?: string;
  config?: InfinibotConfig;
};

const QuestionTypeSchema = Type.Union([
  Type.Literal("text"),
  Type.Literal("single"),
  Type.Literal("multi"),
  Type.Literal("confirm"),
]);

const AskSchema = Type.Object({
  question: Type.String({
    minLength: 1,
    description: "The question, as you'd ask it in person (1-2 sentences).",
  }),
  title: Type.Optional(
    Type.String({ description: "Short modal headline. Defaults to the start of the question." }),
  ),
  details: Type.Optional(
    Type.String({ description: "Context the user needs to answer (why you're asking)." }),
  ),
  type: Type.Optional(QuestionTypeSchema),
  options: Type.Optional(
    Type.Array(
      Type.Union([
        Type.String(),
        Type.Object({
          value: Type.String(),
          label: Type.Optional(Type.String()),
          description: Type.Optional(Type.String()),
        }),
      ]),
      { description: 'Choices for type "single" / "multi".' },
    ),
  ),
  default: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
  allowOther: Type.Optional(
    Type.Boolean({ description: "Let the user type their own answer besides the options." }),
  ),
  multiline: Type.Optional(Type.Boolean()),
  placeholder: Type.Optional(Type.String()),
  timeoutSec: Type.Optional(
    Type.Number({ description: `Request lifetime (default ${DEFAULT_TIMEOUT_SEC}).` }),
  ),
  waitSec: Type.Optional(
    Type.Number({
      description: `How long THIS call blocks (default ${DEFAULT_WAIT_SEC}, max ${USER_INPUT_WAIT_MAX_SEC}).`,
    }),
  ),
});

const SecretSchema = Type.Object({
  provider: Type.Optional(
    Type.String({
      description:
        'AI/model provider id for an API key the runtime uses (e.g. "openrouter", "anthropic", "openai", "groq"). Stored as the <provider>:default auth profile, same as Setup › AI brain.',
    }),
  ),
  name: Type.Optional(
    Type.String({
      description:
        'Any other secret (a tool/service key, token, password): short id like "stripe-api-key". Stored encrypted for this agent.',
    }),
  ),
  envVar: Type.Optional(
    Type.String({
      description:
        'Also expose a named secret to your tools/exec as this env var, e.g. "STRIPE_API_KEY".',
    }),
  ),
  reason: Type.String({
    minLength: 1,
    description: "Why you need it — shown to the user in the modal.",
  }),
  hint: Type.Optional(
    Type.String({
      description:
        'Where to find it / what it looks like, e.g. "Starts with sk-or-, from openrouter.ai/keys".',
    }),
  ),
  helpUrl: Type.Optional(
    Type.String({ description: "https link where the user creates the key." }),
  ),
  validate: Type.Optional(
    Type.Boolean({ description: "Provider keys: live-check before storing (default true)." }),
  ),
  timeoutSec: Type.Optional(Type.Number()),
  waitSec: Type.Optional(Type.Number()),
});

const WaitSchema = Type.Object({
  requestId: Type.String({ minLength: 1 }),
  waitSec: Type.Optional(
    Type.Number({
      description: `Max seconds to block (default ${DEFAULT_WAIT_SEC}, max ${USER_INPUT_WAIT_MAX_SEC}).`,
    }),
  ),
});

function clampWait(raw: number | undefined): number {
  return Math.max(0, Math.min(USER_INPUT_WAIT_MAX_SEC, raw ?? DEFAULT_WAIT_SEC));
}

function clampTimeout(raw: number | undefined): number {
  return Math.max(10, Math.min(MAX_TIMEOUT_SEC, raw ?? DEFAULT_TIMEOUT_SEC));
}

function requesterFor(opts: ToolOpts) {
  const sessionKey = opts.agentSessionKey;
  const parsed = sessionKey ? parseAgentSessionKey(sessionKey) : null;
  const rest = parsed?.rest ?? "";
  const label = /(^|:)mcp/.test(rest)
    ? "MCP client"
    : /subagent|coder/.test(sessionKey ?? "")
      ? "Sub-agent"
      : parsed?.agentId
        ? `agent ${parsed.agentId}`
        : null;
  return {
    sessionKey: sessionKey ?? null,
    agentId: parsed?.agentId ?? null,
    label,
    channel: opts.agentChannel ?? null,
  };
}

/** A channel that can't render the modal (anything but the control UI / MCP). */
export function isNonUiChannel(channel: string | undefined | null): boolean {
  const c = (channel ?? "").trim().toLowerCase();
  return Boolean(c) && c !== "webchat" && c !== "internal";
}

/** Link to the pending request in the control UI, or null when no public URL is known. */
export function userInputLink(id: string, cfg?: InfinibotConfig | null): string | null {
  const base = resolvePublicBaseUrl(cfg ?? null);
  return base ? `${base.replace(/\/+$/, "")}/chat?input=${encodeURIComponent(id)}` : null;
}

/** What the agent sees. Never includes a secret value (records don't hold one). */
export function describeUserInputOutcome(rec: UserInputRecord) {
  const base = { requestId: rec.id, kind: rec.kind };
  if (rec.status === "pending") {
    return {
      ...base,
      status: "pending" as const,
      expiresAt: new Date(rec.expiresAt).toISOString(),
      instruction:
        "The user hasn't answered yet. Don't guess and don't ask again in chat — call wait_user_input with this requestId to keep waiting.",
    };
  }
  if (rec.status === "answered") {
    return { ...base, status: "answered" as const, answer: rec.result?.answer };
  }
  if (rec.status === "stored") {
    const r = rec.result ?? {};
    return {
      ...base,
      status: "stored" as const,
      ...(r.profileId ? { profileId: r.profileId } : {}),
      ...(r.ref ? { ref: r.ref } : {}),
      ...(r.envVar ? { envVar: r.envVar } : {}),
      validated: r.validated === true,
      instruction: r.profileId
        ? `Stored as auth profile ${r.profileId}: models and tools for ${rec.secret?.provider} can use it now. You never see the key itself.`
        : r.envVar
          ? `Stored encrypted (${r.ref}) and exported as $${r.envVar} for your tools/exec. Never print it.`
          : `Stored encrypted as ${r.ref}. You never see the value.`,
    };
  }
  return {
    ...base,
    status: rec.status,
    reason: rec.result?.reason,
    instruction:
      rec.status === "expired"
        ? "No answer before the request expired. Continue without it or tell the user what you still need."
        : "The user declined. Don't ask again right away; continue without it or explain what is blocked.",
  };
}

function questionFrom(params: Record<string, unknown>): QuestionSpec {
  const t = readStringParam(params, "type");
  const options = Array.isArray(params.options)
    ? (params.options as unknown[]).map((o) =>
        typeof o === "string" ? { value: o } : (o as { value: string }),
      )
    : undefined;
  const type = (
    t === "single" || t === "multi" || t === "confirm" ? t : options?.length ? "single" : "text"
  ) as QuestionSpec["type"];
  return {
    type,
    options,
    default: params.default as string | string[] | undefined,
    allowOther: params.allowOther === true,
    multiline: params.multiline === true,
    placeholder: readStringParam(params, "placeholder"),
  };
}

export function createAskUserTool(opts: ToolOpts = {}): AnyAgentTool {
  return {
    label: "Ask the user",
    name: "ask_user",
    description:
      "Ask the person a question when you genuinely can't proceed without their choice or information (which account, which option, a missing detail). " +
      'Opens a Q&A modal in their InfiniBot chat. type: "text" (free answer), "single" / "multi" (options), "confirm" (yes/no). ' +
      'Returns {status:"answered", answer} — or "pending" (then call wait_user_input), "cancelled" or "expired". ' +
      'From Telegram/Discord/other channels it returns status "ask_in_chat": ask the question in your reply instead. Never use this for passwords or keys — use request_secret.',
    parameters: AskSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const question = readStringParam(params, "question", { required: true });
      const spec = questionFrom(params);
      if (isNonUiChannel(opts.agentChannel)) {
        const opts2 = (spec.options ?? [])
          .map((o, i) => `${i + 1}. ${o.label ?? o.value}`)
          .join("\n");
        // Still a real pending request: the user's next message on this
        // channel resolves it (src/user-input/channel-answer.ts), and the
        // control UI shows it too, so either place can answer.
        let pendingId: string | null = null;
        if (opts.agentSessionKey) {
          try {
            pendingId = createUserInputRequest({
              kind: "question",
              title: question.length > 80 ? `${question.slice(0, 77)}…` : question,
              prompt: question,
              question: spec,
              timeoutMs: clampTimeout(readNumberParam(params, "timeoutSec")) * 1000,
              requester: requesterFor(opts),
            }).id;
          } catch {
            pendingId = null;
          }
        }
        return jsonResult({
          status: "ask_in_chat",
          instruction:
            "This conversation is on a channel without InfiniBot modals. Ask the question in your reply (numbered options if any) and end your turn. The user's next message answers it; it arrives tagged [ask_user <id> answered: …] when it matched.",
          question,
          ...(opts2 ? { options: opts2 } : {}),
          ...(pendingId ? { requestId: pendingId } : {}),
        });
      }
      const title =
        readStringParam(params, "title") ??
        (question.length > 80 ? `${question.slice(0, 77)}…` : question);
      const prompt = [question, readStringParam(params, "details")].filter(Boolean).join("\n\n");
      let rec: UserInputRecord;
      try {
        rec = createUserInputRequest({
          kind: "question",
          title,
          prompt,
          question: spec,
          timeoutMs: clampTimeout(readNumberParam(params, "timeoutSec")) * 1000,
          requester: requesterFor(opts),
        });
      } catch (err) {
        return jsonResult({ status: "error", error: (err as Error).message });
      }
      const outcome =
        (await waitForUserInput(rec.id, clampWait(readNumberParam(params, "waitSec")) * 1000)) ??
        rec;
      return jsonResult(describeUserInputOutcome(outcome));
    },
  };
}

export function createRequestSecretTool(opts: ToolOpts = {}): AnyAgentTool {
  return {
    label: "Request a secret",
    name: "request_secret",
    description:
      'Securely ask the user for an API key or other secret you need (e.g. after "No API key found for provider X"). ' +
      "Opens a masked modal in their InfiniBot chat; the value goes straight into InfiniBot's key store and you NEVER see it. " +
      "Pass provider (AI/model provider id → stored like Setup › AI brain, usable at once) OR name (+ optional envVar) for any other secret. " +
      'Returns {status:"stored", profileId | ref, envVar?} — or "pending" (call wait_user_input), "cancelled", "expired". ' +
      "NEVER ask the user to paste a key into chat, and never print one. On Telegram/Discord/etc. this returns a link to the modal: send that link.",
    parameters: SecretSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const provider = readStringParam(params, "provider");
      const name = readStringParam(params, "name");
      if (!provider && !name) {
        return jsonResult({
          status: "error",
          error: "pass provider (model provider id) or name (any other secret)",
        });
      }
      const reason = readStringParam(params, "reason", { required: true });
      const title = provider ? `${provider} API key needed` : `Secret needed: ${name}`;
      let rec: UserInputRecord;
      try {
        rec = createUserInputRequest({
          kind: "secret",
          title,
          prompt: reason,
          secret: {
            target: provider ? "provider" : "named",
            provider,
            name,
            envVar: readStringParam(params, "envVar"),
            hint: readStringParam(params, "hint"),
            helpUrl: readStringParam(params, "helpUrl"),
            validate: params.validate === false ? false : undefined,
          },
          timeoutMs: clampTimeout(readNumberParam(params, "timeoutSec")) * 1000,
          requester: requesterFor(opts),
        });
      } catch (err) {
        return jsonResult({ status: "error", error: (err as Error).message });
      }
      if (isNonUiChannel(opts.agentChannel)) {
        const link = userInputLink(rec.id, opts.config);
        return jsonResult({
          ...describeUserInputOutcome(rec),
          link,
          instruction: `Do NOT ask for the secret in this chat. Send the user ${link ? `this link: ${link}` : "to InfiniBot's chat page in the browser or app"} — a secure form is waiting there. Then call wait_user_input with requestId ${rec.id}.`,
        });
      }
      const outcome =
        (await waitForUserInput(rec.id, clampWait(readNumberParam(params, "waitSec")) * 1000)) ??
        rec;
      return jsonResult(describeUserInputOutcome(outcome));
    },
  };
}

export function createWaitUserInputTool(): AnyAgentTool {
  return {
    label: "Wait for the user",
    name: "wait_user_input",
    description:
      "Keep waiting for the user's answer to an ask_user / request_secret requestId. Blocks up to waitSec, then returns the same shape (status pending → call again). Survives reloads and gateway restarts.",
    parameters: WaitSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const id = readStringParam(params, "requestId", { required: true });
      if (!getUserInputRequest(id))
        return jsonResult({ status: "error", error: `unknown requestId ${id}` });
      const rec = await waitForUserInput(id, clampWait(readNumberParam(params, "waitSec")) * 1000);
      if (!rec) return jsonResult({ status: "error", error: `unknown requestId ${id}` });
      return jsonResult(describeUserInputOutcome(rec));
    },
  };
}
