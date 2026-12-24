import { describe, expect, it } from "vitest";
import {
  applyPreset,
  avatarFileProblem,
  bindingsChanged,
  buildPatch,
  detectPreset,
  diffStats,
  groupToolsByCategory,
  issuesAt,
  issuesBySection,
  issuesFromError,
  isUnknownMethodError,
  lineDiff,
  moveItem,
  orchestrationOn,
  readModel,
  sectionForPath,
  setOrchestration,
  setSharedRoomsOrchestration,
  setToolMark,
  slugifyAgentId,
  toolMark,
  uniqueAgentId,
  writeModel,
  type ToolPreset,
} from "./agent-editor";

describe("buildPatch", () => {
  const original = {
    id: "dev",
    name: "Dev",
    tools: { profile: "coding", deny: ["exec"] },
    skills: ["a"],
    identity: { color: "#d4af37" },
    _seedVersion: "3",
  };

  it("is empty when nothing changed", () => {
    expect(buildPatch(original, structuredClone(original))).toEqual({});
  });

  it("sends whole top-level values for changed keys only", () => {
    const draft = structuredClone(original);
    draft.tools = { profile: "coding", deny: ["exec", "write"] };
    draft.name = "Dev lead";
    expect(buildPatch(original, draft)).toEqual({
      name: "Dev lead",
      tools: { profile: "coding", deny: ["exec", "write"] },
    });
  });

  it("uses null to delete a cleared key and treats empty values as absent", () => {
    const draft: Record<string, unknown> = structuredClone(original);
    delete draft.skills;
    draft.identity = { color: "#d4af37", description: "" };
    draft.systemPrompt = "   ";
    expect(buildPatch(original, draft)).toEqual({ skills: null });
  });

  it("ignores key order and non-editable keys", () => {
    const draft: Record<string, unknown> = { ...structuredClone(original), _seedVersion: "9" };
    draft.tools = { deny: ["exec"], profile: "coding" };
    expect(buildPatch(original, draft)).toEqual({});
  });
});

describe("bindingsChanged", () => {
  it("ignores agentId and detects match edits", () => {
    const a = [{ agentId: "x", match: { channel: "discord" } }];
    expect(bindingsChanged(a, [{ match: { channel: "discord" } }])).toBe(false);
    expect(bindingsChanged(a, [{ match: { channel: "discord", guildId: "1" } }])).toBe(true);
    expect(bindingsChanged(a, [])).toBe(true);
  });
});

describe("slugifyAgentId / uniqueAgentId", () => {
  it("makes valid ids", () => {
    expect(slugifyAgentId("Research Analyst")).toBe("research-analyst");
    expect(slugifyAgentId("  --Café Bot!!  ")).toBe("cafe-bot");
    expect(slugifyAgentId("")).toBe("agent");
    expect(slugifyAgentId("x".repeat(80))).toHaveLength(48);
    expect(/^[a-z0-9][a-z0-9_-]{0,47}$/.test(slugifyAgentId("_Dev__Lead_"))).toBe(true);
  });
  it("avoids taken ids", () => {
    expect(uniqueAgentId("Dev", ["dev"])).toBe("dev-2");
    expect(uniqueAgentId("Dev", ["dev", "dev-2"])).toBe("dev-3");
    expect(uniqueAgentId("Fresh", ["dev"])).toBe("fresh");
    const long = uniqueAgentId("y".repeat(60), ["y".repeat(48)]);
    expect(long.length).toBeLessThanOrEqual(48);
    expect(long.endsWith("-2")).toBe(true);
  });
});

describe("lineDiff", () => {
  it("marks added and removed lines", () => {
    const d = lineDiff("a\nb\nc", "a\nB\nc\nd");
    expect(d).toEqual([
      { op: "same", text: "a" },
      { op: "del", text: "b" },
      { op: "add", text: "B" },
      { op: "same", text: "c" },
      { op: "add", text: "d" },
    ]);
    expect(diffStats(d)).toEqual({ added: 2, removed: 1 });
  });
  it("identical text has no changes", () => {
    expect(diffStats(lineDiff("x\ny", "x\ny"))).toEqual({ added: 0, removed: 0 });
  });
});

describe("validation-error mapping", () => {
  const issues = [
    { path: "name", message: "Give the agent a name." },
    { path: "model.fallbacks.1", message: "bad fallback" },
    { path: "tools.deny", message: "unknown" },
    { path: "bindings.0.match", message: "bad binding" },
    { path: "", message: "stale" },
  ];
  it("maps paths to sections", () => {
    expect(sectionForPath("model.fallbacks.0")).toBe("brain");
    expect(sectionForPath("identity.avatar")).toBe("identity");
    expect(sectionForPath("subagents.allowAgents")).toBe("delegation");
    expect(sectionForPath("bindings.2")).toBe("channels");
    expect(sectionForPath("")).toBeNull();
    const by = issuesBySection(issues);
    expect(by.get("identity")).toBe(1);
    expect(by.get("brain")).toBe(1);
    expect(by.get("tools")).toBe(1);
    expect(by.get("channels")).toBe(1);
    expect(by.get("general")).toBe(1);
  });
  it("finds messages for a field and its children", () => {
    expect(issuesAt(issues, "model")).toEqual(["bad fallback"]);
    expect(issuesAt(issues, "model.fallbacks.1")).toEqual(["bad fallback"]);
    expect(issuesAt(issues, "mode")).toEqual([]);
  });
  it("parses issues from a failed save", () => {
    const err = new Error("name: Give the agent a name.; model.fallbacks.0: Fallback models use \"provider/model\".");
    expect(issuesFromError(err)).toEqual([
      { path: "name", message: "Give the agent a name." },
      { path: "model.fallbacks.0", message: 'Fallback models use "provider/model".' },
    ]);
    const withDetails = Object.assign(new Error("x"), { details: { errors: [{ path: "tools", message: "both" }] } });
    expect(issuesFromError(withDetails)).toEqual([{ path: "tools", message: "both" }]);
    const stale = new Error("This agent was changed somewhere else since you opened it. Reload to see the latest, then save again.");
    expect(issuesFromError(stale)[0].path).toBe("");
    expect(issuesFromError(new Error("agent: boom"))).toEqual([{ path: "", message: "boom" }]);
  });
  it("detects old gateways", () => {
    expect(isUnknownMethodError(new Error("unknown method: agents.editor.get"))).toBe(true);
    expect(isUnknownMethodError(new Error("No agent \"x\"."))).toBe(false);
  });
});

describe("model helpers", () => {
  it("reads and writes both shapes", () => {
    expect(readModel("a/b")).toEqual({ primary: "a/b", fallbacks: [] });
    expect(readModel({ primary: "a/b", fallbacks: ["c/d"] })).toEqual({ primary: "a/b", fallbacks: ["c/d"] });
    expect(readModel(undefined)).toEqual({ primary: "", fallbacks: [] });
    expect(writeModel("a/b", [])).toBe("a/b");
    expect(writeModel("a/b", ["c/d", " "])).toEqual({ primary: "a/b", fallbacks: ["c/d"] });
    expect(writeModel("", [])).toBeUndefined();
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a"], 0, 3)).toEqual(["a"]);
  });
});

describe("tool policy helpers", () => {
  const presets: Record<string, ToolPreset> = {
    owner: { label: "Owner", description: "", tools: { profile: "owner" } },
    "read-only": { label: "RO", description: "", tools: { allow: ["group:web"], deny: ["exec", "group:orchestration"] } },
  };

  it("tri-state marks use alsoAllow without an allow-list, allow with one", () => {
    let t = setToolMark({ profile: "coding" }, "browser", "allow");
    expect(t).toEqual({ profile: "coding", alsoAllow: ["browser"] });
    expect(toolMark(t, "browser")).toBe("allow");
    t = setToolMark(t, "browser", "deny");
    expect(t).toEqual({ profile: "coding", deny: ["browser"] });
    t = setToolMark(t, "browser", "inherit");
    expect(t).toEqual({ profile: "coding" });
    expect(setToolMark({ allow: ["read"] }, "web_search", "allow")).toEqual({ allow: ["read", "web_search"] });
  });

  it("orchestration toggles", () => {
    expect(orchestrationOn({})).toBe(true);
    const off = setOrchestration({ profile: "owner" }, false);
    expect(off).toEqual({ profile: "owner", deny: ["group:orchestration"] });
    expect(orchestrationOn(off)).toBe(false);
    expect(orchestrationOn({ orchestration: { enabled: false } })).toBe(false);
    expect(setOrchestration({ deny: ["group:orchestration"], orchestration: { enabled: false } }, true)).toEqual({});
    expect(setSharedRoomsOrchestration({}, true)).toEqual({ orchestration: { sharedRooms: true } });
    expect(setSharedRoomsOrchestration({ orchestration: { sharedRooms: true } }, false)).toEqual({});
  });

  it("presets apply and are detected", () => {
    expect(detectPreset({}, presets)).toBe("inherit");
    expect(detectPreset({ profile: "owner", orchestration: { sharedRooms: true } }, presets)).toBe("owner");
    expect(detectPreset({ profile: "owner", deny: ["exec"] }, presets)).toBe("custom");
    expect(applyPreset({ orchestration: { sharedRooms: true } }, presets.owner)).toEqual({ profile: "owner", orchestration: { sharedRooms: true } });
    // A preset that denies orchestration drops the sub-settings.
    expect(applyPreset({ orchestration: { sharedRooms: true } }, presets["read-only"]).orchestration).toBeUndefined();
  });

  it("groups catalog tools with search", () => {
    const g = groupToolsByCategory(
      [
        { name: "web_search", description: "Search", category: "web" },
        { name: "sessions_spawn", description: "Spawn", category: "orchestration" },
        { name: "x_tool", description: "plugin", category: "plugin:x" },
      ],
      "",
    );
    expect(g.map((x) => x.category)).toEqual(["orchestration", "web", "plugin:x"]);
    expect(groupToolsByCategory([{ name: "web_search", description: "", category: "web" }], "spawn")).toEqual([]);
  });
});

describe("avatarFileProblem", () => {
  it("checks type and size", () => {
    expect(avatarFileProblem({ type: "image/png", size: 1000 })).toBeNull();
    expect(avatarFileProblem({ type: "application/pdf", size: 10 })).toMatch(/PNG/);
    expect(avatarFileProblem({ type: "image/jpeg", size: 600 * 1024 })).toMatch(/500 KB/);
  });
});

describe("setToolMark keeps an allow-list restrictive", () => {
  it("denying or clearing the only allowed tool doesn't open up every tool", () => {
    const denied = setToolMark({ allow: ["kanban"] }, "kanban", "deny");
    expect(denied.allow).toEqual(["session_status"]);
    expect(denied.deny).toEqual(["kanban"]);
    const cleared = setToolMark({ allow: ["kanban"] }, "kanban", "inherit");
    expect(cleared.allow).toEqual(["session_status"]);
    // No allow-list in use: nothing is invented.
    expect(setToolMark({ profile: "coding" } as never, "exec", "deny").allow).toBeUndefined();
  });
});
