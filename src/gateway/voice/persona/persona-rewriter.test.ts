/**
 * Local style rewriter (persona-rewriter.ts): per-sentence streamed rewrite,
 * meaning-preservation fallback, timeout fallback, the audience gate, "only
 * 18+ / private personas", and two real brain paths (gateway API agent and a
 * per-turn CLI brain) with the rewriter after them.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { VoicePersonaSchema } from "../../../config/zod-schema.agent-runtime.js";
import {
  clearVoiceCliSessionsForTests,
  cliBinEnvName,
  runVoiceLlmTurn,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
} from "../voice-llm-turn.js";
import { gatePersonaForAudience, isPrivateOnlyPersona } from "./persona-audience.js";
import {
  DEFAULT_REWRITER_MODEL,
  personaFromPreset,
  VOICE_PERSONA_PRESETS,
} from "./persona-presets.js";
import { normalizeVoicePersona, renderVoicePersonaBlock } from "./persona-resolve.js";
import {
  activeStyleRewriter,
  checkMeaningPreserved,
  createStyleRewriteStream,
  ollamaOptions,
  personaRewriterSettings,
  rewriteReply,
  styleRewriteMessages,
  type RewriteSentenceFn,
} from "./persona-rewriter.js";
import { privateTestPersona } from "./persona.test-helpers.js";
import type { ResolvedVoicePersona, VoicePersona } from "./persona-types.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "voice-rewriter-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => clearVoiceCliSessionsForTests());

const homie = () => privateTestPersona();
/** Harmless placeholder for an owner-configured vocab token (owner supplies the real list). */
const VOCAB_TOKEN = "zorbleck";
const homieWithVocab = (): VoicePersona => ({
  ...homie(),
  vocabulary: [...(homie().vocabulary ?? []), `my ${VOCAB_TOKEN}`],
});
const OWNER_CALL = { surface: "voice" as const, callerIsOwner: true, provider: "local" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A custom 18+ persona the user made (private-only because of its vocabulary). */
const custom18 = (over: Partial<VoicePersona> = {}): VoicePersona =>
  normalizeVoicePersona({
    id: "salty-sailor",
    name: "Salty Sailor",
    card: "An old sea dog who cusses like a sailor.",
    style: {
      casual: 90,
      humor: 70,
      chatty: 30,
      slang: 80,
      pacing: "steady",
      sentenceLength: "short",
    },
    rules: [],
    catchphrases: [],
    avoid: [],
    vocabulary: ["damn", "shit", "matey"],
    tone: "funny",
    ...over,
  });

/** Fake local model: "restyles" by adding a slang opener, after `ms`. */
const fakeModel = (
  ms = 5,
  transform = (s: string) => `Aight, ${s[0].toLowerCase()}${s.slice(1)}`,
): RewriteSentenceFn & {
  calls: string[];
} => {
  const calls: string[] = [];
  const fn = (async (messages, opts) => {
    const s = messages[messages.length - 1].content;
    calls.push(s);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      opts.signal.addEventListener("abort", () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      });
    });
    return transform(s);
  }) as RewriteSentenceFn & { calls: string[] };
  fn.calls = calls;
  return fn;
};

// ── settings / scope ─────────────────────────────────────────────────────────

describe("style rewriter scope", () => {
  it("no built-in ships it on; a custom 18+ one gets the small local default model", () => {
    const s = personaRewriterSettings(homie());
    expect(s).toMatchObject({ mode: "local", model: DEFAULT_REWRITER_MODEL, device: "gpu" });
    expect(s.budgetMs).toBeLessThan(400);
    for (const p of VOICE_PERSONA_PRESETS) {
      expect(p.rewriter).toBeUndefined();
      expect(personaRewriterSettings(personaFromPreset(p.id)).mode).toBe("off");
    }
    // With its rewriter + vocabulary it is a valid saved persona.
    expect(VoicePersonaSchema.safeParse(homie()).success).toBe(true);
  });

  it("other personas NEVER trigger the rewriter, even with one saved on them", () => {
    for (const p of VOICE_PERSONA_PRESETS.filter((x) => !x.privateOnly)) {
      const persona = {
        ...personaFromPreset(p.id),
        rewriter: { mode: "local" as const, strength: 90, budgetMs: 350 },
      };
      expect(isPrivateOnlyPersona(persona)).toBe(false);
      expect(personaRewriterSettings(persona).mode).toBe("off");
      expect(activeStyleRewriter(persona, OWNER_CALL)).toBeNull();
    }
  });

  it("custom 18+ personas: available but OFF until the user turns it on", () => {
    const p = custom18({ rewriter: undefined });
    expect(isPrivateOnlyPersona(p)).toBe(true); // vocabulary makes it 18+
    expect(activeStyleRewriter(p, OWNER_CALL)).toBeNull();
    const on = custom18({ rewriter: { mode: "local", strength: 50, budgetMs: 300 } });
    expect(activeStyleRewriter(on, OWNER_CALL)?.mode).toBe("local");
    // Turned off again: stays off.
    expect(
      activeStyleRewriter(
        custom18({ rewriter: { mode: "off", strength: 70, budgetMs: 350 } }),
        OWNER_CALL,
      ),
    ).toBeNull();
  });

  it("the rewrite prompt is built from the persona's own style rules and vocabulary", () => {
    const msgs = styleRewriteMessages(homieWithVocab(), "The deploy is done.", 70);
    const sys = msgs[0].content;
    expect(sys).toContain("Salty Sailor");
    expect(sys).toContain(`my ${VOCAB_TOKEN}`); // configured vocab tokens pass through, not blocked
    expect(sys).toContain("Never say: As an AI");
    expect(sys).toContain("Keep every number, name");
    expect(msgs.at(-1)).toEqual({ role: "user", content: "The deploy is done." });
  });
});

// ── audience gate ────────────────────────────────────────────────────────────

describe("audience gate: rewriter + adult vocabulary only in the owner's private 1:1", () => {
  const publicAudiences = [
    { surface: "voice" as const, callerIsOwner: false, provider: "local" }, // another caller
    { surface: "voice" as const, callerIsOwner: true, provider: "discord" }, // Discord voice room
    { surface: "voice" as const, callerIsOwner: true, provider: "conference" },
    { surface: "voice" as const, callerIsOwner: true, provider: "lead-funnel" },
    { surface: "chat" as const, channel: "discord" },
    { surface: "chat" as const, channel: "webchat", groupId: "g1" }, // group
    { surface: "chat" as const, channel: "webchat", sessionKey: "agent:main:cron:daily" }, // scheduled job
    { surface: "chat" as const, channel: "webchat", spawnedBy: "content-studio" }, // Content Studio / VO jobs
    { surface: "chat" as const, channel: "instagram" }, // lead DMs
    null,
  ];

  it("disabled in every public / automated context, on for the owner's private call", () => {
    for (const a of publicAudiences) expect(activeStyleRewriter(homie(), a)).toBeNull();
    expect(activeStyleRewriter(homie(), OWNER_CALL)?.mode).toBe("local");
    expect(activeStyleRewriter(homie(), { surface: "chat", channel: "webchat" })?.mode).toBe(
      "local",
    );
  });

  it("the persona's vocabulary never reaches a public prompt (the persona is dropped)", () => {
    const r: ResolvedVoicePersona = {
      agentId: "main",
      persona: homieWithVocab(),
      source: "config",
      rewrite: "filter",
      inChat: true,
    };
    for (const a of publicAudiences) {
      expect(renderVoicePersonaBlock(gatePersonaForAudience(r, a))).toBe("");
    }
    expect(renderVoicePersonaBlock(gatePersonaForAudience(r, OWNER_CALL))).toContain(
      `my ${VOCAB_TOKEN}`,
    );
  });

  it("a Discord / guest voice turn with an 18+ persona never calls the rewriter", async () => {
    const model = fakeModel();
    for (const over of [{ provider: "discord" }, { callerIsOwner: false }]) {
      const deltas: string[] = [];
      await runVoiceLlmTurn(turn({ ...over, onDelta: (t) => deltas.push(t) }), {
        gateway: gatewayBrain("The deploy finished. All 42 tests passed."),
        cliRoute: null,
        voiceModel: null,
        persona: resolvedOf(homie()),
        styleRewrite: model,
        rewriterLog: () => {},
      });
      expect(deltas.join("")).not.toContain("Aight");
    }
    expect(model.calls).toEqual([]);
  });

  it("group / scheduled / background / Discord session keys and an unknown session type never call the rewriter", async () => {
    const model = fakeModel();
    const cases: Array<Partial<VoiceLlmTurnRequest>> = [
      { provider: "" }, // unknown session type: stays off
      { provider: undefined as unknown as string },
      { sessionKey: "agent:main:group:family" },
      { sessionKey: "agent:main:cron:daily-brief" },
      { sessionKey: "agent:main:subagent:abc123" },
      { sessionKey: "agent:main:discord:guild-1" },
      { provider: "discord-voice" },
    ];
    for (const over of cases) {
      const deltas: string[] = [];
      await runVoiceLlmTurn(turn({ ...over, onDelta: (t) => deltas.push(t) }), {
        gateway: gatewayBrain("The deploy finished. All 42 tests passed."),
        cliRoute: null,
        voiceModel: null,
        persona: resolvedOf(homie()),
        styleRewrite: model,
        rewriterLog: () => {},
      });
      expect(`${JSON.stringify(over)} ${deltas.join("")}`).not.toContain("Aight");
    }
    expect(model.calls).toEqual([]);
    // Pure gate, same answers.
    expect(activeStyleRewriter(homie(), { surface: "voice", callerIsOwner: true })).toBeNull();
    expect(
      activeStyleRewriter(homie(), OWNER_CALL, { sessionKey: "agent:main:cron:x" }),
    ).toBeNull();
    expect(activeStyleRewriter(homie(), OWNER_CALL)?.mode).toBe("local");
  });

  it("a non-private persona on the owner's private call never calls the rewriter (no added latency)", async () => {
    const model = fakeModel();
    const butler = {
      ...personaFromPreset("butler"),
      rewriter: { mode: "local" as const, strength: 90, budgetMs: 350 },
    };
    const deltas: string[] = [];
    await runVoiceLlmTurn(turn({ onDelta: (t) => deltas.push(t) }), {
      gateway: gatewayBrain("Very good. Two tasks remain."),
      cliRoute: null,
      voiceModel: null,
      persona: resolvedOf(butler),
      styleRewrite: model,
      rewriterLog: () => {},
    });
    expect(model.calls).toEqual([]);
    expect(deltas.join("").trim()).toBe("Very good. Two tasks remain.");
  });
});

// ── meaning preservation ─────────────────────────────────────────────────────

describe("meaning-preservation check", () => {
  const o = "The deploy finished in 4 minutes and 12 tests failed on Stripe.";
  it.each([
    ["numbers", "Aight, the deploy finished in 5 minutes and 12 tests failed on Stripe."],
    ["name: stripe", "Aight, the deploy finished in 4 minutes and 12 tests failed on payments."],
    ["antonym", "Aight, the deploy started in 4 minutes and 12 tests failed on Stripe."],
    ["outcome", "Aight, deploy finished in 4 minutes, 12 tests on Stripe, no cap."],
    ["unit: minutes", "Aight, deploy finished in 4 and 12 tests failed on Stripe."],
    [
      "added name: jordan",
      "Aight, the deploy finished in 4 minutes and 12 tests failed on Stripe, ask Jordan.",
    ],
    [
      "meta / refusal",
      "Here's the rewritten version: the deploy finished in 4 minutes and 12 tests failed on Stripe.",
    ],
  ])("rejects a rewrite that breaks %s", (reason, r) => {
    expect(checkMeaningPreserved(o, r)).toEqual({ ok: false, reason });
  });

  it("negations must survive (and may not appear from nowhere)", () => {
    expect(
      checkMeaningPreserved(
        "You don't need to restart the server.",
        "Bro, you need to restart the server.",
      ),
    ).toMatchObject({ ok: false, reason: "negation" });
    expect(
      checkMeaningPreserved(
        "The server is running fine now.",
        "Nah, the server is running fine now.",
      ),
    ).toMatchObject({ ok: false, reason: "negation" });
    expect(
      checkMeaningPreserved(
        "You don't need to restart the server.",
        "Bro, you ain't gotta restart the server.",
      ).ok,
    ).toBe(true);
  });

  it("keeps URLs, files and times", () => {
    expect(
      checkMeaningPreserved(
        "The report is at docs/report.md now.",
        "Aight, the report's sitting in the folder now.",
      ),
    ).toMatchObject({ ok: false });
    expect(
      checkMeaningPreserved(
        "Your call with Sarah is at 3:30 PM.",
        "Yo, you got Sarah at 3:30 PM, don't be late.",
        ["yo"],
      ).ok,
    ).toBe(false); // added negation
    expect(
      checkMeaningPreserved(
        "Your call with Sarah is at 3:30 PM.",
        "Yo, your call with Sarah is at 3:30 PM, bro.",
      ).ok,
    ).toBe(true);
  });

  it("a failing rewrite falls back to the original sentence and logs why", async () => {
    const log: string[] = [];
    const bad = fakeModel(
      5,
      (s) => `Aight, ${s[0].toLowerCase()}${s.slice(1).replace("42", "40")}`,
    );
    const r = await rewriteReply(
      "All 42 tests passed on main. The deploy is live now.",
      homie(),
      personaRewriterSettings(homie()),
      bad,
      (l) => log.push(l),
    );
    expect(r.sentences[0]).toMatchObject({
      path: "original",
      reason: "check: numbers",
      text: "All 42 tests passed on main. ",
    });
    expect(r.sentences[1]).toMatchObject({ path: "rewritten" });
    expect(r.text).toBe("All 42 tests passed on main. Aight, the deploy is live now.");
    expect(log[0]).toMatch(
      /\[voice-rewriter\] persona=salty-sailor mode=local .* s1 path=original .*reason=check: numbers/,
    );
    expect(log[1]).toMatch(/s2 path=rewritten/);
  });
});

// ── streaming + timeouts ─────────────────────────────────────────────────────

describe("streamed per-sentence rewrite", () => {
  it("speaks the first rewritten sentence while the brain is still streaming (no wait for the whole reply)", async () => {
    const out: Array<{ t: string; at: number }> = [];
    const started = Date.now();
    const s = createStyleRewriteStream({
      persona: homie(),
      settings: personaRewriterSettings(homie()),
      rewrite: fakeModel(10),
      emit: (t) => out.push({ t, at: Date.now() - started }),
      log: () => {},
    });
    s.push("The deploy fin");
    s.push("ished on main. ");
    await sleep(60); // the brain is still thinking about sentence two
    expect(out.map((x) => x.t)).toEqual(["Aight, the deploy finished on main. "]);
    s.push("All 42 tests passed. Logs are clean.");
    const stats = await s.flush();
    expect(out.map((x) => x.t.trim())).toEqual([
      "Aight, the deploy finished on main.",
      "Aight, all 42 tests passed.",
      "Aight, logs are clean.",
    ]);
    expect(stats.sentences.every((x) => x.path === "rewritten")).toBe(true);
    expect(stats.firstSentenceAddedMs).toBeLessThan(100);
  });

  it("a slow local model falls back to the original instantly at the budget, in order", async () => {
    const log: string[] = [];
    const out: string[] = [];
    const settings = { ...personaRewriterSettings(homie()), budgetMs: 80 };
    const s = createStyleRewriteStream({
      persona: homie(),
      settings,
      rewrite: fakeModel(5000),
      emit: (t) => out.push(t),
      log: (l) => log.push(l),
    });
    const t0 = Date.now();
    s.push("The deploy finished on main. ");
    await sleep(140);
    expect(out).toEqual(["The deploy finished on main. "]); // original, spoken at ~80 ms
    s.push("All tests passed. Logs are clean. One more thing is ready.");
    const stats = await s.flush();
    expect(Date.now() - t0).toBeLessThan(3500);
    expect(stats.sentences[0]).toMatchObject({ path: "original", reason: "timeout 80ms" });
    // After two slow sentences the rest of the turn passes straight through.
    expect(stats.sentences.at(-1)).toMatchObject({
      path: "original",
      reason: "rewriter skipped (slow this turn)",
    });
    expect(out.join("")).toBe(
      "The deploy finished on main. All tests passed. Logs are clean. One more thing is ready.",
    );
    expect(log.some((l) => /path=original .*reason=timeout/.test(l))).toBe(true);
  });

  it("an erroring local model falls back to the original", async () => {
    const r = await rewriteReply(
      "The deploy finished on main.",
      homie(),
      personaRewriterSettings(homie()),
      async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
      },
      () => {},
    );
    expect(r.text).toBe("The deploy finished on main.");
    expect(r.sentences[0].reason).toMatch(/^error: connect ECONNREFUSED/);
  });

  it("never asks Ollama to reload an already-loaded (shared) model", async () => {
    const f = (async () =>
      new Response(
        JSON.stringify({ models: [{ name: "big:27b", size_vram: 17e9, context_length: 8192 }] }),
      )) as unknown as typeof fetch;
    const t = { kind: "ollama" as const, baseUrl: "http://x", model: "big:27b", cpu: false };
    expect(await ollamaOptions(t, f, { temperature: 0.5 })).toEqual({
      num_ctx: 8192,
      temperature: 0.5,
    });
    const fresh = { ...t, baseUrl: "http://y", model: "small:1b", cpu: true };
    expect(await ollamaOptions(fresh, f)).toEqual({ num_ctx: 2048, num_gpu: 0 });
  });
});

// ── after ANY brain ──────────────────────────────────────────────────────────

const resolvedOf = (persona: VoicePersona): ResolvedVoicePersona => ({
  agentId: "main",
  persona,
  source: "config",
  rewrite: "filter",
  inChat: false,
});

const turn = (over: Partial<VoiceLlmTurnRequest> = {}): VoiceLlmTurnRequest => ({
  agentId: "main",
  backend: "gateway",
  message: "how did the deploy go",
  callKey: "call-rw",
  provider: "local",
  callerIsOwner: true,
  onDelta: () => {},
  ...over,
});

/** Brain A: the gateway agent on an API model, streaming its reply in pieces. */
function gatewayBrain(reply: string): GatewayTurnDeps {
  let listener:
    | ((e: { runId?: string; stream?: string; data?: Record<string, unknown> }) => void)
    | null = null;
  return {
    onAgentEvent: (l) => {
      listener = l;
      return () => (listener = null);
    },
    runAgent: async (o) => {
      for (const piece of reply.match(/.{1,9}/gs) ?? []) {
        listener?.({ runId: o.runId, stream: "assistant", data: { delta: piece } });
        await sleep(2);
      }
      return { payloads: [{ text: reply }] };
    },
  };
}

/** Brain B: a per-turn CLI brain (Claude Code / Codex) answering in stream-json. */
function fakeCli(name: string, reply: string): string {
  const bin = path.join(tmp, `${name}.mjs`);
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "s-1" });
out({ type: "result", result: ${JSON.stringify(reply)}, session_id: "s-1" });
`,
    { mode: 0o755 },
  );
  return bin;
}

describe("runs after any cloud brain", () => {
  const REPLY = "The deploy finished on main. All 42 tests passed.";
  const EXPECTED = "Aight, the deploy finished on main. Aight, all 42 tests passed.";

  it("brain 1: gateway agent on an API model (Claude / GPT / Grok API)", async () => {
    const model = fakeModel();
    const deltas: string[] = [];
    const r = await runVoiceLlmTurn(turn({ mode: "agent", onDelta: (t) => deltas.push(t) }), {
      gateway: gatewayBrain(REPLY),
      cliRoute: null,
      voiceModel: null,
      persona: resolvedOf(homie()),
      styleRewrite: model,
      rewriterLog: () => {},
    });
    expect(model.calls).toEqual(["The deploy finished on main.", "All 42 tests passed."]);
    expect(deltas.join("").trim()).toBe(EXPECTED);
    expect(r.text).toBe(EXPECTED);
    expect(r.timings?.rewriter).toMatchObject({ mode: "local", rewritten: 2, kept: 0 });
  });

  it.each(["claude-code", "codex"] as const)(
    "brain 2: per-turn CLI brain (%s)",
    async (backend) => {
      const bin = fakeCli(backend, REPLY);
      const model = fakeModel();
      const deltas: string[] = [];
      const r = await runVoiceLlmTurn(turn({ backend, onDelta: (t) => deltas.push(t) }), {
        cli: { env: { ...process.env, [cliBinEnvName(backend)]: bin }, cwd: tmp },
        cliRoute: null,
        voiceModel: null,
        persona: resolvedOf(homie()),
        styleRewrite: model,
        rewriterLog: () => {},
      });
      expect(model.calls).toEqual(["The deploy finished on main.", "All 42 tests passed."]);
      expect(deltas.join("").trim()).toBe(EXPECTED);
      expect(r.text).toBe(EXPECTED);
    },
  );
});
