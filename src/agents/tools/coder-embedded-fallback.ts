/**
 * Embedded fallback for coder spawns.
 *
 * When no coding CLI can run on this workspace (no Claude Code / Codex login,
 * no keys — typical on a fresh cloud tenant), claude_coder / codex_coder /
 * opencode_coder hand the task to the embedded InfiniBot agent through the
 * normal sessions_spawn path instead of launching a CLI that fails silently,
 * and put a one-click "Connect Claude Code / Codex" card in the requester's
 * chat (the same setup-offer card offer_setup draws).
 */

import { callGateway } from "../../gateway/call.js";
import { createSetupOffer } from "../../setup-offers/registry.js";
import type { GatewayMessageChannel } from "../../utils/message-channel.js";
import {
  CODER_OFFER_REASON,
  CODER_OFFER_TITLE,
  CODER_SETUP_HINT,
  CODER_SETUP_ROUTE,
  type CoderReadiness,
} from "../coder-install/readiness.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { extractAssistantText } from "./sessions-helpers.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult } from "./common.js";
import { createSessionsSpawnTool } from "./sessions-spawn-tool.js";

const log = createSubsystemLogger("coder-embedded-fallback");

export type EmbeddedFallbackRequester = {
  agentId: string;
  agentSessionKey: string;
  agentChannel?: GatewayMessageChannel;
  agentAccountId?: string;
  agentTo?: string;
  agentThreadId?: string | number;
  agentGroupId?: string | null;
  agentGroupChannel?: string | null;
  agentGroupSpace?: string | null;
};

/** The structured card the chat renders (same shape as a setup-offer target). */
export type CoderSetupOffer = {
  kind: "connection";
  id: "coders";
  title: string;
  reason: string;
  route: string;
  action: "connect";
  /** Server-side card id when it was posted into the requester chat. */
  offerId?: string;
};

export function coderSetupOffer(offerId?: string): CoderSetupOffer {
  return {
    kind: "connection",
    id: "coders",
    title: CODER_OFFER_TITLE,
    reason: CODER_OFFER_REASON,
    route: CODER_SETUP_ROUTE,
    action: "connect",
    ...(offerId ? { offerId } : {}),
  };
}

export type EmbeddedFallbackDeps = {
  makeSpawnTool?: (opts: Parameters<typeof createSessionsSpawnTool>[0]) => AnyAgentTool;
  waitForRun?: (runId: string, timeoutMs: number) => Promise<{ status: string; error?: string }>;
  readReply?: (sessionKey: string) => Promise<EmbeddedReply | string | undefined>;
  postOffer?: (requester: EmbeddedFallbackRequester) => string | undefined;
};

async function defaultWait(runId: string, timeoutMs: number) {
  try {
    const res = (await callGateway({
      method: "agent.wait",
      params: { runId, timeoutMs },
      timeoutMs: timeoutMs + 10_000,
    })) as { status?: string; error?: string };
    return { status: res?.status ?? "timeout", error: res?.error };
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

export type EmbeddedReply = { text?: string; error?: string };

/**
 * The embedded run's last assistant turn: its text, or the model error it
 * ended on (e.g. a provider 503 / missing key), so a failed run is never
 * reported as "ok" with an empty answer.
 */
export async function readEmbeddedReply(sessionKey: string): Promise<EmbeddedReply> {
  const history = (await callGateway({
    method: "chat.history",
    params: { sessionKey, limit: 50 },
  })) as { messages?: unknown[] };
  const messages = Array.isArray(history?.messages) ? history.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; stopReason?: string; errorMessage?: string };
    if (m?.role !== "assistant") continue;
    const text = extractAssistantText(m)?.trim();
    if (text) return { text };
    if (m.stopReason === "error" || m.errorMessage) {
      return { error: friendlyModelError(m.errorMessage) };
    }
  }
  return {};
}

function friendlyModelError(raw: string | undefined): string {
  const s = String(raw ?? "");
  const msg = /"message"\s*:\s*"([^"\\]{6,200})/.exec(s.replace(/\\"/g, '"'))?.[1];
  return `The model couldn't answer: ${(msg ?? s).slice(0, 200) || "unknown error"}`;
}

function defaultPostOffer(r: EmbeddedFallbackRequester): string | undefined {
  try {
    const rec = createSetupOffer({
      kind: "connection",
      title: CODER_OFFER_TITLE,
      reason: CODER_OFFER_REASON,
      target: {
        id: "coders",
        name: "Claude Code or Codex",
        description: "Lets coding jobs run on your own Claude or ChatGPT sign-in.",
        action: "connect",
        route: CODER_SETUP_ROUTE,
      },
      requester: {
        agentId: r.agentId,
        sessionKey: r.agentSessionKey,
        label: `agent ${r.agentId}`,
        channel: r.agentChannel ?? null,
      },
    });
    return rec.id;
  } catch (err) {
    log.warn("could not post the coder sign-in card", { error: (err as Error).message });
    return undefined;
  }
}

function parseResult(result: unknown): Record<string, unknown> {
  const r = result as { details?: Record<string, unknown>; content?: Array<{ text?: string }> };
  if (r?.details && typeof r.details === "object") return r.details;
  try {
    return JSON.parse(r?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function runEmbeddedCoderFallback(
  input: {
    toolCallId: string;
    task: string;
    label?: string;
    mode: "sync" | "detach";
    timeoutMinutes: number;
    requestedBackend: string;
    reason: string;
    checked: CoderReadiness[];
    requester: EmbeddedFallbackRequester;
    signal?: AbortSignal;
  },
  deps: EmbeddedFallbackDeps = {},
) {
  const makeSpawnTool = deps.makeSpawnTool ?? createSessionsSpawnTool;
  const r = input.requester;
  const offerId = (deps.postOffer ?? defaultPostOffer)(r);
  const base = {
    fallback: "embedded" as const,
    requestedBackend: input.requestedBackend,
    reason: input.reason,
    setup: CODER_SETUP_HINT,
    setupOffer: coderSetupOffer(offerId),
    checked: input.checked.map((c) => ({
      backend: c.backend,
      installed: c.installed,
      usable: c.usable,
      ...(c.reason ? { reason: c.reason } : {}),
    })),
  };
  log.info("No usable coding CLI; running the task on the embedded agent", {
    requested: input.requestedBackend,
    reason: input.reason,
  });
  const tool = makeSpawnTool({
    agentSessionKey: r.agentSessionKey,
    agentChannel: r.agentChannel,
    agentAccountId: r.agentAccountId,
    agentTo: r.agentTo,
    agentThreadId: r.agentThreadId,
    agentGroupId: r.agentGroupId,
    agentGroupChannel: r.agentGroupChannel,
    agentGroupSpace: r.agentGroupSpace,
    requesterAgentIdOverride: r.agentId,
  });
  const spawned = parseResult(
    await tool.execute(
      input.toolCallId,
      {
        task: input.task,
        ...(input.label ? { label: input.label } : {}),
        runTimeoutSeconds: input.timeoutMinutes * 60,
      },
      input.signal,
    ),
  );
  const runId = typeof spawned.runId === "string" ? spawned.runId : undefined;
  const childSessionKey =
    typeof spawned.childSessionKey === "string" ? spawned.childSessionKey : undefined;
  if (spawned.status !== "accepted" || !runId) {
    return jsonResult({
      ...spawned,
      status: "error",
      error: typeof spawned.error === "string" ? spawned.error : "embedded agent did not start",
      ...base,
    });
  }
  if (input.mode === "detach") {
    return jsonResult({ status: "accepted", mode: "detach", runId, childSessionKey, ...base });
  }
  const wait = await (deps.waitForRun ?? defaultWait)(runId, input.timeoutMinutes * 60_000);
  let output: string | undefined;
  let replyError: string | undefined;
  if (wait.status === "ok" && childSessionKey) {
    const reply = await (deps.readReply ?? readEmbeddedReply)(childSessionKey).catch(
      () => undefined,
    );
    if (typeof reply === "string") output = reply;
    else if (reply) {
      output = reply.text;
      replyError = reply.error;
    }
    if (!output && !replyError) replyError = "The agent finished without a reply.";
  }
  const error = wait.error ?? replyError;
  const status =
    wait.status === "timeout" ? "timeout" : wait.status === "ok" && !replyError ? "ok" : "error";
  return jsonResult({
    status,
    mode: "sync",
    runId,
    childSessionKey,
    output: output ?? "",
    ...(error ? { error } : {}),
    ...base,
  });
}
