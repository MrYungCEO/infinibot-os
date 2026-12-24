/**
 * Voice call → agent's own session (owner bug 11-09: calling "KV Manager"
 * landed in whatever Claude session was used last).
 *
 *   - resolveVoiceCallSession is deterministic per agent: no "last session";
 *   - scenario: call A, then B, then A again → A's third call runs on A's
 *     session and hears A's history, never B's;
 *   - the global CLI-session route only takes a call that explicitly picked it;
 *   - plugin voice CLI backends keep their CLI conversation across a gateway
 *     restart (resume ids persisted) and record turns in the agent's chat.
 */

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  clearVoiceCliSessionsForTests,
  getVoiceCliResume,
  runCliVoiceTurn,
  runVoiceLlmTurn,
  setVoiceCliResume,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
  type VoiceTurnDeps,
  type VoiceTurnMessage,
} from "./voice-llm-turn.js";
import { isBindableVoiceSession, resolveVoiceCallSession } from "./voice-session-route.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "voice-session-route-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => clearVoiceCliSessionsForTests(null));

const req = (over: Partial<VoiceLlmTurnRequest> = {}): VoiceLlmTurnRequest => ({
  agentId: "main",
  backend: "gateway",
  message: "hi",
  callKey: "local-1",
  provider: "local",
  callerIsOwner: true,
  mode: "agent",
  onDelta: () => {},
  ...over,
});

const CLI_TARGET = {
  kind: "terminal",
  terminalId: "t1",
  cliType: "claude",
  label: "Claude",
} as never;

describe("resolveVoiceCallSession — one deterministic resolver", () => {
  const off = { cliRouteActive: false };
  const on = { cliRouteActive: true };

  it("owner without a chat → the dialled agent's own persistent chat", () => {
    for (const id of ["main", "kv-manager", "flypic-manager", "cmo"]) {
      expect(resolveVoiceCallSession({ agentId: id, callerIsOwner: true }, off)).toMatchObject({
        kind: "contact",
        agentId: id,
        sessionKey: `agent:${id}:contact`,
      });
    }
  });

  it("the CLI route being on never swallows a call to an agent", () => {
    expect(
      resolveVoiceCallSession({ agentId: "kv-manager", callerIsOwner: true }, on),
    ).toMatchObject({
      kind: "contact",
      sessionKey: "agent:kv-manager:contact",
    });
    // Only the explicit CLI-session contact pick goes there.
    expect(
      resolveVoiceCallSession({ agentId: "main", callerIsOwner: true, useCliRoute: true }, on).kind,
    ).toBe("cli");
    // Picked, but the route is off: the agent's chat.
    expect(
      resolveVoiceCallSession({ agentId: "main", callerIsOwner: true, useCliRoute: true }, off),
    ).toMatchObject({ kind: "contact", sessionKey: "agent:main:contact" });
  });

  it("a chat of THIS agent binds; another agent's chat never does", () => {
    expect(
      resolveVoiceCallSession(
        { agentId: "kv-manager", sessionKey: "agent:kv-manager:webchat-abc", callerIsOwner: true },
        on,
      ),
    ).toMatchObject({ kind: "bound", sessionKey: "agent:kv-manager:webchat-abc" });
    // Stale / foreign key (e.g. the last Claude chat) → the dialled agent's own chat.
    expect(
      resolveVoiceCallSession(
        { agentId: "kv-manager", sessionKey: "agent:main:webchat-claude", callerIsOwner: true },
        on,
      ),
    ).toMatchObject({ kind: "contact", sessionKey: "agent:kv-manager:contact" });
    expect(isBindableVoiceSession("main", "agent:main:voicecall-owner:local:x")).toBe(false);
    expect(isBindableVoiceSession("main", "agent:main:subagent:abc")).toBe(false);
    expect(isBindableVoiceSession("kv", "agent:kv-manager:contact")).toBe(false);
  });

  it("guests never get the owner's chat", () => {
    expect(
      resolveVoiceCallSession(
        { agentId: "kv-manager", sessionKey: "agent:kv-manager:contact", callerIsOwner: false },
        on,
      ),
    ).toMatchObject({ kind: "guest" });
  });

  it("agent ids are normalised (case) to the same session", () => {
    expect(
      resolveVoiceCallSession({ agentId: "KV-Manager", callerIsOwner: true }, off).sessionKey,
    ).toBe("agent:kv-manager:contact");
  });
});

/** A tiny persistent "session store": one transcript per key, like the real one. */
function sessionWorld() {
  const transcripts = new Map<string, VoiceTurnMessage[]>();
  const runs: Array<{ agentId: string; sessionKey: string; heard: string[] }> = [];
  const gateway: GatewayTurnDeps = {
    onAgentEvent: () => () => {},
    runAgent: async (o) => {
      // The embedded agent reads its own session's history and appends the turn.
      const history = transcripts.get(o.sessionKey) ?? [];
      runs.push({
        agentId: o.agentId,
        sessionKey: o.sessionKey,
        heard: history.map((m) => m.content),
      });
      const said = o.message.split("\n").slice(1).join("\n");
      const reply = `${o.agentId} answers: ${said}`;
      transcripts.set(o.sessionKey, [
        ...history,
        { role: "user", content: said },
        { role: "assistant", content: reply },
      ]);
      return { payloads: [{ text: reply }] };
    },
  };
  const deps = (over: Partial<VoiceTurnDeps> = {}): VoiceTurnDeps => ({
    gateway,
    cliRoute: CLI_TARGET, // the owner's Voice page CLI route is ON (the bug's setup)
    voiceModel: null,
    sessionHistory: async (key) => transcripts.get(key) ?? [],
    announce: () => {},
    cliSession: {
      port: new Proxy(
        {},
        {
          get() {
            throw new Error("an agent call must never reach the CLI session");
          },
        },
      ) as never,
    },
    ...over,
  });
  return { transcripts, runs, deps };
}

describe("scenario: call A, then B, then A again", () => {
  it("A's second call lands in A's session with A's history, not B's or the last-used session", async () => {
    const w = sessionWorld();
    const a1 = await runVoiceLlmTurn(
      req({ agentId: "kv-manager", callKey: "c1", message: "A remember: the launch is Friday" }),
      w.deps(),
    );
    const b1 = await runVoiceLlmTurn(
      req({
        agentId: "flypic-manager",
        callKey: "c2",
        message: "B remember: render queue is full",
      }),
      w.deps(),
    );
    // Call A again; the client even passes the last-used (B's) chat key by mistake.
    const a2 = await runVoiceLlmTurn(
      req({
        agentId: "kv-manager",
        callKey: "c3",
        message: "A what did I tell you?",
        sessionKey: b1.sessionKey,
      }),
      w.deps(),
    );
    expect(a1.sessionKey).toBe("agent:kv-manager:contact");
    expect(b1.sessionKey).toBe("agent:flypic-manager:contact");
    expect(a2.sessionKey).toBe("agent:kv-manager:contact");
    expect(w.runs.map((r) => [r.agentId, r.sessionKey])).toEqual([
      ["kv-manager", "agent:kv-manager:contact"],
      ["flypic-manager", "agent:flypic-manager:contact"],
      ["kv-manager", "agent:kv-manager:contact"],
    ]);
    // A's third run heard A's own earlier turn, and nothing of B's.
    const heard = w.runs[2].heard.join("\n");
    expect(heard).toContain("the launch is Friday");
    expect(heard).not.toContain("render queue");
    // One continuous transcript per agent: A has both of its calls.
    expect(w.transcripts.get("agent:kv-manager:contact")?.filter((m) => m.role === "user")).toEqual(
      [
        { role: "user", content: "A remember: the launch is Friday" },
        { role: "user", content: "A what did I tell you?" },
      ],
    );
  });

  it("calls from an agent's chat page stay in that chat", async () => {
    const w = sessionWorld();
    await runVoiceLlmTurn(
      req({ agentId: "kv-manager", sessionKey: "agent:kv-manager:webchat-plan", message: "x" }),
      w.deps(),
    );
    expect(w.runs[0].sessionKey).toBe("agent:kv-manager:webchat-plan");
  });

  it("the explicit CLI-session pick still reaches the routed CLI", async () => {
    const w = sessionWorld();
    let opened = false;
    await runVoiceLlmTurn(req({ useCliRoute: true, message: "hello" }), {
      ...w.deps(),
      cliSession: {
        // Any use of the CLI session port proves the turn was routed there.
        port: new Proxy(
          {},
          {
            get() {
              opened = true;
              throw new Error("stop here");
            },
          },
        ) as never,
        apiTurn: async () => ({
          text: "api",
          backend: "gateway",
          sessionKey: "x",
          trust: "owner",
          firstTokenMs: null,
          totalMs: 0,
        }),
        emit: () => {},
      },
    }).catch(() => undefined);
    expect(opened).toBe(true);
    expect(w.runs).toHaveLength(0);
  });
});

describe("voice CLI backends: persisted resume + chat hand-off", () => {
  it("resume ids survive a gateway restart (persisted, not in-memory only)", () => {
    const file = path.join(tmp, "cli-resume.json");
    clearVoiceCliSessionsForTests(file);
    setVoiceCliResume("codex|agent:kv-manager:contact", "thread-123");
    // "Restart": drop the in-memory map, reload from disk.
    clearVoiceCliSessionsForTests(file);
    expect(getVoiceCliResume("codex|agent:kv-manager:contact")).toBe("thread-123");
    expect(JSON.parse(fs.readFileSync(file, "utf-8"))).toEqual({
      "codex|agent:kv-manager:contact": "thread-123",
    });
  });

  it("a call on a chat with history injects it into the CLI's first turn and records the turn", async () => {
    const spawned: string[][] = [];
    const recorded: Array<[string, string, string, string]> = [];
    const handoffs: Array<{ sessionKey: string; resuming: boolean }> = [];
    const fakeSpawn = ((_bin: string, args: string[]) => {
      spawned.push(args);
      const child = new EventEmitter() as EventEmitter & {
        stdout: InstanceType<typeof PassThrough>;
        stderr: InstanceType<typeof PassThrough>;
        kill: () => void;
      };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      setTimeout(() => {
        child.stdout.end(
          `${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Friday it is." } })}\n${JSON.stringify({ type: "thread.started", thread_id: "th-9" })}\n`,
        );
        setTimeout(() => child.emit("close", 0), 5);
      }, 5);
      return child;
    }) as never;
    const r = await runCliVoiceTurn(
      {
        ...req({
          agentId: "kv-manager",
          sessionKey: "agent:kv-manager:contact",
          message: "when is launch?",
        }),
        backend: "codex",
      },
      {
        resolveBin: () => "/bin/codex",
        spawnImpl: fakeSpawn,
        handoff: async (p) => {
          handoffs.push({ sessionKey: p.sessionKey, resuming: p.resuming });
          return "[Conversation hand-off to codex] ...\nUser: the launch is Friday";
        },
        record: async (...a) => {
          recorded.push(a);
        },
      },
    );
    expect(r.text).toContain("Friday it is.");
    expect(handoffs).toEqual([{ sessionKey: "agent:kv-manager:contact", resuming: false }]);
    const prompt = spawned[0].at(-1)!;
    expect(prompt).toContain("the launch is Friday");
    expect(prompt).toContain("[New message]\nwhen is launch?");
    // The chat records the caller's own words, not the preamble.
    expect(recorded).toEqual([
      ["agent:kv-manager:contact", "when is launch?", "Friday it is.", "voice-cli/codex"],
    ]);
    expect(getVoiceCliResume("codex|agent:kv-manager:contact")).toBe("th-9");
  });
});
