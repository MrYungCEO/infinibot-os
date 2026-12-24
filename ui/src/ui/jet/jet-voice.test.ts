import { beforeEach, describe, expect, it } from "vitest";
import { effectiveVoice, lessonVideoPlaying, noteVideoState, resetVoiceState, setVoiceChoice, voiceChoice } from "./jet-voice";

describe("Jet voice vs lesson video", () => {
  beforeEach(() => resetVoiceState());
  it("saved 'speak replies' is on, nothing playing → speaks", () => {
    expect(effectiveVoice(true)).toBe(true);
  });
  it("is OFF while a lesson video plays, even with the preference on", () => {
    noteVideoState("v1", true);
    expect(lessonVideoPlaying()).toBe(true);
    expect(effectiveVoice(true)).toBe(false);
  });
  it("comes back when the video stops", () => {
    noteVideoState("v1", true);
    noteVideoState("v1", false);
    expect(effectiveVoice(true)).toBe(true);
  });
  it("stays off while ANY of several videos plays", () => {
    noteVideoState("a", true);
    noteVideoState("b", true);
    noteVideoState("a", false);
    expect(effectiveVoice(true)).toBe(false);
    noteVideoState("b", false);
    expect(effectiveVoice(true)).toBe(true);
  });
  it("the user can turn it on by hand while the video plays, and it sticks for the session", () => {
    noteVideoState("v", true);
    setVoiceChoice(true);
    expect(voiceChoice()).toBe(true);
    expect(effectiveVoice(false)).toBe(true);
    noteVideoState("v", false);
    noteVideoState("v", true);
    expect(effectiveVoice(true)).toBe(true);
  });
  it("an explicit off sticks even with the preference on and nothing playing", () => {
    setVoiceChoice(false);
    expect(effectiveVoice(true)).toBe(false);
  });
  it("preference off → never speaks on its own", () => {
    expect(effectiveVoice(false)).toBe(false);
  });
});
