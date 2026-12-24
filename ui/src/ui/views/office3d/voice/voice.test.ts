import { describe, expect, it, vi } from "vitest";
import { FOCUS_DEFAULTS, facingAngleDeg, reachFor, selectFocus, type FocusCandidate } from "./focus";
import { OPERATOR_VOICE_PREFIX, VOICE_NOTE_PREFIX, deliverVoiceNote, priorNoteKeys, replyAfter, routeFor, speakableText, voiceNoteText, waitForReply } from "./routing";
import { SPATIAL_DEFAULTS, distanceGain } from "./spatial";
import { Vad } from "./vad";
import { VoiceController, type ControllerDeps, type PendingReply } from "./voice-controller";

const P = (x: number, z: number, y = 1.6) => ({ x, y, z });
const ag = (id: string, x: number, z: number): FocusCandidate => ({ id, pos: P(x, z) });
const at = (x: number, z: number) => P(x, z);
// three.js cameras look down −Z by default.
const FWD = { x: 0, y: 0, z: -1 };

describe("focus selection", () => {
  it("picks the nearest agent within range (overview / look point)", () => {
    const r = selectFocus({ listener: at(0, 0), forward: FWD, walk: false, agents: [ag("a", 5, 0), ag("b", 2, 1), ag("c", -7, 0)] });
    expect(r.id).toBe("b");
    expect(r.reason).toBe("nearest");
    expect(r.distance).toBeCloseTo(Math.hypot(2, 1));
  });

  it("nobody beyond the max range → none, with the nearest as a hint", () => {
    const r = selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents: [ag("far", 0, -9), ag("farther", 12, 0)] });
    expect(r.id).toBeNull();
    expect(r.reason).toBe("none");
    expect(r.nearestId).toBe("far");
    expect(r.reach).toBe(0);
    expect(FOCUS_DEFAULTS.range).toBe(8);
  });

  it("Walk prefers the agent inside the ~35° facing cone over a nearer one behind you", () => {
    const agents = [ag("behind", 0, 2.5), ag("ahead", 0.8, -4.5)];
    expect(facingAngleDeg(at(0, 0), FWD, P(0.8, -4.5))).toBeLessThan(35);
    const walk = selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents });
    expect(walk.id).toBe("ahead");
    expect(walk.reason).toBe("facing");
    // Without the cone (overview) plain distance wins.
    expect(selectFocus({ listener: at(0, 0), forward: FWD, walk: false, agents }).id).toBe("behind");
  });

  it("someone right next to you counts even when not in the cone", () => {
    const r = selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents: [ag("beside", 1, 0), ag("ahead", 0, -6)] });
    expect(r.id).toBe("beside");
  });

  it("hysteresis: focus does not flicker between two agents at similar range", () => {
    const agents = [ag("a", 3, 0), ag("b", -3.2, 0)];
    // b is a bit closer than a now, but not 20 % closer → keep a.
    const listener = at(0.15, 0);
    expect(selectFocus({ listener, forward: FWD, walk: false, agents }).id).toBe("a");
    const held = selectFocus({ listener: at(-0.3, 0), forward: FWD, walk: false, agents, current: "a" });
    expect(held.id).toBe("a");
    expect(held.reason).toBe("held");
    // Clearly closer to b → switch.
    const sw = selectFocus({ listener: at(-1.5, 0), forward: FWD, walk: false, agents, current: "a" });
    expect(sw.id).toBe("b");
  });

  it("current focus may drift slightly past the range edge before it drops", () => {
    const agents = [ag("a", 8.4, 0)];
    expect(selectFocus({ listener: at(0, 0), forward: FWD, walk: false, agents }).id).toBeNull();
    expect(selectFocus({ listener: at(0, 0), forward: FWD, walk: false, agents, current: "a" }).id).toBe("a");
    expect(selectFocus({ listener: at(-1, 0), forward: FWD, walk: false, agents, current: "a" }).id).toBeNull();
  });

  it("a click/E pin holds until you walk away, then drops", () => {
    const agents = [ag("near", 1, 0), ag("pinned", 6, 0)];
    const held = selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents, pinned: "pinned" });
    expect(held.id).toBe("pinned");
    expect(held.reason).toBe("pinned");
    const gone = selectFocus({ listener: at(-6, 0), forward: FWD, walk: true, agents, pinned: "pinned" });
    expect(gone.pinDropped).toBe(true);
    expect(gone.id).toBe("near");
  });

  it("locks at utterance start: the note goes to who you faced when you began", () => {
    const agents = [ag("a", 0, -3), ag("b", 0, 3)];
    const start = selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents });
    expect(start.id).toBe("a");
    // Mid-utterance you turn around and walk toward b — focus stays locked on a.
    const mid = selectFocus({ listener: at(0, 2), forward: { x: 0, y: 0, z: 1 }, walk: true, agents, locked: start.id });
    expect(mid.id).toBe("a");
    expect(mid.reason).toBe("locked");
    // After the note is sent (lock released) focus follows you again.
    expect(selectFocus({ listener: at(0, 2), forward: { x: 0, y: 0, z: 1 }, walk: true, agents, current: "a" }).id).toBe("b");
  });

  it("an agent behind a wall can't be the focus (but a pin through the wall holds)", () => {
    const agents = [{ ...ag("next-room", 0.9, 0), blocked: true }, ag("across", 0, -5)];
    const r = selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents });
    expect(r.id).toBe("across");
    expect(selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents, current: "next-room" }).id).toBe("across");
    expect(selectFocus({ listener: at(0, 0), forward: FWD, walk: true, agents, pinned: "next-room" }).id).toBe("next-room");
  });

  it("reach eases from 1 (close) to 0 at the range edge", () => {
    expect(reachFor(1, 8)).toBe(1);
    expect(reachFor(3.6, 8)).toBe(1);
    const mid = reachFor(6, 8);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(reachFor(7.9, 8)).toBeLessThan(0.05);
    expect(reachFor(8, 8)).toBe(0);
    expect(reachFor(Infinity, 8)).toBe(0);
  });
});

describe("distance → gain (Web Audio inverse model)", () => {
  it("is 1 inside refDistance and falls off monotonically", () => {
    expect(SPATIAL_DEFAULTS).toMatchObject({ refDistance: 2, maxDistance: 25 });
    expect(distanceGain(0.5)).toBe(1);
    expect(distanceGain(2)).toBe(1);
    const g6 = distanceGain(6);
    const g12 = distanceGain(12);
    expect(g6).toBeLessThan(1);
    expect(g12).toBeLessThan(g6);
    // ref / (ref + rolloff·(d − ref))
    expect(g6).toBeCloseTo(2 / (2 + SPATIAL_DEFAULTS.rolloffFactor * 4), 6);
  });
  it("clamps at maxDistance", () => {
    expect(distanceGain(25)).toBeCloseTo(distanceGain(80), 9);
    expect(distanceGain(25)).toBeGreaterThan(0);
  });
});

describe("VAD", () => {
  const feed = (v: Vad, rms: number, ms: number, frame = 20) => {
    const out = [];
    for (let t = 0; t < ms; t += frame) {
      const e = v.push(rms, frame);
      if (e) out.push(e);
    }
    return out;
  };
  it("segments speech after ~700 ms of silence", () => {
    const v = new Vad();
    feed(v, 0.002, 500);
    expect(feed(v, 0.08, 1000).map((e) => e.type)).toEqual(["start"]);
    expect(feed(v, 0.002, 600)).toEqual([]);
    const end = feed(v, 0.002, 200);
    expect(end[0]?.type).toBe("end");
  });
  it("drops clicks shorter than minSpeech", () => {
    const v = new Vad();
    feed(v, 0.002, 300);
    feed(v, 0.08, 160);
    const ev = feed(v, 0.002, 800);
    expect(ev[ev.length - 1]?.type).toBe("discard");
  });
});

describe("routing", () => {
  it("pinned/configured agent → its stable contact session", () => {
    const r = routeFor({ id: "cmo", name: "CMO", sessionKey: "agent:cmo:main" });
    expect(r).toEqual({ kind: "contact", sessionKey: "agent:cmo:contact", agentId: "cmo" });
    expect(voiceNoteText(r, " hello ")).toBe(`${VOICE_NOTE_PREFIX} hello`);
  });
  it("a configured agent with a live run still gets the note in its contact chat", () => {
    const r = routeFor({ id: "main", name: "Main", sessionKey: "agent:main:webchat-x", run: { runId: "r1", sessionKey: "agent:main:webchat-x" } });
    expect(r.kind).toBe("contact");
  });
  it("running coder run (contractor desk) → operator message", () => {
    const r = routeFor({ id: "agent:main:subagent:abc", name: "Coder", sessionKey: "agent:main:subagent:abc", contractor: true, run: { runId: "run-9", sessionKey: "agent:main:subagent:abc" } });
    expect(r).toEqual({ kind: "run", runId: "run-9", sessionKey: "agent:main:subagent:abc" });
    expect(voiceNoteText(r, "status?")).toBe(`${OPERATOR_VOICE_PREFIX} status?`);
  });
  it("delivers via chat.send / subagents.message", async () => {
    const req = vi.fn(async () => ({ ok: true }));
    await deliverVoiceNote(req, { kind: "contact", sessionKey: "agent:cmo:contact", agentId: "cmo" }, "hi");
    expect(req).toHaveBeenLastCalledWith("chat.send", expect.objectContaining({ sessionKey: "agent:cmo:contact", message: `${VOICE_NOTE_PREFIX} hi` }));
    await deliverVoiceNote(req, { kind: "run", runId: "run-9", sessionKey: "s" }, "hi");
    expect(req).toHaveBeenLastCalledWith("subagents.message", { runId: "run-9", message: `${OPERATOR_VOICE_PREFIX} hi` });
  });
  it("finds the reply after our note in history", () => {
    const sent = `${VOICE_NOTE_PREFIX} what are you working on?`;
    const msgs = [
      { role: "user", content: "old" },
      { role: "assistant", content: "old reply" },
      { role: "user", content: sent },
      { role: "assistant", content: [{ type: "text", text: "The launch video." }] },
    ];
    expect(replyAfter(msgs, sent)).toBe("The launch video.");
    expect(replyAfter(msgs.slice(0, 3), sent)).toBe("");
  });
  it("waitForReply polls until the reply is stable", async () => {
    const sent = `${VOICE_NOTE_PREFIX} hi`;
    let n = 0;
    const req = vi.fn(async () => {
      n++;
      return { messages: n < 2 ? [{ role: "user", content: sent }] : [{ role: "user", content: sent }, { role: "assistant", content: "Hey there." }] };
    });
    const r = await waitForReply(req, "agent:x:contact", sent, { sleep: async () => {}, timeoutMs: 5000 });
    expect(r).toBe("Hey there.");
  });
  it("waitForReply survives a dropped connection (a hung poll times out, the next one gets the reply)", async () => {
    const sent = `${VOICE_NOTE_PREFIX} hi`;
    let n = 0;
    const req = vi.fn(() => {
      n++;
      if (n <= 2) return new Promise(() => {}); // socket dropped: the request never settles
      if (n === 3) return Promise.reject(new Error("gateway not connected"));
      return Promise.resolve({ messages: [{ role: "user", content: sent }, { role: "assistant", content: "Back online." }] });
    });
    const r = await waitForReply(req, "agent:x:contact", sent, { sleep: async () => {}, pollTimeoutMs: 5, timeoutMs: 5000 });
    expect(r).toBe("Back online.");
    expect(n).toBeGreaterThanOrEqual(5);
  });

  it("the same words said twice: the old exchange's reply is never taken as the new answer", async () => {
    const sent = `${VOICE_NOTE_PREFIX} hello, what are you working on?`;
    const old = [
      { role: "user", content: sent, timestamp: 100 },
      { role: "assistant", content: "Old answer.", timestamp: 110 },
    ];
    const exclude = priorNoteKeys(old, sent);
    expect(exclude).toEqual(["t:100"]);
    // New note not stored yet → no reply (previously this returned "Old answer.").
    expect(replyAfter(old, sent, exclude)).toBe("");
    const withNew = [...old, { role: "user", content: sent, timestamp: 200 }];
    expect(replyAfter(withNew, sent, exclude)).toBe("");
    expect(replyAfter([...withNew, { role: "assistant", content: "New answer.", timestamp: 210 }], sent, exclude)).toBe("New answer.");
    // deliverVoiceNote records that baseline before sending.
    const req = vi.fn(async (m: string) => (m === "chat.history" ? { messages: old } : { ok: true }));
    const res = await deliverVoiceNote(req, { kind: "contact", sessionKey: "agent:x:contact", agentId: "x" }, "hello, what are you working on?");
    expect(res.exclude).toEqual(["t:100"]);
    expect(req.mock.calls.map((c) => c[0])).toEqual(["chat.history", "chat.send"]);
  });

  it("speakableText strips markdown and code", () => {
    expect(speakableText("**Done.** See `x.ts` and ```js\nfoo()\n```")).toBe("Done. See x.ts and (code omitted)");
  });
});

describe("controller: queueing + barge-in", () => {
  function setup(over: Partial<ControllerDeps> = {}) {
    let resolveSpeak: ((v: "ended" | "stopped") => void) | null = null;
    const deps: ControllerDeps = {
      agent: (id) => ({ id, name: id.toUpperCase(), sessionKey: `agent:${id}:main` }),
      route: routeFor,
      transcribe: vi.fn(async () => "hello, what are you working on?"),
      deliver: vi.fn(async (_r, t) => ({ ok: true, sent: t })),
      waitReply: vi.fn(async () => "Working on the office."),
      speak: vi.fn(
        (_id: string, _t: string, signal: AbortSignal) =>
          new Promise<"ended" | "stopped">((r) => {
            resolveSpeak = r;
            signal.addEventListener("abort", () => r("stopped"));
          }),
      ),
      stopSpeaking: vi.fn(() => resolveSpeak?.("stopped")),
      ...over,
    };
    return { c: new VoiceController(deps), deps, end: () => resolveSpeak?.("ended") };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("routes the locked agent's note, then speaks the reply", async () => {
    const { c, deps } = setup();
    c.speechStart("cmo");
    expect(c.states.get("cmo")).toBe("listening");
    expect(c.utterance(new Blob(["x"]))).toBe(true);
    for (let i = 0; i < 6; i++) await flush();
    expect(deps.deliver).toHaveBeenCalledWith({ kind: "contact", sessionKey: "agent:cmo:contact", agentId: "cmo" }, "hello, what are you working on?");
    expect(c.states.get("cmo")).toBe("speaking");
    expect(c.subtitles.get("cmo")).toBe("Working on the office.");
  });

  it("speaking again interrupts (barges in on) the current reply", async () => {
    const { c, deps } = setup();
    c.speechStart("cmo");
    c.utterance(new Blob(["x"]));
    for (let i = 0; i < 6; i++) await flush();
    expect(c.states.get("cmo")).toBe("speaking");
    c.speechStart("cmo");
    expect(deps.stopSpeaking).toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await flush();
    expect(c.log.some((l) => l.text === "Interrupted.")).toBe(true);
  });

  it("one utterance in flight per agent; later ones queue", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { c, deps } = setup({ transcribe: vi.fn(async () => (await gate, "first")), speak: vi.fn(async () => "ended" as const) });
    c.speechStart("cmo");
    c.utterance(new Blob(["1"]));
    c.speechStart("cmo");
    c.utterance(new Blob(["2"]));
    await flush();
    expect(c.inFlight("cmo")).toBe(true);
    expect(c.queued("cmo")).toBe(1);
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
    release();
    for (let i = 0; i < 10; i++) await flush();
    expect(deps.transcribe).toHaveBeenCalledTimes(2);
  });

  it("reconnect-safe: a note waiting for its reply is persisted, survives teardown, and is resumed + spoken after remount", async () => {
    const saved = new Map<string, PendingReply>();
    const persist = { save: (p: PendingReply) => void saved.set(p.id, p), drop: (id: string) => void saved.delete(id) };
    // First office: the reply never comes before the office is torn down.
    const hang = vi.fn((_r: unknown, _s: string, signal: AbortSignal) => new Promise<string>((res) => signal.addEventListener("abort", () => res(""))));
    const a = setup({ waitReply: hang, persist });
    a.c.speechStart("cmo");
    a.c.utterance(new Blob(["x"]));
    for (let i = 0; i < 6; i++) await flush();
    expect(a.c.states.get("cmo")).toBe("thinking");
    expect(saved.size).toBe(1);
    a.c.shutdown(); // gateway dropped → office unmounted
    for (let i = 0; i < 3; i++) await flush();
    expect(saved.size).toBe(1); // still pending
    // Remounted office picks it up.
    const b = setup({ persist, speak: vi.fn(async () => "ended" as const) });
    const [p] = [...saved.values()];
    await b.c.resume(p!);
    expect(b.deps.waitReply).toHaveBeenCalledWith(p!.route, p!.sent, expect.anything(), p!.exclude);
    expect(b.deps.speak).toHaveBeenCalledWith("cmo", "Working on the office.", expect.anything());
    expect(saved.size).toBe(0);
    expect(b.c.log.some((l) => /Reconnected/.test(l.text))).toBe(true);
  });

  it("no agent in focus → nothing sent, clear hint", () => {
    const { c, deps } = setup();
    c.speechStart(null);
    expect(c.utterance(new Blob(["x"]))).toBe(false);
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(c.log[c.log.length - 1]?.text).toMatch(/move closer/);
  });

  it("TTS failure → reply still shown as text", async () => {
    const { c } = setup({ speak: vi.fn(async () => Promise.reject(new Error("TTS down"))) });
    c.speechStart("cmo");
    c.utterance(new Blob(["x"]));
    for (let i = 0; i < 8; i++) await flush();
    expect(c.subtitles.get("cmo")).toBe("Working on the office.");
    expect(c.log.some((l) => l.kind === "error" && /shown as text/.test(l.text))).toBe(true);
    expect(c.states.get("cmo")).toBe("idle");
  });
});
