/**
 * Voice turn queue: with barge-in off a new utterance waits for the running
 * turn (FIFO) instead of cancelling it; the cancel endpoint is ignored.
 */
import { describe, expect, it } from "vitest";
import { acquireVoiceTurnSlot } from "./server-voice-stream.js";
import { isChatSessionBusy, resolveVoiceBargeIn } from "./chat-queue.js";

describe("voice turn queue", () => {
  it("serialises turns on a session FIFO and marks the session busy for chat", async () => {
    const key = "agent:main:voice-queue-test";
    const order: string[] = [];
    const releaseA = await acquireVoiceTurnSlot(key, { pollMs: 5 });
    order.push("A start");
    expect(isChatSessionBusy(key)).toBe(true); // typed chat waits behind voice
    let waitedB = false;
    const pB = acquireVoiceTurnSlot(key, { pollMs: 5, onWaiting: () => (waitedB = true) }).then(
      (rel) => {
        order.push("B start");
        return rel;
      },
    );
    const pC = acquireVoiceTurnSlot(key, { pollMs: 5 }).then((rel) => {
      order.push("C start");
      return rel;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(order).toEqual(["A start"]); // B and C are queued, A was not cancelled
    expect(waitedB).toBe(true); // the caller is told it's queued ("Got it — right after…")
    order.push("A end");
    releaseA();
    const releaseB = await pB;
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(["A start", "A end", "B start"]);
    order.push("B end");
    releaseB();
    const releaseC = await pC;
    expect(order).toEqual(["A start", "A end", "B start", "B end", "C start"]);
    releaseC();
    expect(isChatSessionBusy(key)).toBe(false);
  });

  it("barge-in is off unless explicitly turned on", () => {
    const prev = process.env.INFINIBOT_VOICE_BARGE_IN;
    delete process.env.INFINIBOT_VOICE_BARGE_IN;
    try {
      expect(resolveVoiceBargeIn({} as never)).toBe(false);
      expect(resolveVoiceBargeIn({ messages: { queue: { voiceBargeIn: true } } } as never)).toBe(
        true,
      );
      process.env.INFINIBOT_VOICE_BARGE_IN = "1";
      expect(resolveVoiceBargeIn({} as never)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.INFINIBOT_VOICE_BARGE_IN;
      else process.env.INFINIBOT_VOICE_BARGE_IN = prev;
    }
  });
});
