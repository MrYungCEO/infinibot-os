/**
 * Group chats with coding-CLI members: routing, session reuse, @mentions,
 * auto-titles, and the CLI member turn itself (fake CLI runner).
 */
import { describe, expect, it } from "vitest";

import { CLI_MEMBERS, cliMemberSpec, groupPresets } from "../../shared/group-chat/cli-members.js";
import type { GroupMember } from "../../shared/group-chat/planner.js";
import type { GroupChatMeta, GroupTranscriptMessage } from "../../shared/group-chat/types.js";
import { CliTurnAccumulator, type CliTurnResult } from "../cli-chat/runner.js";
import { buildCliMemberPrompt, runCliMemberTurn } from "./cli-member-turn.js";
import { GroupChatService, type AgentTurnRunner } from "./service.js";
import type { GroupChatStore } from "./store.js";

function memoryStore() {
  const groups = new Map<string, { title: string; meta: GroupChatMeta }>();
  const transcripts = new Map<string, GroupTranscriptMessage[]>();
  const memberSessions: string[] = [];
  const store: GroupChatStore = {
    getGroup(key) {
      const g = groups.get(key);
      return g ? { key, title: g.title, meta: structuredClone(g.meta), updatedAt: 1 } : null;
    },
    async createGroup(key, title, meta) {
      groups.set(key, { title, meta: structuredClone(meta) });
      transcripts.set(key, []);
      return { key, title, meta, updatedAt: 1 };
    },
    async updateGroup(key, fn) {
      const g = groups.get(key);
      if (!g) return null;
      const res = fn(structuredClone(g.meta), { label: g.title }) ?? {};
      if (res.meta) g.meta = res.meta;
      if (res.label !== undefined) g.title = res.label;
      return { key, title: g.title, meta: g.meta, updatedAt: 2 };
    },
    readMessages: (key) => [...(transcripts.get(key) ?? [])],
    appendMessage(key, message) {
      transcripts.get(key)!.push(message);
      return message;
    },
    async ensureMemberSession(memberKey) {
      memberSessions.push(memberKey);
    },
    resolveMembers: (ids): GroupMember[] =>
      ids.map((id) => ({
        id,
        name: cliMemberSpec(id)?.name ?? (id === "main" ? "InfiniBot" : id),
      })),
  };
  return { store, groups, transcripts, memberSessions };
}

function setup(runTurn: AgentTurnRunner) {
  const mem = memoryStore();
  const svc = new GroupChatService({ store: mem.store, runTurn, emit: () => undefined });
  const replies = (key: string) =>
    mem.transcripts
      .get(key)!
      .filter((m) => m.groupChat?.kind === "agent")
      .map((m) => `${m.groupChat?.agentName}: ${(m.content[0] as { text: string }).text}`);
  return { ...mem, svc, replies };
}

describe("group chat with coding-CLI members", () => {
  it("routes one message to every selected CLI and labels each reply with the CLI's name", async () => {
    const calls: Array<{ agentId: string; resume: string | null | undefined }> = [];
    const { svc, replies, memberSessions } = setup(async (p) => {
      calls.push({ agentId: p.agentId, resume: p.cliResumeId });
      return { text: `${p.agentId} answer`, cliSessionId: `sess-${p.agentId}` };
    });
    const g = await svc.createGroup({ ownerAgentId: "main", members: ["cli-claude", "cli-codex"] });
    await svc.postUserMessage(g.key, "Review the login flow");
    await svc.idle(g.key);
    expect(replies(g.key)).toEqual(["Claude Code: cli-claude answer", "Codex: cli-codex answer"]);
    // First turn: no session to resume; CLI members get no gateway member session.
    expect(calls).toEqual([
      { agentId: "cli-claude", resume: null },
      { agentId: "cli-codex", resume: null },
    ]);
    expect(memberSessions).toEqual([]);
  });

  it("reuses each CLI's own session on the next turn (no new session per message)", async () => {
    const resumes: Array<string | null | undefined> = [];
    const { svc, groups } = setup(async (p) => {
      resumes.push(p.cliResumeId);
      return { text: "ok", cliSessionId: `sess-${p.agentId}` };
    });
    const g = await svc.createGroup({ ownerAgentId: "main", members: ["cli-codex"] });
    await svc.postUserMessage(g.key, "first");
    await svc.idle(g.key);
    await svc.postUserMessage(g.key, "second");
    await svc.idle(g.key);
    expect(resumes).toEqual([null, "sess-cli-codex"]);
    expect(groups.get(g.key)!.meta.cliSessions).toEqual({ "cli-codex": "sess-cli-codex" });
  });

  it("an @mention sends the message to just that CLI", async () => {
    const who: string[] = [];
    const { svc } = setup(async (p) => {
      who.push(p.agentId);
      return { text: "done" };
    });
    const g = await svc.createGroup({
      ownerAgentId: "main",
      members: ["main", "cli-claude", "cli-codex"],
    });
    await svc.postUserMessage(g.key, "@codex write the migration");
    await svc.idle(g.key);
    expect(who).toEqual(["cli-codex"]);
  });

  it("mixes the gateway agent and CLIs: the agent keeps its member session", async () => {
    const { svc, memberSessions } = setup(async () => ({ text: "hi" }));
    const g = await svc.createGroup({ ownerAgentId: "main", members: ["main", "cli-gemini"] });
    await svc.postUserMessage(g.key, "hello");
    await svc.idle(g.key);
    expect(memberSessions).toHaveLength(1);
    expect(memberSessions[0]).toMatch(/^agent:main:gcmember-/);
  });

  it("titles a new group by its members, then adds the topic from the first message", async () => {
    const { svc, groups } = setup(async () => ({ text: "ok" }));
    const g = await svc.createGroup({ ownerAgentId: "main", members: ["cli-claude", "cli-codex"] });
    expect(g.title).toBe("Claude Code + Codex");
    await svc.postUserMessage(g.key, "Hey, can you fix the flaky login test in auth?");
    await svc.idle(g.key);
    expect(groups.get(g.key)!.title).toBe("Claude Code + Codex · Fix the flaky login test");
    // Later messages never retitle it.
    await svc.postUserMessage(g.key, "now refactor the router");
    await svc.idle(g.key);
    expect(groups.get(g.key)!.title).toBe("Claude Code + Codex · Fix the flaky login test");
  });

  it("keeps a user-chosen title", async () => {
    const { svc, groups } = setup(async () => ({ text: "ok" }));
    const g = await svc.createGroup({
      ownerAgentId: "main",
      members: ["cli-claude"],
      title: "Launch crew",
    });
    await svc.postUserMessage(g.key, "plan the launch");
    await svc.idle(g.key);
    expect(groups.get(g.key)!.title).toBe("Launch crew");
  });

  it("presets only reference real CLI members", () => {
    const ids = new Set(CLI_MEMBERS.map((m) => m.id));
    for (const p of groupPresets("main")) {
      for (const m of p.members) expect(m === "main" || ids.has(m)).toBe(true);
      expect(p.members.length).toBeGreaterThanOrEqual(2);
    }
  });
});

function fakeRunner(result: Partial<CliTurnResult>, seen: Array<Record<string, unknown>>) {
  return ((params: Record<string, unknown>) => {
    seen.push(params);
    const acc = new CliTurnAccumulator();
    acc.apply({ kind: "text", text: result.text ?? "", mode: "block" });
    (params.onProgress as ((a: CliTurnAccumulator) => void) | undefined)?.(acc);
    return {
      abort: () => undefined,
      result: Promise.resolve({
        text: "",
        tools: [],
        sessionId: null,
        error: null,
        aborted: false,
        exitCode: 0,
        restarted: false,
        ...result,
      } satisfies CliTurnResult),
    };
  }) as never;
}

describe("runCliMemberTurn", () => {
  it("runs the member's backend in the group workdir, resuming its session, and streams deltas", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const frames: Array<Record<string, unknown>> = [];
    const res = await runCliMemberTurn(
      {
        agentId: "cli-codex",
        sessionKey: "agent:cli-codex:gcmember-abc",
        runId: "gc-1",
        message: "Group chat context…\nUser: ship it",
        signal: new AbortController().signal,
        systemPrompt: "You are in a group",
        cwd: "/tmp",
        cliResumeId: "thread-9",
      },
      {
        runTurn: fakeRunner(
          {
            text: "Shipped.",
            sessionId: "thread-9",
            tools: [{ id: "t1", name: "exec", input: "git push", status: "done" }],
          },
          seen,
        ),
        emitChat: (_k, _r, payload) => frames.push(payload),
      },
    );
    expect(seen[0]).toMatchObject({ backend: "codex", cwd: "/tmp", resumeId: "thread-9" });
    // Resumed: the group context is not re-sent.
    expect(String(seen[0].prompt)).not.toContain("group_chat_context");
    expect(res).toMatchObject({ text: "Shipped.", cliSessionId: "thread-9", model: "codex-cli" });
    expect(res.activity).toEqual([{ tool: "exec", summary: "exec: git push", ok: true }]);
    await new Promise((r) => setTimeout(r, 150));
    expect(frames.length).toBeLessThanOrEqual(1);
  });

  it("first turn carries the group context; errors come back labelled with the CLI", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const res = await runCliMemberTurn(
      {
        agentId: "cli-gemini",
        sessionKey: "k",
        runId: "r",
        message: "hello",
        signal: new AbortController().signal,
        systemPrompt: "Members: Claude Code, Gemini CLI",
      },
      { runTurn: fakeRunner({ text: "", error: "not signed in", sessionId: "g-1" }, seen) },
    );
    expect(String(seen[0].prompt)).toContain("<group_chat_context>");
    expect(res.error).toBe("Gemini CLI: not signed in");
    expect(res.cliSessionId).toBe("g-1");
  });

  it("rejects unknown CLI members and honours an already-aborted signal", async () => {
    expect(
      (
        await runCliMemberTurn({
          agentId: "cli-nope",
          sessionKey: "k",
          runId: "r",
          message: "x",
          signal: new AbortController().signal,
        })
      ).error,
    ).toMatch(/Unknown CLI/);
    const ac = new AbortController();
    ac.abort();
    expect(
      (
        await runCliMemberTurn({
          agentId: "cli-claude",
          sessionKey: "k",
          runId: "r",
          message: "x",
          signal: ac.signal,
        })
      ).error,
    ).toBe("stopped");
  });

  it("buildCliMemberPrompt notes images it cannot pass", () => {
    expect(buildCliMemberPrompt({ message: "look", resumed: true, imageCount: 2 })).toContain(
      "attached 2 images",
    );
  });
});

describe("runCliMemberTurn model fallback", () => {
  it("retries once with a model the CLI lists when its default model is rejected", async () => {
    const seen: Array<Record<string, unknown>> = [];
    let n = 0;
    const runTurn = ((params: Record<string, unknown>) => {
      seen.push(params);
      n++;
      const ok = n > 1;
      return {
        abort: () => undefined,
        result: Promise.resolve({
          text: ok ? "codex here" : "",
          tools: [],
          sessionId: ok ? "t-2" : null,
          error: ok
            ? null
            : `{"error":{"message":"The 'gpt-x' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}`,
          aborted: false,
          exitCode: ok ? 0 : 1,
          restarted: false,
        } satisfies CliTurnResult),
      };
    }) as never;
    const res = await runCliMemberTurn(
      {
        agentId: "cli-codex",
        sessionKey: "k",
        runId: "r",
        message: "hi",
        signal: new AbortController().signal,
      },
      { runTurn, fallbackModel: () => "gpt-ok" },
    );
    expect(seen.map((p) => p.model)).toEqual([undefined, "gpt-ok"]);
    expect(res).toMatchObject({
      text: "codex here",
      model: "codex-cli/gpt-ok",
      cliSessionId: "t-2",
    });
    // The next turn starts with the model that worked.
    n = 1;
    await runCliMemberTurn(
      {
        agentId: "cli-codex",
        sessionKey: "k",
        runId: "r2",
        message: "again",
        signal: new AbortController().signal,
      },
      { runTurn, fallbackModel: () => "gpt-ok" },
    );
    expect(seen.at(-1)?.model).toBe("gpt-ok");
  });
});
