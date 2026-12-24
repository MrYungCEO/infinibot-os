/**
 * Shared shapes for the CLI session index (see ./index.ts).
 */

import type { CliChatBackend, CliChatTool } from "../cli-chat/runner.js";

export type { CliChatBackend, CliChatTool };

/** Where the session came from, as far as InfiniBot can tell. */
export type CliSessionOrigin =
  | { kind: "chat"; sessionKey: string; label?: string }
  | { kind: "coder"; runId: string; label?: string; tmux?: string; running?: boolean }
  | { kind: "terminal"; tmux?: string; name?: string };

export type CliSessionSummary = {
  backend: CliChatBackend;
  id: string;
  /** Best title: the CLI's own (custom / generated) title, else the first prompt. */
  title: string;
  /** First real user prompt, clipped + secrets redacted. */
  firstPrompt?: string;
  /** Last user prompt, clipped + redacted (when the store records it). */
  lastPrompt?: string;
  cwd?: string;
  model?: string;
  gitBranch?: string;
  createdAt?: number;
  updatedAt: number;
  /** User prompts + assistant replies; null while a large file is still being counted. */
  messageCount: number | null;
  /** A live process (CLI, tmux pane, InfiniBot run) has this session open now. */
  open: boolean;
  /** Why we think it's open ("process", "tmux", "chat-turn", "coder-run", "recent"). */
  openVia?: string;
  /** e.g. Claude Code's "busy" / "idle" (from its live session file). */
  status?: string;
  /** Codex `source` (cli / exec / vscode …) or Claude `entrypoint`. */
  source?: string;
  origins?: CliSessionOrigin[];
  /** Exact command that resumes it in a terminal (for display / copy). */
  resumeCommand: string;
  /** Store file this came from (debug / watch). */
  file?: string;
  sizeBytes?: number;
};

/** One normalized transcript turn. */
export type CliHistoryMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp?: number;
  model?: string;
  tools?: CliChatTool[];
};

export type CliTranscript = {
  messages: CliHistoryMessage[];
  meta: {
    cwd?: string;
    model?: string;
    title?: string;
    createdAt?: number;
    updatedAt?: number;
  };
};
