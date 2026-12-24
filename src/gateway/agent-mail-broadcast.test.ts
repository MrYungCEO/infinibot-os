import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emitAgentMail, setAgentMailBroadcaster } from "./agent-mail-broadcast.js";
import { AgentBus } from "./agent-bus.js";

afterEach(() => setAgentMailBroadcaster(null));

describe("agent.mail broadcast (Agent Office arcs)", () => {
  it("the agent bus emits one agent.mail per message", () => {
    const got: Array<[string, any]> = [];
    setAgentMailBroadcaster((e, p) => got.push([e, p]));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bus-"));
    const bus = new AgentBus(dir);
    bus.send("monitor", "main", "Health pulse: all green", { type: "alert" });
    expect(got).toHaveLength(1);
    expect(got[0]![0]).toBe("agent.mail");
    expect(got[0]![1]).toMatchObject({
      via: "agent_bus",
      fromAgentId: "monitor",
      toAgentId: "main",
      type: "alert",
      text: "Health pulse: all green",
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("clips previews and never throws without a broadcaster", () => {
    expect(() => emitAgentMail({ via: "sessions_send", text: "x" })).not.toThrow();
    const got: any[] = [];
    setAgentMailBroadcaster((_e, p) => got.push(p));
    emitAgentMail({
      via: "sessions_send",
      fromSessionKey: "agent:main:main",
      toSessionKey: "agent:cmo:contact",
      text: "y".repeat(600),
    });
    expect(got[0].text.length).toBe(280);
  });
});
