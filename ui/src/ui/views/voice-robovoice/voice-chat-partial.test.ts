import { describe, expect, it } from "vitest";

import type { TranscriptLine } from "./console-state";
import { buildVoiceChatTurns } from "./voice-chat-model";
import { splitStable } from "./voice-chat-transcript";

const live = (transcript: TranscriptLine[]) =>
  buildVoiceChatTurns({ transcript, phase: "active", agentState: "listening", tool: null, muted: false });

describe("streaming partial transcript (stable words vs tentative tail)", () => {
  it("carries the stable prefix on the interim caller turn only", () => {
    const turns = live([
      { id: "u1", who: "you", text: "hi there", final: true, at: 1 },
      { id: "u2", who: "you", text: "check my kanban board for", stable: "check my kanban", final: false, at: 2 },
    ]);
    expect(turns[0]).toMatchObject({ kind: "user", interim: false });
    expect(turns[0]).not.toHaveProperty("stable");
    expect(turns[1]).toMatchObject({ kind: "user", interim: true, stable: "check my kanban" });
  });

  it("drops the stable prefix once the line is final or the call ended", () => {
    const final = live([{ id: "u", who: "you", text: "check my board", stable: "check my", final: true, at: 1 }]);
    expect(final[0]).not.toHaveProperty("stable");
    const ended = buildVoiceChatTurns({
      transcript: [{ id: "u", who: "you", text: "check my board", stable: "check my", final: false, at: 1 }],
      phase: "ended",
      agentState: null,
      tool: null,
      muted: false,
    });
    expect(ended[0]).not.toHaveProperty("stable");
  });

  it("splits a hypothesis into stable words + tentative tail, tolerant to case/punctuation", () => {
    expect(splitStable("Okay, check my Kanban board for", "okay check my kanban")).toEqual({
      stable: "Okay, check my Kanban",
      tail: "board for",
    });
    expect(splitStable("check my board", "check my board")).toEqual({ stable: "check my board", tail: "" });
  });

  it("refuses to split when the stable words disagree with the hypothesis (shown plain instead)", () => {
    expect(splitStable("check the board", "check my")).toBeNull();
    expect(splitStable("check", "check my board")).toBeNull();
    expect(splitStable("check my board", "")).toBeNull();
  });
});
