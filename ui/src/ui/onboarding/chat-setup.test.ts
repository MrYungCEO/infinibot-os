import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetChatSetupForTests,
  clearChatSetupRequest,
  getSaasChatSetup,
  heldFirstMessage,
  holdFirstMessage,
  isChatSetupLater,
  isChatSetupRequested,
  localChatSetupMode,
  onChatSetupChange,
  requestChatSetup,
  sendGate,
  setChatSetupLater,
  setSaasChatSetup,
  takeHeldFirstMessage,
} from "./chat-setup";

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

beforeEach(() => _resetChatSetupForTests());

describe("localChatSetupMode: who sees the setup conversation", () => {
  const base = { firstRun: "active" as const, finished: false, requested: false, later: false };

  it("a brand-new install gets the conversation in the chat", () => {
    expect(localChatSetupMode(base)).toBe("open");
  });

  it("existing users with history are never re-onboarded", () => {
    expect(localChatSetupMode({ ...base, firstRun: "established" })).toBe("none");
    expect(localChatSetupMode({ ...base, firstRun: "dismissed" })).toBe("none");
    expect(localChatSetupMode({ ...base, firstRun: "complete" })).toBe("none");
    // Not decided yet (first load, sessions.list in flight): no setup flash.
    expect(localChatSetupMode({ ...base, firstRun: null })).toBe("none");
  });

  it("a finished setup stays finished", () => {
    expect(localChatSetupMode({ ...base, finished: true })).toBe("none");
  });

  it("'Set up later' folds it into a chip, never loses it", () => {
    expect(localChatSetupMode({ ...base, later: true })).toBe("chip");
  });

  it("an explicit request (Get started, ?onboarding=1, Run setup again) opens it for anyone", () => {
    expect(localChatSetupMode({ ...base, firstRun: "established", finished: true, requested: true })).toBe("open");
    expect(localChatSetupMode({ ...base, firstRun: "established", requested: true, later: true })).toBe("chip");
  });
});

describe("sendGate: the first message is never lost", () => {
  const base = { saasRequired: false, saasHasChatProvider: false, localProvider: null, localSetupShowing: false };

  it("sends normally when nothing is pending", () => {
    expect(sendGate(base)).toBe("send");
    expect(sendGate({ ...base, localProvider: false })).toBe("send"); // setup not showing: never block
  });

  it("holds the message while a new local install has no brain", () => {
    expect(sendGate({ ...base, localSetupShowing: true, localProvider: false })).toBe("hold");
    expect(sendGate({ ...base, localSetupShowing: true, localProvider: true })).toBe("send");
    // Unknown (check still running / failed): never hold a message back.
    expect(sendGate({ ...base, localSetupShowing: true, localProvider: null })).toBe("send");
  });

  it("hosted: holds without a provider, finishes setup then sends with one", () => {
    expect(sendGate({ ...base, saasRequired: true })).toBe("hold");
    expect(sendGate({ ...base, saasRequired: true, saasHasChatProvider: true })).toBe("finish-then-send");
  });
});

describe("chat setup store", () => {
  it("persists 'set up later' and an explicit request", () => {
    const s = memoryStorage();
    setChatSetupLater(true, s);
    expect(isChatSetupLater(s)).toBe(true);
    requestChatSetup(s);
    expect(isChatSetupRequested(s)).toBe(true);
    expect(isChatSetupLater(s)).toBe(false); // asking again reopens it
    clearChatSetupRequest(s);
    expect(isChatSetupRequested(s)).toBe(false);
  });

  it("holds exactly one first message and hands it over once", () => {
    holdFirstMessage("plan my week");
    expect(heldFirstMessage()).toBe("plan my week");
    expect(takeHeldFirstMessage()).toBe("plan my week");
    expect(takeHeldFirstMessage()).toBeNull();
  });

  it("notifies the chat view on every change (hosted slot included)", () => {
    let n = 0;
    onChatSetupChange(() => n++);
    setSaasChatSetup({ phase: "loading" });
    expect(getSaasChatSetup()?.phase).toBe("loading");
    holdFirstMessage("hi");
    setChatSetupLater(true, memoryStorage());
    setSaasChatSetup(null);
    expect(n).toBe(4);
  });
});
