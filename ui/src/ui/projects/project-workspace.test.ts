import { describe, expect, it, vi } from "vitest";

import { matchProjectWorkspace, projectSlug, spawnProjectCoder } from "./project-workspace";

describe("project ⇄ workspace binding", () => {
  const entries = [
    { id: "d1", path: "/work/alpha", name: "Alpha" },
    { id: "d2", path: "/work/beta", name: "Beta", projectId: "p-beta" },
    { id: "d3", path: "/work/gamma/", name: "Gamma" },
  ];

  it("finds the workspace bound by projectId (or the Notion id)", () => {
    expect(matchProjectWorkspace(entries, { id: "p-beta", name: "Beta" })?.id).toBe("d2");
    expect(matchProjectWorkspace(entries, { id: "local-1", notionId: "p-beta", name: "Beta" })?.id).toBe("d2");
  });

  it("falls back to an unbound workspace at the project's local repo path", () => {
    expect(matchProjectWorkspace(entries, { id: "p-g", name: "G", githubLocalPath: "/work/gamma" })?.id).toBe("d3");
    expect(matchProjectWorkspace(entries, { id: "p-x", name: "X" })).toBeNull();
  });

  it("reuses the workspace already at the project's default folder when ids differ (local row vs Notion mirror)", () => {
    const withDemo = [...entries, { id: "d4", path: "/files/projects/workspace-demo-site", name: "Workspace Demo Site", projectId: "notion-81b3" }];
    expect(matchProjectWorkspace(withDemo, { id: "row_de07", name: "Workspace Demo Site" }, "/files/projects/workspace-demo-site/")?.id).toBe("d4");
    expect(matchProjectWorkspace(withDemo, { id: "row_de07", name: "Workspace Demo Site" })).toBeNull();
  });

  it("slugs project names into safe folder names", () => {
    expect(projectSlug("Clothing Brand AI OS!", "abc")).toBe("clothing-brand-ai-os");
    expect(projectSlug("   ", "abcdef1234")).toBe("project-abcdef12");
  });

  it("spawns claude_coder scoped to the workspace and always tagged with the projectId", async () => {
    const request = vi.fn(async () => ({
      runId: "run-1",
      result: { content: [{ type: "text", text: JSON.stringify({ status: "accepted", runId: "run-1", projectId: "p-beta" }) }] },
    }));
    const res = await spawnProjectCoder({ request } as never, { task: "Add a README", workdir: "/work/beta", projectId: "p-beta", projectHint: "Beta" });
    expect(request).toHaveBeenCalledWith("agent.tools.invoke", {
      tool: "claude_coder",
      args: { task: "Add a README", workdir: "/work/beta", projectHint: "Beta", projectId: "p-beta", mode: "detach" },
      source: "workspace-ui",
    });
    expect(res).toMatchObject({ runId: "run-1", projectId: "p-beta" });
  });
});

import { coverKey } from "./project-thumb";

describe("cover key", () => {
  it("stores covers under the Notion id so local-row and Notion lists share them", () => {
    expect(coverKey({ id: "row_de07", notionId: "426f-81b3" })).toBe("426f-81b3");
    expect(coverKey({ id: "426f-81b3", notionId: "426f-81b3" })).toBe("426f-81b3");
    expect(coverKey({ id: "local-only" })).toBe("local-only");
  });
});
