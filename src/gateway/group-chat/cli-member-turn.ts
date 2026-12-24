/**
 * One group-chat turn for a coding-CLI member (`cli-claude`, `cli-codex`, …).
 *
 * Runs through the same runner as the chat composer's CLI mode
 * (`chat.cli.send` → cli-chat/runner.ts): the CLI is spawned only for this
 * turn, in the group's workdir, resuming the member's own CLI session so it
 * keeps its context. The reply streams as ordinary `chat` delta events on the
 * member key (the group view's live bubble) and comes back as the turn result
 * for the shared transcript.
 */
import { defaultCliModel, type CliModelBackend } from "../../agents/cli-model-catalog.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { cliMemberSpec } from "../../shared/group-chat/cli-members.js";
import type { ToolActivity } from "../../shared/group-chat/activity.js";
import {
  CLI_CHAT_LABELS,
  runCliChatTurn,
  type CliChatTool,
  type CliTurnHandle,
} from "../cli-chat/runner.js";
import { prepareChatMcp } from "../cli-chat/mcp-session.js";
import type { AgentTurnResult } from "./service.js";

export type CliMemberTurnParams = {
  agentId: string;
  sessionKey: string;
  runId: string;
  message: string;
  signal: AbortSignal;
  systemPrompt?: string;
  cwd?: string;
  cliResumeId?: string | null;
  images?: unknown[];
};

export type CliMemberTurnDeps = {
  /** `chat` event sink (delta frames for the live bubble). */
  emitChat?: (sessionKey: string, runId: string, payload: Record<string, unknown>) => void;
  /** Test seam. */
  runTurn?: typeof runCliChatTurn;
  /** Model a turn starts with when nothing was learned yet (test seam; default: cli-model-catalog). */
  defaultModel?: (backend: CliModelBackend) => string | null;
  /** Model to retry with when the CLI's default model is rejected (test seam). */
  fallbackModel?: (backend: string) => string | null;
};

/** Fallback models that worked, per backend (later turns start with them). */
const learnedModel = new Map<string, string>();

/** "model not supported / not found" style CLI failures. */
export function isUnsupportedModelError(text: string): boolean {
  return /model_not_found|model[^\n]{0,80}(?:is not supported|not supported when|not found|does not exist|is not available|unknown)|unknown model|invalid model/i.test(
    text,
  );
}

/** First usable model from the CLI's own model cache (Codex: ~/.codex/models_cache.json). */
export function defaultFallbackModel(backend: string): string | null {
  if (backend !== "codex") return null;
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(os.homedir(), ".codex", "models_cache.json"), "utf-8"),
    ) as { models?: Array<{ slug?: string; id?: string }> } | Array<{ slug?: string; id?: string }>;
    const list = Array.isArray(raw) ? raw : (raw.models ?? []);
    const slugs = list.map((m) => m.slug ?? m.id ?? "").filter(Boolean);
    return slugs.find((s) => !/chat|reserve|review|auto/i.test(s)) ?? slugs[0] ?? null;
  } catch {
    return null;
  }
}

/** The prompt a CLI member gets: the group context only on its first turn (the CLI keeps it after). */
export function buildCliMemberPrompt(params: {
  message: string;
  systemPrompt?: string;
  resumed: boolean;
  imageCount?: number;
}): string {
  const parts: string[] = [];
  if (!params.resumed && params.systemPrompt?.trim()) {
    parts.push(`<group_chat_context>\n${params.systemPrompt.trim()}\n</group_chat_context>`);
  }
  parts.push(params.message.trim());
  if (params.imageCount) {
    parts.push(
      `(The user attached ${params.imageCount} image${params.imageCount === 1 ? "" : "s"}; images are not passed to CLI members.)`,
    );
  }
  return parts.join("\n\n");
}

export function cliToolsToActivity(tools: CliChatTool[]): ToolActivity[] {
  return tools
    .filter((t) => t.name)
    .map((t) => ({
      tool: t.name,
      summary: t.input ? `${t.name}: ${t.input}` : `${t.name} (via CLI)`,
      ok: t.status !== "error",
    }));
}

export async function runCliMemberTurn(
  params: CliMemberTurnParams,
  deps: CliMemberTurnDeps = {},
): Promise<AgentTurnResult> {
  const spec = cliMemberSpec(params.agentId);
  if (!spec) return { text: "", error: `Unknown CLI member ${params.agentId}` };
  if (params.signal.aborted) return { text: "", error: "stopped" };
  const resumeId = params.cliResumeId?.trim() || null;
  const prompt = buildCliMemberPrompt({
    message: params.message,
    systemPrompt: params.systemPrompt,
    resumed: Boolean(resumeId),
    imageCount: params.images?.length ?? 0,
  });
  const meta = { backend: spec.backend, cwd: params.cwd ?? os.homedir() };

  // Coalesced deltas (~8/s), same cadence as chat.cli.send.
  let pendingText: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSent = "";
  const flush = () => {
    timer = null;
    if (pendingText === null || pendingText === lastSent) return;
    lastSent = pendingText;
    deps.emitChat?.(params.sessionKey, params.runId, {
      state: "delta",
      message: {
        role: "assistant",
        content: [{ type: "text", text: pendingText }],
        timestamp: Date.now(),
        stopReason: "streaming",
        cli: meta,
      },
    });
  };

  const run = deps.runTurn ?? runCliChatTurn;
  let handle: CliTurnHandle | null = null;
  const start = (model: string | null) =>
    run({
      backend: spec.backend,
      prompt,
      cwd: meta.cwd,
      resumeId,
      ...(model ? { model } : {}),
      prepareMcp: () => prepareChatMcp(params.sessionKey, spec.backend),
      onProgress: (acc) => {
        pendingText = acc.reply;
        if (!timer) timer = setTimeout(flush, 120);
      },
    });
  const onAbort = () => handle?.abort();
  params.signal.addEventListener("abort", onAbort, { once: true });
  try {
    // Same model rule as chat CLI mode: a model that worked before, else the
    // backend's catalogue default (Claude Code: claude-opus-5-6).
    let usedModel: string | null =
      learnedModel.get(spec.backend) ??
      (deps.defaultModel ?? defaultCliModel)(spec.backend as CliModelBackend);
    handle = start(usedModel);
    let res = await handle.result;
    // The CLI's own default model was rejected (e.g. a model the account
    // can't use): retry once with a model the CLI itself lists as available.
    if (res.error && !res.text && !res.aborted && isUnsupportedModelError(res.error)) {
      const fallback = (deps.fallbackModel ?? defaultFallbackModel)(spec.backend);
      if (fallback && fallback !== usedModel && !params.signal.aborted) {
        usedModel = fallback;
        handle = start(fallback);
        res = await handle.result;
        if (!res.error || res.text) learnedModel.set(spec.backend, fallback);
      }
    }
    if (timer) clearTimeout(timer);
    const activity = cliToolsToActivity(res.tools);
    const sessionId = res.sessionId ?? (res.restarted ? undefined : (resumeId ?? undefined));
    if (res.aborted || params.signal.aborted) return { text: "", error: "stopped", activity };
    if (res.error && !res.text) {
      return {
        text: "",
        error: `${CLI_CHAT_LABELS[spec.backend]}: ${res.error}`,
        activity,
        ...(sessionId ? { cliSessionId: sessionId } : {}),
      };
    }
    return {
      text: res.text,
      activity,
      evidenceText: res.tools
        .map((t) => t.output ?? "")
        .filter(Boolean)
        .join("\n")
        .slice(0, 40_000),
      model: usedModel ? `${spec.backend}-cli/${usedModel}` : `${spec.backend}-cli`,
      ...(sessionId ? { cliSessionId: sessionId } : {}),
    };
  } catch (err) {
    return { text: "", error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (timer) clearTimeout(timer);
    params.signal.removeEventListener("abort", onAbort);
  }
}
