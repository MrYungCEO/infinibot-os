import type {
  BlockStreamingChunkConfig,
  BlockStreamingCoalesceConfig,
  HumanDelayConfig,
  TypingMode,
} from "./types.base.js";
import type { ChannelId } from "../channels/plugins/types.js";
import type {
  SandboxBrowserSettings,
  SandboxDockerSettings,
  SandboxPruneSettings,
} from "./types.sandbox.js";
import type { MemorySearchConfig } from "./types.tools.js";

export type AgentModelEntryConfig = {
  alias?: string;
  /** Provider-specific API parameters (e.g., GLM-4.7 thinking mode). */
  params?: Record<string, unknown>;
};

export type AgentModelListConfig = {
  primary?: string;
  fallbacks?: string[];
  /**
   * Append local Ollama models as a last-resort fallback when configured API
   * providers fail. Default: true (universal safety net). Only meaningful on the
   * `model` field, not `imageModel`.
   */
  ollamaSafetyNet?: boolean;
  /**
   * System default provider used when no `primary` model is configured. When
   * unset, InfiniBot prefers a running local Ollama and falls back to the
   * built-in default. Override at runtime via env INFINIBOT_DEFAULT_PROVIDER.
   */
  defaultProvider?: string;
};

export type AgentContextPruningConfig = {
  mode?: "off" | "cache-ttl";
  /** TTL to consider cache expired (duration string, default unit: minutes). */
  ttl?: string;
  keepLastAssistants?: number;
  softTrimRatio?: number;
  hardClearRatio?: number;
  minPrunableToolChars?: number;
  tools?: {
    allow?: string[];
    deny?: string[];
  };
  softTrim?: {
    maxChars?: number;
    headChars?: number;
    tailChars?: number;
  };
  hardClear?: {
    enabled?: boolean;
    placeholder?: string;
  };
};

export type CliBackendConfig = {
  /** CLI command to execute (absolute path or on PATH). */
  command: string;
  /** Base args applied to every invocation. */
  args?: string[];
  /** Output parsing mode (default: json). */
  output?: "json" | "text" | "jsonl";
  /** Output parsing mode when resuming a CLI session. */
  resumeOutput?: "json" | "text" | "jsonl";
  /** Prompt input mode (default: arg). */
  input?: "arg" | "stdin";
  /** Max prompt length for arg mode (if exceeded, stdin / promptFileArg is used). */
  maxPromptArgChars?: number;
  /** Flag placed before the prompt in arg mode (e.g. "-p"); unset = positional. */
  promptArg?: string;
  /** Flag that reads the prompt from a file, used when the prompt is too long for argv. */
  promptFileArg?: string;
  /** Flag that reads the system prompt from a file (used when it is too long for argv). */
  systemPromptFileArg?: string;
  /** Extra env vars injected for this CLI. */
  env?: Record<string, string>;
  /** Env vars to remove before launching this CLI. */
  clearEnv?: string[];
  /** Flag used to pass model id (e.g. --model). */
  modelArg?: string;
  /** Model aliases mapping (config model id → CLI model id). */
  modelAliases?: Record<string, string>;
  /** Flag used to pass session id (e.g. --session-id). */
  sessionArg?: string;
  /** Extra args used when resuming a session (use {sessionId} placeholder). */
  sessionArgs?: string[];
  /** Alternate args to use when resuming a session (use {sessionId} placeholder). */
  resumeArgs?: string[];
  /** When to pass session ids. */
  sessionMode?: "always" | "existing" | "none";
  /** JSON fields to read session id from (in order). */
  sessionIdFields?: string[];
  /** Flag used to pass system prompt. */
  systemPromptArg?: string;
  /** System prompt behavior (append vs replace). */
  systemPromptMode?: "append" | "replace";
  /** When to send system prompt. */
  systemPromptWhen?: "first" | "always" | "never";
  /** Flag used to pass image paths. */
  imageArg?: string;
  /** How to pass multiple images. */
  imageMode?: "repeat" | "list";
  /**
   * Serialize ALL runs of this CLI through one queue. Default false: runs are
   * serialized per session only, so different chats run concurrently.
   */
  serialize?: boolean;
  /**
   * Streaming event dialect. When set, stdout is parsed line by line and reply
   * text streams to webchat / Telegram / voice as it arrives.
   */
  stream?: CliStreamDialect;
  /**
   * The CLI only talks to a model on this machine (e.g. OpenCode pointed at
   * Ollama). Only local-only CLIs may serve Secure Mode sessions.
   */
  localOnly?: boolean;
  /** Human label for messages ("Claude Code"). */
  label?: string;
  /** Who receives the prompt when the CLI is not local-only ("Anthropic"). */
  vendor?: string;
};

export type CliStreamDialect =
  | "claude-stream-json"
  | "codex-jsonl"
  | "gemini-stream-json"
  | "grok-streaming-json"
  | "opencode-json";

export type AgentDefaultsConfig = {
  /** Primary model and fallbacks (provider/model). */
  model?: AgentModelListConfig;
  /** Optional image-capable model and fallbacks (provider/model). */
  imageModel?: AgentModelListConfig;
  /** Model catalog with optional aliases (full provider/model keys). */
  models?: Record<string, AgentModelEntryConfig>;
  /** Agent working directory (preferred). Used as the default cwd for agent runs. */
  workspace?: string;
  /** Optional repository root for system prompt runtime line (overrides auto-detect). */
  repoRoot?: string;
  /** Skip bootstrap (BOOTSTRAP.md creation, etc.) for pre-configured deployments. */
  skipBootstrap?: boolean;
  /** Max chars for injected bootstrap files before truncation (default: 20000). */
  bootstrapMaxChars?: number;
  /** Optional IANA timezone for the user (used in system prompt; defaults to host timezone). */
  userTimezone?: string;
  /** Time format in system prompt: auto (OS preference), 12-hour, or 24-hour. */
  timeFormat?: "auto" | "12" | "24";
  /**
   * Envelope timestamp timezone: "utc" (default), "local", "user", or an IANA timezone string.
   */
  envelopeTimezone?: string;
  /**
   * Include absolute timestamps in message envelopes ("on" | "off", default: "on").
   */
  envelopeTimestamp?: "on" | "off";
  /**
   * Include elapsed time in message envelopes ("on" | "off", default: "on").
   */
  envelopeElapsed?: "on" | "off";
  /** Optional display-only context window override (used for % in status UIs). */
  contextTokens?: number;
  /** Optional CLI backends for text-only fallback (claude-cli, etc.). */
  cliBackends?: Record<string, CliBackendConfig>;
  /** Opt-in: prune old tool results from the LLM context to reduce token usage. */
  contextPruning?: AgentContextPruningConfig;
  /** Compaction tuning and pre-compaction memory flush behavior. */
  compaction?: AgentCompactionConfig;
  /** Vector memory search configuration (per-agent overrides supported). */
  memorySearch?: MemorySearchConfig;
  /** Default thinking level when no /think directive is present. */
  thinkingDefault?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  /** Default verbose level when no /verbose directive is present. */
  verboseDefault?: "off" | "on" | "full";
  /** Default elevated level when no /elevated directive is present. */
  elevatedDefault?: "off" | "on" | "ask" | "full";
  /** Default block streaming level when no override is present. */
  blockStreamingDefault?: "off" | "on";
  /**
   * Block streaming boundary:
   * - "text_end": end of each assistant text content block (before tool calls)
   * - "message_end": end of the whole assistant message (may include tool blocks)
   */
  blockStreamingBreak?: "text_end" | "message_end";
  /** Soft block chunking for streamed replies (min/max chars, prefer paragraph/newline). */
  blockStreamingChunk?: BlockStreamingChunkConfig;
  /**
   * Block reply coalescing (merge streamed chunks before send).
   * idleMs: wait time before flushing when idle.
   */
  blockStreamingCoalesce?: BlockStreamingCoalesceConfig;
  /** Human-like delay between block replies. */
  humanDelay?: HumanDelayConfig;
  timeoutSeconds?: number;
  /**
   * Turn timeout for runs on a local model (Ollama/vLLM on this machine) and
   * every Secure Mode run — local models are slower and share the GPU.
   * Unset: 1200 (20 min), or timeoutSeconds when that is longer. Applies when
   * the turn arrives with the default timeout; explicit per-call timeouts win.
   */
  localTimeoutSeconds?: number;
  /** Max inbound media size in MB for agent-visible attachments (text note or future image attach). */
  mediaMaxMb?: number;
  typingIntervalSeconds?: number;
  /** Typing indicator start mode (never|instant|thinking|message). */
  typingMode?: TypingMode;
  /** Periodic background heartbeat runs. */
  heartbeat?: {
    /** Heartbeat interval (duration string, default unit: minutes; default: 30m). */
    every?: string;
    /** Optional active-hours window (local time); heartbeats run only inside this window. */
    activeHours?: {
      /** Start time (24h, HH:MM). Inclusive. */
      start?: string;
      /** End time (24h, HH:MM). Exclusive. Use "24:00" for end-of-day. */
      end?: string;
      /** Timezone for the window ("user", "local", or IANA TZ id). Default: "user". */
      timezone?: string;
    };
    /** Heartbeat model override (provider/model). */
    model?: string;
    /** Session key for heartbeat runs ("main" or explicit session key). */
    session?: string;
    /** Delivery target ("last", "none", or a channel id). */
    target?: "last" | "none" | ChannelId;
    /** Optional delivery override (E.164 for WhatsApp, chat id for Telegram). */
    to?: string;
    /** Override the heartbeat prompt body (default: "Read HEARTBEAT.md if it exists (workspace context). Follow it strictly. Do not infer or repeat old tasks from prior chats. If nothing needs attention, reply HEARTBEAT_OK."). */
    prompt?: string;
    /** Max chars allowed after HEARTBEAT_OK before delivery (default: 30). */
    ackMaxChars?: number;
    /**
     * When enabled, deliver the model's reasoning payload for heartbeat runs (when available)
     * as a separate message prefixed with `Reasoning:` (same as `/reasoning on`).
     *
     * Default: false (only the final heartbeat payload is delivered).
     */
    includeReasoning?: boolean;
  };
  /** Max concurrent agent runs across all conversations. Default: 1 (sequential). */
  maxConcurrent?: number;
  /** Stops runs that repeat identical tool calls forever (src/agents/loop-guard.ts). */
  loopGuard?: {
    enabled?: boolean;
    /** Hard cap on tool calls per run. Default 40 (local models) / 200 (cloud). */
    maxToolCalls?: number;
    /** Consecutive empty/no-new-info results before forcing an answer. Default 8. */
    maxEmptyResults?: number;
    /** Longest repeating cycle (in calls) to detect. Default 8. */
    maxCyclePeriod?: number;
  };
  /** Sub-agent defaults (spawned via sessions_spawn). */
  subagents?: {
    /** Max concurrent sub-agent runs (global lane: "subagent"). Default: 1. */
    maxConcurrent?: number;
    /** Max spawn-tree depth (default 3). */
    maxDepth?: number;
    /** Max runs in flight started from one session (default 12). */
    maxChildrenPerSession?: number;
    /** Auto-archive sub-agent sessions after N minutes (default: 60). */
    archiveAfterMinutes?: number;
    /** Default model selection for spawned sub-agents (string or {primary,fallbacks}). */
    model?: string | { primary?: string; fallbacks?: string[] };
    /**
     * Kill a finished coder run's detached tmux session (and the idle CLI +
     * MCP servers inside it) this many minutes after the run reached a
     * terminal state (verified/unverified/failed/stalled). Never touches
     * attached sessions or runs waiting on you. Default 30; 0 disables.
     */
    reapFinishedAfterMinutes?: number;
    /**
     * Sweep detached `infinibot_spawn_coder_*` sessions whose run is finished
     * or unknown and that have been idle this many hours. Default 24; 0 disables.
     */
    reapStaleAfterHours?: number;
    /** Memory-pressure admission for new coder / sub-agent spawns (Linux). */
    memoryGuard?: {
      /**
       * Below this much available memory (MB), reap finished sessions and
       * wait briefly before spawning. Default: 25% of the machine's memory,
       * at most 4096; 0 disables.
       */
      softFloorMb?: number;
      /**
       * Below this much available memory (MB) the spawn waits (small machines)
       * or is refused (large machines). Default: 10% of the machine's memory,
       * 192..2048; 0 disables.
       */
      hardFloorMb?: number;
      /**
       * Small machines (under 8 GB) queue a spawn that is below the hard floor
       * instead of refusing it. It is refused only after waiting this long.
       * Default 20; 0 refuses at once, as on large machines.
       */
      queueMaxWaitMinutes?: number;
    };
    /** Disk-space guard for new coder spawns + owner alerts (Linux/macOS). */
    diskGuard?: {
      /** Telegram the owner when free space on the state-dir disk drops below this (GB). Default 50; 0 disables. */
      alertFreeGb?: number;
      /** Below this (GB) coder spawns wait ("waiting for disk space") and the janitor runs at once. Default 15; 0 disables. */
      pauseFreeGb?: number;
      /** A paused spawn is refused after waiting this long. Default 30. */
      queueMaxWaitMinutes?: number;
    };
    /** Removal of the git worktrees coder runs create (nightly disk janitor). */
    worktreeCleanup?: {
      /** false keeps every worktree (build output is still stripped). Default true. */
      enabled?: boolean;
      /** Hours after the owning run ended before a safe worktree is removed. Default 24. */
      graceHours?: number;
      /** Kept worktrees idle this many hours lose dist/ + node_modules (git-ignored only). Default 12; 0 disables. */
      stripBuildOutputAfterHours?: number;
      /** Extra absolute paths that are never removed or stripped. */
      protectedPaths?: string[];
    };
  };
  /** Optional sandbox settings for non-main sessions. */
  sandbox?: {
    /** Enable sandboxing for sessions. */
    mode?: "off" | "non-main" | "all";
    /**
     * Agent workspace access inside the sandbox.
     * - "none": do not mount the agent workspace into the container; use a sandbox workspace under workspaceRoot
     * - "ro": mount the agent workspace read-only; disables write/edit tools
     * - "rw": mount the agent workspace read/write; enables write/edit tools
     */
    workspaceAccess?: "none" | "ro" | "rw";
    /**
     * Session tools visibility for sandboxed sessions.
     * - "spawned": only allow session tools to target sessions spawned from this session (default)
     * - "all": allow session tools to target any session
     */
    sessionToolsVisibility?: "spawned" | "all";
    /** Container/workspace scope for sandbox isolation. */
    scope?: "session" | "agent" | "shared";
    /** Legacy alias for scope ("session" when true, "shared" when false). */
    perSession?: boolean;
    /** Root directory for sandbox workspaces. */
    workspaceRoot?: string;
    /** Docker-specific sandbox settings. */
    docker?: SandboxDockerSettings;
    /** Optional sandboxed browser settings. */
    browser?: SandboxBrowserSettings;
    /** Auto-prune sandbox containers. */
    prune?: SandboxPruneSettings;
  };
  /**
   * Custom system prompt to use instead of the built-in default.
   * When set and not "default", replaces the entire hardcoded system prompt.
   * Context files (SOUL.md, USER.md, etc.) are still appended.
   * Leave empty or set to "default" to use the robust built-in prompt.
   */
  systemPrompt?: string;
};

export type AgentCompactionMode = "default" | "safeguard";

export type AgentCompactionConfig = {
  /** Compaction summarization mode. */
  mode?: AgentCompactionMode;
  /** Minimum reserve tokens enforced for Pi compaction (0 disables the floor). */
  reserveTokensFloor?: number;
  /** Max share of context window for history during safeguard pruning (0.1–0.9, default 0.5). */
  maxHistoryShare?: number;
  /** Pre-compaction memory flush (agentic turn). Default: enabled. */
  memoryFlush?: AgentCompactionMemoryFlushConfig;
};

export type AgentCompactionMemoryFlushConfig = {
  /** Enable the pre-compaction memory flush (default: true). */
  enabled?: boolean;
  /** Run the memory flush when context is within this many tokens of the compaction threshold. */
  softThresholdTokens?: number;
  /** User prompt used for the memory flush turn (NO_REPLY is enforced if missing). */
  prompt?: string;
  /** System prompt appended for the memory flush turn. */
  systemPrompt?: string;
};
