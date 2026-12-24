import { describe, expect, it } from "vitest";

import { deriveNavStatus, groupActivityLabel, groupIdOf, turnActivity } from "./nav-status.js";

describe("nav status derivation", () => {
  it("idle with nothing in flight", () => {
    expect(deriveNavStatus({})).toMatchObject({ kind: "idle", label: "", unread: 0 });
    expect(deriveNavStatus({ unread: 3 })).toMatchObject({ kind: "idle", unread: 3 });
  });

  it("typing while the newest activity is streamed text", () => {
    expect(turnActivity({ text: "Hel", textAt: 10, tools: [] })).toMatchObject({
      kind: "typing",
      label: "typing…",
    });
    // Text after a finished tool → typing again.
    expect(
      turnActivity({ text: "Done", textAt: 30, tools: [{ name: "exec", endedAt: 20 }] })?.kind,
    ).toBe("typing");
  });

  it("working while tools / sub-agents run, or thinking", () => {
    expect(turnActivity({ text: "Let me", textAt: 5, tools: [{ name: "exec" }] })).toMatchObject({
      kind: "working",
      label: "Running a tool…",
      toolsRunning: 1,
    });
    expect(turnActivity({ tools: [{ name: "exec" }, { name: "read" }] })).toMatchObject({
      label: "Running 2 tools…",
      toolsRunning: 2,
    });
    expect(turnActivity({ tools: [{ name: "claude_coder" }] })?.label).toBe("Sub-agent running…");
    expect(
      turnActivity({ tools: [{ name: "claude_coder" }, { name: "codex_coder" }] })?.label,
    ).toBe("2 sub-agents running…");
    // Text came before the last tool finished → it's thinking about the next step.
    expect(
      turnActivity({ text: "x", textAt: 5, tools: [{ name: "exec", endedAt: 9 }] }),
    ).toMatchObject({ kind: "working", label: "Thinking…" });
    expect(turnActivity({ pending: true })).toMatchObject({ kind: "working", label: "Working…" });
  });

  it("waiting on you beats everything; error only when nothing runs", () => {
    expect(deriveNavStatus({ waiting: 1, turn: { text: "x", textAt: 1 } })).toMatchObject({
      kind: "waiting",
      label: "Waiting on you",
    });
    expect(deriveNavStatus({ error: true })).toMatchObject({ kind: "error" });
    expect(deriveNavStatus({ error: true, turn: { tools: [{ name: "exec" }] } }).kind).toBe(
      "working",
    );
  });

  it("clears the moment the turn is gone", () => {
    const running = deriveNavStatus({ turn: { text: "hi", textAt: 1 } });
    expect(running.kind).toBe("typing");
    expect(deriveNavStatus({ turn: null }).kind).toBe("idle");
  });

  it("group chats: which members are active, typing first", () => {
    const s = deriveNavStatus({
      members: [
        { agentId: "ledger", name: "Ledger", turn: { tools: [{ name: "exec" }] } },
        { agentId: "cmo", name: "CMO", turn: { text: "Sure", textAt: 2 } },
        { agentId: "idle", name: "Idle", turn: null },
      ],
    });
    expect(s.kind).toBe("typing");
    expect(s.members.map((m) => m.agentId)).toEqual(["cmo", "ledger"]);
    expect(s.label).toBe("CMO is typing, Ledger is working…");
    expect(
      groupActivityLabel([
        { agentId: "a", name: "CMO", kind: "typing" },
        { agentId: "b", name: "Ledger", kind: "typing" },
      ]),
    ).toBe("CMO and Ledger are typing…");
    expect(
      groupActivityLabel([
        { agentId: "a", name: "A", kind: "working" },
        { agentId: "b", name: "B", kind: "working" },
        { agentId: "c", name: "C", kind: "working" },
      ]),
    ).toBe("A, B +1 are working…");
  });

  it("group ids match between the group key and member keys", () => {
    expect(groupIdOf("agent:main:groupchat-ab12")).toBe("ab12");
    expect(groupIdOf("agent:cmo:gcmember-ab12")).toBe("ab12");
    expect(groupIdOf("agent:main:webchat-x")).toBeNull();
  });
});
