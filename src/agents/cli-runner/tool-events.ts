/**
 * Tool-call cards for CLI brains on /chat.
 *
 * Native (API) turns emit `stream: "tool"` agent events (start → result) and
 * the chat renders a card per call. CLI turns only collected tool names in
 * the parser state, so a Claude Code / Codex / Gemini / OpenCode turn that
 * read files or called InfiniBot tools showed a bare answer — the chat looked
 * second-class next to the same CLI in /terminals. This bridge turns the
 * parser's growing `state.tools` list into the same events.
 *
 * The CLIs' stream formats don't all carry call ids, args or results, so a
 * call is "running" from when it appears until the next call starts, reply
 * text grows, or the turn ends.
 */

import { emitAgentEvent } from "../../infra/agent-events.js";

export class CliToolEventBridge {
  private seen = 0;
  private open: { name: string; toolCallId: string } | null = null;

  constructor(
    private readonly runId: string,
    private readonly emit: typeof emitAgentEvent = emitAgentEvent,
  ) {}

  /** Call after every parsed line with the parser's tool list (append-only). */
  sync(tools: readonly string[]): void {
    while (this.seen < tools.length) {
      const raw = tools[this.seen] ?? "";
      this.seen += 1;
      this.closeOpen(false);
      const name = raw.split("#")[0] || raw;
      const toolCallId = `cli-${this.runId}-${this.seen}`;
      this.open = { name, toolCallId };
      this.emit({
        runId: this.runId,
        stream: "tool",
        data: { phase: "start", name, toolCallId, args: {} },
      });
    }
  }

  /** Reply text grew: the running call (if any) has returned. */
  textAdvanced(): void {
    this.closeOpen(false);
  }

  /** Turn finished (or failed): close whatever is still running. */
  finish(isError = false): void {
    this.closeOpen(isError);
  }

  private closeOpen(isError: boolean): void {
    if (!this.open) return;
    const { name, toolCallId } = this.open;
    this.open = null;
    this.emit({
      runId: this.runId,
      stream: "tool",
      data: { phase: "result", name, toolCallId, isError, meta: "via CLI" },
    });
  }
}
