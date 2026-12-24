import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { VoiceLlmTurnRequest } from "./voice/voice-llm-turn.js";

const state = fs.mkdtempSync(path.join(os.tmpdir(), "vt-screen-"));
const prev = { s: process.env.INFINIBOT_STATE_DIR, r: process.env.XDG_RUNTIME_DIR };
beforeAll(() => {
  process.env.INFINIBOT_STATE_DIR = state;
  process.env.XDG_RUNTIME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vt-rt-"));
});
afterAll(() => {
  process.env.INFINIBOT_STATE_DIR = prev.s;
  process.env.XDG_RUNTIME_DIR = prev.r;
  fs.rmSync(state, { recursive: true, force: true });
});

const { handleVoiceTurnRequest } = await import("./server-voice-turn.js");
const share = await import("../desktop/orb/screen-share.js");
const settings = await import("../desktop/orb/settings.js");

function request(body: unknown): IncomingMessage {
  const chunks = [Buffer.from(JSON.stringify(body))];
  return {
    method: "POST",
    url: "/api/voice/turn",
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
    },
  } as unknown as IncomingMessage;
}
class Res extends EventEmitter {
  body = "";
  writableEnded = false;
  writableFinished = false;
  writeHead() {
    return this;
  }
  write(c: string) {
    this.body += c;
    return true;
  }
  end(c?: string) {
    if (c) this.body += c;
    this.writableEnded = this.writableFinished = true;
  }
}

async function turn(body: Record<string, unknown>): Promise<VoiceLlmTurnRequest | null> {
  let seen: VoiceLlmTurnRequest | null = null;
  await handleVoiceTurnRequest(request(body), new Res() as unknown as ServerResponse, {
    run: async (r) => {
      seen = r;
      return { text: "ok", sessionKey: "agent:main:contact" } as never;
    },
  });
  return seen;
}

describe("voice turns × desktop orb screen context", () => {
  afterEach(() => share.__resetScreenShareForTest());

  it("no hint without a share", async () => {
    const r = await turn({ callKey: "c1", agentId: "main", message: "what's on my screen" });
    expect(r?.message).toBe("what's on my screen");
  });

  it("adds the hint only for the agent the screen is shared with; call end stops the share", async () => {
    settings.saveOrbSettings(
      settings.mergeOrbSettings(settings.DEFAULT_ORB_SETTINGS, {
        screenContext: { enabled: true },
      }),
      settings.desktopOrbSettingsPath(state),
    );
    await share.startScreenShare({ agentId: "main", label: "INFINI" });
    expect(
      (await turn({ callKey: "c1", agentId: "main", message: "look at this" }))?.message,
    ).toMatch(/^look at this\n\n\[Screen context:.*desktop_screen/s);
    expect((await turn({ callKey: "c2", agentId: "cmo", message: "hi" }))?.message).toBe("hi");
    await turn({ callKey: "c1", agentId: "main", ended: true });
    expect(share.currentShare()).toBeNull();
  });
});
