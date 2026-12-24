import { describe, expect, it } from "vitest";
import { THINK_AFTER_MS, bindOfficeAgents, bubbleText, runStatus } from "./agent-binding";
import { classicAgencyLayout } from "./default-layout";

const now = 1_000_000_000;
const rows = [{ id: "main", name: "Olivia" }, { id: "coder", name: "Leo" }, { id: "ops", identity: { name: "Sam", emoji: "🛠" } }];

describe("agent binding", () => {
  it("maps run status + tool recency to Working / Thinking / Waiting / Error / Idle", () => {
    expect(runStatus(undefined, undefined, now)).toBe("idle");
    expect(runStatus({ sessionKey: "a", agentId: "x", label: "", status: "working", lastActivityAt: now - 1000 }, undefined, now)).toBe("working");
    expect(runStatus({ sessionKey: "a", agentId: "x", label: "", status: "running", lastActivityAt: now - THINK_AFTER_MS - 1 }, undefined, now)).toBe("thinking");
    expect(runStatus({ sessionKey: "a", agentId: "x", label: "", status: "running", lastActivityAt: now - THINK_AFTER_MS - 1 }, { at: now - 10 }, now)).toBe("working");
    expect(runStatus({ sessionKey: "a", agentId: "x", label: "", status: "needs_input" }, undefined, now)).toBe("waiting");
    expect(runStatus({ sessionKey: "a", agentId: "x", label: "", status: "failed" }, undefined, now)).toBe("error");
    expect(runStatus({ sessionKey: "a", agentId: "x", label: "", status: "completed" }, undefined, now)).toBe("idle");
  });

  it("every configured agent gets a desk occupant; busy runs carry task + session; contractors join", () => {
    const layout = classicAgencyLayout();
    layout.rooms.find((r) => r.id === "exec-b")!.assignedAgentIds = ["coder"];
    layout.agents = [{ agentId: "coder", bodyColor: "#123456", outfit: "hoodie", accessory: "headset", displayName: "Leo the Coder" }];
    const list = bindOfficeAgents({
      rows,
      defaultId: "main",
      mainKey: "main",
      now,
      layout,
      runs: [
        { sessionKey: "agent:coder:sub-1", agentId: "coder", label: "fix", status: "working", currentCheckpoint: "Tests green", currentTask: "Fix webhook", lastActivityAt: now - 100 },
        { sessionKey: "agent:coder:old", agentId: "coder", label: "old", status: "completed", lastActivityAt: now - 5000 },
        { sessionKey: "cli:codex:1", agentId: "codex-cli", label: "Codex · refactor", status: "running", currentTask: "Refactor auth", lastActivityAt: now - 50 },
        { sessionKey: "cli:done", agentId: "codex-cli", label: "done", status: "completed" },
      ],
    });
    expect(list.map((a) => a.id)).toEqual(["main", "coder", "ops", "cli:codex:1"]);
    const leo = list[1]!;
    expect(leo.name).toBe("Leo the Coder");
    expect(leo.status).toBe("working");
    expect(leo.task).toBe("Tests green");
    expect(leo.sessionKey).toBe("agent:coder:sub-1");
    expect(leo.roomId).toBe("exec-b");
    expect(leo.skin.outfit).toBe("hoodie");
    const olivia = list[0]!;
    expect(olivia.status).toBe("idle");
    expect(olivia.sessionKey).toBe("agent:main:main");
    expect(olivia.isDefault).toBe(true);
    expect(list[2]!.name).toBe("Sam");
    expect(list[3]!.contractor).toBe(true);
  });

  it("caps occupants, keeping the default agent and busy ones", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `a${i}` }));
    const list = bindOfficeAgents({ rows: many, defaultId: "a29", runs: [{ sessionKey: "s", agentId: "a28", label: "", status: "working", lastActivityAt: now }], now, max: 12 });
    expect(list).toHaveLength(12);
    expect(list.some((a) => a.id === "a29")).toBe(true);
    expect(list.some((a) => a.id === "a28" && a.status === "working")).toBe(true);
  });

  it("bubble text: task when busy, activity when idle", () => {
    expect(bubbleText({ status: "working", task: "Ship it" })).toBe("Ship it");
    expect(bubbleText({ status: "thinking" })).toBe("Thinking…");
    expect(bubbleText({ status: "idle" }, "Grabbing a coffee")).toBe("Grabbing a coffee");
  });
  it("mesh-map agentImages become the 3D billboard image unless the layout skin has its own", () => {
    const layout = classicAgencyLayout();
    layout.agents = [{ agentId: "coder", bodyColor: "#123456", outfit: "hoodie", imageUrl: "/office-assets/own.png" }];
    const list = bindOfficeAgents({
      rows,
      defaultId: "main",
      now,
      layout,
      runs: [],
      agentImages: { main: "/office-assets/olivia.png", coder: "/office-assets/mesh-coder.png" },
    });
    expect(list.find((a) => a.id === "main")!.skin.imageUrl).toBe("/office-assets/olivia.png");
    expect(list.find((a) => a.id === "coder")!.skin.imageUrl).toBe("/office-assets/own.png");
    expect(list.find((a) => a.id === "ops")!.skin.imageUrl).toBeUndefined();
  });
});
