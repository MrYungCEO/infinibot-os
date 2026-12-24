import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAgentSecret } from "../agents/agent-secret-store.js";
import { loadAuthProfileStore } from "../agents/auth-profiles.js";
import {
  createAskUserTool,
  createRequestSecretTool,
  createWaitUserInputTool,
  describeUserInputOutcome,
} from "../agents/tools/user-input-tools.js";
import { userInputHandlers } from "../gateway/server-methods/user-input.js";
import {
  _resetUserInputRegistry,
  answerUserInputRequest,
  cancelUserInputRequest,
  createUserInputRequest,
  getUserInputRequest,
  listUserInputRequests,
  loadUserInputRegistry,
  normalizeAnswer,
  onUserInputEvent,
  waitForUserInput,
  type UserInputEvent,
} from "./registry.js";
import { exportStoredSecretEnv, storeSecretForRequest } from "./secret-sink.js";

const SECRET = "sk-or-v1-TESTSECRET0123456789abcdefABCDEF0123456789";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "user-input-"));
  _resetUserInputRegistry({ dir });
});

afterEach(() => {
  _resetUserInputRegistry({ persist: false });
});

function readAllUnder(root: string): string {
  let out = "";
  const walk = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) walk(f);
      else out += fs.readFileSync(f, "utf8");
    }
  };
  walk(root);
  return out;
}

async function call(method: keyof typeof userInputHandlers, params: Record<string, unknown>) {
  let res: { ok: boolean; payload?: unknown; error?: { message?: string } } = { ok: false };
  await userInputHandlers[method]({
    params,
    respond: (ok: boolean, payload?: unknown, error?: { message?: string }) => {
      res = { ok, payload, error };
    },
    client: { connect: { client: { id: "infinibot-control-ui", mode: "webchat" } } },
  } as never);
  return res;
}

describe("user-input registry", () => {
  it("asks a single-choice question and returns the answer to the waiter", async () => {
    const events: UserInputEvent[] = [];
    onUserInputEvent((e) => events.push(e));
    const rec = createUserInputRequest({
      kind: "question",
      title: "Which account?",
      question: { type: "single", options: [{ value: "a", label: "Alpha" }, { value: "b" }] },
      requester: { sessionKey: "agent:main:main", agentId: "main" },
    });
    const waiting = waitForUserInput(rec.id, 5_000);
    expect(answerUserInputRequest(rec.id, "b").ok).toBe(true);
    const done = await waiting;
    expect(done?.status).toBe("answered");
    expect(done?.result?.answer).toBe("b");
    expect(events.map((e) => e.type)).toEqual(["requested", "resolved"]);
    expect(answerUserInputRequest(rec.id, "a").ok).toBe(false);
  });

  it("normalises answers: labels, indexes, confirm and multi", () => {
    const single = {
      type: "single" as const,
      options: [{ value: "x", label: "Ex" }, { value: "y" }],
    };
    expect(normalizeAnswer(single, "Ex")).toBe("x");
    expect(normalizeAnswer(single, "2")).toBe("y");
    expect(() => normalizeAnswer(single, "z")).toThrow();
    expect(normalizeAnswer({ type: "confirm" }, "Yes")).toBe("yes");
    expect(
      normalizeAnswer({ type: "multi", options: [{ value: "a" }, { value: "b" }] }, [
        "a",
        "b",
        "a",
      ]),
    ).toEqual(["a", "b"]);
    expect(() => normalizeAnswer({ type: "text" }, "  ")).toThrow();
  });

  it("rejects single/multi questions without options and bad secret specs", () => {
    expect(() =>
      createUserInputRequest({ kind: "question", title: "t", question: { type: "single" } }),
    ).toThrow();
    expect(() =>
      createUserInputRequest({
        kind: "secret",
        title: "t",
        secret: { target: "named", name: "bad name!" },
      }),
    ).toThrow();
    expect(() =>
      createUserInputRequest({
        kind: "secret",
        title: "t",
        secret: { target: "named", name: "x", envVar: "PATH" },
      }),
    ).toThrow();
    expect(() =>
      createUserInputRequest({
        kind: "secret",
        title: "t",
        secret: { target: "named", name: "x", envVar: "INFINIBOT_TOKEN" },
      }),
    ).toThrow();
  });

  it("expires, cancels and survives a reload (pending stays pending)", async () => {
    let now = 1_000_000;
    _resetUserInputRegistry({ dir, now: () => now });
    const a = createUserInputRequest({ kind: "question", title: "A?", timeoutMs: 60_000 });
    const b = createUserInputRequest({ kind: "question", title: "B?", timeoutMs: 60_000 });
    expect(cancelUserInputRequest(b.id, undefined, "ui").record?.status).toBe("cancelled");
    // Reload from disk, as after a gateway restart / UI reconnect.
    _resetUserInputRegistry({ dir, now: () => now });
    loadUserInputRegistry();
    expect(getUserInputRequest(a.id)?.status).toBe("pending");
    expect(listUserInputRequests().map((r) => r.id)).toEqual([a.id]);
    now += 120_000;
    _resetUserInputRegistry({ dir, now: () => now });
    loadUserInputRegistry();
    expect(getUserInputRequest(a.id)?.status).toBe("expired");
  });

  it("redacts secret-shaped text an agent puts in the prompt", () => {
    const rec = createUserInputRequest({
      kind: "question",
      title: "Is this right?",
      prompt: `my key is ${SECRET}`,
    });
    expect(rec.prompt).not.toContain(SECRET);
  });
});

describe("secret sink: provider keys land in the current API key system", () => {
  it("stores <provider>:default after a passing check; the value never appears in records, events, files or results", async () => {
    const events: string[] = [];
    onUserInputEvent((e) => events.push(JSON.stringify(e)));
    const rec = createUserInputRequest({
      kind: "secret",
      title: "openrouter API key needed",
      secret: { target: "provider", provider: "openrouter" },
      requester: { agentId: "main", sessionKey: "agent:main:main" },
    });
    const check = vi.fn(async () => true);
    const r = await storeSecretForRequest(rec.id, `  ${SECRET}  `, {}, { checkProviderKey: check });
    expect(r.ok).toBe(true);
    expect(check).toHaveBeenCalledWith("openrouter", SECRET);
    const stored = loadAuthProfileStore().profiles["openrouter:default"] as {
      type: string;
      key: string;
    };
    expect(stored).toMatchObject({ type: "api_key", provider: "openrouter", key: SECRET });
    const done = getUserInputRequest(rec.id)!;
    expect(done.status).toBe("stored");
    expect(done.result).toEqual({ profileId: "openrouter:default", validated: true });
    const agentView = JSON.stringify(describeUserInputOutcome(done));
    for (const blob of [JSON.stringify(done), agentView, events.join("\n"), readAllUnder(dir)]) {
      expect(blob).not.toContain(SECRET);
      expect(blob).not.toContain(SECRET.slice(-12));
    }
  });

  it("does not store a key the provider rejects and keeps the request open", async () => {
    const rec = createUserInputRequest({
      kind: "secret",
      title: "k",
      secret: { target: "provider", provider: "groq" },
    });
    const r = await storeSecretForRequest(
      rec.id,
      SECRET,
      {},
      { checkProviderKey: async () => false },
    );
    expect(r).toMatchObject({ ok: false, code: "rejected" });
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(loadAuthProfileStore().profiles["groq:default"]).toBeUndefined();
    expect(getUserInputRequest(rec.id)?.status).toBe("pending");
  });

  it("stores a named secret encrypted for the agent and exports the env var", async () => {
    const env: NodeJS.ProcessEnv = {};
    const rec = createUserInputRequest({
      kind: "secret",
      title: "Stripe key",
      secret: { target: "named", name: "stripe-api-key", envVar: "STRIPE_API_KEY" },
      requester: { agentId: "ops" },
    });
    const r = await storeSecretForRequest(rec.id, SECRET, {}, { env, stateDir: dir });
    expect(r.ok).toBe(true);
    const done = getUserInputRequest(rec.id)!;
    expect(done.result).toEqual({
      ref: "vault://agents/ops/stripe-api-key",
      envVar: "STRIPE_API_KEY",
    });
    expect(getAgentSecret("vault://agents/ops/stripe-api-key", { stateDir: dir })).toBe(SECRET);
    expect(env.STRIPE_API_KEY).toBe(SECRET);
    // On disk only ciphertext + the env-name index: never the plaintext.
    expect(readAllUnder(dir)).not.toContain(SECRET);
    const env2: NodeJS.ProcessEnv = {};
    expect(exportStoredSecretEnv({ stateDir: dir, env: env2 })).toEqual(["STRIPE_API_KEY"]);
    expect(env2.STRIPE_API_KEY).toBe(SECRET);
  });

  it("refuses multi-line values without echoing them", async () => {
    const rec = createUserInputRequest({
      kind: "secret",
      title: "k",
      secret: { target: "named", name: "x" },
    });
    const r = await storeSecretForRequest(rec.id, `${SECRET}\nmore`, {});
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});

describe("gateway RPCs", () => {
  it("request → provide_secret → resolved record carries a reference only", async () => {
    const req = await call("user_input.request", {
      kind: "secret",
      title: "openai key",
      secret: { target: "provider", provider: "openai" },
      sessionKey: "agent:main:main",
    });
    expect(req.ok).toBe(true);
    const id = (req.payload as { id: string }).id;
    const res = await call("user_input.provide_secret", { id, value: SECRET, validate: false });
    expect(res.ok).toBe(true);
    expect(JSON.stringify(res.payload)).not.toContain(SECRET);
    expect((res.payload as { record: { result: unknown } }).record.result).toEqual({
      profileId: "openai:default",
    });
    const list = await call("user_input.list", { status: "all" });
    expect(JSON.stringify(list.payload)).not.toContain(SECRET);
  });

  it("answer validates against the question", async () => {
    const req = await call("user_input.request", {
      kind: "question",
      title: "Pick",
      question: { type: "single", options: ["one", "two"].map((value) => ({ value })) },
    });
    const id = (req.payload as { id: string }).id;
    expect((await call("user_input.answer", { id, answer: "three" })).ok).toBe(false);
    const ok = await call("user_input.answer", { id, answer: "two" });
    expect((ok.payload as { result: { answer: string } }).result.answer).toBe("two");
  });
});

describe("agent tools", () => {
  it("ask_user returns pending then wait_user_input returns the answer", async () => {
    const ask = createAskUserTool({ agentSessionKey: "agent:main:main" });
    const r1 = (await ask.execute("t1", {
      question: "Ship today?",
      type: "confirm",
      waitSec: 0,
    })) as {
      details: { status: string; requestId: string };
    };
    expect(r1.details.status).toBe("pending");
    const wait = createWaitUserInputTool().execute("t2", {
      requestId: r1.details.requestId,
      waitSec: 5,
    });
    answerUserInputRequest(r1.details.requestId, "yes");
    const r2 = (await wait) as { details: { status: string; answer: string } };
    expect(r2.details).toMatchObject({ status: "answered", answer: "yes" });
  });

  it("ask_user from a Telegram turn asks in chat and records a pending question the reply resolves", async () => {
    const ask = createAskUserTool({ agentSessionKey: "agent:main:main", agentChannel: "telegram" });
    const r = (await ask.execute("t", {
      question: "Which plan?",
      options: ["Pro", "Business"],
    })) as {
      details: { status: string; options: string; requestId: string };
    };
    expect(r.details.status).toBe("ask_in_chat");
    expect(r.details.options).toContain("1. Pro");
    const pending = listUserInputRequests();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.id).toBe(r.details.requestId);
    expect(pending[0]!.requester.channel).toBe("telegram");
  });

  it("request_secret from Telegram opens the modal and hands back a link, never a chat ask", async () => {
    const tool = createRequestSecretTool({
      agentSessionKey: "agent:main:main",
      agentChannel: "telegram",
      config: { federation: { publicUrl: "https://box.example.ts.net" } } as never,
    });
    const r = (await tool.execute("t", {
      provider: "anthropic",
      reason: "the model call failed",
    })) as {
      details: { status: string; link: string; instruction: string; requestId: string };
    };
    expect(r.details.status).toBe("pending");
    expect(r.details.link).toBe(`https://box.example.ts.net/chat?input=${r.details.requestId}`);
    expect(r.details.instruction).toMatch(/Do NOT ask for the secret in this chat/);
    expect(getUserInputRequest(r.details.requestId)?.secret?.provider).toBe("anthropic");
  });

  it("request_secret result after storing contains only the profile id", async () => {
    const tool = createRequestSecretTool({ agentSessionKey: "agent:main:main" });
    const run = tool.execute("t", {
      provider: "mistral",
      reason: "need it",
      validate: false,
      waitSec: 5,
    });
    await new Promise((r) => setTimeout(r, 10));
    const id = listUserInputRequests()[0]!.id;
    await storeSecretForRequest(id, SECRET, {});
    const r = (await run) as { details: Record<string, unknown>; content: Array<{ text: string }> };
    expect(r.details).toMatchObject({ status: "stored", profileId: "mistral:default" });
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});
