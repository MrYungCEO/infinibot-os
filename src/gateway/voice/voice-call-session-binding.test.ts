/**
 * Voice calls land in the chat they belong to:
 *   - a call bound to a chat runs every turn on that chat's exact session key,
 *     even while the Voice page routes calls to a CLI session;
 *   - an unbound owner call (any provider) lands in the dialled agent's
 *     contact chat, never a throw-away `voicecall-owner:` session;
 *   - mirrored (fast-step) turns are appended in order, tagged as voice, and
 *     broadcast once; re-sent turns don't duplicate history context.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { markVoiceTurns, stripEnvelope } from "../chat-sanitize.js";
import {
  defaultVoiceSessionKey,
  runVoiceLlmTurn,
  voiceCallSessionKey,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
  type VoiceTurnDeps,
} from "./voice-llm-turn.js";
import {
  mergeCallHistory,
  mirrorVoiceTurnToSession,
  readTranscriptTail,
  stripVoiceTurnNote,
} from "./voice-session-mirror.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "voice-call-binding-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const req = (over: Partial<VoiceLlmTurnRequest> = {}): VoiceLlmTurnRequest => ({
  agentId: "main",
  backend: "gateway",
  message: "what's on my calendar",
  callKey: "local-abc",
  provider: "local",
  callerIsOwner: true,
  mode: "agent",
  onDelta: () => {},
  ...over,
});

function gateway() {
  const runs: Array<{ sessionKey: string; message: string }> = [];
  const deps: GatewayTurnDeps = {
    onAgentEvent: () => () => {},
    runAgent: async (o) => {
      runs.push({ sessionKey: o.sessionKey, message: o.message });
      return { payloads: [{ text: "Two meetings." }] };
    },
  };
  return { deps, runs };
}

const CLI_TARGET = { kind: "terminal", id: "t1", cliType: "claude-code", label: "Claude" } as never;

function turnDeps(over: Partial<VoiceTurnDeps> = {}) {
  const g = gateway();
  const announced: Array<{ key: string; text: string }> = [];
  const histories: string[] = [];
  const deps: VoiceTurnDeps = {
    gateway: g.deps,
    cliRoute: null,
    voiceModel: null,
    sessionHistory: async (key) => {
      histories.push(key);
      return [];
    },
    announce: (key, text) => announced.push({ key, text }),
    ...over,
  };
  return { deps, runs: g.runs, announced, histories };
}

describe("call → the chat's exact session", () => {
  it("a call bound to a chat runs the turn on that chat's session key", async () => {
    const t = turnDeps();
    const r = await runVoiceLlmTurn(req({ sessionKey: "agent:main:webchat-abc123" }), t.deps);
    expect(t.runs.map((x) => x.sessionKey)).toEqual(["agent:main:webchat-abc123"]);
    expect(r.sessionKey).toBe("agent:main:webchat-abc123");
    // The open chat hears the caller's words right away.
    expect(t.announced).toEqual([
      { key: "agent:main:webchat-abc123", text: "what's on my calendar" },
    ]);
  });

  it("a bound call skips the Voice page's CLI session route (it answers in the chat)", async () => {
    let cliCalled = false;
    const t = turnDeps({
      cliRoute: CLI_TARGET,
      cliSession: {
        port: {
          async open() {
            cliCalled = true;
            throw new Error("must not open");
          },
        } as never,
      },
    });
    await runVoiceLlmTurn(req({ sessionKey: "agent:main:contact" }), t.deps);
    expect(cliCalled).toBe(false);
    expect(t.runs.map((x) => x.sessionKey)).toEqual(["agent:main:contact"]);
  });

  it("an unbound local owner call lands in the agent's contact chat, not an orphan voice session", async () => {
    const t = turnDeps();
    const r = await runVoiceLlmTurn(req({ agentId: "cmo" }), t.deps);
    expect(t.runs[0].sessionKey).toBe("agent:cmo:contact");
    expect(r.sessionKey).toBe("agent:cmo:contact");
    expect(r.sessionKey).not.toMatch(/voicecall/);
  });

  it("poll / hang-up of the same call use the same key as its turns", async () => {
    const t = turnDeps();
    const polled = await runVoiceLlmTurn(
      req({ agentId: "cmo", message: "", pollUpdates: true }),
      t.deps,
    );
    expect(polled.sessionKey).toBe("agent:cmo:contact");
  });

  it("an owner call with no usable chat defaults to the dialled agent's chat on every provider", () => {
    expect(defaultVoiceSessionKey(req(), false)).toBe("agent:main:contact");
    // The CLI route being ON no longer swallows calls to an agent.
    expect(defaultVoiceSessionKey(req(), true)).toBe("agent:main:contact");
    // ...only an explicit pick of the CLI-session contact does.
    expect(defaultVoiceSessionKey(req({ useCliRoute: true }), true)).toBeUndefined();
    expect(defaultVoiceSessionKey(req({ callerIsOwner: false }), false)).toBeUndefined();
    expect(defaultVoiceSessionKey(req({ provider: "robovoice" }), false)).toBe(
      "agent:main:contact",
    );
    expect(
      defaultVoiceSessionKey(req({ sessionKey: "agent:main:webchat-x" }), false),
    ).toBeUndefined();
  });

  it("guests and another agent's chat are never bound", () => {
    expect(
      voiceCallSessionKey(req({ callerIsOwner: false, sessionKey: "agent:main:webchat-x" })),
    ).toMatch(/^agent:main:voicecall:local:/);
    expect(voiceCallSessionKey(req({ sessionKey: "agent:cmo:contact" }))).toMatch(
      /voicecall-owner/,
    );
  });

  it("a bound turn reads the chat's own recent turns as context", async () => {
    const t = turnDeps();
    await runVoiceLlmTurn(req({ sessionKey: "agent:main:webchat-abc" }), t.deps);
    expect(t.histories).toEqual(["agent:main:webchat-abc"]);
    expect(
      mergeCallHistory(
        [
          { role: "user", content: "remind me about the dentist" },
          { role: "assistant", content: "Done, tomorrow at nine." },
        ],
        [{ role: "user", content: "and the gym" }],
      ).map((m) => m.content),
    ).toEqual(["remind me about the dentist", "Done, tomorrow at nine.", "and the gym"]);
  });
});

describe("transcript: order, voice tag, no duplicates", () => {
  const file = (name: string) => {
    const p = path.join(tmp, `${name}.jsonl`);
    fs.writeFileSync(p, `${JSON.stringify({ type: "session", id: name })}\n`);
    return p;
  };

  it("appends the caller's line then the reply, tagged voice, with ONE broadcast", async () => {
    const p = file("order");
    const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
    let t = 1_000;
    const ok = await mirrorVoiceTurnToSession(
      "agent:main:contact",
      "hi there",
      "Hello! All good.",
      {
        resolveTranscript: async () => ({ transcriptPath: p, sessionId: "order" }),
        broadcast: (event, payload) =>
          events.push({ event, payload: payload as Record<string, unknown> }),
        now: () => (t += 10),
        tools: ["web_search"],
      },
    );
    expect(ok).toBe(true);
    const lines = fs
      .readFileSync(p, "utf-8")
      .trim()
      .split("\n")
      .slice(1)
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.message.role)).toEqual(["user", "assistant"]);
    expect(lines[0].message).toMatchObject({
      source: "voice",
      content: [{ type: "text", text: "hi there" }],
    });
    expect(lines[1].message).toMatchObject({
      source: "voice",
      stopReason: "voice",
      voiceTools: ["web_search"],
    });
    expect(lines[0].message.timestamp).toBeLessThan(lines[1].message.timestamp);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: "chat",
      payload: { sessionKey: "agent:main:contact", state: "final" },
    });
    expect((events[0].payload.message as { role: string }).role).toBe("assistant");
  });

  it("several turns keep their spoken order", async () => {
    const p = file("many");
    let t = 5_000;
    const deps = {
      resolveTranscript: async () => ({ transcriptPath: p, sessionId: "many" }),
      broadcast: null,
      now: () => (t += 100),
    };
    await mirrorVoiceTurnToSession("k", "one", "reply one", deps);
    await mirrorVoiceTurnToSession("k", "two", "reply two", deps);
    await mirrorVoiceTurnToSession("k", "three", "", deps);
    expect(readTranscriptTail(p).map((m) => `${m.role}:${m.content}`)).toEqual([
      "user:one",
      "assistant:reply one",
      "user:two",
      "assistant:reply two",
      "user:three",
    ]);
  });

  it("a caller-only turn reloads the chat without committing the words as a reply", async () => {
    const p = file("calleronly");
    const events: Array<Record<string, unknown>> = [];
    await mirrorVoiceTurnToSession("k", "hello?", "", {
      resolveTranscript: async () => ({ transcriptPath: p, sessionId: "x" }),
      broadcast: (_e, payload) => events.push(payload as Record<string, unknown>),
    });
    expect(events).toHaveLength(1);
    expect(events[0].message).toBeUndefined();
  });

  it("nothing to record → nothing written", async () => {
    const p = file("empty");
    const ok = await mirrorVoiceTurnToSession("k", "  ", "", {
      resolveTranscript: async () => ({ transcriptPath: p, sessionId: "x" }),
      broadcast: null,
    });
    expect(ok).toBe(false);
    expect(fs.readFileSync(p, "utf-8").trim().split("\n")).toHaveLength(1);
  });

  it("re-sent call history (reconnect) adds no duplicate context", () => {
    const tail = [
      { role: "user" as const, content: "one" },
      { role: "assistant" as const, content: "reply one" },
    ];
    // The browser re-sends what the transcript already has.
    expect(mergeCallHistory(tail, [...tail])).toEqual(tail);
    // …and only adds what the transcript doesn't have yet.
    expect(
      mergeCallHistory(tail, [...tail, { role: "user", content: "two" }]).map((m) => m.content),
    ).toEqual(["one", "reply one", "two"]);
  });
});

describe("chat history shows voice turns cleanly", () => {
  const note =
    "[Live voice call, the owner is on the line. What they say is the go-ahead: do it directly with your tools, no request_approval. Start long work in the background and never wait on it (no subagents_wait). Reply in one to three short spoken sentences.]";

  it("strips the model-facing note and tags the whole turn (reply + tools) as voice", () => {
    const out = markVoiceTurns([
      { role: "user", content: [{ type: "text", text: "typed question" }] },
      { role: "assistant", content: [{ type: "text", text: "typed answer" }] },
      { role: "user", content: [{ type: "text", text: `${note}\nwhat's the weather` }] },
      { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "weather" }] },
      { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "sunny" }] },
      { role: "assistant", content: [{ type: "text", text: "Sunny today." }] },
      { role: "user", content: [{ type: "text", text: "thanks (typed)" }] },
    ]) as Array<Record<string, unknown>>;
    expect(out.map((m) => m.voice === true)).toEqual([false, false, true, true, true, true, false]);
    expect((out[2].content as Array<{ text: string }>)[0].text).toBe("what's the weather");
  });

  it("mirrored voice messages are tagged too", () => {
    const out = markVoiceTurns([
      { role: "user", content: [{ type: "text", text: "hi" }], source: "voice" },
      { role: "assistant", content: [{ type: "text", text: "hey" }], stopReason: "voice" },
    ]) as Array<Record<string, unknown>>;
    expect(out.every((m) => m.voice === true)).toBe(true);
  });

  it("previews and envelopes never show the note", () => {
    expect(stripEnvelope(`${note}\nopen the garage`)).toBe("open the garage");
    expect(stripVoiceTurnNote(`${note}\nopen the garage`)).toBe("open the garage");
    expect(stripEnvelope("[not a note] keep")).toBe("[not a note] keep");
  });

  it("the transcript tail used as context drops the note", () => {
    const p = path.join(tmp, "tail.jsonl");
    fs.writeFileSync(
      p,
      [
        { type: "session" },
        {
          type: "message",
          message: { role: "user", content: [{ type: "text", text: `${note}\nlights on` }] },
        },
        {
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    expect(readTranscriptTail(p)).toEqual([
      { role: "user", content: "lights on" },
      { role: "assistant", content: "Done." },
    ]);
  });
});
