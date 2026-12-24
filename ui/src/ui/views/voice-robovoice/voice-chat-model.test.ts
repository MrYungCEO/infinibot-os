import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { TranscriptLine } from "./console-state";
import { buildVoiceChatTurns, type VoiceChatInput, type VoiceChatTurn } from "./voice-chat-model";

const here = dirname(fileURLToPath(import.meta.url));
const src = (f: string) => readFileSync(join(here, f), "utf8");

const line = (id: string, who: "you" | "agent", text: string, final = true, at = 1000): TranscriptLine => ({ id, who, text, final, at });
const input = (over: Partial<VoiceChatInput>): VoiceChatInput => ({ transcript: [], phase: "active", agentState: null, tool: null, muted: false, ...over });
const kinds = (t: VoiceChatTurn[]) => t.map((x) => x.kind);
type Reply = Extract<VoiceChatTurn, { kind: "assistant" }>;

describe("Voice transcript → Chat page turns", () => {
  it("one bubble per caller utterance; consecutive agent lines = one reply (like the Chat page)", () => {
    const turns = buildVoiceChatTurns(
      input({ transcript: [line("u1", "you", "hi"), line("u2", "you", "are you there?"), line("a1", "agent", "**Yes**."), line("a2", "agent", "How can I help?"), line("u3", "you", "great")] }),
    );
    expect(kinds(turns)).toEqual(["user", "user", "assistant", "user"]);
    expect((turns[2] as Reply).texts).toEqual(["**Yes**.", "How can I help?"]);
    expect(turns[2]).toMatchObject({ streaming: false, thinking: false, tools: [] });
  });

  it("a non-final agent line streams (caret); a non-final caller line is interim speech", () => {
    let turns = buildVoiceChatTurns(input({ transcript: [line("u1", "you", "hi"), line("a1", "agent", "Let me", false, 2000)] }));
    expect(kinds(turns)).toEqual(["user", "assistant"]);
    expect(turns[1]).toMatchObject({ streaming: true, texts: ["Let me"], at: 2000 });
    turns = buildVoiceChatTurns(input({ transcript: [line("a1", "agent", "Hello"), line("u1", "you", "what's the wea", false)], agentState: "listening" }));
    expect(kinds(turns)).toEqual(["assistant", "user"]);
    expect(turns[1]).toMatchObject({ interim: true, text: "what's the wea" });
  });

  it("an ended call shows only settled turns (no stale caret / listening / tools)", () => {
    const turns = buildVoiceChatTurns(
      input({ phase: "ended", transcript: [line("a1", "agent", "Bye", false)], agentState: "listening", tool: { used: true, names: ["web_search"] } }),
    );
    expect(kinds(turns)).toEqual(["assistant"]);
    expect(turns[0]).toMatchObject({ streaming: false, tools: [] });
  });

  it("thinking → the reply-in-progress shows the Chat page's Thinking row; listening → mic-open status (not when muted)", () => {
    const t = buildVoiceChatTurns(input({ transcript: [line("u1", "you", "hi")], agentState: "thinking" }));
    expect(kinds(t)).toEqual(["user", "assistant"]);
    expect(t[1]).toMatchObject({ thinking: true, texts: [] });
    expect(kinds(buildVoiceChatTurns(input({ transcript: [line("a1", "agent", "Hi")], agentState: "listening" })))).toEqual(["assistant", "listening"]);
    expect(buildVoiceChatTurns(input({ agentState: "listening", muted: true }))).toEqual([]);
    expect(buildVoiceChatTurns(input({ agentState: "listening", phase: "connecting" }))).toEqual([]);
  });

  it("tool use this turn → tool chips on the reply being written (or a new reply turn)", () => {
    let t = buildVoiceChatTurns(input({ transcript: [line("u1", "you", "search it")], agentState: "thinking", tool: { used: true, names: ["web_search", "memory_search"] } }));
    expect(kinds(t)).toEqual(["user", "assistant"]);
    expect(t[1]).toMatchObject({ tools: ["web_search", "memory_search"], thinking: true });
    t = buildVoiceChatTurns(input({ transcript: [line("u1", "you", "search it"), line("a1", "agent", "Searching", false)], agentState: "speaking", tool: { used: true, names: ["web_search"] } }));
    expect(kinds(t)).toEqual(["user", "assistant"]);
    expect(t[1]).toMatchObject({ tools: ["web_search"], streaming: true, texts: ["Searching"] });
  });

  it("blank lines never become empty bubbles", () => {
    expect(buildVoiceChatTurns(input({ transcript: [line("u1", "you", "   ")] }))).toEqual([]);
  });
});

describe("Voice page reuses the Chat page's turn renderers and styles", () => {
  it("the transcript element renders with chat/wc-turns and adopts the Chat page stylesheet", () => {
    const el = src("voice-chat-transcript.ts");
    for (const fn of ["renderWcUserBubble", "renderWcAgentHead", "renderWcMarkdownBlock", "renderWcStatusRow", "renderWcVoiceTools", "wcCaret"]) expect(el).toContain(fn);
    expect(el).toContain('from "../../chat/wc-turns.js"');
    expect(el).toMatch(/static styles = \[\s*webchatStyles,/);
    expect(el).toContain('class="wc-scroll vct-scroll"');
    expect(el).toContain('class="wc-col"');
  });

  it("the Chat page itself draws its turns with the same renderers + stylesheet", () => {
    const chat = src("../webchat.ts");
    expect(chat).toMatch(/static styles = \[\s*webchatStyles,/);
    for (const fn of ["renderWcUserBubble(t.text)", "renderWcAgentHead(", "renderWcMarkdownBlock(b.text", "renderWcStatusRow(", "renderWcVoiceTools(t.voiceTools)", "wcCaret"]) expect(chat).toContain(fn);
  });

  it("the Voice session view renders <voice-chat-transcript> in its transcript panel (no more HUD capsules)", () => {
    const view = src("session-view.ts");
    expect(view).toMatch(/data-testid="voice-transcript">[\s\S]*<voice-chat-transcript \.turns=\$\{turns\}/);
    expect(view).not.toContain("<transcript-message");
    expect(view).toContain("buildVoiceChatTurns(");
  });
});
