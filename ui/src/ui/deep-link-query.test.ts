import { describe, expect, it } from "vitest";

import { projectBoardTab, queryDeepLink } from "./deep-link-query";

describe("queryDeepLink", () => {
  it("/notes?doc=<id> opens that document", () => {
    expect(queryDeepLink("notes", "?doc=doc_123")).toEqual({ kind: "note", slug: "doc_123", consumed: ["doc"] });
    expect(queryDeepLink("notes", "?view=documents&document=abc")).toMatchObject({ slug: "abc", consumed: ["document"] });
    expect(queryDeepLink("notes", "?view=ideas")).toBeUndefined();
  });

  it("/projects?project=<id>&tab=spec opens the project on its Content (spec) tab", () => {
    expect(queryDeepLink("projects", "?project=p9&tab=spec")).toEqual({ kind: "project", slug: "p9", section: "content", consumed: ["project", "tab"] });
    expect(queryDeepLink("projects", "?projectId=p9&section=notes")).toMatchObject({ slug: "p9", section: "notes" });
    expect(queryDeepLink("projects", "?project=p9")).toEqual({ kind: "project", slug: "p9", consumed: ["project"] });
    expect(queryDeepLink("projects", "?task=t1")).toMatchObject({ kind: "task", slug: "t1" });
  });

  it("ignores other tabs and empty values", () => {
    expect(queryDeepLink("chat", "?doc=x")).toBeUndefined();
    expect(queryDeepLink("notes", "?doc=")).toBeUndefined();
  });

  it("maps agent words to board tabs", () => {
    expect(projectBoardTab("Spec")).toBe("content");
    expect(projectBoardTab("tasks")).toBe("tasks");
    expect(projectBoardTab("sub-projects")).toBe("subprojects");
    expect(projectBoardTab("nonsense")).toBeUndefined();
  });
});
