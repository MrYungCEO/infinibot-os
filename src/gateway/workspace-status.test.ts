import { afterEach, describe, expect, it } from "vitest";
import { workspaceBusyStatus } from "./workspace-status.js";
import { noteLiveTurnEvent, resetLiveTurnsForTest } from "./chat-live-turns.js";

describe("workspace.status", () => {
  afterEach(() => {
    resetLiveTurnsForTest();
    delete process.env.FLY_IMAGE_REF;
  });
  it("idle: busy false, reports the Machine image + version", async () => {
    process.env.FLY_IMAGE_REF = "registry.fly.io/infinibot-gateway:rt-abc@sha256:1";
    const s = await workspaceBusyStatus();
    expect(s).toMatchObject({
      busy: false,
      chatTurns: 0,
      image: "registry.fly.io/infinibot-gateway:rt-abc@sha256:1",
    });
    expect(typeof s.version).toBe("string");
  });
  it("a chat turn in flight makes it busy", async () => {
    noteLiveTurnEvent({
      sessionKey: "agent:main:main",
      runId: "r1",
      stream: "lifecycle",
      data: { phase: "start" },
      ts: Date.now(),
    } as never);
    const s = await workspaceBusyStatus();
    expect(s.chatTurns).toBe(1);
    expect(s.busy).toBe(true);
  });
});
