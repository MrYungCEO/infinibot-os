import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetUserInputStore,
  activeRequest,
  answerReady,
  applyRecord,
  attachUserInputClient,
  defaultAnswer,
  dismissUserInput,
  focusUserInput,
  getUserInputState,
  handleUserInputGatewayEvent,
  initialUserInputState,
  pendingForSession,
  provideSecret,
  sameChatSession,
  sameGroupChat,
  storageLabel,
  type UserInputRecord,
} from "./store";

const SECRET = "sk-ant-api03-SUPERSECRETVALUE0123456789";

function rec(id: string, over: Partial<UserInputRecord> = {}): UserInputRecord {
  return {
    id,
    kind: "question",
    title: `Q ${id}`,
    prompt: "",
    question: { type: "text" },
    requester: { agentId: "main", sessionKey: "agent:main:main", label: null, channel: null },
    status: "pending",
    createdAt: Number(id.replace(/\D/g, "")) || 1,
    expiresAt: Date.now() + 60_000,
    ...over,
  };
}

beforeEach(() => _resetUserInputStore());

describe("user-input store (pure)", () => {
  it("adds pending records in order and drops resolved ones", () => {
    let s = initialUserInputState();
    s = applyRecord(s, rec("uin_2"));
    s = applyRecord(s, rec("uin_1"));
    expect(s.pending.map((r) => r.id)).toEqual(["uin_1", "uin_2"]);
    s = applyRecord(s, rec("uin_1", { status: "answered" }));
    expect(s.pending.map((r) => r.id)).toEqual(["uin_2"]);
  });

  it("drops expired records", () => {
    const s = applyRecord(initialUserInputState(), rec("uin_1", { expiresAt: Date.now() - 1 }));
    expect(s.pending).toHaveLength(0);
  });

  it("active request honours focus and Later (dismiss)", () => {
    let s = applyRecord(applyRecord(initialUserInputState(), rec("uin_1")), rec("uin_2"));
    expect(activeRequest(s)?.id).toBe("uin_1");
    s = { ...s, dismissed: ["uin_1"] };
    expect(activeRequest(s)?.id).toBe("uin_2");
    s = { ...s, dismissed: ["uin_1", "uin_2"] };
    expect(activeRequest(s)).toBeNull();
    s = { ...s, focusId: "uin_1" };
    expect(activeRequest(s)?.id).toBe("uin_1");
  });

  it("filters the inline chip by chat session", () => {
    const s = applyRecord(
      applyRecord(initialUserInputState(), rec("uin_1")),
      rec("uin_2", { requester: { agentId: "x", sessionKey: "agent:x:main", label: null, channel: null } }),
    );
    expect(pendingForSession(s, "agent:x:main").map((r) => r.id)).toEqual(["uin_2"]);
    expect(pendingForSession(s, null)).toEqual([]);
  });

  it("matches a CLI brain's canonical session key to the chat's alias key", () => {
    const s = applyRecord(
      initialUserInputState(),
      rec("uin_9", {
        requester: { agentId: "main", sessionKey: "agent:main:webchat-ab12", label: null, channel: null },
      }),
    );
    expect(pendingForSession(s, "webchat-ab12").map((r) => r.id)).toEqual(["uin_9"]);
    expect(pendingForSession(s, "agent:main:webchat-ab12").map((r) => r.id)).toEqual(["uin_9"]);
    expect(pendingForSession(s, "agent:other:webchat-ab12")).toEqual([]);
    expect(pendingForSession(s, "webchat-zz")).toEqual([]);
    expect(sameChatSession("Agent:Main:Main", "main")).toBe(true);
  });

  it("shows a group member's request (any backend) in that group's chip only", () => {
    const s = applyRecord(
      applyRecord(
        initialUserInputState(),
        rec("uin_g1", {
          requester: { agentId: "coder", sessionKey: "agent:coder:gcmember-abc123", label: null, channel: null },
        }),
      ),
      rec("uin_g2", {
        requester: { agentId: "writer", sessionKey: "agent:writer:gcmember-zzz999", label: null, channel: null },
      }),
    );
    expect(pendingForSession(s, "agent:main:groupchat-abc123").map((r) => r.id)).toEqual(["uin_g1"]);
    expect(pendingForSession(s, "agent:main:groupchat-zzz999").map((r) => r.id)).toEqual(["uin_g2"]);
    expect(pendingForSession(s, "agent:main:main")).toEqual([]);
    expect(sameGroupChat("agent:coder:gcmember-abc123", "agent:main:groupchat-abc123")).toBe(true);
    expect(sameGroupChat("agent:coder:gcmember-abc123", "agent:main:groupchat-abc1234")).toBe(false);
    expect(sameGroupChat("agent:coder:main", "agent:main:groupchat-abc123")).toBe(false);
  });

  it("defaults and readiness per question type", () => {
    expect(defaultAnswer({ type: "multi", default: "a" })).toEqual(["a"]);
    expect(defaultAnswer({ type: "single", default: "b" })).toBe("b");
    expect(answerReady({ type: "multi" }, [])).toBe(false);
    expect(answerReady({ type: "multi" }, ["a"])).toBe(true);
    expect(answerReady({ type: "text" }, "  ")).toBe(false);
  });

  it("says where a secret is stored", () => {
    expect(storageLabel({ target: "provider", provider: "openrouter" }, "main")).toContain("openrouter:default");
    expect(storageLabel({ target: "named", name: "stripe", envVar: "STRIPE_KEY" }, "ops")).toContain(
      "vault://agents/ops/stripe",
    );
  });
});

describe("user-input store (client)", () => {
  it("reloads pending on hello and follows WS events", async () => {
    const client = {
      request: vi.fn(async (method: string) =>
        method === "user_input.list" ? { requests: [rec("uin_5"), rec("uin_6", { status: "stored" })] } : {},
      ),
    };
    attachUserInputClient(client as never);
    await vi.waitFor(() => expect(getUserInputState().pending.map((r) => r.id)).toEqual(["uin_5"]));
    expect(handleUserInputGatewayEvent("user_input.requested", { record: rec("uin_7") })).toBe(true);
    expect(getUserInputState().pending).toHaveLength(2);
    handleUserInputGatewayEvent("user_input.resolved", { record: rec("uin_5", { status: "answered" }) });
    expect(getUserInputState().pending.map((r) => r.id)).toEqual(["uin_7"]);
    expect(handleUserInputGatewayEvent("chat", {})).toBe(false);
  });

  it("sends a secret once and never keeps it in state", async () => {
    const secretRec = rec("uin_9", { kind: "secret", question: undefined, secret: { target: "provider", provider: "anthropic" } });
    const client = {
      request: vi.fn(async (method: string) => {
        if (method === "user_input.list") return { requests: [secretRec] };
        if (method === "user_input.provide_secret") {
          return { ok: true, record: { ...secretRec, status: "stored", result: { profileId: "anthropic:default" } } };
        }
        return {};
      }),
    };
    attachUserInputClient(client as never);
    await vi.waitFor(() => expect(getUserInputState().pending).toHaveLength(1));
    expect(await provideSecret("uin_9", SECRET)).toBe(true);
    expect(client.request).toHaveBeenCalledWith("user_input.provide_secret", { id: "uin_9", value: SECRET });
    expect(getUserInputState().pending).toHaveLength(0);
    expect(JSON.stringify(getUserInputState())).not.toContain(SECRET);
  });

  it("a rejected key keeps the request open with a message", async () => {
    const secretRec = rec("uin_3", { kind: "secret", secret: { target: "provider", provider: "groq" } });
    const client = {
      request: vi.fn(async (method: string) =>
        method === "user_input.list"
          ? { requests: [secretRec] }
          : { ok: false, rejected: true, error: "groq rejected this key." },
      ),
    };
    attachUserInputClient(client as never);
    await vi.waitFor(() => expect(getUserInputState().pending).toHaveLength(1));
    expect(await provideSecret("uin_3", SECRET)).toBe(false);
    expect(getUserInputState().pending).toHaveLength(1);
    expect(getUserInputState().error).toMatch(/rejected/);
    expect(JSON.stringify(getUserInputState())).not.toContain(SECRET);
  });

  it("Later hides the modal, focus brings it back", () => {
    handleUserInputGatewayEvent("user_input.requested", { record: rec("uin_4") });
    dismissUserInput("uin_4");
    expect(activeRequest(getUserInputState())).toBeNull();
    focusUserInput("uin_4");
    expect(activeRequest(getUserInputState())?.id).toBe("uin_4");
  });
});
