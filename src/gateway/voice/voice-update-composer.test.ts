import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { personaFromPreset } from "./persona/persona-presets.js";
import { VoiceProgressHub } from "./voice-progress.js";
import {
  BANNED_UPDATE_PHRASES,
  containsBannedPhrase,
  describeStep,
  echoesRequest,
  hasConcreteDetail,
  isComposed,
  openingWords,
  tokenOverlap,
  updatePersonaOf,
  UPDATE_TEMPLATES,
  VoiceUpdateComposer,
  type UpdateFacts,
  type UpdatePersona,
} from "./voice-update-composer.js";

const OUT = process.env.VOICE_UPDATES_PROOF_DIR;

/** The canned lines callers used to hear, over and over. */
const OLD_CANNED = [
  "Quick update on this.",
  "Sorry, this is going to take a little bit longer, I'll get back to you.",
  "This one needs a bit longer, so I'll keep working on it and tell you when it's done.",
  "This needs a little longer; I'll keep it running and update you.",
  "Still working on it.",
  "One moment.",
  "Hang tight.",
  "Hang on.",
  "Almost there.",
  "On it. I'll keep you posted.",
  "Quick update: the coder is running the tests, should wrap up shortly.",
  "Sorry, I hit an error handling that. Please try again.",
  "Give me a moment.",
];

const REQUEST = "fix the login bug on the checkout page and run the billing tests";

/** A clock the tests move by hand. */
function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

/** Thirty different steps of one long coder run (real-looking facts). */
const STEPS: Array<Pick<UpdateFacts, "activity" | "target" | "note">> = [
  { activity: "reading", target: "checkout.ts" },
  { activity: "searching", target: "loginHandler" },
  { activity: "reading", target: "session-store.ts" },
  { activity: "planning" },
  { activity: "editing", target: "login-form.tsx" },
  { note: "found the bug, the session cookie is dropped after the redirect" },
  { activity: "editing", target: "auth-middleware.ts" },
  { activity: "tests", target: "auth" },
  { activity: "building" },
  { activity: "reading", target: "billing.test.ts" },
  { note: "two billing tests fail on rounding, fixing the currency helper" },
  { activity: "editing", target: "currency.ts" },
  { activity: "tests", target: "billing" },
  { activity: "researching", target: "stripe rounding rules" },
  { activity: "browsing", target: "docs.stripe.com" },
  { activity: "editing", target: "invoice.ts" },
  { activity: "tests", target: "invoice" },
  { note: "all 48 billing tests pass now" },
  { activity: "command", target: "pnpm lint" },
  { activity: "editing", target: "checkout-page.tsx" },
  { activity: "tests", target: "checkout" },
  { activity: "building", target: "web" },
  { note: "the checkout page loads in 1.2 seconds after the fix" },
  { activity: "searching", target: "redirect" },
  { activity: "reading", target: "router.ts" },
  { activity: "editing", target: "router.ts" },
  { activity: "tests", target: "router" },
  { activity: "committing" },
  { note: "opened pull request 214 with 6 changed files" },
  { activity: "generating", target: "the release notes" },
];

function expectFreshSeries(lines: string[]) {
  expect(new Set(lines.map((l) => l.toLowerCase())).size).toBe(lines.length);
  const openers = lines.map((l) => openingWords(l));
  expect(new Set(openers).size).toBe(openers.length);
  for (let i = 0; i < lines.length; i++) {
    expect(containsBannedPhrase(lines[i]), lines[i]).toBe(false);
    for (let j = Math.max(0, i - 10); j < i; j++)
      expect(tokenOverlap(lines[i], lines[j]), `${lines[j]} ~ ${lines[i]}`).toBeLessThan(0.6);
  }
}

describe("voice update composer: rules", () => {
  it("bans the stock filler, old canned lines included", () => {
    for (const line of OLD_CANNED) expect(containsBannedPhrase(line), line).toBe(true);
    expect(containsBannedPhrase("The coder is editing router.ts.")).toBe(false);
    expect(BANNED_UPDATE_PHRASES.length).toBeGreaterThan(15);
  });

  it("no template, in any tone, renders a banned phrase or markdown", () => {
    const full: UpdateFacts = {
      situation: "progress",
      who: "the coder",
      worker: "coder",
      activity: "tests",
      target: "billing",
      note: "two tests fail on rounding",
      elapsedMs: 7 * 60_000,
      stepElapsedMs: 3 * 60_000,
      etaMin: 2,
      next: "the commit",
      blocker: "the staging database is down",
      question: "Should it push to main",
      result: "the login bug is fixed and 48 tests pass",
      reason: "the build timed out",
      instead: "a local build",
      attempt: 2,
      maxAttempts: 3,
      running: 2,
      tool: "web_search",
      queuePos: 2,
    };
    let rendered = 0;
    for (const tp of UPDATE_TEMPLATES) {
      for (const situation of tp.sit) {
        const c = new VoiceUpdateComposer({ minGapMs: 0 });
        const persona: UpdatePersona = {
          tone: tp.tones?.[0] ?? "neutral",
          privateOnly: tp.privateOnly,
        };
        // Render this template directly through a fresh composer by trying until it is chosen.
        for (let i = 0; i < 400; i++) {
          const u = c.compose(
            { ...full, situation, elapsedMs: (i + 2) * 60_000, note: `${full.note} ${i}` },
            { persona, ignoreGap: true, stream: `s${i}` },
          );
          if (!isComposed(u)) break;
          rendered++;
          expect(containsBannedPhrase(u.text), u.text).toBe(false);
          expect(u.text).not.toMatch(/[*_`#]|\p{Extended_Pictographic}/u);
          expect(u.text.split(/\s+/).length).toBeLessThanOrEqual(40);
          if (u.templateId === tp.id) break;
        }
      }
    }
    expect(rendered).toBeGreaterThan(UPDATE_TEMPLATES.length);
  });

  it("30 consecutive progress updates: no repeats, no shared openers, no shared templates", () => {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    const lines: string[] = [];
    const ids: string[] = [];
    for (const [i, step] of STEPS.entries()) {
      k.advance(50_000);
      const u = c.compose(
        { situation: "progress", who: "the coder", elapsedMs: (i + 1) * 50_000, ...step },
        { request: REQUEST, stream: "task" },
      );
      expect(isComposed(u), JSON.stringify(u)).toBe(true);
      if (isComposed(u)) {
        lines.push(u.text);
        ids.push(u.templateId);
      }
    }
    expect(lines).toHaveLength(30);
    expectFreshSeries(lines);
    expect(new Set(ids).size).toBe(30);
  });

  it("30 consecutive delay / hold messages: unique, concrete, no stock filler", () => {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    const holds: UpdateFacts[] = [
      {
        situation: "handoff",
        who: "Claude Code",
        elapsedMs: 14_000,
        activity: "reading",
        target: "router.ts",
      },
      { situation: "slow-tool", tool: "web_search", elapsedMs: 9_000 },
      { situation: "retry", attempt: 2, reason: "the build timed out after 90 seconds" },
      {
        situation: "recovering",
        reason: "the codex session closed",
        instead: "the regular assistant",
      },
      { situation: "queued", running: 1 },
      { situation: "waiting-owner", question: "Push the fix straight to main or open a PR" },
      { situation: "slow-tool", tool: "kanban", elapsedMs: 12_000 },
      { situation: "handoff", who: "the main agent", elapsedMs: 20_000 },
      { situation: "retry", attempt: 3, maxAttempts: 3, reason: "the API returned a 503" },
      {
        situation: "recovering",
        reason: "the image model is offline",
        instead: "the cloud renderer",
      },
      { situation: "queued", queuePos: 2 },
      { situation: "slow-tool", tool: "memory_search", elapsedMs: 15_000 },
      {
        situation: "handoff",
        who: "the coder",
        elapsedMs: 25_000,
        activity: "tests",
        target: "billing",
      },
      { situation: "retry", reason: "the login page did not load" },
      { situation: "recovering", reason: "the browser relay dropped", instead: "a fresh tab" },
      { situation: "waiting-owner", question: "Spend about four dollars on the video render" },
      { situation: "slow-tool", tool: "web_fetch", elapsedMs: 18_000 },
      {
        situation: "handoff",
        who: "the sub-agent",
        elapsedMs: 30_000,
        activity: "researching",
        target: "TTS pricing",
      },
      { situation: "retry", attempt: 2, reason: "GitHub rate-limited the push" },
      {
        situation: "recovering",
        reason: "the first model refused the tool call",
        instead: "the backup model",
      },
      { situation: "queued", noun: undefined, running: 2 } as UpdateFacts,
      { situation: "slow-tool", tool: "browser", elapsedMs: 21_000 },
      {
        situation: "handoff",
        who: "Codex",
        elapsedMs: 14_000,
        activity: "editing",
        target: "invoice.ts",
      },
      { situation: "retry", attempt: 4, reason: "the deploy health check failed" },
      {
        situation: "recovering",
        reason: "Telegram rejected the file size",
        instead: "a download link",
      },
      {
        situation: "waiting-owner",
        question: "Which of the three logos should go on the landing page",
      },
      { situation: "slow-tool", tool: "exec", elapsedMs: 24_000 },
      { situation: "handoff", who: "the coder", elapsedMs: 16_000 },
      {
        situation: "recovering",
        reason: "the transcript was missing",
        instead: "reading the screen",
      },
      {
        situation: "long-wait",
        who: "the coder",
        activity: "tests",
        target: "e2e",
        elapsedMs: 4.5 * 60_000,
        stepElapsedMs: 3 * 60_000,
      },
    ];
    expect(holds).toHaveLength(30);
    const lines: string[] = [];
    for (const [i, f] of holds.entries()) {
      k.advance(50_000);
      const u = c.compose(f, { request: REQUEST, stream: `hold${i}` });
      expect(isComposed(u), `${f.situation}: ${JSON.stringify(u)}`).toBe(true);
      if (isComposed(u)) lines.push(u.text);
    }
    expectFreshSeries(lines);
    for (const [i, line] of lines.entries()) {
      expect(hasConcreteDetail(line, holds[i]), line).toBe(true);
      expect(line).not.toMatch(/\b(?:hang on|one moment|a little longer|get back to you|sorry)\b/i);
    }
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(
        join(OUT, "delay-hold-messages.md"),
        [
          "# 30 consecutive delay / hold messages (after)",
          "",
          ...lines.map((l, i) => `${i + 1}. [${holds[i].situation}] ${l}`),
        ].join("\n"),
      );
    }
  });

  it("an update needs a concrete detail, or it is skipped", () => {
    const c = new VoiceUpdateComposer({ minGapMs: 0 });
    // Nothing known: no step, no time, no note.
    expect(c.compose({ situation: "progress", who: "the coder" })).toEqual({
      skip: "nothing-concrete",
    });
    expect(c.compose({ situation: "progress", who: "the coder", activity: "working" })).toEqual({
      skip: "nothing-concrete",
    });
    expect(c.compose({ situation: "long-wait", elapsedMs: 30_000 })).toEqual({
      skip: "not-yet-milestone",
    });
    for (const generic of ["Hang tight.", "Still going.", "Almost there.", "Working away."])
      expect(hasConcreteDetail(generic), generic).toBe(false);
    expect(hasConcreteDetail("The coder is editing router.ts.")).toBe(true);
    expect(hasConcreteDetail("Four minutes in.")).toBe(true);
    const u = c.compose({ situation: "progress", activity: "editing", target: "router.ts" });
    expect(isComposed(u) && u.text).toMatch(/router\.ts/);
  });

  it("never parrots the owner's request", () => {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    // The run's note just restates the request: no news, so it is dropped.
    const echo = c.compose(
      { situation: "progress", who: "the coder", note: "fix the login bug on the checkout page" },
      { request: REQUEST },
    );
    expect(echo).toEqual({ skip: "nothing-concrete" });
    const lines: string[] = [];
    for (const step of STEPS.slice(0, 12)) {
      k.advance(50_000);
      const u = c.compose(
        { situation: "progress", who: "the coder", ...step },
        { request: REQUEST },
      );
      if (isComposed(u)) lines.push(u.text);
    }
    expect(lines.length).toBe(12);
    for (const l of lines) {
      expect(echoesRequest(l, REQUEST), l).toBe(false);
      expect(l.toLowerCase()).not.toContain("login bug on the checkout");
      expect(l).not.toMatch(/you asked|as requested|your request/i);
    }
    expect(echoesRequest("You asked me to fix the login bug.", REQUEST)).toBe(true);
  });

  it("silence when nothing is new", () => {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    const f: UpdateFacts = {
      situation: "progress",
      who: "the coder",
      activity: "tests",
      target: "billing",
    };
    expect(isComposed(c.compose(f, { stream: "t" }))).toBe(true);
    k.advance(5 * 60_000);
    expect(c.compose(f, { stream: "t" })).toEqual({ skip: "nothing-new" });
    expect(c.compose({ ...f, elapsedMs: 9 * 60_000 }, { stream: "t" })).toEqual({
      skip: "nothing-new",
    });
    // A real change is news again.
    expect(isComposed(c.compose({ ...f, target: "checkout" }, { stream: "t" }))).toBe(true);
  });

  it("frequency cap: one interim update per gap (45 s default), urgent lines pass", () => {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    expect(c.minGapMs).toBe(45_000);
    const step = (target: string): UpdateFacts => ({
      situation: "progress",
      activity: "editing",
      target,
    });
    expect(isComposed(c.compose(step("a.ts")))).toBe(true);
    k.advance(30_000);
    expect(c.compose(step("b.ts"))).toEqual({ skip: "too-soon" });
    k.advance(10_000);
    expect(c.compose(step("c.ts"))).toEqual({ skip: "too-soon" });
    // Results, blockers and questions are never held back.
    expect(
      isComposed(c.compose({ situation: "blocked", blocker: "the npm registry is down" })),
    ).toBe(true);
    expect(isComposed(c.compose({ situation: "finished", result: "the fix is merged" }))).toBe(
      true,
    );
    k.advance(6_000);
    expect(isComposed(c.compose(step("d.ts")))).toBe(true);
    // Configurable.
    const fast = new VoiceUpdateComposer({ now: k.now, minGapMs: 10_000 });
    expect(isComposed(fast.compose(step("e.ts")))).toBe(true);
    k.advance(11_000);
    expect(isComposed(fast.compose(step("f.ts")))).toBe(true);
  });

  it("long waits escalate at milestones instead of repeating", () => {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    const base: UpdateFacts = {
      situation: "long-wait",
      who: "the coder",
      activity: "tests",
      target: "e2e",
    };
    const said: string[] = [];
    const skips: string[] = [];
    for (let m = 1; m <= 16; m++) {
      k.advance(60_000);
      const u = c.compose(
        { ...base, elapsedMs: m * 60_000, stepElapsedMs: (m - 1) * 60_000 },
        { stream: "t" },
      );
      if (isComposed(u)) said.push(u.text);
      else skips.push(u.skip);
    }
    // Milestones 2, 4, 7, 10, 15 minutes: five lines in sixteen minutes, all different.
    expect(said).toHaveLength(5);
    expectFreshSeries(said);
    expect(skips.every((s) => s === "not-yet-milestone")).toBe(true);
    // Later ones carry more detail (step time, what's next, the stop option, the chat).
    expect(said.slice(2).join(" ")).toMatch(/chat|stop|of that|slow part|next/);
  });

  it("describes real steps from tool activity", () => {
    expect(describeStep("Read", "Read: /home/x/src/gateway/voice-progress.ts")).toEqual({
      activity: "reading",
      target: "voice-progress.ts",
    });
    expect(describeStep("Bash", "Bash: pnpm vitest run src/a/billing.test.ts")).toEqual({
      activity: "tests",
      target: "billing",
    });
    expect(describeStep("WebFetch", "WebFetch: https://www.docs.stripe.com/x")?.target).toBe(
      "docs.stripe.com",
    );
    expect(describeStep("boot", "Claude Code starting…")).toBeNull();
  });
});

describe("voice update composer: personas", () => {
  const facts = (i: number): UpdateFacts => ({
    situation: "progress",
    who: "the coder",
    elapsedMs: (i + 2) * 60_000,
    stepElapsedMs: 90_000,
    ...STEPS[i],
  });

  function firstLines(persona: UpdatePersona | undefined, n = 4) {
    const k = clock();
    const c = new VoiceUpdateComposer({ now: k.now });
    const out: Array<{ text: string; id: string }> = [];
    for (let i = 0; i < n; i++) {
      k.advance(50_000);
      const u = c.compose(facts(i), { persona, request: REQUEST });
      if (isComposed(u)) out.push({ text: u.text, id: u.templateId });
    }
    return out;
  }

  it("Formal Butler, Street and Funny Sidekick each sound like themselves", () => {
    const butler = updatePersonaOf(personaFromPreset("butler"));
    const street = updatePersonaOf(personaFromPreset("street"));
    const sidekick = updatePersonaOf(personaFromPreset("sidekick"));
    expect(butler?.tone).toBe("formal");
    expect(street).toMatchObject({ tone: "street", privateOnly: false });
    expect(sidekick?.tone).toBe("funny");

    const b = firstLines(butler);
    const h = firstLines(street);
    const s = firstLines(sidekick);
    // The persona's own lines come first.
    expect(b.every((x) => x.id.startsWith("fo."))).toBe(true);
    expect(h.every((x) => /^st\./.test(x.id))).toBe(true);
    expect(s.every((x) => x.id.startsWith("fu."))).toBe(true);
    expect(b.map((x) => x.text).join(" ")).toMatch(
      /\b(?:If I may|Presently|Permit me|pleased to report|The matter proceeds)\b/,
    );
    expect(b.map((x) => x.text).join(" ")).not.toMatch(/\b(?:it's|can't|isn't)\b/);
    expect(h.map((x) => x.text).join(" ")).toMatch(
      /\b(?:Aight|Yo|Bet|Real talk|Check it|Damn|Bro|clock watching)\b/,
    );
    expect(s.map((x) => x.text).join(" ")).toMatch(
      /\b(?:Sidekick report|Plot twist|Breaking news|episode|Fun fact)\b/,
    );
    for (const x of [...b, ...h, ...s]) {
      expect(containsBannedPhrase(x.text)).toBe(false);
      expect(hasConcreteDetail(x.text, facts(0)) || /\.[a-z]{2,4}\b|\d|minutes?/.test(x.text)).toBe(
        true,
      );
    }
    // Different personas, different words for the same facts.
    expect(b[0].text).not.toBe(h[0].text);
    expect(h[0].text).not.toBe(s[0].text);
  });

  it("private-only (18+) lines only for a private persona, and the never-say list holds", () => {
    const publicStreet: UpdatePersona = { tone: "street", privateOnly: false };
    const lines = firstLines(publicStreet, 12);
    expect(lines.some((x) => x.id.startsWith("hr."))).toBe(false);
    expect(lines.map((x) => x.text).join(" ")).not.toMatch(/\b(?:damn|shit|hell)\b/i);
    // A persona that never says "Aight" never hears its template.
    const noAight = firstLines({ tone: "street", avoid: ["Aight"] }, 8);
    expect(noAight.map((x) => x.text).join(" ")).not.toMatch(/aight/i);
  });
});

describe("voice progress hub + composer: a simulated 10-minute call", () => {
  it("a long background run: 12+ spoken updates, all different and informative", () => {
    const k = clock(1_000_000);
    const chat: string[] = [];
    const hub = new VoiceProgressHub({ now: k.now, deliverToChat: (_k, t) => chat.push(t) });
    const call = "agent:main:voicecall-owner:local:sim";
    hub.callSeen(call, {
      chatSessionKey: "agent:main:main",
      intervalMs: 45_000,
      idleMs: 30 * 60_000,
      persona: updatePersonaOf(personaFromPreset("operator")),
    });
    const task = hub.startTask(call, "login + billing fix", { request: REQUEST, spoke: true });
    const transcript: string[] = [];
    const say = (label: string) => {
      for (const line of hub.take(call)) {
        const at = Math.round((k.now() - 1_000_000) / 1000);
        transcript.push(
          `[${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}] ${line}`,
        );
        void label;
      }
    };
    const events: Array<Partial<UpdateFacts> & { situation: UpdateFacts["situation"] }> = [
      { situation: "started", worker: "coder" },
      ...STEPS.slice(0, 22).map((s) => ({
        situation: "progress" as const,
        who: "the coder",
        ...s,
      })),
    ];
    // An event every 25 s, the provider polls every 5 s: ten minutes of call.
    let ev = 0;
    for (let s = 5; s <= 600; s += 5) {
      k.advance(5_000);
      hub.callSeen(call, { revive: false });
      if (s % 25 === 0 && ev < events.length) hub.progressEvent(task.id, events[ev++]);
      // Minutes 7-9: the run sits on one long e2e step (long-wait milestones).
      if (s >= 420 && s % 30 === 0)
        hub.progressEvent(task.id, { situation: "long-wait", who: "the coder" });
      say("poll");
    }
    hub.finish(task.id, {
      text: "The login bug is fixed, all 48 billing tests pass, and pull request 214 is open.",
    });
    say("final");
    expect(transcript.length).toBeGreaterThanOrEqual(12);
    const lines = transcript.map((l) => l.replace(/^\[\d+:\d+\] /, ""));
    expectFreshSeries(lines);
    for (const l of lines) {
      expect(hasConcreteDetail(l), l).toBe(true);
      expect(echoesRequest(l, REQUEST), l).toBe(false);
    }
    // Spacing: no two interim lines closer than 45 s.
    const times = transcript.map((l) => {
      const m = /^\[(\d+):(\d+)\]/.exec(l)!;
      return Number(m[1]) * 60 + Number(m[2]);
    });
    for (let i = 1; i < times.length - 1; i++)
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(45);
    expect(chat[0]).toContain("pull request 214");
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      // "After" only: the spoken lines of the simulated call (checked above).
      writeFileSync(
        join(OUT, "simulated-10-minute-call.md"),
        [
          `# Simulated 10-minute voice call (Operator persona), request: "${REQUEST}"`,
          "",
          ...transcript.map((l) => `- ${l}`),
        ].join("\n"),
      );
      // "Before": the old canned lines, kept apart as the comparison sample.
      writeFileSync(
        join(OUT, "before-old-canned-lines.md"),
        [
          "# Before: the old canned lines (removed from the code)",
          "",
          ...OLD_CANNED.map((l) => `- ${l}`),
        ].join("\n"),
      );
    }
  });
});

describe("voice update composer: 20 consecutive updates, every persona tone", () => {
  const TONES: UpdatePersona[] = [
    {},
    { tone: "street" },
    { tone: "street", privateOnly: true },
    { tone: "formal" },
    { tone: "hype" },
    { tone: "dry" },
    { tone: "warm" },
    { tone: "calm" },
    { tone: "funny" },
    { tone: "exec" },
  ];
  for (const persona of TONES) {
    it(`${persona.tone ?? "neutral"}${persona.privateOnly ? " (private)" : ""}: no repeated opener, sentence or template`, () => {
      const k = clock();
      const c = new VoiceUpdateComposer({ now: k.now });
      const lines: string[] = [];
      const ids: string[] = [];
      for (const [i, step] of STEPS.slice(0, 20).entries()) {
        k.advance(50_000);
        // Mixed situations, as a real long task produces them.
        const facts: UpdateFacts =
          i === 6
            ? { situation: "slow-tool", tool: "web_search", elapsedMs: 25_000 }
            : i === 13
              ? { situation: "retry", reason: "the test runner timed out", attempt: 2 }
              : { situation: "progress", who: "the coder", elapsedMs: (i + 1) * 50_000, ...step };
        const u = c.compose(facts, { persona, request: REQUEST, stream: "task" });
        expect(isComposed(u), `${i}: ${JSON.stringify(u)}`).toBe(true);
        if (isComposed(u)) {
          lines.push(u.text);
          ids.push(u.templateId);
        }
      }
      expect(lines).toHaveLength(20);
      // The ear hears the first two words: none may repeat within the call.
      const openers2 = lines.map((l) => openingWords(l, 2));
      expect(new Set(openers2).size, openers2.join(" | ")).toBe(20);
      expect(new Set(ids).size).toBe(20);
      expectFreshSeries(lines);
    });
  }
});

describe("acknowledgement pools", () => {
  it("no persona's ack pool holds stock filler", async () => {
    const { clearAcksForTests, pickAck } = await import("./voice-ack.js");
    const tones = ["street", "formal", "hype", "dry", "warm", "calm", "funny", "exec"] as const;
    for (const tone of [undefined, ...tones])
      for (const intent of ["lookup", "action", "status", "delegate", "generic"] as const) {
        clearAcksForTests();
        for (let i = 0; i < 8; i++) {
          const a = pickAck(`ack-${tone}-${intent}`, intent, undefined, tone);
          expect(containsBannedPhrase(a), `${tone}/${intent}: ${a}`).toBe(false);
        }
      }
  });
});

describe("hand-off fallbacks", () => {
  it("each fallback line is spoken at most once per call, then silence", () => {
    const c = new VoiceUpdateComposer();
    const lines = [
      "Line one runs in the background.",
      "Another shape for the background.",
      "Third background line.",
    ];
    const got = [0, 1, 2, 3, 4].map(() => c.pickFresh(lines));
    expect(got.slice(0, 3).every(Boolean)).toBe(true);
    expect(new Set(got.slice(0, 3)).size).toBe(3);
    expect(got.slice(3)).toEqual(["", ""]);
  });
});

describe("persona-aware wording", () => {
  it("the same facts are worded differently per persona tone", () => {
    const facts: UpdateFacts = {
      situation: "progress",
      who: "the coder",
      activity: "tests",
      target: "billing",
      elapsedMs: 120_000,
    };
    const tones: UpdatePersona[] = [
      {},
      { tone: "formal" },
      { tone: "street" },
      { tone: "funny" },
      { tone: "exec" },
    ];
    const lines = tones.map((persona) => {
      const u = new VoiceUpdateComposer().compose(facts, { persona });
      expect(isComposed(u)).toBe(true);
      return isComposed(u) ? u.text : "";
    });
    // Five personas, five different lines, all carrying the real fact.
    expect(new Set(lines).size).toBe(5);
    for (const l of lines) expect(l.toLowerCase()).toMatch(/billing|tests?|two minutes/);
    expect(lines[1]).toMatch(/If I may|Permit me|presently|pleased|proceeds|For your information/);
  });
});

describe("anti-repeat memory per call", () => {
  it("every producer of one call shares one memory; another call has its own", async () => {
    const { callComposer, dropCallComposer, resetCallComposersForTests } =
      await import("./voice-update-composer.js");
    resetCallComposersForTests();
    expect(callComposer("call-A")).toBe(callComposer("call-A"));
    expect(callComposer("call-A")).not.toBe(callComposer("call-B"));
    const facts: UpdateFacts = { situation: "handoff", who: "the coder", elapsedMs: 15_000 };
    const a1 = callComposer("call-A").compose(facts, { ignoreGap: true });
    const a2 = callComposer("call-A").compose(facts, { ignoreGap: true });
    const b1 = callComposer("call-B").compose(facts, { ignoreGap: true });
    expect(isComposed(a1) && isComposed(a2) && isComposed(b1)).toBe(true);
    if (isComposed(a1) && isComposed(a2) && isComposed(b1)) {
      // Same call: the second hand-off is a different sentence and opener.
      expect(a2.text).not.toBe(a1.text);
      expect(openingWords(a2.text, 2)).not.toBe(openingWords(a1.text, 2));
      expect(a2.templateId).not.toBe(a1.templateId);
      // A fresh call starts with a clean memory (may reuse call A's first line).
      expect(b1.templateId).toBe(a1.templateId);
    }
    // The call's memory holds what it heard; dropping the call clears it.
    expect(callComposer("call-A").recent()).toHaveLength(2);
    dropCallComposer("call-A");
    expect(callComposer("call-A").recent()).toHaveLength(0);
  });
});
