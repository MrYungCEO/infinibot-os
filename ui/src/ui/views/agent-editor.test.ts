import { describe, expect, it } from "vitest";
import { AGENT_ICONS, bulkOpFor } from "./agent-editor";

describe("bulkOpFor", () => {
  it("builds agents.editor.bulk ops", () => {
    expect(bulkOpFor("preset", "standard")).toEqual({ preset: "standard" });
    expect(bulkOpFor("preset", "")).toBeNull();
    expect(bulkOpFor("addGroup", " group:orchestration ")).toEqual({ addTools: ["group:orchestration"] });
    expect(bulkOpFor("deny", "exec")).toEqual({ denyTools: ["exec"] });
    expect(bulkOpFor("model", "")).toEqual({ model: null });
    expect(bulkOpFor("model", "anthropic/claude-opus-5-5")).toEqual({ model: "anthropic/claude-opus-5-5" });
    expect(bulkOpFor("department", "Eng")).toEqual({ department: "Eng" });
    expect(bulkOpFor("archive", "")).toEqual({ archived: true });
    expect(bulkOpFor("restore", "")).toEqual({ archived: false });
  });
});

describe("AGENT_ICONS", () => {
  it("covers every gateway template icon and ~16 choices", () => {
    for (const k of ["spark", "search", "code", "chat", "chart", "pen", "pulse"]) expect(AGENT_ICONS[k]).toBeTruthy();
    expect(Object.keys(AGENT_ICONS).length).toBe(16);
  });
});
