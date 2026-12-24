/**
 * Conversation hand-off on a brain switch: when a chat
 * thread moves claude-code → codex → … the new CLI's first turn carries the
 * conversation (recent turns verbatim, older condensed, within a budget) and
 * the board context; a CLI resuming its own conversation gets only what the
 * other brains said since. History is read from the persisted transcript.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { buildCliRunHandoff } from "../agents/cli-runner.js";
import { buildCliChatHandoff } from "../gateway/server-methods/chat-cli.js";
import { mirrorVoiceTurnToSession } from "../gateway/voice/voice-session-mirror.js";
import {
  buildConversationHandoff,
  estimateTokens,
  formatConversation,
  parseTranscriptTurns,
  readTranscriptTurns,
  unseenTurns,
  withHandoff,
  type HandoffTurn,
} from "./conversation-handoff.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "conv-handoff-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
function line(message: Record<string, unknown>): string {
  n += 1;
  return JSON.stringify({
    type: "message",
    id: `m${n}`,
    timestamp: new Date(1_700_000_000_000 + n * 1000).toISOString(),
    message,
  });
}
const user = (text: string) => line({ role: "user", content: [{ type: "text", text }] });
const cliReply = (backend: string, text: string) =>
  line({ role: "assistant", content: [{ type: "text", text }], cli: { backend } });
const providerReply = (provider: string, text: string) =>
  line({ role: "assistant", content: [{ type: "text", text }], provider, model: "m" });

function transcript(name: string, lines: string[]): string {
  const p = path.join(tmp, `${name}.jsonl`);
  fs.writeFileSync(p, `${JSON.stringify({ type: "session", id: name })}\n${lines.join("\n")}\n`);
  return p;
}

const noContext = { board: () => "", people: () => "", memory: () => "" };

describe("parsing + budgeting", () => {
  it("reads user/assistant turns with their origin and drops voice notes / old preambles", () => {
    const turns = parseTranscriptTurns(
      [
        user("[Live voice call, the owner is on the line. blah]\nship it"),
        cliReply("claude-code", "Shipped."),
        providerReply("codex-cli", "Done too."),
        user(withHandoff("[Conversation hand-off to Codex] old stuff", "and now?")),
        "not json",
      ].join("\n"),
    );
    expect(turns.map((t) => [t.role, t.text, t.origin])).toEqual([
      ["user", "ship it", ""],
      ["assistant", "Shipped.", "chat-cli/claude-code"],
      ["assistant", "Done too.", "codex-cli"],
      ["user", "and now?", ""],
    ]);
  });

  it("keeps the newest turns verbatim, condenses older ones, drops the oldest with a count", () => {
    const turns: HandoffTurn[] = Array.from({ length: 200 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      text: `turn ${i} ${"lorem ipsum ".repeat(40)}`,
      ts: i,
      origin: "",
    }));
    const out = formatConversation(turns, 2000);
    expect(estimateTokens(out)).toBeLessThan(2400);
    expect(out).toContain("turn 199"); // newest verbatim
    expect(out).toContain("Earlier (condensed):");
    expect(out).toMatch(/\(\d+ earlier turns not shown\)/);
    expect(out).not.toContain("turn 0 ");
    // Order: condensed block before the recent block, recent oldest→newest.
    expect(out.indexOf("Earlier (condensed)")).toBeLessThan(out.indexOf("Most recent turns"));
    expect(out.indexOf("turn 198")).toBeLessThan(out.indexOf("turn 199"));
  });

  it("unseen = everything for a new brain, only turns after its last answer when resuming", () => {
    const turns = parseTranscriptTurns(
      [user("a"), cliReply("claude-code", "A"), user("b"), cliReply("codex", "B")].join("\n"),
    );
    const own = (o: string) => o === "chat-cli/claude-code";
    expect(unseenTurns(turns, { resuming: false, isOwnOrigin: own })).toHaveLength(4);
    expect(unseenTurns(turns, { resuming: true, isOwnOrigin: own }).map((t) => t.text)).toEqual([
      "b",
      "B",
    ]);
    expect(
      unseenTurns(turns, { resuming: true, isOwnOrigin: (o) => o === "chat-cli/codex" }),
    ).toEqual([]);
  });
});

describe("history injection after a backend switch", () => {
  it("chat CLI mode: claude-code → codex injects the Claude turns + board context into Codex's first turn", async () => {
    const p = transcript("switch", [
      user("plan the KV launch"),
      cliReply("claude-code", "Plan: email Monday, launch Friday."),
      user("who owns the email?"),
      cliReply("claude-code", "Dana owns the email."),
    ]);
    const handoff = await buildCliChatHandoff({
      transcriptPath: p,
      backend: "codex",
      resuming: false,
      sessionKey: "agent:kv-manager:contact",
      context: {
        board: (id) => `- [in_progress] KV launch checklist (agent ${id}) — project: KV Launch`,
        people: () => "- Dana [contact c1] — email lead",
        memory: () => "Launch dates are firm.",
      },
    });
    expect(handoff).toBeTruthy();
    expect(handoff).toContain("taking over an existing chat thread");
    expect(handoff).toContain("Plan: email Monday, launch Friday.");
    expect(handoff).toContain("Dana owns the email.");
    expect(handoff).toContain("KV launch checklist (agent kv-manager)");
    expect(handoff).toContain("Dana [contact c1]");
    expect(handoff).toContain("Launch dates are firm.");
    const prompt = withHandoff(handoff, "draft the email");
    expect(prompt.endsWith("[New message]\ndraft the email")).toBe(true);
  });

  it("switching back to a resumed CLI injects only what the other brain said since", async () => {
    const p = transcript("switch-back", [
      user("q1"),
      cliReply("claude-code", "claude a1"),
      user("q2"),
      cliReply("codex", "codex a2"),
    ]);
    const handoff = await buildCliChatHandoff({
      transcriptPath: p,
      backend: "claude-code",
      resuming: true,
      sessionKey: "agent:main:main",
      context: noContext,
    });
    expect(handoff).toContain("codex a2");
    expect(handoff).toContain("q2");
    expect(handoff).not.toContain("claude a1");
    // Nothing new since Codex's own reply → no preamble at all.
    expect(
      await buildCliChatHandoff({
        transcriptPath: p,
        backend: "codex",
        resuming: true,
        sessionKey: "agent:main:main",
        context: noContext,
      }),
    ).toBeNull();
  });

  it("CLI provider runs (claude-cli → grok-cli) get the hand-off on the new provider's first turn", async () => {
    const p = transcript("provider-switch", [
      user("remember the code word is heron"),
      providerReply("claude-cli", "Noted: heron."),
      user("what is the code word?"),
    ]);
    const handoff = await buildCliRunHandoff({
      sessionFile: p,
      provider: "grok-cli",
      resuming: false,
      sessionKey: "agent:cmo:contact",
      newMessage: "what is the code word?",
      label: "Grok",
      context: noContext,
    });
    expect(handoff).toContain("Noted: heron.");
    // The message being answered is not duplicated into the history block.
    expect(handoff?.match(/what is the code word\?/g) ?? []).toHaveLength(0);
    // claude-cli resuming its own conversation: nothing new.
    expect(
      await buildCliRunHandoff({
        sessionFile: p,
        provider: "claude-cli",
        resuming: true,
        newMessage: "what is the code word?",
        context: noContext,
      }),
    ).toBeNull();
  });

  it("a brand-new thread gets no preamble", async () => {
    const p = transcript("empty", []);
    expect(
      await buildCliChatHandoff({
        transcriptPath: p,
        backend: "codex",
        resuming: false,
        sessionKey: "agent:main:main",
        context: { board: () => "something" },
      }),
    ).toBeNull();
  });

  it("context readers that throw never block the hand-off", async () => {
    const out = await buildConversationHandoff({
      turns: [{ role: "user", text: "hello", ts: 0, origin: "" }],
      resuming: false,
      isOwnOrigin: () => false,
      context: {
        board: () => {
          throw new Error("kanban store down");
        },
      },
    });
    expect(out).toContain("hello");
  });
});

describe("history persistence (voice + chat share one on-disk transcript)", () => {
  it("voice turns appended to the chat's transcript are read back after a reload", async () => {
    const p = transcript("voice-persist", [
      user("typed in chat"),
      providerReply("anthropic", "chat reply"),
    ]);
    const resolveTranscript = async () => ({ transcriptPath: p, sessionId: "voice-persist" });
    await mirrorVoiceTurnToSession("agent:kv-manager:contact", "said on the call", "spoken reply", {
      resolveTranscript,
      broadcast: null,
      origin: "voice-cli/codex",
    });
    // Fresh read from disk (as after a gateway restart).
    const turns = readTranscriptTurns(p);
    expect(turns.map((t) => t.text)).toEqual([
      "typed in chat",
      "chat reply",
      "said on the call",
      "spoken reply",
    ]);
    expect(turns.at(-1)?.origin).toBe("voice-cli/codex");
    // A voice CLI resuming on this chat sees only turns after its own reply.
    expect(
      unseenTurns(turns, { resuming: true, isOwnOrigin: (o) => o === "voice-cli/codex" }),
    ).toEqual([]);
  });
});
