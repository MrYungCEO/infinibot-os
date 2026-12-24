import type { ImageContent } from "@mariozechner/pi-ai";
import { infinibotExpertPromptLines } from "../infinibot-knowledge/prompt.js";
import { isOwnerAccessSession } from "./owner-access.js";
import { cliBackendForProvider, defaultCliModel } from "./cli-model-catalog.js";
import { secureOnlyBlockReason } from "../secure-mode/agent-policy.js";
import { SecureModeBlockedError } from "../secure-mode/policy.js";
import { isSecureSessionKey } from "../secure-mode/session-key.js";
import { resolveHeartbeatPrompt } from "../auto-reply/heartbeat.js";
import type { ThinkLevel } from "../auto-reply/thinking.js";
import type { InfinibotConfig } from "../config/config.js";
import { isTruthyEnvValue } from "../infra/env.js";
import { shouldLogVerbose } from "../globals.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { runCommandWithTimeout } from "../process/exec.js";
import { appendCliTurnToSessionTranscript } from "../config/sessions/transcript.js";
import { resolveUserPath } from "../utils.js";
import { resolveInfiniBotDocsPath } from "./docs-path.js";
import { resolveSessionAgentIds } from "./agent-scope.js";
import { makeBootstrapWarn, resolveBootstrapContextForRun } from "./bootstrap-files.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  agentIdOfSessionKey,
  buildConversationHandoff,
  DEFAULT_HANDOFF_CONTEXT,
  readTranscriptTurns,
  withHandoff,
  type HandoffContextReaders,
} from "../sessions/conversation-handoff.js";
import { normalizeProviderId } from "./model-selection.js";

import type { CliBackendConfig } from "../config/types.js";
import { emitAgentEvent, onAgentEvent } from "../infra/agent-events.js";
import { cliBackendHasCustomArgs, resolveCliBackendConfig } from "./cli-backends.js";
import { getCliProviderInfo } from "./cli-routing.js";
import type { CoderId } from "./coder-install/catalog.js";
import { coderKeyEnv } from "./coder-install/keys.js";
import { enrichedPathEnv, resolveBin } from "./coder-backend/bin-detect.js";
import { cliSupportsMcpTools, prepareCliMcp } from "./cli-runner/mcp.js";
import {
  cliToolsPrompt,
  readonlyAllowedTools,
  withReadonlyBuiltinTools,
} from "./cli-runner/tool-tier.js";
import { resolveSessionToolCwd } from "./session-tool-cwd.js";
import { attachCliTurnImages, CliImageCollector } from "./cli-brains/cli-images.js";
import {
  describeUnsupportedCodexModel,
  isUnsupportedModelError,
} from "./cli-brains/codex-account.js";
import { grokImageGuidance, planCodexTurn, type CodexTurnPlan } from "./cli-brains/codex-launch.js";
import { CliToolEventBridge } from "./cli-runner/tool-events.js";
import {
  classifyCliFailure,
  CliMemoryLimitError,
  createCliStreamParser,
  describeCliFailure,
  isCliMemoryLimitError,
  runCliProcess,
  type CliFailureKind,
} from "./cli-runner/stream.js";
import { memoryKillForRun } from "./memory-guard.js";
import type { CliOutput } from "./cli-runner/helpers.js";
import { planCliArgv } from "./cli-runner/argv-plan.js";
import type { FailoverReason } from "./pi-embedded-helpers/types.js";
import {
  appendImagePathsToPrompt,
  buildSystemPrompt,
  cleanupResumeProcesses,
  cleanupSuspendedCliProcesses,
  enqueueCliRun,
  normalizeCliModel,
  parseCliJson,
  parseCliJsonl,
  resolveSessionIdToSend,
  resolveSystemPromptUsage,
  writeCliImages,
} from "./cli-runner/helpers.js";
import { FailoverError, isFailoverError, resolveFailoverStatus } from "./failover-error.js";
import { classifyFailoverReason, isFailoverErrorMessage } from "./pi-embedded-helpers.js";
import type { EmbeddedPiRunResult } from "./pi-embedded-runner.js";

const log = createSubsystemLogger("agent/claude-cli");

/**
 * Hand-off preamble for a CLI-provider run (conversation-handoff.ts), or null.
 * Memory files already reach the CLI through the bootstrap system prompt, so
 * the context here is the board and linked people. Never throws.
 */
export async function buildCliRunHandoff(p: {
  sessionFile: string;
  provider: string;
  resuming: boolean;
  sessionKey?: string;
  newMessage?: string;
  label?: string;
  context?: HandoffContextReaders;
}): Promise<string | null> {
  try {
    let turns = readTranscriptTurns(p.sessionFile);
    // The message being answered may already be on the transcript.
    const last = turns[turns.length - 1];
    if (last?.role === "user" && p.newMessage && last.text === p.newMessage.trim())
      turns = turns.slice(0, -1);
    if (!turns.length) return null;
    const own = normalizeProviderId(p.provider);
    return await buildConversationHandoff({
      turns,
      resuming: p.resuming,
      isOwnOrigin: (o) => normalizeProviderId(o) === own,
      brainLabel: p.label,
      agentId: agentIdOfSessionKey(p.sessionKey),
      context: p.context ?? {
        board: DEFAULT_HANDOFF_CONTEXT.board,
        people: DEFAULT_HANDOFF_CONTEXT.people,
      },
    });
  } catch {
    return null;
  }
}

/**
 * One CLI turn. The chat's lane (one queue per chat whatever the backend, or
 * per backend when it serializes) is taken FIRST, before any async preparation, so turns of the
 * same chat run strictly in call order and each one's hand-off reads the
 * transcript the turn before it finished writing.
 */
export async function runCliAgent(
  params: Parameters<typeof runCliAgentTurn>[0],
): Promise<EmbeddedPiRunResult> {
  const resolved = resolveCliBackendConfig(params.provider, params.config);
  if (!resolved) throw new Error(`Unknown CLI backend: ${params.provider}`);
  // Per chat, across backends: a turn on a newly picked CLI waits for the
  // previous brain's turn on the same chat (its reply is part of the hand-off).
  const queueKey =
    resolved.config.serialize === true
      ? resolved.id
      : `chat:${params.sessionKey ?? params.sessionId ?? params.runId}`;
  return enqueueCliRun(queueKey, () => runCliTurnWithSafeRetry(params, runCliAgentTurn));
}

/**
 * A CLI turn that timed out before it said anything or touched a tool is run
 * ONCE more: nothing visible happened, so repeating it can't double an action.
 * The 2026-12-17 Cloud first messages timed out exactly like this (the MCP
 * server couldn't reach the gateway) and the member saw a raw error. A turn
 * that streamed text or started a tool is never repeated, nor is an aborted one.
 */
export const CLI_SAFE_RETRY_WITHIN_MS = 120_000;

export async function runCliTurnWithSafeRetry<R>(
  params: { runId: string; abortSignal?: AbortSignal; recordTranscript?: boolean },
  run: (p: never) => Promise<R>,
  watch: typeof onAgentEvent = onAgentEvent,
): Promise<R> {
  let visible = false;
  const stop = watch((evt) => {
    if (evt.runId !== params.runId) return;
    if (evt.stream === "assistant" || evt.stream === "tool") visible = true;
  });
  const started = Date.now();
  try {
    try {
      return await run(params as never);
    } catch (err) {
      const timedOut = isFailoverError(err) && err.reason === "timeout";
      // Only a quick failure: a turn that already used its whole time budget
      // isn't repeated (the member would wait twice as long for nothing).
      const quick = Date.now() - started < CLI_SAFE_RETRY_WITHIN_MS;
      if (
        !timedOut ||
        !quick ||
        visible ||
        params.abortSignal?.aborted ||
        params.recordTranscript === false
      ) {
        throw err;
      }
      log.warn(`cli turn ${params.runId} timed out before any output; retrying once`);
      return await run(params as never);
    }
  } finally {
    stop();
  }
}

async function runCliAgentTurn(params: {
  sessionId: string;
  sessionKey?: string;
  sessionFile: string;
  workspaceDir: string;
  config?: InfinibotConfig;
  prompt: string;
  provider: string;
  model?: string;
  thinkLevel?: ThinkLevel;
  timeoutMs: number;
  runId: string;
  extraSystemPrompt?: string;
  streamParams?: import("../commands/agent/types.js").AgentStreamParams;
  ownerNumbers?: string[];
  cliSessionId?: string;
  images?: ImageContent[];
  /** Streaming backends: called as the reply text grows. */
  onPartialReply?: (payload: { text: string; delta: string }) => void | Promise<void>;
  abortSignal?: AbortSignal;
  /** false = don't write the turn to the session transcript (connection tests). */
  recordTranscript?: boolean;
}): Promise<EmbeddedPiRunResult> {
  const backendResolved = resolveCliBackendConfig(params.provider, params.config);
  if (!backendResolved) {
    throw new Error(`Unknown CLI backend: ${params.provider}`);
  }
  const customArgs = cliBackendHasCustomArgs(params.provider, params.config);
  const toolsAllowed = params.config?.cliRouting?.tools !== false;
  // Same read-only built-ins (read / search / web) the CLI has in a terminal,
  // instead of none. Writes and commands stay on InfiniBot's own tools.
  const backend = toolsAllowed
    ? withReadonlyBuiltinTools(backendResolved.id, backendResolved.config, { customArgs })
    : backendResolved.config;
  const readonlyTools = toolsAllowed ? readonlyAllowedTools(backendResolved.id, customArgs) : [];
  const label = backend.label ?? params.provider;
  if (isSecureSessionKey(params.sessionKey) && backend.localOnly !== true) {
    // A cloud CLI sends the conversation to its vendor's servers, off this
    // machine. Only CLIs the operator marked localOnly may serve the lane.
    throw new SecureModeBlockedError(
      `Secure Mode: ${label} sends your messages to ${backend.vendor ?? "a hosted service"}'s servers, off this computer, so secure chats never use it. Use a local model, or a CLI marked localOnly (e.g. OpenCode on Ollama).`,
    );
  }
  const secureOnly = secureOnlyBlockReason(params.config, params.sessionKey);
  if (secureOnly) throw new SecureModeBlockedError(secureOnly);
  const started = Date.now();
  const resolvedWorkspace = resolveUserPath(params.workspaceDir);
  const workspaceDir = resolvedWorkspace;
  // A chat bound to a repo (group chat repo binding) runs the CLI there, the
  // way a terminal opened in that project would — same as native agents' tools.
  const runCwd = resolveSessionToolCwd(params.sessionKey) ?? workspaceDir;

  let modelId = (params.model ?? "default").trim() || "default";
  // "default" = let the CLI use the model it is configured for.
  // Codex: its configured default can be one the account rejects, so "default"
  // means the CLI's first listed model there (cli-model-catalog.ts).
  const catalogBackend = cliBackendForProvider(params.provider);
  let normalizedModel =
    modelId === "default"
      ? ((catalogBackend ? defaultCliModel(catalogBackend) : null) ?? "")
      : normalizeCliModel(modelId, backend);

  const toolsOn = toolsAllowed && Boolean(backend.stream) && cliSupportsMcpTools(backend.stream);

  // ChatGPT brain (Codex on a ChatGPT login): only models this account can
  // run (a rejected default is swapped, with a note), and image requests go
  // to Codex's built-in image tool instead of FlyPic (agents/cli-brains/).
  let codexPlan: CodexTurnPlan | null = null;
  if (backendResolved.id === "codex-cli" && !customArgs) {
    try {
      codexPlan = planCodexTurn({
        prompt: params.prompt,
        requestedModel: normalizedModel || null,
        infinibotInjected: toolsOn,
      });
      if ((codexPlan.model ?? "") !== normalizedModel) {
        normalizedModel = codexPlan.model ?? "";
        if (codexPlan.model) modelId = codexPlan.model;
      }
    } catch (err) {
      log.warn(`codex plan failed (running as configured): ${String(err)}`);
    }
  }
  const modelDisplay = `${params.provider}/${modelId}`;
  const extraSystemPrompt = [
    params.extraSystemPrompt?.trim(),
    cliToolsPrompt({
      label,
      toolsOn,
      readonlyBuiltins:
        readonlyTools.length > 0 || (!customArgs && backendResolved.id === "grok-cli"),
      cwd: runCwd !== workspaceDir ? runCwd : undefined,
      deferredMcp: toolsOn && backend.stream === "grok-streaming-json",
    }),
    // CLI brains get their tools over MCP (buildSystemPrompt sees none), so the
    // InfiniBot expert map + answer rules are added here explicitly.
    toolsOn ? infinibotExpertPromptLines().join("\n") : undefined,
  ]
    .filter(Boolean)
    .join("\n");

  const sessionLabel = params.sessionKey ?? params.sessionId;
  const { contextFiles } = await resolveBootstrapContextForRun({
    workspaceDir,
    config: params.config,
    sessionKey: params.sessionKey,
    sessionId: params.sessionId,
    warn: makeBootstrapWarn({ sessionLabel, warn: (message) => log.warn(message) }),
  });
  const { defaultAgentId, sessionAgentId } = resolveSessionAgentIds({
    sessionKey: params.sessionKey,
    config: params.config,
  });
  const heartbeatPrompt =
    sessionAgentId === defaultAgentId
      ? resolveHeartbeatPrompt(params.config?.agents?.defaults?.heartbeat?.prompt)
      : undefined;
  const docsPath = await resolveInfiniBotDocsPath({
    workspaceDir,
    argv1: process.argv[1],
    cwd: process.cwd(),
    moduleUrl: import.meta.url,
  });
  const systemPrompt = buildSystemPrompt({
    workspaceDir,
    config: params.config,
    defaultThinkLevel: params.thinkLevel,
    extraSystemPrompt,
    ownerNumbers: params.ownerNumbers,
    heartbeatPrompt,
    docsPath: docsPath ?? undefined,
    tools: [],
    contextFiles,
    modelDisplay,
    agentId: sessionAgentId,
    ownerAccess: isOwnerAccessSession(
      params.config?.agents?.list?.find((a) => a.id === sessionAgentId)?.tools?.profile,
      params.sessionKey,
    ),
  });

  const { sessionId: cliSessionIdToSend, isNew } = resolveSessionIdToSend({
    backend,
    cliSessionId: params.cliSessionId,
  });
  const useResume = Boolean(
    params.cliSessionId &&
    cliSessionIdToSend &&
    backend.resumeArgs &&
    backend.resumeArgs.length > 0,
  );
  const sessionIdSent = cliSessionIdToSend
    ? useResume || Boolean(backend.sessionArg) || Boolean(backend.sessionArgs?.length)
      ? cliSessionIdToSend
      : undefined
    : undefined;
  const systemPromptArg = resolveSystemPromptUsage({
    backend,
    isNewSession: isNew,
    systemPrompt,
  });

  let imagePaths: string[] | undefined;
  let cleanupImages: (() => Promise<void>) | undefined;
  let prompt = params.prompt;
  // Brain switch on this thread (another CLI / the agent / a voice call
  // answered before): give this CLI what it has not seen — the conversation
  // (budgeted) and the board context on its first turn here, the other
  // brains' turns since its last reply when it resumes. The transcript keeps
  // the user's own words (params.prompt).
  if (params.recordTranscript !== false && params.sessionFile) {
    const handoff = await buildCliRunHandoff({
      sessionFile: params.sessionFile,
      provider: params.provider,
      resuming: useResume,
      sessionKey: params.sessionKey,
      newMessage: params.prompt,
      label,
    });
    if (handoff) {
      log.info(
        `cli ${params.provider}: hand-off (${handoff.length} chars, resume=${useResume ? "yes" : "no"}) session=${sessionLabel}`,
      );
      prompt = withHandoff(handoff, prompt);
    }
  }
  // Grok brain: image requests use Grok's own image_gen (or an honest "can't").
  const grokNote =
    backendResolved.id === "grok-cli" && toolsOn ? grokImageGuidance(params.prompt) : null;
  if (grokNote) prompt = `${prompt}\n\n[InfiniBot note for this turn: ${grokNote}]`;
  // CLIs without a system-prompt flag get it inline on a session's first turn.
  if (isNew && !backend.systemPromptArg && systemPrompt.trim()) {
    prompt = `${systemPrompt.trim()}\n\n---\n\n${prompt}`;
  }
  if (params.images && params.images.length > 0) {
    const imagePayload = await writeCliImages(params.images);
    imagePaths = imagePayload.paths;
    cleanupImages = imagePayload.cleanup;
    if (!backend.imageArg) {
      prompt = appendImagePathsToPrompt(prompt, imagePaths);
    }
  }

  const scratch: string[] = [];
  const writeScratch = async (name: string, body: string) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "infinibot-cli-"));
    scratch.push(dir);
    const file = path.join(dir, name);
    await fs.writeFile(file, body, { mode: 0o600 });
    return file;
  };

  const baseArgs = useResume ? (backend.resumeArgs ?? backend.args ?? []) : (backend.args ?? []);
  const mcp =
    toolsOn && backend.stream
      ? await prepareCliMcp({
          dialect: backend.stream,
          cfg: params.config,
          sessionKey: params.sessionKey,
          extraAllowedTools: readonlyTools,
        }).catch((err) => {
          log.warn(`cli mcp: ${label} runs without InfiniBot tools this turn: ${String(err)}`);
          return null;
        })
      : null;
  const withMcpOnly = mcp?.args.length
    ? insertBeforeSessionPlaceholder(baseArgs, mcp.args)
    : readonlyTools.length
      ? // No MCP this turn: still pre-approve the read-only built-ins.
        insertBeforeSessionPlaceholder(baseArgs, ["--allowedTools", ...readonlyTools])
      : baseArgs;
  // `mcp_servers.infinibot.disabled_tools` needs the injected server table.
  const codexArgs = mcp?.args.length
    ? (codexPlan?.configArgs ?? [])
    : dropConfigPairs(codexPlan?.configArgs ?? [], /^mcp_servers\.infinibot\./);
  const withMcp = codexArgs.length
    ? insertBeforeSessionPlaceholder(withMcpOnly, codexArgs)
    : withMcpOnly;
  const resolvedArgs = useResume
    ? withMcp.map((entry) => entry.replaceAll("{sessionId}", cliSessionIdToSend ?? ""))
    : withMcp;

  // Windows: spawn() only finds .exe/.com, so a bare "claude" never
  // reaches claude.cmd (npm / Setup › Coders shim). Resolve it first.
  const command =
    process.platform === "win32" && !path.isAbsolute(backend.command)
      ? (resolveBin(backend.command) ?? backend.command)
      : backend.command;

  // Fit the command line to the platform (Windows: 32,767 chars for the
  // WHOLE line, 8,191 through cmd.exe): big text goes to files / stdin.
  const plan = await planCliArgv({
    backend,
    command,
    baseArgs: resolvedArgs,
    modelId: normalizedModel,
    sessionId: cliSessionIdToSend,
    useResume,
    imagePaths,
    prompt,
    systemPrompt: systemPromptArg,
    writeScratch,
  });
  const { args, argsPrompt } = plan;
  const stdinPayload = plan.stdin;
  if (!plan.check.fits) {
    log.warn(
      `cli argv: ${label} command line is ${plan.check.length} chars (budget ${plan.check.budget}) even with prompts in files`,
    );
  }

  // Already inside this chat's lane (runCliAgent): turns of the same session
  // stay ordered (and resume the right CLI session) while chats run in parallel.
  try {
    const output = await (async () => {
      log.info(
        `cli exec: provider=${params.provider} model=${normalizedModel} promptChars=${params.prompt.length}`,
      );
      const logOutputText = isTruthyEnvValue(process.env.INFINIBOT_CLAUDE_CLI_LOG_OUTPUT);
      if (logOutputText) {
        const logArgs: string[] = [];
        for (let i = 0; i < args.length; i += 1) {
          const arg = args[i] ?? "";
          if (arg === backend.systemPromptArg) {
            const systemPromptValue = args[i + 1] ?? "";
            logArgs.push(arg, `<systemPrompt:${systemPromptValue.length} chars>`);
            i += 1;
            continue;
          }
          if (arg === backend.sessionArg) {
            logArgs.push(arg, args[i + 1] ?? "");
            i += 1;
            continue;
          }
          if (arg === backend.modelArg) {
            logArgs.push(arg, args[i + 1] ?? "");
            i += 1;
            continue;
          }
          if (arg === backend.imageArg) {
            logArgs.push(arg, "<image>");
            i += 1;
            continue;
          }
          logArgs.push(arg);
        }
        if (argsPrompt) {
          const promptIndex = logArgs.indexOf(argsPrompt);
          if (promptIndex >= 0) {
            logArgs[promptIndex] = `<prompt:${argsPrompt.length} chars>`;
          }
        }
        log.info(`cli argv: ${backend.command} ${logArgs.join(" ")}`);
      }

      const env = (() => {
        const next: NodeJS.ProcessEnv = {
          ...enrichedPathEnv(process.env),
          ...backend.env,
          ...mcp?.env,
        };
        for (const key of backend.clearEnv ?? []) {
          delete next[key];
        }
        // Credentials the member gave THIS workspace for this CLI (Setup ›
        // Coders / cloud setup: a `claude setup-token` token, a Gemini or xAI
        // key). Applied after clearEnv: an inherited key is dropped, but the
        // one the member chose for this CLI is what it should sign in with.
        const coderId = getCliProviderInfo(params.provider)?.coderId;
        if (coderId) Object.assign(next, coderKeyEnv(coderId as CoderId));
        return next;
      })();

      // Cleanup suspended processes that have accumulated (regardless of sessionId)
      await cleanupSuspendedCliProcesses(backend);
      if (useResume && cliSessionIdToSend) {
        await cleanupResumeProcesses(backend, cliSessionIdToSend);
      }

      if (backend.stream) {
        return await runStreamingCli({
          backend,
          label,
          argv: [command, ...args],
          cwd: runCwd,
          env,
          stdin: stdinPayload,
          timeoutMs: params.timeoutMs,
          signal: params.abortSignal,
          runId: params.runId,
          provider: params.provider,
          model: modelId,
          onPartialReply: params.onPartialReply,
          codexPlan,
        });
      }

      const execStartedAt = Date.now();
      const result = await runCommandWithTimeout([command, ...args], {
        timeoutMs: params.timeoutMs,
        cwd: runCwd,
        env,
        input: stdinPayload,
        killTree: true,
      }).catch((err: unknown) => {
        // Never surface a raw "spawn ENAMETOOLONG" / "spawn EINVAL".
        const kind = classifyCliFailure(String((err as Error)?.message ?? err));
        if (kind === "unknown") throw err;
        throw new FailoverError(describeCliFailure({ kind, label, command: backend.command }), {
          reason: FAILURE_REASON[kind],
          provider: params.provider,
          model: modelId,
          status: resolveFailoverStatus(FAILURE_REASON[kind]),
        });
      });

      const stdout = result.stdout.trim();
      const stderr = result.stderr.trim();
      if (logOutputText) {
        if (stdout) log.info(`cli stdout:\n${stdout}`);
        if (stderr) log.info(`cli stderr:\n${stderr}`);
      }
      if (shouldLogVerbose()) {
        if (stdout) log.debug(`cli stdout:\n${stdout}`);
        if (stderr) log.debug(`cli stderr:\n${stderr}`);
      }

      if (result.code !== 0) {
        // Stopped by the hosted Machine's memory guard: say so plainly, no failover.
        const memKill = memoryKillForRun({
          startedAt: execStartedAt,
          pid: result.pid,
          code: result.code,
          signal: result.signal,
        });
        if (memKill) {
          log.warn(
            `cli ${params.provider} stopped for memory (${memKill.reason}, ~${memKill.rssMb} MB)`,
          );
          throw new CliMemoryLimitError(
            describeCliFailure({
              kind: "memory_limit",
              label,
              command: backend.command,
              totalMb: memKill.totalMb,
            }),
            params.provider,
          );
        }
        const err = stderr || stdout || "CLI failed.";
        const reason = classifyFailoverReason(err) ?? "unknown";
        const status = resolveFailoverStatus(reason);
        throw new FailoverError(err, {
          reason,
          provider: params.provider,
          model: modelId,
          status,
        });
      }

      const outputMode = useResume ? (backend.resumeOutput ?? backend.output) : backend.output;

      if (outputMode === "text") {
        return { text: stdout, sessionId: undefined };
      }
      if (outputMode === "jsonl") {
        const parsed = parseCliJsonl(stdout, backend);
        return parsed ?? { text: stdout };
      }

      const parsed = parseCliJson(stdout, backend);
      return parsed ?? { text: stdout };
    })();

    let text = output.text?.trim();
    // Images the CLI generated (Grok image_gen, Codex image_gen) → InfiniBot
    // media → `MEDIA:` lines, which the reply pipeline turns into attachments.
    // Before the finally below: Grok's per-run home (and its paths) go away.
    if (output.imagePaths?.length || codexPlan) {
      try {
        const attached = await attachCliTurnImages({
          text: text ?? "",
          streamPaths: output.imagePaths ?? [],
          codex: codexPlan ? { threadId: output.sessionId, sinceMs: started } : undefined,
          onSkip: (src, why) => log.warn(`cli image not attached (${src}): ${why}`),
        });
        if (attached.images.length) {
          text = attached.text;
          log.info(`cli ${params.provider}: attached ${attached.images.length} generated image(s)`);
        }
      } catch (err) {
        log.warn(`cli image attach failed: ${String(err)}`);
      }
    }
    if (text && codexPlan?.modelNote) text = `_${codexPlan.modelNote}_\n\n${text}`;
    const payloads = text ? [{ text }] : undefined;
    if (text && params.recordTranscript !== false) {
      // Chat history (web / desktop / mobile) reads the session transcript.
      await appendCliTurnToSessionTranscript({
        sessionFile: params.sessionFile,
        sessionId: params.sessionId,
        userText: params.prompt,
        userImages: params.images,
        assistantText: text,
        provider: params.provider,
        model: modelId,
        usage: output.usage,
      }).catch((err) => {
        log.warn(`cli transcript append failed: ${String(err)}`);
      });
    }

    return {
      payloads,
      meta: {
        durationMs: Date.now() - started,
        agentMeta: {
          sessionId: output.sessionId ?? sessionIdSent ?? params.sessionId ?? "",
          provider: params.provider,
          model: modelId,
          usage: output.usage,
        },
      },
    };
  } catch (err) {
    if (err instanceof FailoverError) throw err;
    if (isCliMemoryLimitError(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (isFailoverErrorMessage(message)) {
      const reason = classifyFailoverReason(message) ?? "unknown";
      const status = resolveFailoverStatus(reason);
      throw new FailoverError(message, {
        reason,
        provider: params.provider,
        model: modelId,
        status,
      });
    }
    throw err;
  } finally {
    if (cleanupImages) {
      await cleanupImages();
    }
    await mcp?.cleanup().catch(() => {});
    for (const dir of scratch) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Remove `-c <key=value>` pairs whose value matches `re`. */
function dropConfigPairs(args: string[], re: RegExp): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-c" && re.test(args[i + 1] ?? "")) {
      i += 1;
      continue;
    }
    out.push(args[i]!);
  }
  return out;
}

/** MCP flags go before a resume session-id placeholder (which precedes the prompt). */
function insertBeforeSessionPlaceholder(args: string[], extra: string[]): string[] {
  const idx = args.findIndex((entry) => entry.includes("{sessionId}"));
  if (idx < 0) return [...args, ...extra];
  // Keep "--resume {sessionId}" style pairs together.
  const at = idx > 0 && args[idx - 1]?.startsWith("-") ? idx - 1 : idx;
  return [...args.slice(0, at), ...extra, ...args.slice(at)];
}

const FAILURE_REASON: Record<CliFailureKind, FailoverReason> = {
  rate_limit: "rate_limit",
  auth: "auth",
  timeout: "timeout",
  not_installed: "auth",
  unsupported_account: "auth",
  untrusted_dir: "unknown",
  spawn_failed: "auth",
  command_too_long: "auth",
  plan_required: "auth",
  // Thrown as CliMemoryLimitError (not a FailoverError): another model won't have more RAM.
  memory_limit: "unknown",
  unknown: "unknown",
};

async function runStreamingCli(params: {
  backend: CliBackendConfig;
  label: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: string;
  timeoutMs: number;
  signal?: AbortSignal;
  runId: string;
  provider: string;
  model: string;
  onPartialReply?: (payload: { text: string; delta: string }) => void | Promise<void>;
  codexPlan?: CodexTurnPlan | null;
}): Promise<{
  text: string;
  sessionId?: string;
  usage?: CliOutput["usage"];
  imagePaths?: string[];
}> {
  const parser = createCliStreamParser(params.backend.stream!);
  const images = new CliImageCollector();
  // Tool-call cards in /chat, same events native turns emit.
  const toolEvents = new CliToolEventBridge(params.runId);
  let emitted = "";
  const startedAt = Date.now();
  const res = await runCliProcess({
    argv: params.argv,
    cwd: params.cwd,
    env: params.env,
    stdin: params.stdin,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    onLine: (line) => {
      images.feedLine(line);
      const changed = parser.push(line);
      toolEvents.sync(parser.state.tools);
      if (!changed) return;
      const text = parser.state.text;
      // Only forward append-only growth; a rewrite (rare) shows in the final reply.
      if (!text.startsWith(emitted)) return;
      const delta = text.slice(emitted.length);
      if (!delta) return;
      emitted = text;
      toolEvents.textAdvanced();
      emitAgentEvent({ runId: params.runId, stream: "assistant", data: { text, delta } });
      void Promise.resolve(params.onPartialReply?.({ text, delta })).catch(() => {});
    },
  });
  const state = parser.state;
  toolEvents.finish(Boolean(res.aborted || res.timedOut || res.spawnError));
  if (res.aborted) {
    const err = new Error(`${params.label} run aborted`);
    err.name = "AbortError";
    throw err;
  }
  const failed =
    res.spawnError !== undefined ||
    res.timedOut ||
    (res.code !== 0 && res.code !== null) ||
    res.signal !== null ||
    (!state.text && (state.error || state.limited));
  if (!failed) {
    return {
      text: state.text,
      sessionId: state.sessionId,
      usage: state.usage,
      ...(images.paths.length ? { imagePaths: images.paths } : {}),
    };
  }
  // Stopped by the hosted Machine's memory guard / agents cgroup: a plain
  // message instead of "killed", and no failover (same Machine, same RAM).
  const memKill =
    !res.timedOut && res.spawnError === undefined
      ? memoryKillForRun({ startedAt, pid: res.pid, code: res.code, signal: res.signal })
      : null;
  if (memKill) {
    log.warn(
      `cli ${params.provider} stopped for memory (${memKill.reason}, ${memKill.command} ~${memKill.rssMb} MB)`,
    );
    throw new CliMemoryLimitError(
      describeCliFailure({
        kind: "memory_limit",
        label: params.label,
        command: params.backend.command,
        totalMb: memKill.totalMb,
      }),
      params.provider,
    );
  }
  const detail = [
    res.spawnError?.code === "ENOENT" ? "ENOENT" : res.spawnError?.message,
    state.error,
    state.limited?.message,
    res.stderr.trim().split("\n").slice(-40).join("\n"),
    state.error ? "" : res.stdoutTail.trim().split("\n").slice(-2).join("\n"),
  ]
    .filter(Boolean)
    .join("\n");
  const unsupportedModel =
    !res.timedOut && !state.limited && params.codexPlan && isUnsupportedModelError(detail);
  const kind: CliFailureKind = res.timedOut
    ? "timeout"
    : state.limited
      ? "rate_limit"
      : unsupportedModel
        ? "plan_required"
        : classifyCliFailure(detail);
  const message =
    unsupportedModel && params.codexPlan
      ? describeUnsupportedCodexModel({
          rawError: detail,
          account: params.codexPlan.account,
          models: params.codexPlan.models,
        })
      : describeCliFailure({
          kind,
          label: params.label,
          command: params.backend.command,
          detail:
            kind === "not_installed"
              ? undefined
              : (state.error ?? state.limited?.message ?? detail),
          resetsAt: state.limited?.resetsAt,
        });
  log.warn(`cli ${params.provider} failed (${kind}): ${detail.slice(0, 400)}`);
  const reason = FAILURE_REASON[kind];
  throw new FailoverError(message, {
    reason,
    provider: params.provider,
    model: params.model,
    status: resolveFailoverStatus(reason),
  });
}

export async function runClaudeCliAgent(params: {
  sessionId: string;
  sessionKey?: string;
  sessionFile: string;
  workspaceDir: string;
  config?: InfinibotConfig;
  prompt: string;
  provider?: string;
  model?: string;
  thinkLevel?: ThinkLevel;
  timeoutMs: number;
  runId: string;
  extraSystemPrompt?: string;
  ownerNumbers?: string[];
  claudeSessionId?: string;
  images?: ImageContent[];
}): Promise<EmbeddedPiRunResult> {
  return runCliAgent({
    sessionId: params.sessionId,
    sessionKey: params.sessionKey,
    sessionFile: params.sessionFile,
    workspaceDir: params.workspaceDir,
    config: params.config,
    prompt: params.prompt,
    provider: params.provider ?? "claude-cli",
    model: params.model ?? "opus",
    thinkLevel: params.thinkLevel,
    timeoutMs: params.timeoutMs,
    runId: params.runId,
    extraSystemPrompt: params.extraSystemPrompt,
    ownerNumbers: params.ownerNumbers,
    cliSessionId: params.claudeSessionId,
    images: params.images,
  });
}
