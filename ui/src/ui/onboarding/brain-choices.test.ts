import { describe, expect, it } from "vitest";

import { AGENT_ROUTE } from "../chat/chat-route";
import type { CliRoutingStatus } from "../controllers/cli-routing";
import {
  chatOtherCards,
  chatSubscriptionCards,
  cliProviderOfRef,
  isLocalRef,
  needsFix,
  onboardingSubscriptionCards,
} from "./brain-choices";
import { demoStatus } from "./cli-setup";

/** demoStatus: codex + grok not installed, gemini installed signed-out, claude signed in. */
function status(extra: Partial<CliRoutingStatus> = {}): CliRoutingStatus {
  return { ...demoStatus(), ...extra };
}

describe("onboardingSubscriptionCards", () => {
  it("keeps the owner's order and the gateway's account names", () => {
    const cards = onboardingSubscriptionCards(status());
    expect(cards.map((c) => c.id)).toEqual(["codex-cli", "grok-cli", "gemini-cli", "claude-cli"]);
    expect(cards.map((c) => c.title)).toEqual(["ChatGPT", "Grok", "Google account", "Claude"]);
  });

  it("states: not set up / sign in needed / ready, and in use for the active account", () => {
    const cards = onboardingSubscriptionCards(status());
    expect(cards.map((c) => c.state)).toEqual(["setup", "setup", "signin", "ready"]);
    const on = onboardingSubscriptionCards(status({ enabled: true, active: "claude-cli" }));
    expect(on[3]!.state).toBe("in-use");
    expect(on[3]!.desc).toMatch(/Connected/);
    expect(on.every((c) => !c.disabled)).toBe(true);
  });
});

describe("chatSubscriptionCards", () => {
  const ctx = { route: AGENT_ROUTE, chatCliServer: true, blockedReason: null };

  it("maps each card to its chat CLI and marks the thread's CLI as in use", () => {
    const cards = chatSubscriptionCards(status(), { ...ctx, route: { mode: "cli", backend: "claude-code" } });
    expect(cards.map((c) => c.chatBackend)).toEqual(["codex", "grok", "gemini", "claude-code"]);
    expect(cards[3]!.state).toBe("in-use");
    expect(cards[3]!.stateLabel).toBe("In use");
  });

  it("an agent thread has no CLI in use; ready stays ready", () => {
    const cards = chatSubscriptionCards(status(), ctx);
    expect(cards.find((c) => c.state === "in-use")).toBeUndefined();
    expect(cards[3]!.state).toBe("ready");
  });

  it("Secure Mode / group chats: every card disabled with the reason", () => {
    const cards = chatSubscriptionCards(status(), { ...ctx, blockedReason: "Secure Mode chats stay on this computer's models." });
    expect(cards.every((c) => c.disabled && c.state === "blocked")).toBe(true);
    expect(cards[0]!.desc).toMatch(/Secure Mode/);
  });

  it("an older gateway without chat.cli: only Claude Code is pickable", () => {
    const st = status();
    st.backends = st.backends.map((b) => ({ ...b, installed: true, auth: "signed-in" as const, ready: true }));
    const cards = chatSubscriptionCards(st, { ...ctx, chatCliServer: false });
    expect(cards.filter((c) => !c.disabled).map((c) => c.chatBackend)).toEqual(["claude-code"]);
    expect(cards[0]!.state).toBe("update");
  });

  it("hidden when the server can't use subscriptions (shared cloud) or status is missing", () => {
    expect(chatSubscriptionCards(null, ctx)).toEqual([]);
    expect(chatSubscriptionCards(status({ available: false }), ctx)).toEqual([]);
  });

  it("Advanced lists the other CLIs (OpenCode) after the beginner cards", () => {
    const st = status();
    st.backends = [...st.backends, { ...st.backends[0]!, id: "opencode-cli", account: "OpenCode", label: "OpenCode" }];
    expect(chatSubscriptionCards(st, ctx).map((c) => c.id)).not.toContain("opencode-cli");
    const adv = chatSubscriptionCards(st, { ...ctx, includeExtra: true });
    expect(adv.at(-1)!.chatBackend).toBe("opencode");
  });

  it("needsFix only for sign-in / set-up", () => {
    expect(["signin", "setup"].every((s) => needsFix(s as never))).toBe(true);
    expect(["ready", "in-use", "blocked", "update"].some((s) => needsFix(s as never))).toBe(false);
  });
});

describe("chatOtherCards", () => {
  const base = { route: AGENT_ROUTE, value: "anthropic/claude-sonnet-4-5", localModels: [], keyConnected: true, keyModelName: "Claude Sonnet 4.5" };

  it("API key in use on a provider model; local needs setup without local models", () => {
    const [local, key] = chatOtherCards(base);
    expect(key!.state).toBe("in-use");
    expect(key!.desc).toMatch(/Claude Sonnet 4\.5/);
    expect(local!.state).toBe("setup");
  });

  it("local in use on an ollama model", () => {
    const [local, key] = chatOtherCards({ ...base, value: "ollama/qwen3:8b", localModels: ["ollama/qwen3:8b"] });
    expect(local!.state).toBe("in-use");
    expect(local!.desc).toMatch(/qwen3:8b/);
    expect(key!.state).toBe("ready");
  });

  it("nothing is in use while the thread talks to a CLI", () => {
    const cards = chatOtherCards({ ...base, route: { mode: "cli", backend: "codex" }, localModels: ["vllm/x"] });
    expect(cards.map((c) => c.state)).toEqual(["ready", "ready"]);
  });

  it("no key connected → set up", () => {
    expect(chatOtherCards({ ...base, keyConnected: false })[1]!.state).toBe("setup");
  });

  it("isLocalRef", () => {
    expect(isLocalRef("ollama/llama3")).toBe(true);
    expect(isLocalRef("vllm/qwen")).toBe(true);
    expect(isLocalRef("ollama-cloud/gpt-oss")).toBe(false);
    expect(isLocalRef("openai/gpt-5")).toBe(false);
    expect(isLocalRef(null)).toBe(false);
    // Custom provider ids for local engines (owner's llama.cpp servers).
    expect(isLocalRef("llamacpp-local/qwen3.8-27b")).toBe(true);
    expect(isLocalRef("llamacpp-worker/qwen3.6-35b-a3b")).toBe(true);
    expect(isLocalRef("llama-cpp/x")).toBe(true);
    expect(isLocalRef("vllm-local/qwen")).toBe(true);
    expect(isLocalRef("ollama-cloud-eu/x")).toBe(false);
    expect(isLocalRef("llamacppish/x")).toBe(false);
  });

  it("llama.cpp custom provider: in use, real name and the model count", () => {
    const locals = ["llamacpp-local/qwen3.8-27b", "llamacpp-worker/qwen3.6-35b-a3b", "ollama/huihui_ai/Qwen3.8-abliterated:latest"];
    const names: Record<string, string> = { "llamacpp-local/qwen3.8-27b": "Qwen3.8 27B (llama.cpp MTP, RTX 5090)" };
    const [local, key] = chatOtherCards({ ...base, value: locals[0]!, localModels: locals, nameFor: (r) => names[r] });
    expect(local!.state).toBe("in-use");
    expect(local!.desc).toBe("Free and private. Using Qwen3.8 27B (llama.cpp MTP, RTX 5090) · 3 models");
    expect(key!.state).toBe("ready");
  });

  it("catalog isLocal wins over the ref shape", () => {
    const [local] = chatOtherCards({ ...base, value: "my-gpu/qwen", localModels: ["my-gpu/qwen"], isLocal: (r) => r === "my-gpu/qwen" });
    expect(local!.state).toBe("in-use");
  });
});

describe("the onboarding brain choice in the chat picker (Agent mode)", () => {
  const ctx = { route: AGENT_ROUTE, chatCliServer: true, blockedReason: null };
  const allReady = () => {
    const st = status({ enabled: true, active: "codex-cli" });
    st.backends = st.backends.map((b) => ({ ...b, installed: true, auth: "signed-in" as const, ready: true }));
    return st;
  };

  it("the CLI the agent is routed through (Codex) is in use, not Claude", () => {
    const cards = chatSubscriptionCards(allReady(), { ...ctx, agentValue: "codex-cli/default" });
    const inUse = cards.filter((c) => c.state === "in-use").map((c) => c.id);
    expect(inUse).toEqual(["codex-cli"]);
    expect(cards.find((c) => c.id === "codex-cli")!.desc).toMatch(/thinks with it/);
    expect(cards.find((c) => c.id === "claude-cli")!.state).toBe("ready");
  });

  it("'My API key' is not in use while the agent runs on a subscription CLI", () => {
    const other = chatOtherCards({
      route: AGENT_ROUTE,
      value: "grok-cli/default",
      localModels: [],
      keyConnected: true,
      keyModelName: null,
    });
    expect(other.find((c) => c.id === "apikey")!.state).toBe("ready");
    expect(other.find((c) => c.id === "local")!.state).not.toBe("in-use");
  });

  it("an API-key agent keeps 'My API key' in use and no CLI card", () => {
    const cards = chatSubscriptionCards(allReady(), { ...ctx, agentValue: "openrouter/deepseek/deepseek-chat" });
    expect(cards.find((c) => c.state === "in-use")).toBeUndefined();
  });

  it("cliProviderOfRef", () => {
    expect(cliProviderOfRef("codex-cli/default")).toBe("codex-cli");
    expect(cliProviderOfRef("openrouter/anthropic/claude-sonnet-4-5")).toBeNull();
    expect(cliProviderOfRef(null)).toBeNull();
  });
});
